'use strict';

/**
 * @fileoverview Monta a resposta de lucratividade do ACPP a partir das linhas
 * somadas no Oracle.
 *
 * Porte fiel de `consultas.py:lucratividade/_grupos` (fase 1, Python):
 *   - soma as linhas do DW (até ontem) com as de hoje (base produção) na mesma chave;
 *   - totais do período (`P`) e do período base (`B`), com variação;
 *   - grupos ordenados, cortados em `limit`, e o resto somado em `others`
 *     — os totais sempre fecham, sem mandar centenas de linhas.
 *
 * Linhas de entrada (chaves do Oracle, em maiúsculas):
 *   PER ('P'|'B'), GKEY, GNAME, QTY, SALES, NET_COST, TAXES, PROFIT, PROMO_SALES, EXPENSE, DOCS
 *
 * @module modules/global/domain/acpp/profitability.shaper
 */

const { round, pct, num, squish } = require('./input.rules');
const { CHANNEL_NAMES } = require('./acpp.constants');

const METRICS = ['QTY', 'SALES', 'NET_COST', 'TAXES', 'PROFIT', 'PROMO_SALES', 'EXPENSE', 'DOCS'];

const ORDER_FIELD = {
    sales: 'sales',
    profit: 'profit',
    margin: 'margin_pct',
    quantity: 'quantity',
    profit_change: 'profit_change',
    margin_change: 'margin_change_pp',
    sales_change: '_sales_change',
};

const GROUP_LABEL = {
    channel: 'canal', store: 'loja', category_level1: 'categoria', category_level2: 'categoria',
    category_level3: 'categoria', product: 'produto', supplier: 'fornecedor', buyer: 'comprador',
    month: 'mês', day: 'dia', promotion: 'oferta',
};

function _emptyAcc() {
    return Object.fromEntries([['name', ''], ...METRICS.map(m => [m, 0])]);
}

function _keyOf(v) {
    return v === null || v === undefined ? '' : String(v).trim();
}

/**
 * Soma as linhas (DW + hoje) por período e chave.
 * @param {object[]} rows
 * @returns {Map<string, object>} chave `"P|123"` → acumulado
 */
function mergeRows(rows) {
    const acc = new Map();
    for (const r of rows) {
        const per = _keyOf(r.PER);
        const key = _keyOf(r.GKEY);
        const id = `${per}|${key}`;
        if (!acc.has(id)) acc.set(id, { per, key, ..._emptyAcc() });
        const g = acc.get(id);
        for (const m of METRICS) g[m] += num(r[m]);
        if (!g.name) g.name = squish(r.GNAME);
    }
    return acc;
}

/** Totais de um período (`'P'` ou `'B'`). */
function periodTotals(merged, per) {
    const t = _emptyAcc();
    for (const g of merged.values()) {
        if (g.per !== per) continue;
        for (const m of METRICS) t[m] += g[m];
    }
    return {
        sales: round(t.SALES),
        net_cost: round(t.NET_COST),
        taxes: round(t.TAXES),
        operating_expense: round(t.EXPENSE),
        profit: round(t.PROFIT),
        margin_pct: round(pct(t.PROFIT, t.SALES)),
        quantity: round(t.QTY, 3),
        promo_sales: round(t.PROMO_SALES),
        documents: Math.round(t.DOCS),
    };
}

function _groupName(dim, key, name, storeNames) {
    if (dim === 'channel') return CHANNEL_NAMES[key] || key;
    if (dim === 'store') return storeNames.get(Number(key)) || key;
    if (dim === 'promotion') return key === 'S' ? 'Em oferta' : 'Preço normal';
    if (dim === 'month' || dim === 'day') return key;
    return name;
}

/**
 * Grupos ordenados + resto somado.
 *
 * @param {Map<string, object>} merged
 * @param {{groupBy:string, hasBase:boolean, orderBy:string, order:'asc'|'desc', limit:number,
 *          storeNames?: Map<number,string>}} opts
 */
function buildGroups(merged, { groupBy, hasBase, orderBy, order, limit, storeNames = new Map() }) {
    const empty = _emptyAcc();
    const keys = [...new Set([...merged.values()].map(g => g.key))].sort();
    const groups = keys.map(key => {
        const gp = merged.get(`P|${key}`) || empty;
        const gb = merged.get(`B|${key}`) || empty;
        const name = _groupName(groupBy, key, gp.name || gb.name, storeNames);
        const g = {
            id: key === '' ? null : /^-?\d+$/.test(key) ? Number(key) : key,
            name: name || `(sem ${GROUP_LABEL[groupBy] || groupBy})`,
            sales: round(gp.SALES),
            profit: round(gp.PROFIT),
            margin_pct: round(pct(gp.PROFIT, gp.SALES)),
            quantity: round(gp.QTY, 3),
        };
        if (hasBase) {
            g.base = { sales: round(gb.SALES), profit: round(gb.PROFIT), margin_pct: round(pct(gb.PROFIT, gb.SALES)) };
            g.profit_change = round(gp.PROFIT - gb.PROFIT);
            g.margin_change_pp = g.margin_pct !== null && g.base.margin_pct !== null
                ? round(g.margin_pct - g.base.margin_pct) : null;
            g._sales_change = gp.SALES - gb.SALES;
        }
        return g;
    });

    const field = ORDER_FIELD[orderBy];
    const desc = String(order || 'desc').toLowerCase() !== 'asc';
    // Sem valor (margem de grupo sem venda) vai sempre para o fim.
    groups.sort((a, b) => {
        const va = a[field], vb = b[field];
        const na = va === null || va === undefined, nb = vb === null || vb === undefined;
        if (na !== nb) return na ? 1 : -1;
        return desc ? (vb || 0) - (va || 0) : (va || 0) - (vb || 0);
    });
    if ((groupBy === 'month' || groupBy === 'day') && orderBy === 'sales') {
        groups.sort((a, b) => String(a.id).localeCompare(String(b.id))); // série no tempo
    }
    for (const g of groups) delete g._sales_change;

    const shown = groups.slice(0, limit);
    const rest = groups.slice(limit);
    const out = { total_groups: groups.length, order_by: orderBy, order: desc ? 'desc' : 'asc', groups: shown };

    if (rest.length) {
        const sum = (list, f) => list.reduce((s, g) => s + (f(g) || 0), 0);
        const others = { groups: rest.length, sales: round(sum(rest, g => g.sales)), profit: round(sum(rest, g => g.profit)) };
        others.margin_pct = round(pct(others.profit, others.sales));
        if (hasBase) {
            others.base = { sales: round(sum(rest, g => g.base.sales)), profit: round(sum(rest, g => g.base.profit)) };
            others.base.margin_pct = round(pct(others.base.profit, others.base.sales));
        }
        out.others = others;
    }
    return out;
}

/**
 * Resposta completa.
 *
 * @param {object[]} rows - linhas do DW + linhas de hoje
 * @param {{storesLabel:string, periodLabel:string, basePeriodLabel?:string|null, groupBy:string,
 *          orderBy:string, order:string, limit:number, storeNames?:Map<number,string>, criteria:string}} ctx
 */
function toProfitabilityResult(rows, ctx) {
    const merged = mergeRows(rows);
    const hasBase = !!ctx.basePeriodLabel;
    const out = { stores: ctx.storesLabel, period: ctx.periodLabel };
    out.totals = { period: periodTotals(merged, 'P') };

    if (hasBase) {
        out.base_period = ctx.basePeriodLabel;
        out.totals.base = periodTotals(merged, 'B');
        const tp = out.totals.period, tb = out.totals.base;
        out.change = {
            margin_pp: tp.margin_pct !== null && tb.margin_pct !== null ? round(tp.margin_pct - tb.margin_pct) : null,
            profit: round(tp.profit - tb.profit),
            sales_pct: round(pct(tp.sales - tb.sales, tb.sales)),
        };
    }
    if (![...merged.values()].some(g => g.per === 'P')) {
        out.warning = 'Nenhuma venda encontrada no período com esses filtros.';
    }
    if (ctx.groupBy !== 'total') {
        out.group_by = ctx.groupBy;
        Object.assign(out, buildGroups(merged, { ...ctx, hasBase }));
    }
    out.criteria = ctx.criteria;
    return out;
}

module.exports = { mergeRows, periodTotals, buildGroups, toProfitabilityResult };
