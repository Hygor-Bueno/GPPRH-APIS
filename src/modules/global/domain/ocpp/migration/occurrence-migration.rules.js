/**
 * @fileoverview Regras puras da migração TEMPORÁRIA das planilhas de
 * ocorrências para o OCPP — sem I/O, testáveis sem banco.
 *
 * Tudo da migração mora em pastas `migration`/`ocpp-migration` para sair de
 * uma vez quando ela terminar (roteiro em `docs/ocpp-migracao-ocorrencias.md`).
 *
 * Planilha: cabeçalho `Data | Loja | Natureza | Título | Descrição | Ações`,
 * achado pelo NOME (sem acento/caixa), não pela posição. As antigas variam:
 * "Caso" no lugar de "Título", sem coluna de natureza — ver `HEADER_FIELDS`
 * e `resolveRow` (natureza por palavra-chave, título pela natureza).
 *
 * @module modules/global/domain/ocpp/migration/occurrence-migration.rules
 */

const { normalize } = require('./text.rules');
const { sheetPeriod, dateInPeriod } = require('./sheet-period.rules');
const { matchKeywords, natureText } = require('./keyword-match.rules');

const MigrationStatus = Object.freeze({
    Pending: 'pending',       // importada, aguardando validação
    Validated: 'validated',   // tudo resolvido, pronta para migrar
    Review: 'review',         // falta algo (issue_code) — mapear, corrigir ou ignorar
    Processing: 'processing', // migrando agora
    Migrated: 'migrated',     // ocorrência criada (occurrence_id_fk)
    Error: 'error',           // falha ao gravar — "Reprocessar" devolve para pending
    Ignored: 'ignored',       // retirada manualmente
});

const MigrationIssue = Object.freeze({
    DateInvalid: 'DATE_INVALID',
    TitleInvalid: 'TITLE_INVALID',
    BranchUnmapped: 'BRANCH_UNMAPPED',
    BranchAmbiguous: 'BRANCH_AMBIGUOUS',
    NatureUnmapped: 'NATURE_UNMAPPED',
    NatureAmbiguous: 'NATURE_AMBIGUOUS',
    NatureMissing: 'NATURE_MISSING',
    DuplicateSuspect: 'DUPLICATE_SUSPECT',
    MigrationFailed: 'MIGRATION_FAILED',
});

const MapKind = Object.freeze({ Branch: 'branch', Nature: 'nature' });

/** Sem mínimo: título curto ('285', 'Furto') é válido — só não pode ficar vazio nem passar de 250. */
const TITLE_MAX = 250;

/** Nome da coluna (normalizado) → campo bruto. Vários nomes por campo: as planilhas antigas variam. */
const HEADER_FIELDS = Object.freeze({
    'data': 'raw_date', 'data da ocorrencia': 'raw_date', 'data do fato': 'raw_date', 'dia': 'raw_date',
    'loja': 'raw_store', 'filial': 'raw_store', 'unidade': 'raw_store',
    'natureza': 'raw_nature', 'natureza da ocorrencia': 'raw_nature', 'tipo': 'raw_nature', 'tipo de ocorrencia': 'raw_nature', 'categoria': 'raw_nature',
    'titulo': 'raw_title', 'caso': 'raw_title', 'assunto': 'raw_title', 'ocorrencia': 'raw_title',
    'descricao': 'raw_description', 'descricao do caso': 'raw_description', 'detalhes': 'raw_description', 'relato': 'raw_description', 'historico': 'raw_description',
    'acoes': 'raw_actions', 'acao': 'raw_actions', 'acoes tomadas': 'raw_actions', 'providencias': 'raw_actions', 'providencias tomadas': 'raw_actions',
});

/** Sem estas a aba não é de ocorrências. Natureza é opcional (sai por palavra-chave). */
const REQUIRED_FIELDS = ['raw_date', 'raw_store', 'raw_title'];

/**
 * Mapa coluna → campo a partir da linha de cabeçalho. Coluna desconhecida é
 * ignorada; havendo dois nomes do mesmo campo, vale o mais à esquerda. Faltar
 * Data, Loja ou Título ("Caso") invalida a aba.
 * @param {Array<*>} cells - valores da linha (índice 0 = coluna A)
 * @returns {{ columns: Record<string, number>, missing: string[] }}
 */
function mapHeader(cells) {
    const columns = {};
    cells.forEach((cell, index) => {
        const field = HEADER_FIELDS[normalize(cell)];
        if (field && columns[field] === undefined) columns[field] = index;
    });
    const missing = REQUIRED_FIELDS.filter((f) => columns[f] === undefined);
    return { columns, missing };
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * Data da planilha → `AAAA-MM-DD`. Aceita `Date` (célula de data do Excel,
 * lida em UTC), número serial do Excel, `DD/MM/AAAA`, `DD/MM/AA` e `AAAA-MM-DD`.
 * @returns {?string} `null` se não der para ler.
 */
function parseSheetDate(value) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    }
    if (typeof value === 'number' && value > 20000 && value < 80000) {
        return parseSheetDate(new Date(Math.round((value - 25569) * 86400000)));
    }
    const text = String(value ?? '').trim();
    let m = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
    if (m) {
        const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        return validDate(year, Number(m[2]), Number(m[1]));
    }
    m = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? validDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

function validDate(year, month, day) {
    const d = new Date(Date.UTC(year, month - 1, day));
    const ok = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
    return ok ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/**
 * Nome da loja como chave: tira "peg pese", "loja", "filial", número de loja
 * na frente e o endereço depois de traço (com espaço), vírgula ou parêntese.
 * "Peg Pese Interlagos - Av. Interlagos, 123" → "interlagos".
 */
function storeKey(value) {
    // Corta ANTES de normalizar: o endereço vem depois de traço COM espaço;
    // "Santo-André" (sem espaço) é nome e não pode virar só "santo".
    const head = String(value ?? '').replace(/[\u2010-\u2015\u2212]/g, '-').split(/\s+-\s+|,|\(/)[0];
    return normalize(head)
        .replace(/\b(peg\s*pese|pegpese|supermercados?|loja|filial|unidade)\b/g, ' ')
        .replace(/^\s*(n[ºo°.]?\s*)?\d+\s*/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Filial pela chave da loja: igual à chave do nome da filial ou contida nela
 * como palavras inteiras. Só resolve se for exatamente uma.
 * @param {string} key - `storeKey` da planilha
 * @param {Array<{code: string, description: string}>} branches
 * @returns {{ code?: string, issue?: string }}
 */
function matchBranch(key, branches) {
    if (!key) return { issue: MigrationIssue.BranchUnmapped };
    const exact = branches.filter((b) => storeKey(b.description) === key);
    if (exact.length === 1) return { code: exact[0].code };
    const word = new RegExp(`(^|\\s)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`);
    const partial = exact.length ? exact : branches.filter((b) => word.test(storeKey(b.description)));
    if (partial.length === 1) return { code: partial[0].code };
    if (!partial.length) return { issue: MigrationIssue.BranchUnmapped };
    // Várias filiais com o nome: viram sugestão na validação.
    return { issue: MigrationIssue.BranchAmbiguous, candidates: [...new Set(partial.map((b) => String(b.code)))] };
}

/** Natureza pelo título normalizado (as planilhas recentes usam o nome certo). */
function matchNature(key, natures) {
    const found = natures.filter((n) => normalize(n.title) === key);
    return found.length === 1 ? { id: found[0].id } : { issue: MigrationIssue.NatureUnmapped };
}

/** Chave de duplicidade: mesma data + loja + título. */
function duplicateKey(date, branchCode, title) {
    return `${date}|${branchCode}|${normalize(title)}`;
}

/**
 * Data da linha com o ANO acertado pelo período do cabeçalho (nome da aba,
 * depois do arquivo) — ver `sheet-period.rules`.
 */
function rowDate(row) {
    return dateInPeriod(parseSheetDate(row.raw_date), sheetPeriod(row.file_name, row.sheet_name));
}

/**
 * Resolve uma linha. A equivalência manual (`maps`) e a correção da linha
 * (`override_*`) vencem a busca automática. Título vazio é completado com o
 * nome da natureza resolvida (a descrição segue inteira na ocorrência).
 * @param {object} row - linha da tabela intermediária
 * @param {{ branches: Array, natures: Array, keywords?: Array<{keyword: string, natureId: number}>,
 *           maps: {branch: Map, nature: Map}, now: Date }} ctx
 * @returns {{ resolved: {occurred_at: ?string, branch_code: ?string, nature_id_fk: ?number, title: string}, issues: string[] }}
 */
function resolveRow(row, ctx) {
    const issues = [];
    const date = rowDate(row);
    if (!date || date > localToday(ctx.now)) issues.push(MigrationIssue.DateInvalid);

    const branch = resolveBranch(row, ctx);
    if (branch.issue) issues.push(branch.issue);
    const nature = resolveNature(row, ctx);
    if (nature.issue) issues.push(nature.issue);

    const title = String(row.raw_title ?? '').trim() || natureTitle(nature.id, ctx);
    if (!title || title.length > TITLE_MAX) issues.push(MigrationIssue.TitleInvalid);

    return {
        resolved: {
            occurred_at: date, branch_code: branch.code ?? null, nature_id_fk: nature.id ?? null, title,
            branch_candidates: branch.candidates?.length ? branch.candidates.join(',').slice(0, 255) : null,
            nature_candidates: nature.candidates?.length ? nature.candidates.join(',').slice(0, 100) : null,
        },
        issues,
    };
}

function resolveBranch(row, ctx) {
    if (row.override_branch_code) return { code: row.override_branch_code };
    const key = storeKey(row.raw_store);
    const mapped = ctx.maps.branch.get(key);
    return mapped ? { code: mapped } : matchBranch(key, ctx.branches);
}

/**
 * Natureza: correção da linha → equivalência do texto → título igual →
 * palavras-chave de natureza (as mesmas dos B.O.s). Com a coluna preenchida,
 * as palavras-chave olham a natureza e depois o título; sem natureza na
 * planilha, o título e depois a descrição. Vale o primeiro texto que resolve.
 */
function resolveNature(row, ctx) {
    if (row.override_nature_id) return { id: Number(row.override_nature_id) };
    const key = normalize(row.raw_nature);
    const mapped = key && ctx.maps.nature.get(key);
    if (mapped) return { id: Number(mapped) };
    const exact = key ? matchNature(key, ctx.natures) : {};
    if (exact.id) return exact;
    const texts = key ? [row.raw_nature, row.raw_title] : [row.raw_title, row.raw_description];
    const hit = natureByKeywords(texts, ctx.keywords ?? []);
    if (hit.id) return hit;
    if (hit.ambiguous) return { issue: MigrationIssue.NatureAmbiguous, candidates: hit.candidates };
    return { issue: key ? MigrationIssue.NatureUnmapped : MigrationIssue.NatureMissing };
}

function natureByKeywords(texts, keywords) {
    const rules = keywords.map((k) => ({ keyword: k.keyword, target: k.natureId }));
    const candidates = new Set();
    for (const text of texts) {
        if (!String(text ?? '').trim()) continue;
        const hit = matchKeywords(natureText(text), rules);
        if (hit?.target) return { id: Number(hit.target) };
        (hit?.candidates ?? []).forEach((c) => candidates.add(Number(c)));
    }
    return { ambiguous: candidates.size > 0, candidates: [...candidates].sort((a, b) => a - b) };
}

function natureTitle(id, ctx) {
    return id ? String(ctx.natures.find((n) => Number(n.id) === Number(id))?.title ?? '').trim() : '';
}

function localToday(now) {
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Chave de equivalência de uma linha para o tipo pedido. */
function mapKeyOf(kind, raw) {
    return kind === MapKind.Branch ? storeKey(raw) : normalize(raw);
}

/** Texto do registro de origem gravado no histórico da ocorrência migrada. */
function originNote(row) {
    return `Migrado da planilha "${row.file_name}", aba "${row.sheet_name}", linha ${row.row_no}.`;
}

module.exports = {
    resolveNature,
    MigrationStatus,
    MigrationIssue,
    MapKind,
    TITLE_MAX,
    normalize,
    mapHeader,
    parseSheetDate,
    rowDate,
    storeKey,
    matchBranch,
    matchNature,
    duplicateKey,
    resolveRow,
    mapKeyOf,
    originNote,
};
