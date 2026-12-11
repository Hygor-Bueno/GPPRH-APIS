/**
 * @fileoverview Schemas de validação das rotas do ACPP (Análise Comercial Peg Pese).
 *
 * Formato do `validate.middleware` da casa — todas as rotas são GET, então
 * tudo vem da query string. Aqui fica só a forma de cada campo; a combinação
 * entre eles (período máximo, base sem sobreposição, loja válida...) é regra
 * de domínio, nos casos de uso do ACPP, que devolvem mensagem com a correção.
 *
 * @module schemas/acpp.schema
 */

const { GROUP_BY, ORDER_BY } = require('../modules/global/domain/acpp/acpp.constants');
const { SITUATION_CODES } = require('../modules/global/domain/acpp/stock.rules');
const { PRODUCT_SEARCH_MODES } = require('../modules/global/domain/acpp/catalog.shaper');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** `1,2,3` — códigos separados por vírgula. */
const ID_LIST_PATTERN = /^\s*\d+(\s*,\s*\d+)*\s*$/;
/** `all` ou lista de códigos. */
const STORE_LIST_PATTERN = /^\s*(all|\d+(\s*,\s*\d+)*)\s*$/i;
const CHANNEL_LIST_PATTERN = /^\s*[a-z]+(\s*,\s*[a-z]+)*\s*$/i;
const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const PLU_PATTERN = /^\d{1,12}$/;

const searchSchema = {
    q:     { type: 'string', required: true, minLength: 2, maxLength: 100 },
    limit: { type: 'number', required: false, min: 1, max: 50 },
};

/** Busca de produto: `mode` escolhe onde procurar (padrão `auto`). */
const productSearchSchema = {
    ...searchSchema,
    mode: { type: 'string', required: false, enum: [...PRODUCT_SEARCH_MODES] },
};

const buyersSchema = {
    q: { type: 'string', required: false, maxLength: 100 },
};

const profitabilitySchema = {
    start:      { type: 'string', required: true,  pattern: DATE_PATTERN },
    end:        { type: 'string', required: true,  pattern: DATE_PATTERN },
    base_start: { type: 'string', required: false, pattern: DATE_PATTERN },
    base_end:   { type: 'string', required: false, pattern: DATE_PATTERN },
    stores:     { type: 'string', required: false, pattern: STORE_LIST_PATTERN },
    group_by:   { type: 'string', required: false, enum: [...GROUP_BY] },
    products:   { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    categories: { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    buyers:     { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    suppliers:  { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    channels:   { type: 'string', required: false, pattern: CHANNEL_LIST_PATTERN },
    order_by:   { type: 'string', required: false, enum: [...ORDER_BY] },
    order:      { type: 'string', required: false, enum: ['asc', 'desc'] },
    limit:      { type: 'number', required: false, min: 1, max: 100 },
};

const productParamsSchema = {
    plu: { type: 'string', required: true, pattern: PLU_PATTERN },
};

const priceSchema = {
    store:         { type: 'number', required: true,  min: 1 },
    pack:          { type: 'string', required: false, pattern: DECIMAL_PATTERN },
    price:         { type: 'string', required: false, pattern: DECIMAL_PATTERN },
    target_margin: { type: 'string', required: false, pattern: DECIMAL_PATTERN },
};

const competitorsSchema = {
    store: { type: 'number', required: true,  min: 1 },
    pack:  { type: 'string', required: false, pattern: DECIMAL_PATTERN },
};

const stockSchema = {
    stores:     { type: 'string', required: false, pattern: STORE_LIST_PATTERN },
    products:   { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    categories: { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    buyers:     { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    suppliers:  { type: 'string', required: false, pattern: ID_LIST_PATTERN },
    situation:  { type: 'string', required: false, enum: [...SITUATION_CODES] },
    limit:      { type: 'number', required: false, min: 1, max: 200 },
};

/**
 * `POST /acpp/reports` — pedido da análise de Lucratividade (Excel + PDF).
 * Mesmos filtros da ferramenta Python (canal não é filtro); listas em texto
 * separado por vírgula. Período 1 = base, período 2 = o analisado.
 */
const reportCreateSchema = {
    stores:     { type: 'string', required: false, pattern: STORE_LIST_PATTERN },
    p1_start:   { type: 'string', required: true,  pattern: DATE_PATTERN },
    p1_end:     { type: 'string', required: true,  pattern: DATE_PATTERN },
    p2_start:   { type: 'string', required: true,  pattern: DATE_PATTERN },
    p2_end:     { type: 'string', required: true,  pattern: DATE_PATTERN },
    categories: { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 5000 },
    buyers:     { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 2000 },
    products:   { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 20000 },
    suppliers:  { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 5000 },
};

/**
 * Análise de Estoque na fila. `mode`: `today` (só a foto de hoje) ou
 * `compare` (Data 1 x Data 2; Data 2 ausente = hoje). As regras entre as
 * datas (Data 2 até hoje, Data 1 antes da Data 2) ficam no builder.
 */
const reportStockCreateSchema = {
    mode:       { type: 'string', required: true,  enum: ['today', 'compare'] },
    d1:         { type: 'string', required: false, pattern: DATE_PATTERN },
    d2:         { type: 'string', required: false, pattern: DATE_PATTERN },
    stores:     { type: 'string', required: false, pattern: STORE_LIST_PATTERN },
    categories: { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 5000 },
    buyers:     { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 2000 },
    products:   { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 20000 },
    suppliers:  { type: 'string', required: false, pattern: ID_LIST_PATTERN, maxLength: 5000 },
};

const reportParamsSchema = {
    id: { type: 'string', required: true, pattern: /^\d{1,10}$/ },
};

/** `download=1` no PDF: baixa em vez de abrir no navegador. */
const reportFileQuerySchema = {
    download: { type: 'string', required: false, enum: ['0', '1'] },
};

module.exports = {
    searchSchema,
    productSearchSchema,
    buyersSchema,
    profitabilitySchema,
    productParamsSchema,
    priceSchema,
    competitorsSchema,
    stockSchema,
    reportCreateSchema,
    reportStockCreateSchema,
    reportParamsSchema,
    reportFileQuerySchema,
};
