'use strict';

/**
 * @fileoverview Filtros do app ACPP (lucratividade) no BIPP — as SELEÇÕES do
 * Qlik sobre `acpp.fact_sales`.
 *
 * A tela manda listas separadas por vírgula (`?store=1,4&channel=pdv`); aqui
 * elas viram condições com placeholders (`store_id IN (?, ?)`) e os valores
 * vão em `params`. Nada do usuário é concatenado no SQL — a forma de cada campo
 * já foi validada pelo schema (`schemas/bipp.schema.js`).
 *
 * Sem filtro de loja, valem as lojas da análise (`dim_store.in_analysis`): as
 * mesmas "lojas válidas" da rota `/acpp/profitability` (ativas, sem CD,
 * escritório e Ceasa). É o que faz os dois números baterem.
 *
 * @module modules/bipp/application/acpp/acpp-filters
 */

const CHANNELS = Object.freeze(['pdv', 'b2b', 'ifood', 'ecommerce', 'other']);

const intList = v => (v ? String(v).split(',').map(s => Number(s.trim())) : null);
const strList = v => (v ? String(v).split(',').map(s => s.trim().toLowerCase()) : null);

/**
 * Normaliza a query string. Campos ausentes viram null.
 * @param {Object} q - `req.query`, já validado pelo schema
 */
function parseFilters(q = {}) {
    return {
        store: intList(q.store),
        channel: strList(q.channel),
        cat1: intList(q.cat1),
        cat2: intList(q.cat2),
        cat3: intList(q.cat3),
        buyer: intList(q.buyer),
        supplier: intList(q.supplier),
        product: intList(q.product),
        promo: q.promo ? String(q.promo).toUpperCase() : null,
        year: intList(q.year),
        month: intList(q.month),
        dateFrom: q.date_from || null,
        dateTo: q.date_to || null,
    };
}

/** Chave do cache: só o que muda o resultado. */
function cacheKey(filters) {
    return JSON.stringify(filters);
}

/**
 * WHERE sobre `acpp.fact_sales`.
 *
 * @param {Object} f - saída de `parseFilters`
 * @param {Object} [opts]
 * @param {{from: string, to: string}} [opts.period] - troca o período da tela
 *   por este (o período base da comparação)
 * @returns {{ sql: string, params: any[] }}
 */
function buildWhere(f, { period } = {}) {
    const conds = [];
    const params = [];
    const inList = (col, values) => {
        conds.push(`${col} IN (${values.map(() => '?').join(', ')})`);
        params.push(...values);
    };

    if (f.store) inList('store_id', f.store);
    else conds.push('store_id IN (SELECT store_id FROM acpp.dim_store WHERE in_analysis)');
    if (f.channel) inList('channel', f.channel);
    if (f.cat1) inList('cat1_id', f.cat1);
    if (f.cat2) inList('cat2_id', f.cat2);
    if (f.cat3) inList('cat3_id', f.cat3);
    if (f.buyer) inList('buyer_id', f.buyer);
    if (f.supplier) inList('supplier_id', f.supplier);
    if (f.product) inList('product_id', f.product);
    if (f.promo) conds.push(f.promo === 'S' ? 'is_promo' : 'NOT is_promo');

    if (period) {
        conds.push('sale_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)');
        params.push(period.from, period.to);
    } else {
        if (f.year) inList('"year"', f.year);
        if (f.month) inList('"month"', f.month);
        if (f.dateFrom) { conds.push('sale_date >= CAST(? AS DATE)'); params.push(f.dateFrom); }
        if (f.dateTo) { conds.push('sale_date <= CAST(? AS DATE)'); params.push(f.dateTo); }
    }

    return { sql: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
}

module.exports = { parseFilters, buildWhere, cacheKey, CHANNELS };
