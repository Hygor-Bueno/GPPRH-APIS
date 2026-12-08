'use strict';

/**
 * @fileoverview Decomposição exata da variação da margem (lucratividade ÷ venda
 * líquida) entre dois períodos — a "ponte da margem" do relatório de
 * Lucratividade. Porte fiel de `motor/decomposicao.py`.
 *
 * Em cascata: canal → categoria → nível 2 → produto → oferta/preço normal. Em
 * cada nível, o efeito de mix mede quanto a troca de participação entre os
 * irmãos mexeu na margem do pai. Nas folhas (produto × oferta) que venderam
 * nos dois períodos, a variação da própria margem é aberta em custo, preço,
 * imposto e outros. O resíduo numérico vai para "outros", então a soma dos
 * 9 efeitos é exatamente margem P2 − margem P1 (B2B fica de fora e é
 * mostrado à parte).
 *
 * Efeitos são frações da margem (×100 = pontos percentuais).
 *
 * @module modules/global/domain/acpp/report/margin-bridge
 */

const {
    LEVELS, MIX_EFFECT, EFFECTS, EFFECT_GROUPS, EPS, VAL_MIN,
    PROMO_OFFER, PROMO_NORMAL, CHANNEL_B2B, REPORT_CHANNEL_NAMES, ALERT_TYPES,
} = require('./report.constants');

const VALUES = Object.freeze(['qty', 'sales', 'cost', 'tax', 'profit', 'promoSales', 'expense', 'docs']);
const SEP = '\u0001';

const sum = (list, f) => list.reduce((acc, x) => acc + f(x), 0);
const div = (a, b) => (Math.abs(b) > EPS ? a / b : 0);
const sign = x => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** Compara como o Python/pandas (ordem de código, números como números). */
function cmp(a, b) {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    const x = String(a);
    const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Soma `fields` das linhas agrupadas por `keyOf`. Devolve `Map<chave, {rows, ...somas}>`.
 * @template T
 * @param {T[]} rows
 * @param {(r:T) => string} keyOf
 * @param {readonly string[]} fields
 */
function sumBy(rows, keyOf, fields) {
    const out = new Map();
    for (const r of rows) {
        const k = keyOf(r);
        let g = out.get(k);
        if (!g) {
            g = { rows: [] };
            for (const f of fields) g[f] = 0;
            out.set(k, g);
        }
        g.rows.push(r);
        for (const f of fields) g[f] += r[f];
    }
    return out;
}

/**
 * Uma folha por canal × N1 × N2 × produto × (oferta|normal), com `*0`
 * (período 1) e `*1` (período 2). Ordenadas pela chave.
 * @param {import('./report-data').SalesRow[]} sales
 */
function buildLeaves(sales) {
    const map = new Map();
    for (const r of sales) {
        const key = LEVELS.map(k => r[k]).join(SEP);
        let leaf = map.get(key);
        if (!leaf) {
            leaf = { channel: r.channel, n1: r.n1, n2: r.n2, product: r.product, promo: r.promo };
            for (const v of VALUES) { leaf[`${v}0`] = 0; leaf[`${v}1`] = 0; }
            map.set(key, leaf);
        }
        const s = r.period === 'P1' ? '0' : '1';
        for (const v of VALUES) leaf[`${v}${s}`] += r[v];
    }
    return [...map.values()].sort((a, b) => {
        for (const k of LEVELS) {
            const c = cmp(a[k], b[k]);
            if (c) return c;
        }
        return 0;
    });
}

/**
 * Decompõe a variação da margem nas folhas recebidas (normalmente sem B2B).
 * Devolve cópias das folhas com os 9 efeitos e `total`.
 * @param {object[]} input - saída de `buildLeaves`
 */
function decompose(input) {
    const L = input.map(l => {
        const c = { ...l, total: 0 };
        for (const e of EFFECTS) c[e] = 0;
        return c;
    });
    const V0T = sum(L, l => l.sales0);
    const V1T = sum(L, l => l.sales1);
    if (V0T <= EPS || V1T <= EPS) return L;
    const L0T = sum(L, l => l.profit0);
    const L1T = sum(L, l => l.profit1);

    // ativo = o nó e todos os ancestrais venderam nos dois períodos (só esses são abertos)
    const activeParent = L.map(() => true);
    LEVELS.forEach((level, d) => {
        const gKey = l => LEVELS.slice(0, d + 1).map(k => l[k]).join(SEP);
        const pKey = l => LEVELS.slice(0, d).map(k => l[k]).join(SEP);
        const fields = ['sales0', 'sales1', 'profit0', 'profit1'];
        const groups = sumBy(L, gKey, fields);
        const parents = d ? sumBy(L, pKey, fields) : null;
        const total = { sales0: V0T, sales1: V1T, profit0: L0T, profit1: L1T };

        // base de rateio do efeito do nó entre as folhas dele
        const has1Of = g => g.sales1 >= VAL_MIN;
        const shareBase = L.map(l => (has1Of(groups.get(gKey(l))) ? Math.max(l.sales1, 0) : Math.max(l.sales0, 0)));
        const baseSum = new Map();
        L.forEach((l, i) => { const k = gKey(l); baseSum.set(k, (baseSum.get(k) || 0) + shareBase[i]); });

        const nextActive = [];
        L.forEach((l, i) => {
            const g = groups.get(gKey(l));
            const P = parents ? parents.get(pKey(l)) : total;
            const { sales0: v0, sales1: v1, profit0: l0, profit1: l1 } = g;
            const { sales0: V0p, sales1: V1p, profit0: L0p } = P;
            const has0 = v0 >= VAL_MIN;
            const has1 = v1 >= VAL_MIN;
            const M0p = V0p > EPS ? L0p / V0p : 0;
            const m0 = has0 ? l0 / v0 : has1 ? l1 / v1 : 0;
            const w0 = has0 && V0p > EPS ? v0 / V0p : 0;
            const w1 = V1p > EPS ? v1 / V1p : 0;
            let mix = (w1 - w0) * (m0 - M0p);
            if (!has0 && V0p > EPS) mix += -l0 / V0p;
            if (!has1 && V1p > EPS) mix += l1 / V1p;
            const contrib = activeParent[i] ? (V1p / V1T) * mix : 0;
            const sb = baseSum.get(gKey(l));
            const share = sb > 0 ? shareBase[i] / sb : 1 / g.rows.length;
            l[MIX_EFFECT[level]] += contrib * share;
            nextActive[i] = activeParent[i] && has0 && has1;
        });
        nextActive.forEach((a, i) => { activeParent[i] = a; });
    });

    // efeitos de taxa nas folhas ativas
    L.forEach((l, i) => {
        const active = activeParent[i];
        const rated = active && l.qty0 > 0 && l.qty1 > 0;
        const v0 = l.sales0;
        const v1 = l.sales1;
        const dm = active ? l.profit1 / (v1 > EPS ? v1 : 1) - l.profit0 / (v0 > EPS ? v0 : 1) : 0;
        const q0 = l.qty0 > 0 ? l.qty0 : 1;
        const q1 = l.qty1 > 0 ? l.qty1 : 1;
        const u0 = v0 / q0;
        const u1 = v1 / q1;
        const k0 = l.cost0 / q0;
        const k1 = l.cost1 / q1;
        const nz = x => (x !== 0 ? x : 1);
        const ec = rated ? -(k1 - k0) / nz(u1) : 0;
        const ep = rated ? -k0 * (1 / nz(u1) - 1 / nz(u0)) : 0;
        const et = rated ? -(l.tax1 / (v1 > EPS ? v1 : 1) - l.tax0 / (v0 > EPS ? v0 : 1)) : 0;
        const eo = dm - ec - ep - et;
        const weight = v1 / V1T;
        l.cost = weight * ec;
        l.price = weight * ep;
        l.tax = weight * et;
        l.other = weight * eo;
    });

    // resíduo numérico vai para "outros"
    const target = L1T / V1T - L0T / V0T;
    const resid = target - sum(L, l => sum(EFFECTS, e => l[e]));
    const bSum = sum(L, l => Math.max(l.sales1, 0));
    if (bSum > 0) L.forEach(l => { l.other += (resid * Math.max(l.sales1, 0)) / bSum; });
    L.forEach(l => { l.total = sum(EFFECTS, e => l[e]); });
    return L;
}

/**
 * Separa o B2B, decompõe a operação recorrente e calcula os totais.
 * @param {import('./report-data').SalesRow[]} sales
 */
function analyzeMargin(sales) {
    const all = buildLeaves(sales);
    const b2b = all.filter(l => l.channel === CHANNEL_B2B);
    const recurring = decompose(all.filter(l => l.channel !== CHANNEL_B2B));

    const block = list => {
        const s0 = sum(list, l => l.sales0);
        const s1 = sum(list, l => l.sales1);
        const p0 = sum(list, l => l.profit0);
        const p1 = sum(list, l => l.profit1);
        return { sales0: s0, sales1: s1, profit0: p0, profit1: p1, margin0: div(p0, s0), margin1: div(p1, s1) };
    };
    const totals = { all: block(all), recurring: block(recurring), b2b: block(b2b) };
    totals.effects = Object.fromEntries(EFFECTS.map(e => [e, sum(recurring, l => l[e])]));

    // oferta × preço normal (operação recorrente)
    const promo = {};
    for (const k of [PROMO_OFFER, PROMO_NORMAL]) {
        const list = recurring.filter(l => l.promo === k);
        promo[k] = {
            sales0: sum(list, l => l.sales0), sales1: sum(list, l => l.sales1),
            profit0: sum(list, l => l.profit0), profit1: sum(list, l => l.profit1),
            promoSales0: sum(list, l => l.promoSales0), promoSales1: sum(list, l => l.promoSales1),
        };
    }
    const r = totals.recurring;
    const of = promo[PROMO_OFFER];
    const no = promo[PROMO_NORMAL];
    const w0p = div(of.sales0, r.sales0);
    const w1p = div(of.sales1, r.sales1);
    const mp0 = div(of.profit0, of.sales0);
    const mp1 = div(of.profit1, of.sales1);
    const mn0 = div(no.profit0, no.sales0);
    const mn1 = div(no.profit1, no.sales1);
    totals.promo = {
        ...promo,
        offerShare0: w0p, offerShare1: w1p,
        offerMargin0: mp0, offerMargin1: mp1,
        normalMargin0: mn0, normalMargin1: mn1,
        /** Efeito de vender mais/menos em oferta (peso). */
        weightEffect: (w1p - w0p) * (mp0 - r.margin0) + ((1 - w1p) - (1 - w0p)) * (mn0 - r.margin0),
        /** Variação da margem do preço normal, ponderada. */
        normalRateEffect: (1 - w1p) * (mn1 - mn0),
        /** Variação da margem da oferta, ponderada. */
        offerRateEffect: w1p * (mp1 - mp0),
    };
    return { leaves: recurring, b2bLeaves: b2b, allLeaves: all, totals };
}

/**
 * Cadastro de cada produto vendido: nome, embalagem, N3, comprador e o
 * fornecedor do período mais recente em que vendeu.
 * @param {import('./report-data').SalesRow[]} sales
 * @returns {Map<number, {productName:string, pack:string, n3:string, buyer:string, buyerStatus:string,
 *   supplierCode:number, supplier:string, supplierInternal:boolean}>}
 */
function productNames(sales) {
    const out = new Map();
    const ordered = [...sales.filter(r => r.period === 'P1'), ...sales.filter(r => r.period !== 'P1')];
    for (const r of ordered) {
        const p = out.get(r.product);
        if (!p) {
            out.set(r.product, {
                productName: r.productName, pack: r.pack, n3: r.n3,
                buyer: r.buyer, buyerStatus: r.buyerStatus,
                supplierCode: r.supplierCode, supplier: r.supplier, supplierInternal: r.supplierInternal,
            });
            continue;
        }
        if (r.buyer > p.buyer) p.buyer = r.buyer;
        if (r.buyerStatus > p.buyerStatus) p.buyerStatus = r.buyerStatus;
        p.supplierCode = r.supplierCode;
        p.supplier = r.supplier;
        p.supplierInternal = r.supplierInternal;
    }
    return out;
}

const PRODUCT_FIELDS = Object.freeze([
    'qty0', 'qty1', 'sales0', 'sales1', 'profit0', 'profit1', 'cost0', 'cost1', 'promoSales0', 'promoSales1',
    ...EFFECTS, 'total',
]);

/** Causa principal da variação de um produto (texto da coluna "Causa"). */
function productCause(p, V0R, V1R) {
    if (p.sales0 < VAL_MIN && p.sales1 >= VAL_MIN) return 'Começou a vender no período 2';
    if (p.sales1 < VAL_MIN && p.sales0 >= VAL_MIN) return 'Deixou de vender';
    const volume = (p.sales1 / V1R) > (V0R ? p.sales0 / V0R : 0) ? 'Ganhou volume' : 'Perdeu volume';
    const parts = [
        [p.cost < 0 ? 'Custo subiu' : 'Custo caiu', p.cost],
        [p.price < 0 ? 'Preço de venda caiu' : 'Preço de venda subiu', p.price],
        [p.mix_offer < 0 ? 'Mais venda em oferta' : 'Menos venda em oferta', p.mix_offer],
        [volume, p.mix_product],
        ['Imposto/outros', p.tax + p.other],
    ];
    const s = p.total !== 0 ? sign(p.total) : -1;
    const candidates = parts.filter(([, v]) => sign(v) === s);
    if (!candidates.length) return 'Misto';
    return candidates.reduce((best, c) => (Math.abs(c[1]) > Math.abs(best[1]) ? c : best))[0];
}

/**
 * Uma linha por N1 × N2 × produto, com efeitos, cadastro, verba e causa;
 * ordenada do maior prejuízo à margem para o maior ganho.
 * @param {object[]} leaves - folhas decompostas (sem B2B)
 * @param {ReturnType<typeof productNames>} names
 * @param {Map<number, {verba0:number, verba1:number}>} [verbas]
 */
function byProduct(leaves, names, verbas = new Map()) {
    const groups = sumBy(leaves, l => [l.n1, l.n2, l.product].join(SEP), PRODUCT_FIELDS);
    const V0R = sum(leaves, l => l.sales0);
    const V1R = sum(leaves, l => l.sales1);
    const list = [...groups.values()].map(g => {
        const { rows, ...sums } = g;
        const first = rows[0];
        const vb = verbas.get(first.product) || { verba0: 0, verba1: 0 };
        const p = { n1: first.n1, n2: first.n2, product: first.product, ...sums, ...names.get(first.product), ...vb };
        p.cause = productCause(p, V0R, V1R);
        return p;
    });
    return list.sort((a, b) => a.total - b.total);
}

/**
 * Uma linha por fornecedor (loja + online): venda, lucro, margem, impacto na
 * lucratividade e o motivo principal.
 * @param {ReturnType<typeof byProduct>} products
 * @param {number} V1R - venda da operação recorrente no período 2
 */
function bySupplier(products, V1R) {
    const fields = ['sales0', 'sales1', 'profit0', 'profit1', 'verba0', 'verba1', ...EFFECTS, 'total'];
    const groups = sumBy(products, p => [p.supplierCode, p.supplier, p.supplierInternal].join(SEP), fields);
    const list = [...groups.values()].map(g => {
        const { rows, ...s } = g;
        const first = rows[0];
        const out = {
            supplierCode: first.supplierCode, supplier: first.supplier, supplierInternal: first.supplierInternal,
            ...s,
            items: rows.length,
            margin0: s.sales0 >= VAL_MIN ? s.profit0 / s.sales0 : null,
            margin1: s.sales1 >= VAL_MIN ? s.profit1 / s.sales1 : null,
            profitChange: s.profit1 - s.profit0,
            impact: s.total * V1R,
            groups: {},
        };
        for (const grp of EFFECT_GROUPS) out.groups[grp.name] = sum(grp.effects, e => s[e]);
        const sg = s.total < 0 ? -1 : 1;
        let best = EFFECT_GROUPS[0].name;
        for (const grp of EFFECT_GROUPS) {
            if (out.groups[grp.name] * sg > out.groups[best] * sg) best = grp.name;
        }
        out.reason = out.groups[best] * sg > 0 ? best : '—';
        return out;
    });
    return list.sort((a, b) => a.impact - b.impact);
}

/** Venda, participação e margem por canal (sem B2B) e o efeito "mix canal" de cada um. */
function byChannel(leaves) {
    const groups = sumBy(leaves, l => l.channel, ['sales0', 'sales1', 'profit0', 'profit1', 'mix_channel']);
    const s0 = Math.max(sum(leaves, l => l.sales0), EPS);
    const s1 = Math.max(sum(leaves, l => l.sales1), EPS);
    return [...groups.entries()]
        .map(([channel, g]) => ({
            channel,
            name: REPORT_CHANNEL_NAMES[channel] || channel,
            sales0: g.sales0, sales1: g.sales1, profit0: g.profit0, profit1: g.profit1, mix_channel: g.mix_channel,
            share0: g.sales0 / s0,
            share1: g.sales1 / s1,
            margin0: Math.abs(g.sales0) > EPS ? g.profit0 / g.sales0 : 0,
            margin1: Math.abs(g.sales1) > EPS ? g.profit1 / g.sales1 : 0,
        }))
        .sort((a, b) => b.sales1 - a.sales1);
}

/** Venda, participação, margem e efeitos por categoria N1 (sem B2B), em ordem de nome. */
function byDepartment(leaves) {
    const groups = sumBy(leaves, l => l.n1, ['sales0', 'sales1', 'profit0', 'profit1', ...EFFECTS, 'total']);
    const s0 = Math.max(sum(leaves, l => l.sales0), 1e-9);
    const s1 = Math.max(sum(leaves, l => l.sales1), 1e-9);
    return [...groups.entries()]
        .sort(([a], [b]) => cmp(a, b))
        .map(([n1, g]) => {
            const { rows, ...s } = g; // eslint-disable-line no-unused-vars
            return {
                n1,
                ...s,
                share0: s.sales0 / s0,
                share1: s.sales1 / s1,
                margin0: s.sales0 > 0 ? s.profit0 / s.sales0 : 0,
                margin1: s.sales1 > 0 ? s.profit1 / s.sales1 : 0,
            };
        });
}

/** `1234.5` → `1.234,50`. */
function brMoney(x) {
    const [i, d] = Math.abs(x).toFixed(2).split('.');
    return `${x < 0 ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}`;
}

/**
 * Alertas de cadastro: custo zerado/negativo, venda abaixo do custo (com ou sem
 * verba sell out) e família de comprador inativo. Inclui B2B.
 * @param {object[]} allLeaves - todas as folhas (com B2B)
 * @param {ReturnType<typeof productNames>} names
 * @param {Map<number, {verba0:number, verba1:number}>} [verbas]
 */
function cadastreAlerts(allLeaves, names, verbas = new Map()) {
    const groups = sumBy(allLeaves, l => String(l.product), ['sales0', 'sales1', 'profit0', 'profit1', 'cost0', 'cost1']);
    const items = [...groups.values()]
        .map(g => {
            const { rows, ...s } = g;
            const product = rows[0].product;
            return { product, ...s, ...names.get(product), ...(verbas.get(product) || { verba0: 0, verba1: 0 }) };
        })
        .sort((a, b) => a.product - b.product);

    const rows = [];
    const push = (type, period, p, description, sales, profit, verba) =>
        rows.push({ type, period, product: p.product, description, sales, profit, verba });

    for (const [period, s] of [['Período 2', '1'], ['Período 1', '0']]) {
        const sold = items.filter(p => p[`sales${s}`] > 0);
        const vals = p => [p[`sales${s}`], p[`profit${s}`], p[`verba${s}`]];
        for (const p of sold.filter(x => x[`cost${s}`] === 0)) push(ALERT_TYPES.zeroCost, period, p, p.productName, ...vals(p));
        for (const p of sold.filter(x => x[`cost${s}`] < 0)) push(ALERT_TYPES.negativeCost, period, p, p.productName, ...vals(p));
        for (const p of sold.filter(x => x[`profit${s}`] / x[`sales${s}`] < 0)) {
            const [v, l, verba] = vals(p);
            if (verba > 0) {
                const m = ((l + verba) / v) * 100;
                push(ALERT_TYPES.negativeMarginVerba, period, p,
                    `${p.productName} — teve verba sell out de R$ ${brMoney(verba)} no período; com a verba, margem de ${m.toFixed(1).replace('.', ',')}%`,
                    v, l, verba);
            } else {
                push(ALERT_TYPES.negativeMargin, period, p, p.productName, v, l, 0);
            }
        }
    }
    for (const p of items.filter(x => x.buyerStatus === 'I' && (x.sales0 > 0 || x.sales1 > 0))) {
        push(ALERT_TYPES.inactiveBuyer, 'Cadastro atual', p,
            `${p.productName} — comprador ${p.buyer || '?'} (inativo)`, p.sales1, p.profit1, p.verba1);
    }
    return rows.sort((a, b) => cmp(a.type, b.type) || -cmp(a.period, b.period) || b.sales - a.sales);
}

module.exports = {
    buildLeaves,
    decompose,
    analyzeMargin,
    productNames,
    productCause,
    byProduct,
    bySupplier,
    byChannel,
    byDepartment,
    cadastreAlerts,
    brMoney,
};
