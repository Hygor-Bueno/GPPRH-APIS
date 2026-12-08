'use strict';

/**
 * @fileoverview Situação de estoque — mesma classificação da Análise de Estoque
 * (`motor/estoque.py:classificar`), sem a alocação por lotes.
 *
 * @module modules/global/domain/acpp/stock.rules
 */

const { round, num, squish, titleCase } = require('./input.rules');
const { daysBetween, formatBr } = require('./period.rules');

/** Em ordem de gravidade (a lista de itens sai nessa ordem). */
const SITUATIONS = Object.freeze([
    { code: 'negative_stock', label: 'Estoque negativo' },
    { code: 'stockout',       label: 'Em ruptura (zerado com venda)' },
    { code: 'near_stockout',  label: 'Próximo de ruptura' },
    { code: 'excess',         label: 'Excesso de estoque' },
    { code: 'no_sales',       label: 'Sem venda (com estoque)' },
    { code: 'expiry_risk',    label: 'Risco de vencimento (estimado)' },
    { code: 'normal',         label: 'Normal' },
]);

const SITUATION_CODES = Object.freeze(SITUATIONS.map(s => s.code));
const RANK = Object.fromEntries(SITUATIONS.map((s, i) => [s.code, i]));
const LABEL = Object.fromEntries(SITUATIONS.map(s => [s.code, s.label]));

/**
 * Classifica um item.
 *
 * @param {{stock:number, reserved:number, dailySales:number, cost:number,
 *          lastSale:string|null, shelfLifeDays:number}} it
 * @param {string} today - `AAAA-MM-DD`
 * @param {{stockout_days:number, excess_days:number, no_sales_days:number}} limits
 */
function classifyStock(it, today, limits) {
    const { stockout_days: rup, excess_days: exc, no_sales_days: sg } = limits;
    const { stock, reserved, dailySales: vd, cost, lastSale, shelfLifeDays } = it;
    const available = stock > 0 ? Math.max(stock - reserved, 0) : stock;
    const days = vd > 0 ? available / vd : null;
    const daysNoSale = lastSale ? daysBetween(lastSale, today) : null;

    let s;
    if (stock < 0) s = 'negative_stock';
    else if (stock === 0) s = vd > 0 && lastSale !== null && daysNoSale <= sg ? 'stockout' : 'normal';
    else if (vd <= 0 || lastSale === null || daysNoSale > sg) s = 'no_sales';
    else if (days < rup) s = 'near_stockout';
    else if (shelfLifeDays > 0 && days > shelfLifeDays) s = 'expiry_risk';
    else if (days > exc) s = 'excess';
    else s = 'normal';

    const value = stock > 0 ? stock * cost : 0;
    let excessValue = 0;
    if ((s === 'excess' || s === 'expiry_risk') && days !== null && days > exc) {
        excessValue = Math.max((available - exc * vd) * cost, 0);
    } else if (s === 'no_sales') {
        excessValue = value;
    }
    return { situation: s, available, days, daysNoSale, value, excessValue };
}

const _date = v => {
    const s = String(v ?? '').trim();
    return s ? s.slice(0, 10) : null;
};

/**
 * Resposta da situação de estoque (porte de `consultas.py:situacao_estoque`).
 *
 * @param {object[]} rows - linhas do Oracle (chaves MAIÚSCULAS)
 * @param {{storesLabel:string, today:string, limits:object, situation?:string|null,
 *          limit:number, hasProductFilter:boolean}} ctx
 */
function toStockResult(rows, { storesLabel, today, limits, situation = null, limit, hasProductFilter }) {
    const items = [];
    const summary = new Map();

    for (const r of rows) {
        const it = {
            stock: num(r.ESTQ), reserved: num(r.RESERVA), dailySales: num(r.VDADIA), cost: num(r.CUSTO),
            lastSale: _date(r.DTAULTVENDA), shelfLifeDays: num(r.PRAZO),
        };
        const c = classifyStock(it, today, limits);
        // Zerado e sem venda recente (fora de linha): não interessa, igual à análise.
        if (it.stock === 0 && c.situation === 'normal' && !hasProductFilter) continue;

        if (!summary.has(c.situation)) {
            summary.set(c.situation, { items: 0, stock_value: 0, excess_value: 0, daily_sales_at_cost: 0 });
        }
        const s = summary.get(c.situation);
        s.items += 1;
        s.stock_value += c.value;
        s.excess_value += c.excessValue;
        s.daily_sales_at_cost += it.dailySales * it.cost;

        if (situation && c.situation !== situation) continue;
        items.push({
            store: squish(r.LOJA),
            product: num(r.SEQPRODUTO),
            description: squish(r.PRODUTO),
            situation: c.situation,
            situation_label: LABEL[c.situation],
            stock: round(it.stock, 3),
            available: round(c.available, 3),
            daily_sales: round(it.dailySales, 3),
            days_of_stock: round(c.days, 1),
            days_without_sale: c.daysNoSale,
            last_receipt: _date(r.DTAULTENTRADA),
            stock_value_at_cost: round(c.value),
            excess_value: round(c.excessValue),
            buyer: titleCase(r.COMPRADOR),
            supplier: titleCase(r.FORNECEDOR),
            _rank: [RANK[c.situation], -(c.excessValue || it.dailySales * it.cost)],
        });
    }

    items.sort((a, b) => a._rank[0] - b._rank[0] || a._rank[1] - b._rank[1]);
    for (const i of items) delete i._rank;

    return {
        stores: storesLabel,
        date: formatBr(today),
        limits_days: { ...limits },
        summary_by_situation: SITUATIONS.filter(s => summary.has(s.code)).map(s => {
            const v = summary.get(s.code);
            return {
                situation: s.code,
                label: s.label,
                items: v.items,
                stock_value: round(v.stock_value),
                excess_value: round(v.excess_value),
                daily_sales_at_cost: round(v.daily_sales_at_cost),
            };
        }),
        total_items: items.length,
        items: items.slice(0, limit),
        note: 'Estoque do local LOJA agora. Risco de vencimento é estimado pelo prazo de validade do cadastro '
            + '(sem lotes). Itens ordenados pela gravidade da situação.',
    };
}

module.exports = { SITUATIONS, SITUATION_CODES, classifyStock, toStockResult };
