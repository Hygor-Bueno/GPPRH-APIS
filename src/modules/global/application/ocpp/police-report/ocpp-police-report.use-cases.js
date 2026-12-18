/**
 * @fileoverview Casos de uso dos boletins de ocorrência (`ocpp_police_reports`).
 *
 * Regras (docs: "OCPP — Rotas do backend"):
 * - B.O. tem permissões próprias (`OCPP_BO_*`) e pode ser lançado sem
 *   ocorrência (avulso). Vincular a uma ocorrência — no lançamento ou depois —
 *   exige também `OCPP_CREATE_OCCURRENCE`.
 * - O PDF é obrigatório e só PDF é aceito. Trocar o PDF não apaga o anterior
 *   de `_files` (o `FileService` deduplica por hash: o mesmo registro pode
 *   estar em uso em outro lugar).
 * - Natureza (mesma lista das ocorrências) é obrigatória no lançamento e
 *   precisa estar ativa; na edição só se confere se mudou.
 * - Filial e representante (filial + matrícula) precisam existir no Protheus.
 * - Número repetido avisa (`warnings: ['REPORT_NUMBER_EXISTS']`), não bloqueia.
 * - O PDF sai para quem tem alguma `OCPP_BO_*`, ou para quem vê
 *   ocorrências, desde que o B.O. esteja vinculado a uma.
 * - Tudo que pode recusar é validado ANTES de gravar o arquivo.
 *
 * @module modules/global/application/ocpp/police-report/ocpp-police-report.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { OcppErrorCode, OcppWarning } = require('../../../domain/ocpp/ocpp.enums');
const { assertOccurrenceOpen, pastDateTime, protheusCode, optionalText, toFlag, pagination } = require('../../../domain/ocpp/ocpp.rules');
const {
    hasAny, CAN_CHOOSE_OCCURRENCE, CAN_VIEW_OCCURRENCES, CAN_VIEW_POLICE_REPORTS,
} = require('../../../domain/ocpp/ocpp-access.rules');
const { employeeKey } = require('../ports/ocpp-external.ports');

/** Teto de colaboradores que a busca por nome traz do Protheus para filtrar. */
const NAME_SEARCH_LIMIT = 200;

class OcppPoliceReportUseCases {
    /**
     * @param {{
     *   reports: import('../ports/ocpp-police-report-repository.port').OcppPoliceReportRepositoryPort,
     *   occurrences: import('../occurrence/ocpp-occurrence.use-cases').OcppOccurrenceUseCases,
     *   natures: import('../nature/ocpp-nature.use-cases').OcppNatureUseCases,
     *   lookup: import('../lookup/ocpp-lookup.use-cases').OcppLookupUseCases,
     *   attachments: import('../ports/ocpp-external.ports').OcppAttachmentStoragePort,
     *   now?: () => Date,
     * }} deps
     */
    constructor({ reports, occurrences, natures, lookup, attachments, now = () => new Date() }) {
        this.reports = reports;
        this.occurrences = occurrences;
        this.natures = natures;
        this.lookup = lookup;
        this.attachments = attachments;
        this.now = now;
    }

    async list(query = {}) {
        const page = pagination(query);
        const filters = {
            report_number: optionalText(query.report_number),
            branch_code: protheusCode(query.branch_code),
            representative_branch_code: protheusCode(query.representative_branch_code),
            representative_mat: protheusCode(query.representative_mat),
            date_start: optionalText(query.date_start),
            date_end: optionalText(query.date_end),
            occurrence_id: query.occurrence_id ? Number(query.occurrence_id) : null,
            nature_id: query.nature_id ? Number(query.nature_id) : null,
            linked: query.linked === undefined || query.linked === '' ? null : toFlag(query.linked),
            representative_keys: null,
        };

        // O nome mora no Protheus (pares filial+matrícula) — ou no próprio B.O.,
        // quando o representante veio do GIPP antigo na migração.
        const name = optionalText(query.representative_name);
        if (name) {
            filters.representative_keys = await this.lookup.employeeKeysByName(name, NAME_SEARCH_LIMIT);
            filters.representative_name = name;
        }

        const { rows, total } = await this.reports.list(filters, page);
        return { items: await this._withNames(rows), total, page: page.page, limit: page.limit };
    }

    async get(id) {
        const [report] = await this._withNames([await this._find(id)]);
        return report;
    }

    /** Para o detalhe da ocorrência. */
    async listByOccurrence(occurrenceId) {
        return this._withNames(await this.reports.listByOccurrence(Number(occurrenceId)));
    }

    /**
     * Lança o B.O. (multipart). `occurrence_id` opcional; com ele, exige `OCPP_CREATE_OCCURRENCE`.
     * @returns {Promise<object>} o B.O. + `warnings`.
     * @throws {AppError} 400 dados/arquivo · 403 vínculo sem permissão · 404 ocorrência
     */
    async create(input, file, actor) {
        if (!file) throw new AppError('O PDF do B.O. é obrigatório.', 400, { code: OcppErrorCode.FileRequired });

        const fields = await this._validateFields(input, { required: true });
        const occurrenceId = await this._resolveOccurrence(input.occurrence_id, actor);

        const stored = await this.attachments.save(file, actor.id, ['pdf']);
        const id = await this.reports.insert({ ...fields, occurrence_id_fk: occurrenceId, file_id_fk: stored.fileId }, actor.id);
        return this._withWarnings(await this.get(id));
    }

    /** Edição parcial dos dados; `file` substitui (ou, em B.O. migrado sem documento, anexa) o PDF. Vínculo é pelo `setOccurrence`. */
    async update(id, input, file, actor) {
        const current = await this._find(id);
        const changes = await this._validateFields(input, { required: false, current });
        if (file) changes.file_id_fk = (await this.attachments.save(file, actor.id, ['pdf'])).fileId;

        if (Object.keys(changes).length) await this.reports.update(current.id, changes, actor.id);
        return this._withWarnings(await this.get(current.id));
    }

    /** Vincula (`occurrenceId`) ou desvincula (`null`). A rota exige BO_UPDATE + CREATE_OCCURRENCE. */
    async setOccurrence(id, occurrenceId, actor) {
        const current = await this._find(id);
        const next = await this._resolveOccurrence(occurrenceId, actor);
        if (next !== current.occurrence_id_fk) await this.reports.update(current.id, { occurrence_id_fk: next }, actor.id);
        return this.get(current.id);
    }

    /**
     * PDF do B.O. Quem não tem permissão de B.O. só abre se o B.O. estiver
     * vinculado a uma ocorrência (é o PDF que aparece no detalhe dela).
     */
    async file(id, actor) {
        const report = await this._find(id);
        const viaPoliceReports = hasAny(actor, CAN_VIEW_POLICE_REPORTS);
        const viaOccurrence = report.occurrence_id_fk !== null && hasAny(actor, CAN_VIEW_OCCURRENCES);
        if (!viaPoliceReports && !viaOccurrence) {
            throw new AppError('Você não tem permissão para acessar este recurso.', 403);
        }
        // B.O. migrado de registro sem documento: anexa-se depois na edição.
        if (!report.file_id_fk) throw new AppError('Este B.O. não tem PDF anexado.', 404, { code: OcppErrorCode.FileRequired });
        return this.attachments.resolve(report.file_id_fk);
    }

    // ─── Privados ────────────────────────────────────────────────────────────

    /** @private */
    async _find(id) {
        const report = await this.reports.findById(Number(id));
        if (!report) {
            throw new AppError('Boletim de ocorrência não encontrado.', 404, { code: OcppErrorCode.PoliceReportNotFound });
        }
        return report;
    }

    /**
     * Valida e normaliza os dados do B.O. Na edição só olha o que veio, e só
     * consulta o Protheus se filial/representante mudaram.
     * @private
     */
    async _validateFields(input, { required, current = null }) {
        const out = {};
        const has = (key) => input[key] !== undefined;

        if (required || (has('nature_id') && Number(input.nature_id) !== current?.nature_id_fk)) {
            out.nature_id_fk = (await this.natures.assertUsable(input.nature_id)).id;
        }

        if (required || has('report_number')) out.report_number = String(input.report_number).trim();
        if (required || has('report_date')) out.report_date = pastDateTime(input.report_date, 'report_date', this.now());

        if (required || has('branch_code')) {
            const branch = protheusCode(input.branch_code);
            if (!current || branch !== current.branch_code) {
                await this.lookup.assertBranch(branch);
                out.branch_code = branch;
            }
        }

        if (required || has('representative_branch_code') || has('representative_mat')) {
            const repBranch = has('representative_branch_code')
                ? protheusCode(input.representative_branch_code) : current?.representative_branch_code;
            const repMat = has('representative_mat') ? protheusCode(input.representative_mat) : current?.representative_mat;
            const changed = !current || repBranch !== current.representative_branch_code || repMat !== current.representative_mat;
            if (changed) {
                await this.lookup.assertEmployee(repBranch, repMat);
                out.representative_branch_code = repBranch;
                out.representative_mat = repMat;
                // Do GIPP antigo (só B.O. migrado): passa a ser o do Protheus.
                out.representative_legacy_code = null;
                out.representative_legacy_name = null;
            }
        }
        return out;
    }

    /**
     * `null`/vazio = sem vínculo. Com id: precisa de `OCPP_CREATE_OCCURRENCE` e a
     * ocorrência precisa existir e estar em andamento (finalizada só reabre).
     * @private
     */
    async _resolveOccurrence(value, actor) {
        if (value === undefined || value === null || value === '') return null;
        if (!hasAny(actor, CAN_CHOOSE_OCCURRENCE)) {
            throw new AppError('Vincular B.O. a uma ocorrência exige a permissão de registrar ocorrências.', 403, {
                code: OcppErrorCode.LinkForbidden,
            });
        }
        const occurrence = await this.occurrences.assertExists(value);
        assertOccurrenceOpen(occurrence);
        return occurrence.id;
    }

    /** @private */
    async _withWarnings(report) {
        const repeated = await this.reports.countSameNumber(report.report_number, report.id);
        return { ...report, warnings: repeated > 0 ? [OcppWarning.ReportNumberExists] : [] };
    }

    /**
     * Nome da filial e do representante, lidos do Protheus. B.O. migrado pode
     * ter o representante só no GIPP antigo (`representative_legacy_name`) ou
     * nenhum (não encontrado na migração) — informa-se depois na edição.
     * @private
     */
    async _withNames(reports) {
        if (!reports.length) return [];
        const [branches, employees] = await Promise.all([
            this.lookup.branchNames(),
            this.lookup.employeeNames(reports.map(r => ({
                branch_code: r.representative_branch_code,
                registration: r.representative_mat,
            }))),
        ]);
        return reports.map(r => ({
            ...r,
            branch_name: branches.get(r.branch_code) ?? null,
            representative_name: employees.get(employeeKey(r.representative_branch_code, r.representative_mat))?.name
                ?? r.representative_legacy_name ?? null,
        }));
    }
}

module.exports = { OcppPoliceReportUseCases };
