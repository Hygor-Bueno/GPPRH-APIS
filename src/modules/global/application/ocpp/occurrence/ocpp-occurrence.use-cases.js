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
const { OcppErrorCode, UPDATE_MEDIA_KINDS } = require('../../../domain/ocpp/ocpp.enums');
const {
    pastDateTime, toDbDateTime, protheusCode, optionalText, toFlag, statusFilter, pagination,
    assertOccurrenceOpen, assertUpdateEditable, planStatusChange, planCriminalProceedingsChange, parseIdList, planMediaChange, parseUpdateType,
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
            status: statusFilter(query.status),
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
     * Em andamento (0), finalizada (1) ou pendente (2). Reabrir exige `reason`;
     * pendente exige `reason` = o que está pendente (fica em `pending_reason`);
     * de pendente só se sai para em andamento ("resolver pendência").
     * Mesma situação = nada muda (pendente com outro texto atualiza o texto).
     * @throws {AppError} 400 `OCPP_REOPEN_REASON_REQUIRED` | `OCPP_PENDING_REASON_REQUIRED`;
     *         409 `OCPP_OCCURRENCE_CLOSED` | `OCPP_OCCURRENCE_PENDING`
     */
    async setStatus(id, { status, reason }, actor) {
        const current = await this._find(id);
        const plan = planStatusChange(current, status, reason);
        if (plan) {
            await this.occurrences.changeStatus({
                id: current.id,
                from: current.status,
                to: plan.status,
                pendingReason: plan.pending_reason,
                description: plan.description,
                actionDate: toDbDateTime(this.now()),
            }, actor.id);
        }
        return this.get(current.id);
    }

    /** Marca (1) ou desmarca (0) que a ocorrência gerou processo. Só com a ocorrência em andamento. */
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
     * Lança uma linha no histórico — `update_type` 0 = atualização, 1 = ação
     * (obrigatório) — com até `MAX_UPDATE_MEDIA` mídias (PDF, imagem ou MP4).
     * Precisa de descrição ou ao menos uma mídia. Tudo que pode recusar —
     * inclusive o tipo de CADA arquivo — é conferido antes de gravar o primeiro.
     * @param {object[]} files - `req.files` do multer.
     * @throws {AppError} 409 ocorrência finalizada · 400 vazia / data no futuro / tipo / acima do limite
     */
    async createUpdate(occurrenceId, input, files, actor) {
        const occurrence = await this._find(occurrenceId);
        assertOccurrenceOpen(occurrence);
        const updateType = parseUpdateType(input.update_type, true);
        const actionDate = pastDateTime(input.action_date, 'action_date', this.now());
        const description = optionalText(input.description);
        const incoming = files ?? [];
        if (!description && incoming.length === 0) {
            throw new AppError('Informe a descrição ou anexe um arquivo.', 400, { code: OcppErrorCode.UpdateEmpty });
        }
        planMediaChange([], [], incoming.length);

        const fileIds = await this._saveMedia(incoming, actor);
        const id = await this.occurrences.insertUpdate({ occurrence_id_fk: occurrence.id, update_type: updateType, action_date: actionDate, description }, fileIds, actor.id);
        return this.occurrences.findUpdate(occurrence.id, id);
    }

    /**
     * Corrige `update_type`, `action_date` e `description`, acrescenta mídias (`files`) e tira
     * as de `remove_media_ids`. Tirar apaga só o vínculo: o arquivo fica em
     * `_files` (pode estar em uso por outro registro — o `FileService` deduplica).
     */
    async updateUpdate(occurrenceId, updateId, input, files, actor) {
        const occurrence = await this._find(occurrenceId);
        assertOccurrenceOpen(occurrence);
        const current = await this._findUpdate(occurrence.id, updateId);
        assertUpdateEditable(current, this.now());

        const changes = {};
        const updateType = parseUpdateType(input.update_type, false);
        if (updateType !== undefined) changes.update_type = updateType;
        if (input.action_date !== undefined) changes.action_date = pastDateTime(input.action_date, 'action_date', this.now());
        if (input.description !== undefined) changes.description = optionalText(input.description);
        const incoming = files ?? [];
        const removeMediaIds = parseIdList(input.remove_media_ids);
        const mediaAfter = planMediaChange(current.media, removeMediaIds, incoming.length);

        const nextDescription = 'description' in changes ? changes.description : current.description;
        if (!nextDescription && mediaAfter === 0) {
            throw new AppError('A atualização precisa manter a descrição ou um anexo.', 400, { code: OcppErrorCode.UpdateEmpty });
        }

        const addFileIds = await this._saveMedia(incoming, actor);
        await this.occurrences.updateUpdate(current.id, changes, { addFileIds, removeMediaIds }, actor.id);
        return this.occurrences.findUpdate(occurrence.id, current.id);
    }

    /** Arquivo de uma mídia — só se a mídia for da ação e a ação, da ocorrência da URL. */
    async updateMediaFile(occurrenceId, updateId, mediaId) {
        const update = await this._findUpdate(Number(occurrenceId), updateId);
        const media = await this.occurrences.findMedia(update.id, Number(mediaId));
        if (!media) {
            throw new AppError('Mídia não encontrada nesta atualização.', 404, { code: OcppErrorCode.UpdateMediaNotFound });
        }
        return this.attachments.resolve(media.file_id_fk);
    }

    /** @private Confere o tipo de todos e só então grava, na ordem recebida. */
    async _saveMedia(files, actor) {
        for (const file of files) await this.attachments.check(file, UPDATE_MEDIA_KINDS);
        const ids = [];
        for (const file of files) ids.push((await this.attachments.save(file, actor.id, UPDATE_MEDIA_KINDS)).fileId);
        return ids;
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
