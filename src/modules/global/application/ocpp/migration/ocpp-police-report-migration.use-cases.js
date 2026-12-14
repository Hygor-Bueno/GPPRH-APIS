/**
 * @fileoverview Casos de uso da migração TEMPORÁRIA dos B.O.s do legado
 * (`GIPP.gbo`) para o OCPP. Acesso: só `SYSTEM_OWNER`.
 *
 * Fluxo: carregar do legado → enviar PDFs (código no nome do arquivo) →
 * validar (número, data, loja pela vítima e depois pelo local — CNPJ, nome ou
 * palavra-chave de loja —, natureza por texto/palavra-chave,
 * representante por CPF/nome) → revisar (equivalências, palavras-chave,
 * correção da linha, representante pelo `Employees`) → migrar em lotes.
 *
 * Decisões: sem representante, sem loja ou sem PDF a linha fica em revisão —
 * nada migra incompleto. O B.O. migrado é avulso (sem ocorrência).
 *
 * @module modules/global/application/ocpp/migration/ocpp-police-report-migration.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { pagination } = require('../../../domain/ocpp/ocpp.rules');
const { MigrationStatus, normalize } = require('../../../domain/ocpp/migration/occurrence-migration.rules');
const R = require('../../../domain/ocpp/migration/police-report-migration.rules');

const MAP_KINDS = ['victim', 'nature', 'nature_keyword', 'victim_keyword'];
const KEYWORD_KINDS = ['nature_keyword', 'victim_keyword'];
const DEFAULT_BATCH = 5;
const MAX_BATCH = 100;
const NAME_SEARCH_LIMIT = 10;

const cleanIds = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []);
const employeeKey = (e) => `${e.branch_code}|${e.registration}`;

class OcppPoliceReportMigrationUseCases {
    /**
     * @param {{ migrations, natures, lookup, employees, attachments, now?: () => Date }} deps
     *   `lookup`: OcppLookupUseCases (filiais com CNPJ, colaborador por filial+matrícula, busca por nome);
     *   `employees.findByCpfs(cpfs)` → `Map<cpf, {branch_code, registration, name}>`.
     */
    constructor({ migrations, natures, lookup, employees, attachments, now = () => new Date() }) {
        Object.assign(this, { migrations, natures, lookup, employees, attachments, now });
        this.nameCache = new Map();
    }

    /** Copia `GIPP.gbo` (só códigos novos) e valida. */
    async loadLegacy(actor) {
        const loaded = await this.migrations.loadLegacy(actor.id);
        return { loaded, ...(await this.validate({})) };
    }

    async summary() {
        return this.migrations.summary();
    }

    async list(filters = {}) {
        const page = pagination(filters);
        const { rows, total } = await this.migrations.list(filters, page);
        return { items: rows, total, page: page.page, limit: page.limit };
    }

    async get(id) {
        const row = await this.migrations.findById(Number(id));
        if (!row) throw new AppError('Linha de migração não encontrada.', 404, { code: 'OCPP_MIGRATION_ROW_NOT_FOUND' });
        return row;
    }

    /**
     * PDFs pelo nome: dígitos antes do primeiro hífen = `codigo` do legado.
     * Cada arquivo é conferido (só PDF) e gravado pelo armazenamento do OCPP.
     * @returns {Promise<{ files: Array<{name, code, result: 'ok'|'NO_CODE'|'NOT_FOUND'|'ALREADY_MIGRATED'|'REJECTED', message?}> }>}
     */
    async uploadFiles(files, actor) {
        if (!files?.length) throw new AppError('Envie ao menos um PDF.', 400, { code: 'OCPP_MIGRATION_NO_FILE' });
        const report = [];
        const touched = [];
        for (const file of files) {
            const entry = await this._attach(file, actor);
            report.push(entry);
            if (entry.id) touched.push(entry.id);
        }
        if (touched.length) await this.validate({ ids: touched });
        return { files: report.map(({ id, ...rest }) => rest) };
    }

    async _attach(file, actor) {
        const name = file.originalname;
        const code = R.codeFromFileName(name);
        if (!code) return { name, code: null, result: 'NO_CODE' };
        const row = await this.migrations.findByCode(code);
        if (!row) return { name, code, result: 'NOT_FOUND' };
        if (['migrated', 'processing'].includes(row.status)) return { name, code, result: 'ALREADY_MIGRATED' };
        try {
            const saved = await this.attachments.save(file, actor.id, ['pdf']);
            await this.migrations.setFile(row.id, saved.fileId, saved.fileName ?? name);
            return { id: row.id, name, code, result: 'ok' };
        } catch (error) {
            return { name, code, result: 'REJECTED', message: error.message };
        }
    }

    /**
     * (Re)valida o que não migrou nem foi ignorado — ou só `ids`. Antes, tenta
     * achar o representante (CPF, depois nome) de quem ainda não tem.
     */
    async validate({ ids } = {}) {
        let rows = await this.migrations.rowsToValidate(cleanIds(ids));
        if (rows.length === 0) return { validated: 0, review: 0 };
        await this._findRepresentatives(rows.filter((r) => !r.representative_mat));
        rows = await this.migrations.rowsToValidate(rows.map((r) => r.id));
        const ctx = await this._context();
        let validated = 0;
        for (const row of rows) {
            const { resolved, issues } = R.resolveReport(row, ctx);
            const status = issues.length ? MigrationStatus.Review : MigrationStatus.Validated;
            await this.migrations.saveResolution(row.id, resolved, status, issues);
            if (!issues.length) validated++;
        }
        return { validated, review: rows.length - validated };
    }

    async _context() {
        const branches = await this.lookup.directory.listBranches().catch(() => []);
        if (branches.length === 0) {
            throw new AppError('Filiais do Protheus indisponíveis agora. Tente validar de novo em instantes.', 503, { code: 'OCPP_PROTHEUS_UNAVAILABLE' });
        }
        const [natures, maps] = await Promise.all([this.natures.list({}), this.migrations.listMaps()]);
        const byKind = (kind) => new Map(maps.filter((m) => m.kind === kind).map((m) => [m.source_key, m.target]));
        return {
            branches,
            natures: natures.items ?? natures,
            keywords: maps.filter((m) => m.kind === 'nature_keyword').map((m) => ({ keyword: m.source_key, natureId: Number(m.target) })),
            branchKeywords: maps.filter((m) => m.kind === 'victim_keyword').map((m) => ({ keyword: m.source_key, code: m.target })),
            maps: { victim: byKind('victim'), nature: byKind('nature') },
            now: this.now(),
        };
    }

    /** CPF válido no texto → Protheus (um só); senão nome completo igual a UM colaborador. */
    async _findRepresentatives(rows) {
        if (rows.length === 0) return;
        const cpfsByRow = new Map(rows.map((r) => [r.id, R.extractCpfs(r.raw_representative)]));
        const byCpf = await this.employees.findByCpfs([...new Set([...cpfsByRow.values()].flat())]).catch(() => new Map());
        for (const row of rows) {
            const viaCpf = [...new Map(cpfsByRow.get(row.id).map((c) => byCpf.get(c)).filter(Boolean).map((e) => [employeeKey(e), e])).values()];
            if (viaCpf.length === 1) { await this.migrations.setRepresentative(row.id, viaCpf[0], 'cpf'); continue; }
            const viaName = await this._byName(R.nameFromText(row.raw_representative));
            if (viaName) await this.migrations.setRepresentative(row.id, viaName, 'name');
        }
    }

    /** Cache por processo: o mesmo nome não vai ao Protheus de novo a cada validação. */
    async _byName(name) {
        if (!name) return null;
        if (!this.nameCache.has(name)) {
            const found = await this.lookup.directory.searchEmployees({ search: name, limit: NAME_SEARCH_LIMIT }).catch(() => []);
            const same = found.filter((e) => [e.full_name, e.name].some((n) => normalize(n) === name));
            const unique = [...new Map(same.map((e) => [employeeKey(e), e])).values()];
            this.nameCache.set(name, unique.length === 1 ? unique[0] : null);
        }
        return this.nameCache.get(name);
    }

    /** Representante escolhido na tela (componente `Employees`). */
    async setRepresentative(id, { branch_code, registration }) {
        await this.get(id);
        const employee = await this.lookup.assertEmployee(String(branch_code), String(registration));
        if (!(await this.migrations.setRepresentative(Number(id), employee, 'manual'))) {
            throw new AppError('Linha migrada ou em migração não pode ser alterada.', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }

    /** Migra validadas por código do legado (padrão 5, teto 100); uma transação por linha. */
    async migrate({ ids, limit } = {}, actor) {
        const size = Math.min(MAX_BATCH, Math.max(1, Number(limit) || DEFAULT_BATCH));
        const result = { migrated: [], failed: [] };
        for (const id of await this.migrations.validatedIds(cleanIds(ids), size)) {
            if (!(await this.migrations.claim(id))) continue;
            const row = await this.migrations.findById(id);
            try {
                result.migrated.push({ id, police_report_id: await this.migrations.migrate(row, actor.id) });
            } catch (error) {
                await this.migrations.markError(id, error.message);
                result.failed.push({ id, message: error.message });
            }
        }
        return result;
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

    /** Correção só desta linha: número, data, loja, natureza. */
    async patch(id, input) {
        await this.get(id);
        const changes = {};
        if (input.number !== undefined) changes.override_number = String(input.number ?? '').trim().slice(0, 50) || null;
        if (input.date !== undefined) changes.override_date = input.date || null;
        if (input.branch_code !== undefined) changes.override_branch_code = input.branch_code || null;
        if (input.nature_id !== undefined) changes.override_nature_id = input.nature_id ? Number(input.nature_id) : null;
        if (!(await this.migrations.patch(Number(id), changes))) {
            throw new AppError('Esta linha não pode ser corrigida (migrada, em migração ou ignorada).', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }

    /** Vítimas (`victim`) ou naturezas (`nature`) que travam linhas, agrupadas pelo texto normalizado. */
    async unmapped(kind) {
        if (!['victim', 'nature'].includes(kind)) throw this._kindError();
        const groups = new Map();
        for (const { raw, total } of await this.migrations.unmapped(kind)) {
            const key = kind === 'victim' ? R.victimKey(raw) : normalize(raw);
            const group = groups.get(key) ?? { source_key: key, samples: [], total: 0 };
            group.total += total;
            if (raw && group.samples.length < 5) group.samples.push(raw);
            groups.set(key, group);
        }
        return [...groups.values()].sort((a, b) => b.total - a.total);
    }

    /**
     * Prévia de uma palavra-chave antes de salvar: quantas linhas (fora as
     * migradas/ignoradas) a contêm, quantas delas ainda estão sem destino e
     * alguns exemplos. Natureza olha a natureza; loja, a vítima e o local.
     */
    async previewKeyword({ kind, keyword }) {
        if (!KEYWORD_KINDS.includes(kind)) throw this._kindError();
        const rows = await this.migrations.rowsToValidate([]);
        const texts = (r) => (kind === 'nature_keyword' ? [r.raw_nature] : [r.raw_victim, r.raw_location]);
        const hits = rows.filter((r) => texts(r).some((t) => R.matchKeywords(t, [{ keyword, target: 1 }])));
        const open = hits.filter((r) => (kind === 'nature_keyword' ? !r.nature_id_fk : !r.branch_code));
        return {
            matches: hits.length,
            unresolved: open.length,
            samples: [...new Set(open.concat(hits))].slice(0, 5).map((r) => ({ legacy_code: r.legacy_code, text: texts(r).filter(Boolean).join(' · ') })),
        };
    }

    async listMaps() {
        return (await this.migrations.listMaps()).filter((m) => MAP_KINDS.includes(m.kind));
    }

    /** Equivalência (`victim`/`nature`) ou palavra-chave (`nature_keyword`/`victim_keyword`); revalida tudo. */
    async setMap({ kind, source_key, target }, actor) {
        if (!MAP_KINDS.includes(kind)) throw this._kindError();
        const key = kind === 'victim' ? R.victimKey(source_key) : normalize(source_key);
        if (!target || (KEYWORD_KINDS.includes(kind) && key.length < 3)) {
            throw new AppError('Informe o texto (palavra-chave com 3 letras ou mais) e o destino.', 400, { code: 'OCPP_MIGRATION_MAP_TARGET' });
        }
        await this.migrations.upsertMap(kind, key, String(target), actor.id);
        return this.validate({});
    }

    async deleteMap({ kind, source_key }) {
        if (!MAP_KINDS.includes(kind)) throw this._kindError();
        await this.migrations.deleteMap(kind, kind === 'victim' ? R.victimKey(source_key) : normalize(source_key));
        return this.validate({});
    }

    _kindError() {
        return new AppError('Tipo de equivalência inválido.', 400, { code: 'OCPP_MIGRATION_MAP_KIND' });
    }
}

module.exports = { OcppPoliceReportMigrationUseCases };
