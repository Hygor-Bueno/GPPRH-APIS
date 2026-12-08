'use strict';

/**
 * @fileoverview Ofertas de VALIDADE e PRÓXIMO AO VENCIMENTO: quanto pesam no
 * faturamento e na lucratividade. Porte de `motor/validade.py` (`analisar`).
 *
 * "Deixou de ganhar" = venda do item nessas ofertas × margem normal do mesmo
 * item no mesmo período (vendas fora dessas ofertas) − lucro que a oferta deu.
 * Sem venda normal suficiente do item, usa a margem normal da categoria; sem
 * ela, a margem normal total.
 *
 * @module modules/global/domain/acpp/report/validity
 */

const { VALIDITY_TYPES, VALIDITY_SHORT, VALIDITY_MIN_NORMAL } = require('./report.constants');

const PERIODS = Object.freeze(['P1', 'P2']);
const SEP = '\u0001';

const m = (l, v) => (Math.abs(v) > 0.005 ? l / v : 0);
const key = (...parts) => parts.join(SEP);

/** Soma `sales`/`profit` por chave. */
function totalsBy(rows, keyOf) {
    const out = new Map();
    for (const r of rows) {
        const k = keyOf(r);
        const t = out.get(k) || { sales: 0, profit: 0 };
        t.sales += r.sales;
        t.profit += r.profit;
        out.set(k, t);
    }
    return out;
}

const ZERO = Object.freeze({ sales: 0, profit: 0 });

/**
 * @param {ReturnType<typeof import('./report-data').splitValidity>['validity']} validity
 * @param {import('./report-data').SalesRow[]} sales - todas as vendas preparadas (com B2B)
 * @returns {null | {
 *   periods: Record<'P1'|'P2', object>, items: object[], origins: object[],
 *   categories: object[], suppliers: object[], recurring: number, itemsP2: number
 * }}
 */
function analyzeValidity(validity, sales) {
    if (!validity?.length || validity.reduce((a, v) => a + Math.abs(v.sales), 0) < 0.01) return null;

    const total = totalsBy(sales, r => r.period);
    const byProd = totalsBy(sales, r => key(r.period, r.product));
    const byCat = totalsBy(sales, r => key(r.period, r.n1));
    const bySupplierTotal = totalsBy(sales, r => key(r.period, r.supplier));

    // um item por período × produto
    const itemMap = new Map();
    for (const v of validity) {
        const k = key(v.period, v.product);
        let it = itemMap.get(k);
        if (!it) {
            it = {
                period: v.period, product: v.product, n1: v.n1, n2: v.n2, productName: v.productName,
                supplier: v.supplier, supplierInternal: v.supplierInternal, promotion: v.promotion,
                qty: 0, sales: 0, profit: 0, _types: new Set(),
            };
            itemMap.set(k, it);
        }
        for (const f of ['n1', 'n2', 'productName', 'supplier', 'promotion']) if (v[f] > it[f]) it[f] = v[f];
        it.supplierInternal = it.supplierInternal || v.supplierInternal;
        it.qty += v.qty;
        it.sales += v.sales;
        it.profit += v.profit;
        it._types.add(v.type);
    }
    const items = [...itemMap.values()].sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : a.product - b.product));

    const valCat = totalsBy(items, i => key(i.period, i.n1));
    const valTot = totalsBy(items, i => i.period);

    const normalMargin = it => {
        const P = byProd.get(key(it.period, it.product)) || ZERO;
        if (P.sales - it.sales >= VALIDITY_MIN_NORMAL) return [m(P.profit - it.profit, P.sales - it.sales), 'item'];
        const C = byCat.get(key(it.period, it.n1)) || ZERO;
        const vc = valCat.get(key(it.period, it.n1)) || ZERO;
        if (C.sales - vc.sales >= VALIDITY_MIN_NORMAL) return [m(C.profit - vc.profit, C.sales - vc.sales), 'categoria'];
        const T = total.get(it.period) || ZERO;
        const vt = valTot.get(it.period) || ZERO;
        return [m(T.profit - vt.profit, T.sales - vt.sales), 'total'];
    };

    const inP1 = new Set(items.filter(i => i.period === 'P1').map(i => i.product));
    const inP2 = new Set(items.filter(i => i.period === 'P2').map(i => i.product));
    for (const it of items) {
        const types = [...it._types].sort();
        delete it._types;
        it.origin = types.map(t => VALIDITY_TYPES[t]).sort().join(' + ');
        it.originShort = types.map(t => VALIDITY_SHORT[t]).join(' + ');
        it.margin = m(it.profit, it.sales);
        [it.normalMargin, it.normalBase] = normalMargin(it);
        it.lostProfit = it.sales * it.normalMargin - it.profit;
        it.inBothPeriods = inP1.has(it.product) && inP2.has(it.product);
    }

    const periods = {};
    for (const per of PERIODS) {
        const x = items.filter(i => i.period === per);
        const T = total.get(per) || ZERO;
        const V = x.reduce((a, i) => a + i.sales, 0);
        const L = x.reduce((a, i) => a + i.profit, 0);
        periods[per] = {
            sales: V,
            profit: L,
            margin: m(L, V),
            share: m(V, T.sales),
            totalMargin: m(T.profit, T.sales),
            restMargin: m(T.profit - L, T.sales - V),
            effect: m(T.profit, T.sales) - m(T.profit - L, T.sales - V),
            lostProfit: x.reduce((a, i) => a + i.lostProfit, 0),
            items: x.filter(i => Math.abs(i.sales) > 0.005).length,
            qty: x.reduce((a, i) => a + i.qty, 0),
            lossItems: x.filter(i => i.profit < -0.005).length,
            lossValue: x.filter(i => i.profit < 0).reduce((a, i) => a + i.profit, 0),
            totalSales: T.sales,
        };
    }

    // por origem (E, V, D)
    const origins = [];
    for (const [type, name] of Object.entries(VALIDITY_TYPES)) {
        const rows = validity.filter(v => v.type === type);
        const s = per => rows.filter(v => v.period === per);
        const add = (per, f) => s(per).reduce((a, v) => a + v[f], 0);
        const n = per => new Set(s(per).filter(v => Math.abs(v.sales) > 0.005).map(v => v.product)).size;
        const o = {
            type, origin: name,
            sales0: add('P1', 'sales'), sales1: add('P2', 'sales'),
            profit0: add('P1', 'profit'), profit1: add('P2', 'profit'),
            items0: n('P1'), items1: n('P2'),
        };
        if (Math.abs(o.sales0) + Math.abs(o.sales1) >= 0.01) origins.push(o);
    }

    // por categoria
    const catMap = new Map();
    for (const it of items) {
        const c = catMap.get(it.n1) || { n1: it.n1, sales0: 0, sales1: 0, profit0: 0, profit1: 0, lostProfit0: 0, lostProfit1: 0 };
        const s = it.period === 'P1' ? '0' : '1';
        c[`sales${s}`] += it.sales;
        c[`profit${s}`] += it.profit;
        c[`lostProfit${s}`] += it.lostProfit;
        catMap.set(it.n1, c);
    }
    const categories = [...catMap.values()]
        .map(c => ({
            ...c,
            share0: byCat.has(key('P1', c.n1)) ? m(c.sales0, byCat.get(key('P1', c.n1)).sales) : 0,
            share1: byCat.has(key('P2', c.n1)) ? m(c.sales1, byCat.get(key('P2', c.n1)).sales) : 0,
        }))
        .sort((a, b) => b.sales1 - a.sales1 || b.sales0 - a.sales0);

    // fornecedores externos (período 2)
    const supMap = new Map();
    for (const it of items.filter(i => i.period === 'P2' && !i.supplierInternal)) {
        const f = supMap.get(it.supplier) || { supplier: it.supplier, sales: 0, profit: 0, lostProfit: 0, _products: new Set() };
        f.sales += it.sales;
        f.profit += it.profit;
        f.lostProfit += it.lostProfit;
        f._products.add(it.product);
        supMap.set(it.supplier, f);
    }
    const suppliers = [...supMap.values()]
        .map(({ _products, ...f }) => ({
            ...f,
            items: _products.size,
            share: bySupplierTotal.has(key('P2', f.supplier)) ? m(f.sales, bySupplierTotal.get(key('P2', f.supplier)).sales) : 0,
        }))
        .sort((a, b) => b.sales - a.sales);

    return {
        periods,
        items,
        origins,
        categories,
        suppliers,
        recurring: [...inP1].filter(p => inP2.has(p)).length,
        itemsP2: inP2.size,
    };
}

module.exports = { analyzeValidity };
