/**
 * @fileoverview Casos de uso da migração TEMPORÁRIA das planilhas de
 * ocorrências para o OCPP. Acesso: só `SYSTEM_OWNER`.
 *
 * Fluxo: importar (.xlsx em memória → linhas) → validar (resolve data, loja,
 * natureza, título; marca suspeita de duplicidade) → revisar (equivalências,
 * correção da linha, ignorar) → migrar em lotes.
 *
 * A ocorrência nasce EM ANDAMENTO, com a data da planilha, e o histórico
 * recebe a linha de origem (atualização) e o texto de "Ações" (ação), ambos
 * com a data da ocorrência. Autor: quem rodou a migração.
 *
 * @module modules/global/application/ocpp/migration/ocpp-occurrence-migration.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { pagination, toDbDateTime } = require('../../../domain/ocpp/ocpp.rules');
const {
    MigrationStatus, MigrationIssue, MapKind, normalize, resolveRow, duplicateKey, mapKeyOf, originNote, resolveNature, rowDate,
} = require('../../../domain/ocpp/migration/occurrence-migration.rules');
const { matchKeywords, natureText } = require('../../../domain/ocpp/migration/keyword-match.rules');

const MAX_FILES = 20;
const DEFAULT_BATCH = 5;
const MAX_BATCH = 100;

const cleanIds = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []);

const brDate = (iso) => iso.split('-').reverse().join('/');

/** Linha migrada → correção de data proposta (`from` = data da ocorrência hoje). */
function toDateFix(row) {
    const to = rowDate(row);
    const from = row.occurrence_date ?? row.occurred_at;
    const state = !row.occurrence_date ? 'missing' : row.occurrence_date !== row.occurred_at ? 'changed' : 'ok';
    return {
        id: row.id, file_name: row.file_name, sheet_name: row.sheet_name, row_no: row.row_no,
        title: row.occurrence_title ?? row.raw_title, occurrence_id_fk: row.occurrence_id_fk, migrated_by: row.migrated_by,
        from, to, state,
    };
}

class OcppOccurrenceMigrationUseCases {
    /**
     * @param {{ migrations, reader, natures, lookup, now?: () => Date }} deps
     *   `natures`: OcppNatureUseCases (lista); `lookup`: OcppLookupUseCases (filiais do Protheus).
     */
    constructor({ migrations, reader, natures, lookup, now = () => new Date() }) {
        this.migrations = migrations;
        this.reader = reader;
        this.natures = natures;
        this.lookup = lookup;
        this.now = now;
    }

    /**
     * Lê os .xlsx e grava as linhas (reimportar o mesmo arquivo não duplica)
     * e já valida o que entrou. Por padrão só a primeira aba de cada arquivo.
     * @param {{ allSheets?: boolean }} [options]
     * @returns {Promise<{ files: Array<{name, sheets: Array<{name, rows, imported, error}>, skipped: string[], error?}> }>}
     */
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
            const imported = await this.migrations.insertRows(rows, actor.id);
            sheets.push({ name: sheet.name, rows: rows.length, imported, error: sheet.error });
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

    async get(id) {
        const row = await this.migrations.findById(Number(id));
        if (!row) throw new AppError('Linha de migração não encontrada.', 404, { code: 'OCPP_MIGRATION_ROW_NOT_FOUND' });
        return row;
    }

    /**
     * (Re)valida o que não migrou nem foi ignorado — ou só `ids`. Recalcula do
     * zero a cada vez: uma equivalência nova vale para todas as linhas.
     * @returns {Promise<{ validated: number, review: number }>}
     */
    async validate({ ids } = {}) {
        const rows = await this.migrations.rowsToValidate(cleanIds(ids));
        if (rows.length === 0) return { validated: 0, review: 0 };
        const ctx = await this._context();
        const duplicates = await this._duplicateIndex();
        let validated = 0;
        for (const row of rows) {
            const { resolved, issues } = resolveRow(row, ctx);
            if (!issues.length && !row.allow_duplicate && duplicates.isDuplicate(row.id, resolved)) issues.push(MigrationIssue.DuplicateSuspect);
            duplicates.register(row.id, resolved);
            const status = issues.length ? MigrationStatus.Review : MigrationStatus.Validated;
            await this.migrations.saveResolution(row.id, resolved, status, issues);
            if (!issues.length) validated++;
        }
        return { validated, review: rows.length - validated };
    }

    /** Filiais (Protheus), naturezas e equivalências — carregados uma vez por validação. */
    async _context() {
        const branchMap = await this.lookup.branchNames();
        if (branchMap.size === 0) {
            throw new AppError('Filiais do Protheus indisponíveis agora. Tente validar de novo em instantes.', 503, { code: 'OCPP_PROTHEUS_UNAVAILABLE' });
        }
        const [natures, maps] = await Promise.all([this.natures.list({}), this.migrations.listMaps()]);
        const byKind = (kind) => new Map(maps.filter((m) => m.kind === kind).map((m) => [m.source_key, m.target]));
        return {
            branches: [...branchMap].map(([code, description]) => ({ code, description })),
            natures: natures.items ?? natures,
            // As mesmas palavras-chave de natureza dos B.O.s (cadastradas na tela da migração dos B.O.s).
            keywords: maps.filter((m) => m.kind === 'nature_keyword').map((m) => ({ keyword: m.source_key, natureId: Number(m.target) })),
            maps: { branch: byKind(MapKind.Branch), nature: byKind(MapKind.Nature) },
            now: this.now(),
        };
    }

    /** Duplicada = mesma data + loja + título numa linha ANTERIOR (menor id) ou numa ocorrência que não veio da migração. */
    async _duplicateIndex() {
        const { rows, existing } = await this.migrations.duplicateSources();
        const firstId = new Map();
        for (const r of rows) {
            const key = duplicateKey(r.occurred_at, r.branch_code, r.title);
            if (!firstId.has(key) || r.id < firstId.get(key)) firstId.set(key, r.id);
        }
        const existingKeys = new Set(existing.map((o) => duplicateKey(o.occurred_at, o.branch_code, o.title)));
        const keyOf = (resolved) => duplicateKey(resolved.occurred_at, resolved.branch_code, resolved.title);
        return {
            // Linhas validadas agora entram no índice: duas iguais na mesma importação também são pegas.
            register: (id, resolved) => {
                if (!resolved.occurred_at || !resolved.branch_code) return;
                const key = keyOf(resolved);
                if (!firstId.has(key) || id < firstId.get(key)) firstId.set(key, id);
            },
            isDuplicate: (id, resolved) => {
                const key = keyOf(resolved);
                return existingKeys.has(key) || (firstId.has(key) && firstId.get(key) < id);
            },
        };
    }

    /**
     * Migra as validadas na ordem da planilha (padrão 5 — o lote de teste;
     * teto 100). Cada linha é uma transação; falha numa não para o lote.
     * @returns {Promise<{ migrated: number[], failed: Array<{id, message}> }>}
     */
    async migrate({ ids, limit } = {}, actor) {
        const size = Math.min(MAX_BATCH, Math.max(1, Number(limit) || DEFAULT_BATCH));
        const candidates = await this.migrations.validatedIds(cleanIds(ids), size);
        const result = { migrated: [], failed: [] };
        for (const id of candidates) {
            if (!(await this.migrations.claim(id))) continue;
            await this._migrateOne(id, actor, result);
        }
        return result;
    }

    async _migrateOne(id, actor, result) {
        const row = await this.migrations.findById(id);
        try {
            const occurrenceId = await this.migrations.migrate(row, {
                description: row.raw_description?.trim() || null,
                actions: row.raw_actions?.trim() || null,
                originNote: originNote(row),
            }, actor.id);
            result.migrated.push({ id, occurrence_id: occurrenceId });
        } catch (error) {
            await this.migrations.markError(id, error.message);
            result.failed.push({ id, message: error.message });
        }
    }

    // ─── Ano das datas JÁ MIGRADAS (cabeçalho da planilha) ──────────────────

    /**
     * Revisão das ocorrências já migradas: a data que a linha teria hoje (ano
     * pelo nome da aba/arquivo) contra a que a ocorrência tem. Só lista as que
     * mudariam. `state`: `ok` (dá para acertar), `changed` (a data da
     * ocorrência foi editada depois — não mexe), `missing` (ocorrência apagada).
     */
    async dateFixes() {
        const rows = await this.migrations.migratedDates();
        return rows.map(toDateFix).filter((fix) => fix.to && fix.to !== fix.from);
    }

    /**
     * Acerta as datas listadas por `dateFixes` (todas as `ok`, ou só `ids`).
     * Cada uma numa transação, com linha no histórico da ocorrência.
     */
    async applyDateFixes({ ids } = {}, actor) {
        const wanted = cleanIds(ids);
        const fixes = (await this.dateFixes()).filter((f) => f.state === 'ok' && (!wanted.length || wanted.includes(f.id)));
        const result = { fixed: [], skipped: [] };
        for (const fix of fixes) {
            const note = `Data corrigida na migração (ano pelo cabeçalho da planilha): ${brDate(fix.from)} → ${brDate(fix.to)}.`;
            const done = await this.migrations.fixMigratedDate({ ...fix, note, noteAt: toDbDateTime(this.now()) }, actor.id);
            (done ? result.fixed : result.skipped).push({ id: fix.id, occurrence_id: fix.occurrence_id_fk });
        }
        return result;
    }

    /** Erros e "processando" abandonado voltam para validar. */
    async retry() {
        const reopened = await this.migrations.retry();
        const validation = await this.validate({});
        return { reopened, ...validation };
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
     * Correção só desta linha: data, título, loja, natureza ou "não é
     * duplicada". Revalida em seguida.
     */
    async patch(id, input) {
        await this.get(id);
        const changes = {};
        if (input.date !== undefined) changes.raw_date = String(input.date ?? '').slice(0, 50) || null;
        if (input.title !== undefined) changes.raw_title = String(input.title ?? '').trim().slice(0, 500) || null;
        if (input.branch_code !== undefined) changes.override_branch_code = input.branch_code || null;
        if (input.nature_id !== undefined) changes.override_nature_id = input.nature_id ? Number(input.nature_id) : null;
        if (input.allow_duplicate !== undefined) changes.allow_duplicate = input.allow_duplicate ? 1 : 0;
        if (!(await this.migrations.patch(Number(id), changes))) {
            throw new AppError('Esta linha não pode ser corrigida (migrada, em migração ou ignorada).', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }

    /** Textos de loja ou natureza que travam linhas, agrupados pela chave normalizada. */
    async unmapped(kind) {
        this._assertKind(kind);
        const groups = new Map();
        for (const { raw, total } of await this.migrations.unmapped(kind)) {
            const key = mapKeyOf(kind, raw);
            const group = groups.get(key) ?? { source_key: key, samples: [], total: 0 };
            group.total += total;
            if (raw && group.samples.length < 5) group.samples.push(raw);
            groups.set(key, group);
        }
        return [...groups.values()].sort((a, b) => b.total - a.total);
    }

    /**
     * "Testar" de uma palavra-chave de natureza nas ocorrências, sem salvar.
     * Mesmos textos da validação: com natureza na planilha, a natureza e o
     * título; sem natureza (planilha antiga), o título/caso e a descrição.
     * Com `target`, conta as linhas que ficariam com mais de uma natureza.
     */
    async previewKeyword({ keyword, target }) {
        const rows = await this.migrations.rowsToValidate([]);
        const textsOf = (r) => (normalize(r.raw_nature) ? [r.raw_nature, r.raw_title] : [r.raw_title, r.raw_description]);
        const hits = rows.filter((r) => textsOf(r).some((t) => matchKeywords(natureText(t), [{ keyword, target: 1 }])));
        const open = hits.filter((r) => !r.nature_id_fk);
        const conflicts = target ? await this._natureConflicts(hits, keyword, target) : [];
        return {
            matches: hits.length,
            unresolved: open.length,
            conflicts: conflicts.length,
            conflict_natures: [...new Set(conflicts.flatMap((c) => c.candidates ?? []))].filter((id) => id !== Number(target)),
            samples: [...new Set(conflicts.map((c) => c.row).concat(open, hits))].slice(0, 5)
                .map((r) => ({ legacy_code: r.id, text: [r.raw_title, r.raw_nature].filter(Boolean).join(' · ') })),
        };
    }

    /** Linhas que, com a palavra-chave nova, ficariam com mais de uma natureza (sem correção manual). */
    async _natureConflicts(rows, keyword, target) {
        const key = normalize(keyword);
        const maps = await this.migrations.listMaps();
        const keywords = maps.filter((m) => m.kind === 'nature_keyword' && m.source_key !== key)
            .map((m) => ({ keyword: m.source_key, natureId: Number(m.target) }))
            .concat({ keyword: key, natureId: Number(target) });
        const ctx = { natures: [], keywords, maps: { nature: new Map(maps.filter((m) => m.kind === MapKind.Nature).map((m) => [m.source_key, m.target])) } };
        return rows.map((row) => ({ row, ...resolveNature(row, ctx) })).filter((r) => r.issue === MigrationIssue.NatureAmbiguous);
    }

    async listMaps() {
        return this.migrations.listMaps();
    }

    /** Grava a equivalência e revalida tudo (vale para todas as planilhas). */
    async setMap({ kind, source_key, target }, actor) {
        this._assertKind(kind);
        const key = normalize(source_key);
        if (!target) throw new AppError('Escolha o destino da equivalência.', 400, { code: 'OCPP_MIGRATION_MAP_TARGET' });
        await this.migrations.upsertMap(kind, key, String(target), actor.id);
        return this.validate({});
    }

    async deleteMap({ kind, source_key }) {
        this._assertKind(kind);
        await this.migrations.deleteMap(kind, normalize(source_key));
        return this.validate({});
    }

    _assertKind(kind) {
        if (!Object.values(MapKind).includes(kind)) {
            throw new AppError('Tipo de equivalência inválido (branch ou nature).', 400, { code: 'OCPP_MIGRATION_MAP_KIND' });
        }
    }
}

module.exports = { OcppOccurrenceMigrationUseCases };
