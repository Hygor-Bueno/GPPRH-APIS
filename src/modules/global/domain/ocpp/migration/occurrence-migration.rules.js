/**
 * @fileoverview Regras puras da migração TEMPORÁRIA das planilhas de
 * ocorrências para o OCPP — sem I/O, testáveis sem banco.
 *
 * Tudo da migração mora em pastas `migration`/`ocpp-migration` para sair de
 * uma vez quando ela terminar (roteiro em `docs/ocpp-migracao-ocorrencias.md`).
 *
 * Planilha: cabeçalho `Data | Loja | Natureza | Título | Descrição | Ações`,
 * achado pelo NOME (sem acento/caixa), não pela posição.
 *
 * @module modules/global/domain/ocpp/migration/occurrence-migration.rules
 */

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
    DuplicateSuspect: 'DUPLICATE_SUSPECT',
    MigrationFailed: 'MIGRATION_FAILED',
});

const MapKind = Object.freeze({ Branch: 'branch', Nature: 'nature' });

const TITLE_MIN = 3;
const TITLE_MAX = 250;

/** Coluna da planilha → campo bruto da tabela intermediária. */
const HEADER_FIELDS = Object.freeze({
    data: 'raw_date',
    loja: 'raw_store',
    natureza: 'raw_nature',
    titulo: 'raw_title',
    descricao: 'raw_description',
    acoes: 'raw_actions',
});

/**
 * Sem acento, minúsculo, espaços simples, sem pontuação nas pontas. Traço
 * longo/meia-risca (– — −, que o Word e o Excel trocam sozinhos) vira hífen, e
 * hífen e barra ficam sempre com um espaço de cada lado: "Furto-Outros",
 * "Furto - Outros" e "Furto – Outros" dão a mesma chave.
 */
function normalize(value) {
    return String(value ?? '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/\s*([-/])\s*/g, ' $1 ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s\-.,;:]+|[\s\-.,;:]+$/g, '');
}

/**
 * Mapa coluna → campo a partir da linha de cabeçalho. Coluna desconhecida é
 * ignorada; faltar Data, Loja, Natureza ou Título invalida a aba.
 * @param {Array<*>} cells - valores da linha (índice 0 = coluna A)
 * @returns {{ columns: Record<string, number>, missing: string[] }}
 */
function mapHeader(cells) {
    const columns = {};
    cells.forEach((cell, index) => {
        const field = HEADER_FIELDS[normalize(cell)];
        if (field && columns[field] === undefined) columns[field] = index;
    });
    const missing = ['raw_date', 'raw_store', 'raw_nature', 'raw_title'].filter((f) => columns[f] === undefined);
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
    return { issue: partial.length ? MigrationIssue.BranchAmbiguous : MigrationIssue.BranchUnmapped };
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
 * Resolve uma linha. A equivalência manual (`maps`) e a correção da linha
 * (`override_*`) vencem a busca automática.
 * @param {object} row - linha da tabela intermediária
 * @param {{ branches: Array, natures: Array, maps: {branch: Map, nature: Map}, now: Date }} ctx
 * @returns {{ resolved: {occurred_at: ?string, branch_code: ?string, nature_id_fk: ?number, title: string}, issues: string[] }}
 */
function resolveRow(row, ctx) {
    const issues = [];
    const date = parseSheetDate(row.raw_date);
    if (!date || date > localToday(ctx.now)) issues.push(MigrationIssue.DateInvalid);

    const title = String(row.raw_title ?? '').trim();
    if (title.length < TITLE_MIN || title.length > TITLE_MAX) issues.push(MigrationIssue.TitleInvalid);

    const branch = resolveBranch(row, ctx);
    if (branch.issue) issues.push(branch.issue);
    const nature = resolveNature(row, ctx);
    if (nature.issue) issues.push(nature.issue);

    return {
        resolved: { occurred_at: date, branch_code: branch.code ?? null, nature_id_fk: nature.id ?? null, title },
        issues,
    };
}

function resolveBranch(row, ctx) {
    if (row.override_branch_code) return { code: row.override_branch_code };
    const key = storeKey(row.raw_store);
    const mapped = ctx.maps.branch.get(key);
    return mapped ? { code: mapped } : matchBranch(key, ctx.branches);
}

function resolveNature(row, ctx) {
    if (row.override_nature_id) return { id: Number(row.override_nature_id) };
    const key = normalize(row.raw_nature);
    const mapped = ctx.maps.nature.get(key);
    return mapped ? { id: Number(mapped) } : matchNature(key, ctx.natures);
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
    MigrationStatus,
    MigrationIssue,
    MapKind,
    TITLE_MAX,
    normalize,
    mapHeader,
    parseSheetDate,
    storeKey,
    matchBranch,
    matchNature,
    duplicateKey,
    resolveRow,
    mapKeyOf,
    originNote,
};
