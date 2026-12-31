/**
 * @fileoverview Schemas de validação das rotas do BIPP (BI Peg Pese).
 *
 * Formato do `validate.middleware` da casa. Aqui fica só a forma de cada
 * campo; regra de negócio (espaço existe, código já usado...) é dos casos de
 * uso do catálogo.
 *
 * @module schemas/bipp.schema
 */

const { SPACE_CODE_PATTERN } = require('../modules/bipp/domain/bipp-access.rules');
const { ISSUE_CODES } = require('../modules/bipp/domain/cbpp-issues.rules');

const STATUS = ['active', 'inactive'];
const ID_PATTERN = /^\d{1,9}$/;
const APP_CODE_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

const spaceCreateSchema = {
    code:        { type: 'string', required: true, pattern: SPACE_CODE_PATTERN },
    name:        { type: 'string', required: true, minLength: 2, maxLength: 100 },
    description: { type: 'string', required: false, maxLength: 500 },
};

const spaceUpdateSchema = {
    name:        { type: 'string', required: false, minLength: 2, maxLength: 100 },
    description: { type: 'string', required: false, maxLength: 500 },
    status:      { type: 'string', required: false, enum: STATUS },
};

const spaceParamsSchema = {
    id: { type: 'string', required: true, pattern: ID_PATTERN },
};

const appUpdateSchema = {
    name:        { type: 'string', required: false, minLength: 2, maxLength: 100 },
    description: { type: 'string', required: false, maxLength: 500 },
    status:      { type: 'string', required: false, enum: STATUS },
    /** 0 tira o app do espaço. */
    space_id:    { type: 'number', required: false, min: 0 },
};

const appParamsSchema = {
    code: { type: 'string', required: true, pattern: APP_CODE_PATTERN },
};

// ─── Cargas do ETL (tela "Cargas") ────────────────────────────────────────────
// Regras finas (horário, janela por carga) ficam no use case; aqui só o formato.

const loadParamsSchema = {
    code: { type: 'string', required: true, pattern: APP_CODE_PATTERN },
};

const loadUpdateSchema = {
    enabled:      { type: 'boolean', required: false },
    run_at:       { type: 'string', required: false, pattern: /^([01]\d|2[0-3]):[0-5]\d$/ },
    refresh_days: { type: 'number', required: false, min: 1, max: 400 },
};

const loadRunsQuerySchema = {
    date: { type: 'string', required: false, pattern: /^\d{4}-\d{2}-\d{2}$/ },
    load: { type: 'string', required: false, pattern: APP_CODE_PATTERN },
};

const loadRunParamsSchema = {
    id: { type: 'string', required: true, pattern: ID_PATTERN },
};

module.exports = {
    spaceCreateSchema, spaceUpdateSchema, spaceParamsSchema, appUpdateSchema, appParamsSchema,
    loadParamsSchema, loadUpdateSchema, loadRunsQuerySchema, loadRunParamsSchema,
};

// ─── Filtros das pastas do GAPP (query string) ──────────────────────────────
// Listas separadas por vírgula; tudo string aqui — quem converte é o
// `parseFilters`. O formato fechado é o que impede SQL estranho: o valor ainda
// entra no SQL só como parâmetro.

const idList = /^\d{1,9}(,\d{1,9}){0,99}$/;

const gappSheetQuerySchema = {
    company:   { type: 'string', required: false, pattern: idList },
    store:     { type: 'string', required: false, pattern: idList },
    class:     { type: 'string', required: false, pattern: idList },
    asset:     { type: 'string', required: false, pattern: idList },
    type:      { type: 'string', required: false, pattern: idList },
    driver:    { type: 'string', required: false, pattern: idList },
    year:      { type: 'string', required: false, pattern: /^(19|20)\d{2}(,(19|20)\d{2}){0,49}$/ },
    month:     { type: 'string', required: false, pattern: /^([1-9]|1[0-2])(,([1-9]|1[0-2])){0,11}$/ },
    date_from: { type: 'string', required: false, pattern: /^\d{4}-\d{2}-\d{2}$/ },
    date_to:   { type: 'string', required: false, pattern: /^\d{4}-\d{2}-\d{2}$/ },
    plate:     { type: 'string', required: false, pattern: /^[A-Za-z0-9-]{1,10}(,[A-Za-z0-9-]{1,10}){0,99}$/ },
    status:    { type: 'string', required: false, enum: ['ATIVO', 'INATIVO', 'ativo', 'inativo'] },
    page:      { type: 'string', required: false, pattern: /^[1-9]\d{0,5}$/ },
    page_size: { type: 'string', required: false, pattern: /^[1-9]\d{0,2}$/ },
};

module.exports.gappSheetQuerySchema = gappSheetQuerySchema;

/** Tabela dinâmica: os filtros das pastas + visão e níveis (lista branca no caso de uso). */
module.exports.gappExpenseItemsQuerySchema = {
    expense: { type: 'string', required: true, pattern: /^[1-9]\d{0,9}$/ },
};

module.exports.gappPivotQuerySchema = {
    ...gappSheetQuerySchema,
    scope: { type: 'string', required: false, enum: ['expense', 'asset'] },
    dims:  { type: 'string', required: true, pattern: /^[a-z_]{1,20}(,[a-z_]{1,20}){0,5}$/ },
};

// ─── App ACPP (lucratividade) ────────────────────────────────────────────────

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

const acppQuerySchema = {
    store:     { type: 'string', required: false, pattern: idList },
    channel:   { type: 'string', required: false, pattern: /^(pdv|b2b|ifood|ecommerce|other)(,(pdv|b2b|ifood|ecommerce|other)){0,4}$/ },
    cat1:      { type: 'string', required: false, pattern: idList },
    cat2:      { type: 'string', required: false, pattern: idList },
    cat3:      { type: 'string', required: false, pattern: idList },
    buyer:     { type: 'string', required: false, pattern: idList },
    supplier:  { type: 'string', required: false, pattern: idList },
    product:   { type: 'string', required: false, pattern: idList },
    promo:     { type: 'string', required: false, enum: ['S', 'N', 's', 'n'] },
    year:      { type: 'string', required: false, pattern: /^(19|20)\d{2}(,(19|20)\d{2}){0,49}$/ },
    month:     { type: 'string', required: false, pattern: /^([1-9]|1[0-2])(,([1-9]|1[0-2])){0,11}$/ },
    date_from: { type: 'string', required: false, pattern: isoDate },
    date_to:   { type: 'string', required: false, pattern: isoDate },
};

/** KPIs: os filtros + o período base (os dois juntos ou nenhum). */
module.exports.acppSummaryQuerySchema = {
    ...acppQuerySchema,
    base_from: { type: 'string', required: false, pattern: isoDate },
    base_to:   { type: 'string', required: false, pattern: isoDate },
};

/**
 * Pivô paginado (D17–D21). `sort` e `dir` são listas fechadas (a mesma lista
 * branca de `SORTS` em `acpp-pivot.js`); `q` e `total_label` são texto livre
 * curto, sem caracteres de controle, comparados/ecoados em JS — nunca SQL.
 * `version` = `generated_at` do manifesto (ISO 8601 do Python:
 * `2026-12-17T16:59:31.336142+00:00`; o antigo `...Z` também); espaço no lugar
 * do `+` é aceito porque um `+` sem codificação chega assim na query string.
 */
const PIVOT_SORTS = ['label', 'key', 'sales', 'share', 'profit', 'margin', 'qty', 'net_cost', 'taxes', 'promo_sales'];
const shortText = max => new RegExp(`^[^\\u0000-\\u001F\\u007F-\\u009F]{1,${max}}$`, 'u');
const pivotViewQuery = {
    sort:    { type: 'string', required: false, enum: PIVOT_SORTS },
    dir:     { type: 'string', required: false, enum: ['asc', 'desc'] },
    q:       { type: 'string', required: false, pattern: shortText(60) },
    version: { type: 'string', required: false, pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+\- ]\d{2}:\d{2})$/ },
};

/** Tabela dinâmica: os filtros + os níveis (lista branca no caso de uso) + página, ordem, rótulo e versão. */
module.exports.acppPivotQuerySchema = {
    ...acppQuerySchema,
    dims:      { type: 'string', required: true, pattern: /^[a-z0-9_]{1,20}(,[a-z0-9_]{1,20}){0,5}$/ },
    page:      { type: 'string', required: false, pattern: /^[1-9]\d{0,5}$/ },
    page_size: { type: 'string', required: false, pattern: /^[1-9]\d{0,2}$/ },
    ...pivotViewQuery,
};

/** Exportação do pivô (D19): o recorte da tela, sem página, mais o formato e o texto da linha de total. */
module.exports.acppPivotExportQuerySchema = {
    ...acppQuerySchema,
    dims:        { type: 'string', required: true, pattern: /^[a-z0-9_]{1,20}(,[a-z0-9_]{1,20}){0,5}$/ },
    ...pivotViewQuery,
    format:      { type: 'string', required: true, enum: ['csv', 'xlsx'] },
    total_label: { type: 'string', required: false, pattern: shortText(120) },
};

module.exports.acppQuerySchema = acppQuerySchema;

// ─── App CBPP (apuração da CBS) ──────────────────────────────────────────────

const cbppQuerySchema = {
    origin:    { type: 'string', required: false, enum: ['consinco', 'protheus'] },
    store:     { type: 'string', required: false, pattern: idList },
    supplier:  { type: 'string', required: false, pattern: idList },
    date_from: { type: 'string', required: false, pattern: isoDate },
    date_to:   { type: 'string', required: false, pattern: isoDate },
};

module.exports.cbppQuerySchema = cbppQuerySchema;

/** Detalhe de um apontamento: código e agrupamento de lista fechada; `q` só como parâmetro. */
module.exports.cbppIssuesQuerySchema = {
    ...cbppQuerySchema,
    rule:      { type: 'string', required: true, enum: [...ISSUE_CODES] },
    source:    { type: 'string', required: true, enum: ['entry', 'sale'] },
    group:     { type: 'string', required: false, enum: ['item', 'store', 'supplier', 'product'] },
    q:         { type: 'string', required: false, pattern: shortText(60) },
    page:      { type: 'string', required: false, pattern: /^[1-9]\d{0,5}$/ },
    page_size: { type: 'string', required: false, pattern: /^[1-9]\d{0,2}$/ },
};
