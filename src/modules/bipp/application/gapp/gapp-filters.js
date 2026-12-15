'use strict';

/**
 * @fileoverview Filtros das pastas do GAPP — o equivalente às SELEÇÕES do Qlik.
 *
 * A tela manda listas separadas por vírgula (`?store=1,4&class=7`); aqui elas
 * viram condições SQL com placeholders (`unit_id IN (?, ?)`) e os valores vão
 * em `params`. Nada do usuário é concatenado no SQL — a forma de cada campo já
 * foi validada pelo schema (`schemas/bipp.schema.js`).
 *
 * Os mesmos filtros servem às duas "visões":
 * - `asset`   — a pasta Ativo Fixo: ano/mês/data são da COMPRA;
 * - `expense` — as pastas de despesa: ano/mês/data são da DESPESA, como o
 *   ExpenseCalendar do app no Qlik.
 *
 * @module modules/bipp/application/gapp/gapp-filters
 */

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

const intList = v => (v ? String(v).split(',').map(s => Number(s.trim())) : null);
const strList = v => (v ? String(v).split(',').map(s => s.trim().toUpperCase()) : null);

/**
 * Normaliza a query string. Campos ausentes viram null.
 *
 * @param {Object} q - `req.query`, já validado pelo schema
 */
function parseFilters(q = {}) {
    const page = q.page ? Number(q.page) : 1;
    const pageSize = Math.min(q.page_size ? Number(q.page_size) : DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    return {
        company: intList(q.company),
        store: intList(q.store),
        klass: intList(q.class),
        asset: intList(q.asset),
        status: q.status ? String(q.status).toUpperCase() : null,
        year: intList(q.year),
        month: intList(q.month),
        dateFrom: q.date_from || null,
        dateTo: q.date_to || null,
        type: intList(q.type),
        plate: strList(q.plate),
        driver: intList(q.driver),
        page,
        pageSize,
    };
}

/** Só o que muda o RESULTADO — a chave do cache não deve variar com ordem/forma. */
function cacheKey(filters) {
    return JSON.stringify(filters);
}

/**
 * Monta o WHERE de uma visão.
 *
 * @param {Object} f - saída de `parseFilters`
 * @param {'asset'|'expense'} scope
 * @param {Object} [opts]
 * @param {boolean} [opts.ignorePeriod] - ignora ano/mês/data (comparações
 *   "mesmo período do ano anterior", que fixam o período por conta própria)
 * @param {string[]} [opts.fixed] - condições fixas da pasta (ex.: tipo de despesa)
 * @returns {{ sql: string, params: any[] }}
 */
function buildWhere(f, scope, { ignorePeriod = false, fixed = [] } = {}) {
    const conds = [...fixed];
    const params = [];
    const inList = (col, values) => {
        conds.push(`${col} IN (${values.map(() => '?').join(', ')})`);
        params.push(...values);
    };

    if (f.company) inList('comp_id', f.company);
    if (f.store) inList('unit_id', f.store);
    if (f.klass) inList('id_active_class', f.klass);
    if (f.asset) inList('active_id', f.asset);
    if (f.plate) inList('upper(license_plates)', f.plate);
    if (f.status) { conds.push('status_active = ?'); params.push(f.status); }

    if (!ignorePeriod) {
        const isAsset = scope === 'asset';
        if (f.year) inList(isAsset ? 'purchase_year' : 'exp_year', f.year);
        if (f.month) inList(isAsset ? 'purchase_month' : 'exp_month', f.month);
        const dateCol = isAsset ? 'date_purchase' : 'exp_date';
        if (f.dateFrom) { conds.push(`${dateCol} >= CAST(? AS DATE)`); params.push(f.dateFrom); }
        if (f.dateTo) { conds.push(`${dateCol} <= CAST(? AS DATE)`); params.push(f.dateTo); }
    }

    if (scope === 'expense') {
        if (f.type) inList('exp_type_id_fk', f.type);
        if (f.driver) inList('driver_id_fk', f.driver);
    }

    return { sql: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
}

module.exports = { parseFilters, buildWhere, cacheKey, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE };
