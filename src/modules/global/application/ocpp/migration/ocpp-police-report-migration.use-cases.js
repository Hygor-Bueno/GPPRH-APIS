/**
 * @fileoverview Casos de uso da migração TEMPORÁRIA dos B.O.s do legado
 * (`GIPP.gbo`) para o OCPP. Acesso: só `SYSTEM_OWNER`.
 *
 * Fluxo: carregar do legado → enviar PDFs (código no nome do arquivo) →
 * validar (número, data, loja pela vítima e depois pelo local — CNPJ, nome ou
 * palavra-chave de loja —, natureza por texto/palavra-chave,
 * representante por CPF, lista de gestores ou nome no Protheus, depois CPF ou
 * nome no cadastro do GIPP antigo) → revisar (equivalências, palavras-chave,
 * correção da linha, representante do Protheus ou do GIPP antigo, ou "não
 * encontrado") → migrar em lotes.
 *
 * Decisões: sem representante, sem loja ou sem PDF a linha fica em revisão —
 * nada migra incompleto. "Sem PDF" (`without_file`) é decisão da revisão:
 * o registro não tem o B.O. em arquivo e migra sem ele. "Não encontrado" é uma decisão da revisão: migra sem
 * representante, que se informa depois na edição do B.O. Achado só no GIPP
 * antigo, migra com o nome e o código do cadastro antigo. O lançamento normal
 * de B.O. não muda (representante do Protheus, obrigatório). O B.O. migrado é
 * avulso (sem ocorrência).
 *
 * @module modules/global/application/ocpp/migration/ocpp-police-report-migration.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { pagination } = require('../../../domain/ocpp/ocpp.rules');
const { MigrationStatus, normalize } = require('../../../domain/ocpp/migration/occurrence-migration.rules');
const R = require('../../../domain/ocpp/migration/police-report-migration.rules');
const { legacyIndex, findLegacy, digitsOnly } = require('../../../domain/ocpp/migration/legacy-employee.rules');

const MAP_KINDS = ['victim', 'nature', 'nature_keyword', 'victim_keyword'];
const KEYWORD_KINDS = ['nature_keyword', 'victim_keyword'];
const LOCKED_FOR_FILE = ['migrated', 'processing', 'ignored'];
/** Lista de gestores: `source_key` = nome (chave), `target` = `filial|matrícula`. */
const MANAGER_KIND = 'manager';
const MAX_MANAGERS = 500;
const EMPLOYEE_SITUATIONS = ['all', 'active', 'dismissed'];
const EMPLOYEE_PAGE_MAX = 50;

/** Chave gravada: equivalência = texto inteiro (com hash se for longo); palavra-chave = normalizada. */
const keyOf = (kind, text) => {
    if (kind === 'victim') return R.victimKey(text);
    return kind === 'nature' ? R.natureKey(text) : normalize(text);
};
const DEFAULT_BATCH = 5;
const MAX_BATCH = 100;
const NAME_SEARCH_LIMIT = 10;

const cleanIds = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []);
const employeeKey = (e) => `${e.branch_code}|${e.registration}`;
const fromEmployeeKey = (key) => {
    const [branch_code, registration] = String(key).split('|');
    return { branch_code, registration };
};

/** Colaborador do GIPP antigo para a tela — sem CPF. */
const toLegacyItem = (person, protheus) => ({
    code: person.code,
    registration: person.registration,
    name: person.name,
    admitted: person.admitted,
    type: person.type,
    has_cpf: Boolean(digitsOnly(person.cpf)),
    protheus: protheus ? { branch_code: protheus.branch_code, registration: protheus.registration, name: protheus.name } : null,
});

class OcppPoliceReportMigrationUseCases {
    /**
     * @param {{ migrations, natures, lookup, employees, legacy, attachments, now?: () => Date }} deps
     *   `lookup`: OcppLookupUseCases (filiais com CNPJ, colaborador por filial+matrícula, busca por nome);
     *   `employees.findByCpfs(cpfs)` → `Map<cpf, {branch_code, registration, name}>`;
     *   `employees.search(filters)` → ativos e demitidos, paginado (escolha do representante);
     *   `legacy`: cadastro do GIPP antigo — `all()`, `findByCode(code)`, `search(filters)`.
     */
    constructor({ migrations, natures, lookup, employees, legacy, attachments, now = () => new Date() }) {
        Object.assign(this, { migrations, natures, lookup, employees, legacy, attachments, now });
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

    /**
     * PDF de UMA linha, escolhido na própria linha (o nome do arquivo não
     * importa). Troca o que houver e revalida a linha.
     */
    async attachFile(id, file, actor) {
        const row = await this.get(id);
        if (!file) throw new AppError('Envie o PDF do B.O.', 400, { code: 'OCPP_MIGRATION_NO_FILE' });
        if (LOCKED_FOR_FILE.includes(row.status)) {
            throw new AppError('Linha migrada, em migração ou ignorada não recebe PDF.', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        const saved = await this.attachments.save(file, actor.id, ['pdf']);
        await this.migrations.setFile(row.id, saved.fileId, saved.fileName ?? file.originalname);
        await this.validate({ ids: [row.id] });
        return this.get(id);
    }

    /** PDF já anexado à linha, para conferir antes de migrar. */
    async file(id) {
        const row = await this.get(id);
        if (!row.file_id_fk) throw new AppError('Esta linha ainda não tem PDF.', 404, { code: 'OCPP_MIGRATION_NO_FILE' });
        return this.attachments.resolve(row.file_id_fk);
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
        await this._findRepresentatives(rows.filter((r) => !r.representative_mat && !r.representative_source));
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

    /**
     * Na ordem, o primeiro que der UM colaborador: CPF válido no texto →
     * lista de gestores (nome no texto do representante, depois da vítima) →
     * nome completo igual a UM colaborador do Protheus → o mesmo (CPF, nome)
     * no cadastro do GIPP antigo.
     */
    async _findRepresentatives(rows) {
        if (rows.length === 0) return;
        const cpfsByRow = new Map(rows.map((r) => [r.id, R.extractCpfs(r.raw_representative)]));
        const byCpf = await this.employees.findByCpfs([...new Set([...cpfsByRow.values()].flat())]).catch(() => new Map());
        const managers = await this._managers();
        const legacy = this._lazyLegacyIndex();
        for (const row of rows) {
            const viaCpf = [...new Map(cpfsByRow.get(row.id).map((c) => byCpf.get(c)).filter(Boolean).map((e) => [employeeKey(e), e])).values()];
            if (viaCpf.length === 1) { await this.migrations.setRepresentative(row.id, viaCpf[0], 'cpf'); continue; }
            const viaList = managers.employees.get(R.matchManager([row.raw_representative, row.raw_victim], managers.list));
            if (viaList) { await this.migrations.setRepresentative(row.id, viaList, 'list'); continue; }
            const viaName = await this._byName(R.nameFromText(row.raw_representative));
            if (viaName) { await this.migrations.setRepresentative(row.id, viaName, 'name'); continue; }
            const person = findLegacy({ cpfs: cpfsByRow.get(row.id), name: R.nameFromText(row.raw_representative) }, await legacy());
            if (person) await this._setLegacy(row.id, person);
        }
    }

    /** Índice do GIPP antigo, lido uma vez por validação e só se alguma linha chegar lá. Fora do ar = vazio. */
    _lazyLegacyIndex() {
        let index = null;
        return async () => {
            index ??= legacyIndex(await this.legacy.all().catch(() => []));
            return index;
        };
    }

    /**
     * Representante achado/escolhido no GIPP antigo. Se a mesma pessoa está no
     * Protheus (CPF do cadastro antigo, depois nome completo), fica o do
     * Protheus; senão, só o nome e o código do antigo. Origem: `legacy`.
     */
    async _setLegacy(id, person) {
        const protheus = await this._protheusOf(person);
        const employee = protheus ?? { branch_code: null, registration: null, name: person.name };
        return this.migrations.setRepresentative(id, employee, 'legacy', person.code);
    }

    async _protheusOf(person) {
        const cpf = digitsOnly(person.cpf);
        if (R.isValidCpf(cpf)) {
            const found = (await this.employees.findByCpfs([cpf]).catch(() => new Map())).get(cpf);
            if (found) return found;
        }
        return this._byName(R.nameFromText(person.name));
    }

    /** Lista de gestores com o colaborador de cada um (quem saiu do Protheus fica de fora). */
    async _managers() {
        const list = (await this.migrations.listMaps()).filter((m) => m.kind === MANAGER_KIND).map((m) => ({ name: m.source_key, target: m.target }));
        if (list.length === 0) return { list, employees: new Map() };
        const found = await this.lookup.directory.findEmployees(list.map((m) => fromEmployeeKey(m.target))).catch(() => new Map());
        return { list, employees: new Map([...found.values()].map((e) => [employeeKey(e), e])) };
    }

    /** Uma só pessoa com o nome (ou o nome do meio de fora) — `null` se nenhuma ou homônimos. */
    async _byName(name) {
        const same = await this._sameName(name);
        return same.length === 1 ? same[0] : null;
    }

    /** Colaboradores de nome completo igual. Cache por processo: o mesmo nome não vai ao Protheus a cada validação. */
    async _sameName(name) {
        if (!name) return [];
        if (!this.nameCache.has(name)) {
            const found = await this.lookup.directory.searchEmployees({ search: name, limit: NAME_SEARCH_LIMIT }).catch(() => []);
            const same = found.filter((e) => [e.full_name, e.name].some((n) => R.managerKey(n) === name || normalize(n) === name));
            this.nameCache.set(name, [...new Map(same.map((e) => [employeeKey(e), e])).values()]);
        }
        return this.nameCache.get(name);
    }

    // ─── Colaboradores (escolha do representante) ────────────────────────────

    /**
     * Colaboradores ativos E demitidos — B.O. antigo tem representante que já
     * saiu, e o `Employees` padrão só lista ativos.
     * @param {{ search?: string, branch_code?: string, situation?: string, page?: number, limit?: number }} query
     * @returns {Promise<{ items: object[], total: number, page: number, limit: number }>}
     */
    async searchEmployees({ search, branch_code, situation, page, limit } = {}) {
        const filters = {
            search: String(search ?? '').trim().slice(0, 100) || null,
            branch_code: String(branch_code ?? '').trim() || null,
            situation: EMPLOYEE_SITUATIONS.includes(situation) ? situation : 'all',
            page: Math.max(1, Number(page) || 1),
            limit: Math.min(EMPLOYEE_PAGE_MAX, Math.max(1, Number(limit) || EMPLOYEE_PAGE_MAX)),
        };
        const { items, total } = await this.employees.search(filters);
        return { items, total, page: filters.page, limit: filters.limit };
    }

    /**
     * Cadastro do GIPP antigo (quem não está no Protheus). Sem CPF na resposta;
     * `protheus` = a mesma pessoa achada no Protheus pelo CPF (escolher ela
     * grava o colaborador do Protheus).
     * @param {{ search?: string, page?: number, limit?: number }} query
     */
    async searchLegacyEmployees({ search, page, limit } = {}) {
        const filters = {
            search: String(search ?? '').trim().slice(0, 100) || null,
            page: Math.max(1, Number(page) || 1),
            limit: Math.min(EMPLOYEE_PAGE_MAX, Math.max(1, Number(limit) || EMPLOYEE_PAGE_MAX)),
        };
        const { items, total } = await this.legacy.search(filters);
        const cpfs = [...new Set(items.map((p) => digitsOnly(p.cpf)).filter(R.isValidCpf))];
        const inProtheus = cpfs.length ? await this.employees.findByCpfs(cpfs).catch(() => new Map()) : new Map();
        return { items: items.map((p) => toLegacyItem(p, inProtheus.get(digitsOnly(p.cpf)))), total, page: filters.page, limit: filters.limit };
    }

    // ─── Lista de gestores ───────────────────────────────────────────────────

    /** Nomes da lista, com o colaborador ligado a cada um. */
    async listManagers() {
        const { list, employees } = await this._managers();
        return list.map((m) => ({ name: m.name, ...fromEmployeeKey(m.target), employee_name: employees.get(m.target)?.name ?? null }));
    }

    /**
     * Inclui nomes na lista. Cada nome vai para UM colaborador: com filial +
     * matrícula, conferido no Protheus; só com o nome, o colaborador de nome
     * completo igual (homônimo → `AMBIGUOUS`, com os candidatos). Linhas sem
     * representante são revalidadas no fim.
     * @param {Array<{name: string, branch_code?: string, registration?: string}>} entries
     */
    async addManagers(entries, actor) {
        if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_MANAGERS) {
            throw new AppError(`Envie de 1 a ${MAX_MANAGERS} nomes em "entries".`, 400, { code: 'OCPP_MIGRATION_MANAGERS' });
        }
        const results = [];
        for (const entry of entries) results.push(await this._addManager(entry ?? {}, actor));
        const validation = results.some((r) => r.result === 'ok') ? await this.validate({}) : null;
        return { results, validation };
    }

    async _addManager({ name, branch_code, registration }, actor) {
        const key = R.managerKey(name);
        if (!key) return { name, result: 'INVALID', message: 'Informe nome e sobrenome.' };
        const found = await this._managerEmployee(key, branch_code, registration);
        if (found.result !== 'ok') return { name, ...found };
        const { employee } = found;
        await this.migrations.upsertMap(MANAGER_KIND, key, employeeKey(employee), actor.id);
        return { name, result: 'ok', branch_code: employee.branch_code, registration: employee.registration, employee_name: employee.name };
    }

    async _managerEmployee(key, branch, registration) {
        if (branch && registration) {
            const employee = await this.lookup.assertEmployee(String(branch), String(registration)).catch(() => null);
            return employee ? { result: 'ok', employee } : { result: 'NOT_FOUND', message: 'Matrícula não encontrada nessa filial do Protheus.' };
        }
        const same = await this._sameName(key);
        if (same.length === 1) return { result: 'ok', employee: same[0] };
        if (same.length === 0) return { result: 'NOT_FOUND', message: 'Nenhum colaborador com esse nome completo. Informe filial e matrícula.' };
        const candidates = same.slice(0, 5).map((e) => ({ branch_code: e.branch_code, registration: e.registration, name: e.full_name ?? e.name }));
        return { result: 'AMBIGUOUS', message: 'Mais de um colaborador com esse nome. Informe filial e matrícula.', candidates };
    }

    /**
     * Tira um nome da lista e desfaz o representante que ELE achou (só onde
     * não migrou), revalidando essas linhas — outro nome da lista ainda pode achar.
     */
    async deleteManager({ name }) {
        const key = R.managerKey(name);
        const entry = (await this.migrations.listMaps()).find((m) => m.kind === MANAGER_KIND && m.source_key === key);
        if (!entry) throw new AppError('Nome não está na lista de gestores.', 404, { code: 'OCPP_MIGRATION_MANAGER_NOT_FOUND' });
        await this.migrations.deleteMap(MANAGER_KIND, key);
        const { branch_code, registration } = fromEmployeeKey(entry.target);
        const ids = await this.migrations.clearListRepresentative(branch_code, registration);
        return ids.length ? this.validate({ ids }) : { validated: 0, review: 0 };
    }

    /**
     * Representante escolhido na revisão: colaborador do Protheus
     * (`branch_code` + `registration`), do GIPP antigo (`legacy_code`) ou
     * `not_found: true` — migra sem representante, informado depois no B.O.
     */
    async setRepresentative(id, { branch_code, registration, legacy_code, not_found } = {}) {
        await this.get(id);
        if (!(await this._saveChoice(Number(id), { branch_code, registration, legacy_code, not_found }))) {
            throw new AppError('Linha migrada ou em migração não pode ser alterada.', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }

    async _saveChoice(id, { branch_code, registration, legacy_code, not_found }) {
        if (not_found === true) return this.migrations.setRepresentative(id, { name: null }, 'not_found');
        if (legacy_code) {
            const person = await this.legacy.findByCode(Number(legacy_code));
            if (!person) throw new AppError('Colaborador não encontrado no GIPP antigo.', 404, { code: 'OCPP_MIGRATION_LEGACY_EMPLOYEE' });
            return this._setLegacy(id, person);
        }
        if (!branch_code || !registration) {
            throw new AppError('Informe filial e matrícula, o colaborador do GIPP antigo ou "não encontrado".', 400, { code: 'OCPP_MIGRATION_REPRESENTATIVE' });
        }
        const employee = await this.lookup.assertEmployee(String(branch_code), String(registration));
        return this.migrations.setRepresentative(id, employee, 'manual');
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
        // Registro sem B.O. em arquivo: migra sem PDF (anexa-se depois na edição do B.O.).
        if (input.without_file !== undefined) changes.without_file = input.without_file === true ? 1 : 0;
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
            const key = keyOf(kind, raw);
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
    /**
     * "Testar" de uma palavra-chave, sem salvar: quantas linhas ela acha,
     * quantas ainda sem destino e exemplos. Natureza com `target`: também
     * quantas ficariam com mais de uma natureza junto das palavras-chave já
     * cadastradas (`conflicts`) e com quais naturezas.
     */
    async previewKeyword({ kind, keyword, target }) {
        if (!KEYWORD_KINDS.includes(kind)) throw this._kindError();
        const nature = kind === 'nature_keyword';
        const rows = await this.migrations.rowsToValidate([]);
        const texts = (r) => (nature ? [R.natureText(r.raw_nature)] : [r.raw_victim, r.raw_location]);
        const hits = rows.filter((r) => texts(r).some((t) => R.matchKeywords(t, [{ keyword, target: 1 }])));
        const open = hits.filter((r) => (nature ? !r.nature_id_fk : !r.branch_code));
        const conflicts = nature && target ? await this._natureConflicts(hits, keyword, target) : [];
        return {
            matches: hits.length,
            unresolved: open.length,
            conflicts: conflicts.length,
            conflict_natures: [...new Set(conflicts.flatMap((c) => c.candidates))].filter((id) => id !== Number(target)),
            samples: [...new Set(conflicts.map((c) => c.row).concat(open, hits))].slice(0, 5)
                .map((r) => ({ legacy_code: r.legacy_code, text: nature ? r.raw_nature ?? '' : [r.raw_victim, r.raw_location].filter(Boolean).join(' · ') })),
        };
    }

    /** Linhas que, com a palavra-chave nova, ficariam com mais de uma natureza (sem correção manual). */
    async _natureConflicts(rows, keyword, target) {
        const key = normalize(keyword);
        const keywords = (await this.migrations.listMaps())
            .filter((m) => m.kind === 'nature_keyword' && m.source_key !== key)
            .map((m) => ({ keyword: m.source_key, natureId: Number(m.target) }))
            .concat({ keyword: key, natureId: Number(target) });
        return rows
            .filter((r) => !r.override_nature_id)
            .map((row) => ({ row, ...R.matchNatureInText(row.raw_nature, [], keywords) }))
            .filter((r) => r.issue === R.ReportIssue.NatureAmbiguous);
    }

    async listMaps() {
        return (await this.migrations.listMaps()).filter((m) => MAP_KINDS.includes(m.kind));
    }

    /** Equivalência (`victim`/`nature`) ou palavra-chave (`nature_keyword`/`victim_keyword`); revalida tudo. */
    async setMap({ kind, source_key, target }, actor) {
        if (!MAP_KINDS.includes(kind)) throw this._kindError();
        const key = keyOf(kind, source_key);
        if (!target || !key || (KEYWORD_KINDS.includes(kind) && !R.isValidKeyword(key))) {
            throw new AppError('Informe o texto (cada termo da palavra-chave com 3 letras ou mais) e o destino.', 400, { code: 'OCPP_MIGRATION_MAP_TARGET' });
        }
        await this.migrations.upsertMap(kind, key, String(target), actor.id);
        return this.validate({});
    }

    async deleteMap({ kind, source_key }) {
        if (!MAP_KINDS.includes(kind)) throw this._kindError();
        await this.migrations.deleteMap(kind, keyOf(kind, source_key));
        return this.validate({});
    }

    _kindError() {
        return new AppError('Tipo de equivalência inválido.', 400, { code: 'OCPP_MIGRATION_MAP_KIND' });
    }
}

module.exports = { OcppPoliceReportMigrationUseCases };
