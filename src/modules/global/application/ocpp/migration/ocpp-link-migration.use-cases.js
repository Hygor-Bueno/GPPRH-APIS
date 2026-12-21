/**
 * @fileoverview Casos de uso da migração TEMPORÁRIA dos vínculos ocorrência ×
 * B.O. (planilha). Acesso: só `SYSTEM_OWNER`.
 *
 * Fluxo: importar (.xlsx em memória → linhas) → validar (acha a ocorrência
 * pela loja + data + título e o B.O. pelo número, entre os que já estão no
 * OCPP) → revisar (sugestões, correção da linha, ignorar) → migrar em lotes
 * (= vincular o B.O. à ocorrência). Nada é criado — fora a atualização da
 * ocorrência quando o "Nº do B.O." é um comentário (marcado na revisão).
 *
 * @module modules/global/application/ocpp/migration/ocpp-link-migration.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { pagination, toDbDateTime } = require('../../../domain/ocpp/ocpp.rules');
const { MigrationStatus, MapKind, rowDate } = require('../../../domain/ocpp/migration/occurrence-migration.rules');
const { LinkIssue, reportKey, resolveLink } = require('../../../domain/ocpp/migration/link-migration.rules');

const MAX_FILES = 20;
const SEARCH_LIMIT = 30;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_BATCH = 5;
const MAX_BATCH = 100;

const cleanIds = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []);
const idsOf = (csv) => String(csv ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);

function groupBy(list, keyOf) {
    const map = new Map();
    for (const item of list) {
        const key = keyOf(item);
        if (!key) continue;
        map.set(key, [...(map.get(key) ?? []), item]);
    }
    return map;
}

class OcppLinkMigrationUseCases {
    /** @param {{ migrations, reader, lookup }} deps - `reader` com o layout da planilha de vínculos. */
    constructor({ migrations, reader, lookup, now = () => new Date() }) {
        this.migrations = migrations;
        this.reader = reader;
        this.lookup = lookup;
        this.now = now;
    }

    /** Lê os .xlsx (por padrão só a primeira aba), grava as linhas e valida. */
    async import(files, actor, { allSheets = false } = {}) {
        if (!files?.length) throw new AppError('Envie ao menos uma planilha .xlsx.', 400, { code: 'OCPP_MIGRATION_NO_FILE' });
        if (files.length > MAX_FILES) throw new AppError(`Envie até ${MAX_FILES} planilhas por vez.`, 400, { code: 'OCPP_MIGRATION_TOO_MANY_FILES' });
        const report = [];
        for (const file of files) report.push(await this._importFile(file, actor, allSheets));
        await this.validate({});
        return { files: report };
    }

    async _importFile(file, actor, allSheets) {
        let book;
        try {
            book = await this.reader.read(file, { allSheets });
        } catch {
            return { name: file.originalname, sheets: [], skipped: [], error: 'Não é uma planilha .xlsx válida.' };
        }
        const sheets = [];
        for (const sheet of book.sheets) {
            const rows = sheet.rows.map((r) => ({ ...r, file_hash: book.hash, file_name: book.name, sheet_name: sheet.name }));
            sheets.push({ name: sheet.name, rows: rows.length, imported: await this.migrations.insertRows(rows, actor.id), error: sheet.error });
        }
        return { name: book.name, sheets, skipped: book.skipped ?? [] };
    }

    async summary() {
        return this.migrations.summary();
    }

    async list(filters = {}) {
        const page = pagination(filters);
        const { rows, total } = await this.migrations.list(filters, page);
        return { items: rows, total, page: page.page, limit: page.limit };
    }

    /**
     * A linha com o detalhe das sugestões: ocorrências (`occurrence_options`)
     * e B.O.s (`report_options`) — as possíveis e a escolhida.
     */
    async get(id) {
        const row = await this.migrations.findById(Number(id));
        if (!row) throw new AppError('Linha de migração não encontrada.', 404, { code: 'OCPP_MIGRATION_ROW_NOT_FOUND' });
        const occurrenceIds = [...new Set([...idsOf(row.occurrence_candidates), row.occurrence_id_fk].filter(Boolean))];
        const reportIds = [...new Set([...idsOf(row.police_report_candidates), row.police_report_id_fk].filter(Boolean))];
        const [occurrences, reports] = await Promise.all([this.migrations.occurrencesByIds(occurrenceIds), this.migrations.reportsByIds(reportIds)]);
        const names = await this.lookup.branchNames();
        const withBranch = (x) => ({ ...x, branch_name: names.get(String(x.branch_code)) ?? null });
        return { ...row, occurrence_options: occurrences.map(withBranch), report_options: reports.map(withBranch) };
    }

    /**
     * (Re)valida o que não migrou — ou só `ids`. Sem número de B.O. (e "BO"
     * vazio/não) a linha fica ignorada com `NO_REPORT`.
     */
    async validate({ ids } = {}) {
        const rows = await this.migrations.rowsToValidate(cleanIds(ids));
        if (rows.length === 0) return { validated: 0, review: 0, ignored: 0 };
        const ctx = await this._context();
        const counts = { validated: 0, review: 0, ignored: 0 };
        for (const row of rows) {
            const { resolved, issues, skip } = resolveLink(row, ctx);
            const status = skip ? MigrationStatus.Ignored : issues.length ? MigrationStatus.Review : MigrationStatus.Validated;
            await this.migrations.saveResolution(row.id, resolved, status, issues);
            counts[skip ? 'ignored' : issues.length ? 'review' : 'validated']++;
        }
        return counts;
    }

    /** Filiais, equivalências de loja (as mesmas das planilhas de ocorrências) e os índices do OCPP. */
    async _context() {
        const branchMap = await this.lookup.branchNames();
        if (branchMap.size === 0) {
            throw new AppError('Filiais do Protheus indisponíveis agora. Tente validar de novo em instantes.', 503, { code: 'OCPP_PROTHEUS_UNAVAILABLE' });
        }
        const [maps, { occurrences, reports }] = await Promise.all([this.migrations.listMaps(), this.migrations.indexes()]);
        const byDate = groupBy(occurrences, (o) => o.date);
        const byKey = groupBy(reports, (r) => reportKey(r.report_number));
        const occurrenceById = new Map(occurrences.map((o) => [o.id, o]));
        const reportById = new Map(reports.map((r) => [r.id, r]));
        return {
            branches: [...branchMap].map(([code, description]) => ({ code, description })),
            maps: { branch: new Map(maps.filter((m) => m.kind === MapKind.Branch).map((m) => [m.source_key, m.target])) },
            occurrencesOn: (date) => byDate.get(date) ?? [],
            occurrenceById: (id) => occurrenceById.get(id) ?? null,
            reportsByKey: byKey,
            reportById: (id) => reportById.get(id) ?? null,
        };
    }

    /** Vincula as validadas na ordem da planilha (padrão 5; teto 100). Cada linha é uma transação. */
    async migrate({ ids, limit } = {}, actor) {
        const size = Math.min(MAX_BATCH, Math.max(1, Number(limit) || DEFAULT_BATCH));
        const candidates = await this.migrations.validatedIds(cleanIds(ids), size);
        const result = { migrated: [], failed: [] };
        for (const id of candidates) {
            if (!(await this.migrations.claim(id))) continue;
            const row = await this.migrations.findById(id);
            try {
                await this.migrations.migrate(row, actor.id, { updateAt: this._updateAt(row) });
                result.migrated.push({
                    id, occurrence_id: row.occurrence_id_fk, police_report_id: row.police_report_id_fk,
                    pending: Boolean(row.pending_reason), update: Boolean(row.as_update),
                });
            } catch (error) {
                await this.migrations.markError(id, error.message);
                result.failed.push({ id, message: error.message });
            }
        }
        return result;
    }

    /** Data da atualização vinda de comentário: a da linha (ano pelo cabeçalho); sem ela, agora. */
    _updateAt(row) {
        const date = row.as_update ? rowDate(row) : null;
        return date ? `${date} 00:00:00` : toDbDateTime(this.now());
    }

    /**
     * Busca para a revisão: ocorrências (data e/ou número, título ou
     * descrição) ou B.O.s (data e/ou número). Escolher um grava a escolha só
     * desta linha (`patch`).
     * @param {'occurrences'|'reports'} kind
     * @param {{ date?: string, search?: string }} query
     */
    async search(kind, { date, search } = {}) {
        const filters = {
            date: ISO_DATE.test(String(date ?? '')) ? date : null,
            search: String(search ?? '').trim().slice(0, 100) || null,
        };
        if (!filters.date && !filters.search) return [];
        const found = kind === 'reports'
            ? await this.migrations.searchReports(filters, SEARCH_LIMIT)
            : await this.migrations.searchOccurrences(filters, SEARCH_LIMIT);
        const names = await this.lookup.branchNames();
        return found.map((x) => ({ ...x, branch_name: names.get(String(x.branch_code)) ?? null }));
    }

    async retry() {
        const reopened = await this.migrations.retry();
        return { reopened, ...(await this.validate({})) };
    }

    async ignore(id) {
        await this.get(id);
        if (!(await this.migrations.ignore(Number(id)))) {
            throw new AppError('Linha migrada ou em migração não pode ser ignorada.', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        return this.get(id);
    }

    async restore(id) {
        await this.get(id);
        await this.migrations.restore(Number(id));
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }

    /**
     * Correção só desta linha: a ocorrência e/ou o B.O. escolhidos (id; vazio
     * volta à busca automática), o número do B.O. ou a data. Revalida.
     */
    async patch(id, input) {
        await this.get(id);
        const changes = {};
        if (input.occurrence_id !== undefined) changes.override_occurrence_id = Number(input.occurrence_id) || null;
        if (input.police_report_id !== undefined) changes.override_police_report_id = Number(input.police_report_id) || null;
        if (input.report_number !== undefined) changes.raw_report_number = String(input.report_number ?? '').trim().slice(0, 100) || null;
        if (input.date !== undefined) changes.raw_date = String(input.date ?? '').slice(0, 50) || null;
        // O "Nº do B.O." é um comentário: vira atualização da ocorrência.
        if (input.as_update !== undefined) changes.as_update = input.as_update === true ? 1 : 0;
        // Pendência à mão: o motivo (vazio desmarca). Exclui o "É comentário".
        if (input.pending_reason !== undefined) {
            changes.manual_pending_reason = String(input.pending_reason ?? '').trim().slice(0, 500) || null;
            if (changes.manual_pending_reason) changes.as_update = 0;
        }
        if (changes.as_update === 1) changes.manual_pending_reason = null;
        if (!(await this.migrations.patch(Number(id), changes))) {
            throw new AppError('Esta linha não pode ser corrigida (migrada ou em migração).', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }
}

module.exports = { OcppLinkMigrationUseCases, LinkIssue };
