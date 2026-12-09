/**
 * @fileoverview Casos de uso das ocorrências e do histórico de atualizações.
 *
 * Regras (docs: "OCPP — Rotas do backend"):
 * - Ocorrência nasce em andamento (`status = 0`) e com o indicativo de
 *   processo desmarcado.
 * - Situação e indicativo de processo têm rotas próprias; cada troca grava,
 *   na mesma transação, uma linha automática no histórico (autor e data).
 * - Reabrir exige motivo; o motivo vai para a linha do histórico.
 * - Ocorrência finalizada não recebe atualização nova nem correção (409).
 * - Atualização não se exclui: só se corrige, por quem tiver `OCPP_UPDATE_OCCURRENCE`,
 *   e só até 1 hora depois de gravada (409 `OCPP_UPDATE_EDIT_EXPIRED`).
 *   Lançar atualização é `OCPP_CREATE_OCCURRENCE` (checado na rota).
 * - Natureza precisa estar ativa para ocorrência nova ou troca de natureza.
 * - Filial precisa existir no Protheus. Datas do fato não podem estar no futuro.
 * - O autor sai sempre de `actor` (o usuário autenticado).
 *
 * @module modules/global/application/ocpp/occurrence/ocpp-occurrence.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { OcppErrorCode } = require('../../../domain/ocpp/ocpp.enums');
const {
    pastDateTime, toDbDateTime, protheusCode, optionalText, toFlag, pagination,
    assertOccurrenceOpen, assertUpdateEditable, planStatusChange, planCriminalProceedingsChange,
} = require('../../../domain/ocpp/ocpp.rules');

class OcppOccurrenceUseCases {
    /**
     * @param {{
     *   occurrences: import('../ports/ocpp-occurrence-repository.port').OcppOccurrenceRepositoryPort,
     *   natures: import('../nature/ocpp-nature.use-cases').OcppNatureUseCases,
     *   lookup: import('../lookup/ocpp-lookup.use-cases').OcppLookupUseCases,
     *   attachments: import('../ports/ocpp-external.ports').OcppAttachmentStoragePort,
     *   policeReports?: { listByOccurrence(id: number): Promise<object[]> },
     *   now?: () => Date,
     * }} deps
     */
    constructor({ occurrences, natures, lookup, attachments, policeReports = null, now = () => new Date() }) {
        this.occurrences = occurrences;
        this.natures = natures;
        this.lookup = lookup;
        this.attachments = attachments;
        this.policeReports = policeReports;
        this.now = now;
    }

    // ─── Ocorrência ──────────────────────────────────────────────────────────

    async list(query = {}) {
        const page = pagination(query);
        const filters = {
            date_start: optionalText(query.date_start),
            date_end: optionalText(query.date_end),
            branch_code: protheusCode(query.branch_code),
            nature_id: query.nature_id ? Number(query.nature_id) : null,
            status: query.status === undefined || query.status === '' ? null : toFlag(query.status),
            resulted_in_criminal_proceedings: query.resulted_in_criminal_proceedings === undefined
                || query.resulted_in_criminal_proceedings === '' ? null : toFlag(query.resulted_in_criminal_proceedings),
            search: optionalText(query.search),
        };
        const { rows, total } = await this.occurrences.list(filters, page);
        const names = await this.lookup.branchNames();
        return {
            items: rows.map(o => withBranchName(o, names)),
            total,
            page: page.page,
            limit: page.limit,
        };
    }

    /** Detalhe: ocorrência + B.O.s vinculados + histórico (mais recente primeiro). */
    async get(id) {
        const occurrence = await this._find(id);
        const [names, updates, policeReports] = await Promise.all([
            this.lookup.branchNames(),
            this.occurrences.listUpdates(occurrence.id),
            this.policeReports ? this.policeReports.listByOccurrence(occurrence.id) : [],
        ]);
        return { ...withBranchName(occurrence, names), police_reports: policeReports, updates };
    }

    async create(input, actor) {
        const branchCode = protheusCode(input.branch_code);
        const occurredAt = pastDateTime(input.occurred_at, 'occurred_at', this.now());
        await this.natures.assertUsable(input.nature_id);
        await this.lookup.assertBranch(branchCode);

        const id = await this.occurrences.insert({
            occurred_at: occurredAt,
            branch_code: branchCode,
            nature_id_fk: Number(input.nature_id),
            title: String(input.title).trim(),
            description: optionalText(input.description),
        }, actor.id);
        return this.get(id);
    }

    /** Edição parcial: o que não vier mantém o valor atual. Finalizada só reabre. */
    async update(id, input, actor) {
        const current = await this._find(id);
        assertOccurrenceOpen(current);
        const changes = {};

        if (input.occurred_at !== undefined) changes.occurred_at = pastDateTime(input.occurred_at, 'occurred_at', this.now());
        if (input.branch_code !== undefined) {
            const branchCode = protheusCode(input.branch_code);
            if (branchCode !== current.branch_code) {
                await this.lookup.assertBranch(branchCode);
                changes.branch_code = branchCode;
            }
        }
        // Manter a natureza atual é permitido mesmo que ela tenha sido desativada depois.
        if (input.nature_id !== undefined && Number(input.nature_id) !== current.nature_id_fk) {
            await this.natures.assertUsable(input.nature_id);
            changes.nature_id_fk = Number(input.nature_id);
        }
        if (input.title !== undefined) changes.title = String(input.title).trim();
        if (input.description !== undefined) changes.description = optionalText(input.description);

        if (Object.keys(changes).length) await this.occurrences.update(current.id, changes, actor.id);
        return this.get(current.id);
    }

    /**
     * Finaliza (1) ou reabre (0). Reabrir exige `reason`. Mesma situação = nada muda.
     * @throws {AppError} 400 `OCPP_REOPEN_REASON_REQUIRED`
     */
    async setStatus(id, { status, reason }, actor) {
        const current = await this._find(id);
        const plan = planStatusChange(current, status, reason);
        if (plan) {
            await this.occurrences.changeStatus({
                id: current.id,
                from: current.status,
                to: plan.status,
                description: plan.description,
                actionDate: toDbDateTime(this.now()),
            }, actor.id);
        }
        return this.get(current.id);
    }

    /** Marca (1) ou desmarca (0) que a ocorrência virou processo. Só com a ocorrência em andamento. */
    async setCriminalProceedings(id, value, actor) {
        const current = await this._find(id);
        assertOccurrenceOpen(current);
        const plan = planCriminalProceedingsChange(current, value);
        if (plan) {
            await this.occurrences.changeCriminalProceedings({
                id: current.id,
                from: current.resulted_in_criminal_proceedings ? 1 : 0,
                to: plan.value,
                description: plan.description,
                actionDate: toDbDateTime(this.now()),
            }, actor.id);
        }
        return this.get(current.id);
    }

    // ─── Atualizações ────────────────────────────────────────────────────────

    async listUpdates(occurrenceId) {
        const occurrence = await this._find(occurrenceId);
        return this.occurrences.listUpdates(occurrence.id);
    }

    /**
     * Lança uma atualização. Precisa de descrição ou anexo (PDF ou imagem).
     * Tudo que pode recusar é validado ANTES de gravar o arquivo.
     * @throws {AppError} 409 ocorrência finalizada · 400 vazia / data no futuro / tipo de arquivo
     */
    async createUpdate(occurrenceId, input, file, actor) {
        const occurrence = await this._find(occurrenceId);
        assertOccurrenceOpen(occurrence);
        const actionDate = pastDateTime(input.action_date, 'action_date', this.now());
        const description = optionalText(input.description);
        if (!description && !file) {
            throw new AppError('Informe a descrição ou anexe um arquivo.', 400, { code: OcppErrorCode.UpdateEmpty });
        }

        const stored = file ? await this.attachments.save(file, actor.id, ['pdf', 'image']) : null;
        const id = await this.occurrences.insertUpdate({
            occurrence_id_fk: occurrence.id,
            action_date: actionDate,
            description,
            file_id_fk: stored?.fileId ?? null,
        }, actor.id);
        return this.occurrences.findUpdate(occurrence.id, id);
    }

    /**
     * Corrige `action_date` e `description`. `file` substitui o anexo;
     * `remove_file = 1` tira o anexo. O arquivo antigo fica em `_files` (pode
     * estar em uso por outro registro — o `FileService` deduplica por hash).
     */
    async updateUpdate(occurrenceId, updateId, input, file, actor) {
        const occurrence = await this._find(occurrenceId);
        assertOccurrenceOpen(occurrence);
        const current = await this._findUpdate(occurrence.id, updateId);
        assertUpdateEditable(current, this.now());

        const changes = {};
        if (input.action_date !== undefined) changes.action_date = pastDateTime(input.action_date, 'action_date', this.now());
        if (input.description !== undefined) changes.description = optionalText(input.description);
        const removeFile = toFlag(input.remove_file) === 1 && !file;

        const nextDescription = 'description' in changes ? changes.description : current.description;
        const nextHasFile = file ? true : removeFile ? false : Boolean(current.file_id_fk);
        if (!nextDescription && !nextHasFile) {
            throw new AppError('A atualização precisa manter a descrição ou um anexo.', 400, { code: OcppErrorCode.UpdateEmpty });
        }

        if (file) changes.file_id_fk = (await this.attachments.save(file, actor.id, ['pdf', 'image'])).fileId;
        else if (removeFile) changes.file_id_fk = null;

        if (Object.keys(changes).length) await this.occurrences.updateUpdate(current.id, changes, actor.id);
        return this.occurrences.findUpdate(occurrence.id, current.id);
    }

    /** Anexo da atualização — só se a atualização for da ocorrência da URL. */
    async updateFile(occurrenceId, updateId) {
        const update = await this._findUpdate(Number(occurrenceId), updateId);
        if (!update.file_id_fk) {
            throw new AppError('Esta atualização não tem anexo.', 404, { code: OcppErrorCode.FileNotFound });
        }
        return this.attachments.resolve(update.file_id_fk);
    }

    // ─── Apoio ───────────────────────────────────────────────────────────────

    /** Para o B.O.: a ocorrência existe? @returns {Promise<object>} */
    async assertExists(id) {
        return this._find(id);
    }

    /** @private */
    async _find(id) {
        const occurrence = await this.occurrences.findById(Number(id));
        if (!occurrence) {
            throw new AppError('Ocorrência não encontrada.', 404, { code: OcppErrorCode.OccurrenceNotFound });
        }
        return occurrence;
    }

    /** @private */
    async _findUpdate(occurrenceId, updateId) {
        const update = await this.occurrences.findUpdate(Number(occurrenceId), Number(updateId));
        if (!update) {
            throw new AppError('Atualização não encontrada nesta ocorrência.', 404, { code: OcppErrorCode.UpdateNotFound });
        }
        return update;
    }
}

function withBranchName(occurrence, names) {
    return { ...occurrence, branch_name: names.get(occurrence.branch_code) ?? null };
}

module.exports = { OcppOccurrenceUseCases };
