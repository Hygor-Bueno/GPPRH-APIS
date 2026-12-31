'use strict';

/**
 * @fileoverview Filtros do app CBPP (apuração da CBS). Os valores entram no SQL
 * só como parâmetro; a forma de cada campo já foi validada pelo schema.
 *
 * @module modules/bipp/application/cbpp/cbpp-filters
 */

const intList = v => (v ? String(v).split(',').map(s => Number(s.trim())) : null);

/** Normaliza a query string. Campos ausentes viram null. */
function parseFilters(q = {}) {
    return {
        /** Sistema em que a nota está: `consinco` ou `protheus`. */
        origin: q.origin || null,
        store: intList(q.store),
        supplier: intList(q.supplier),
        dateFrom: q.date_from || null,
        dateTo: q.date_to || null,
    };
}

/**
 * WHERE sobre uma tabela do mart.
 * @param {Object} f - saída de `parseFilters`
 * @param {Object} [opts]
 * @param {string} [opts.dateColumn] - `ref_date` (emissão na entrada, movimento na saída)
 * @param {boolean} [opts.supplier] - a tabela tem fornecedor?
 * @returns {{ conds: string[], params: any[], sql: string }}
 */
function buildWhere(f, { dateColumn = 'ref_date', supplier = true } = {}) {
    const conds = [];
    const params = [];
    const inList = (col, values) => {
        conds.push(`${col} IN (${values.map(() => '?').join(', ')})`);
        params.push(...values);
    };
    if (f.origin) { conds.push('origin = ?'); params.push(f.origin); }
    if (f.store) inList('store_id', f.store);
    if (supplier && f.supplier) inList('supplier_id', f.supplier);
    if (f.dateFrom) { conds.push(`${dateColumn} >= CAST(? AS DATE)`); params.push(f.dateFrom); }
    if (f.dateTo) { conds.push(`${dateColumn} <= CAST(? AS DATE)`); params.push(f.dateTo); }
    return { conds, params, sql: conds.length ? `WHERE ${conds.join(' AND ')}` : '' };
}

module.exports = { parseFilters, buildWhere };
