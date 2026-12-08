'use strict';

/**
 * @fileoverview Preço e margem — fórmulas do Simulador de Preços (iguais às do Consinco).
 *
 *   Custo Líquido = soma dos componentes de custo, com sinal
 *   T             = (ICMS + Outros Impostos + Desp. Operacional + Comissão) / 100
 *   Margem %      = (Preço × (1 − T) − Custo Líquido) / Preço × 100
 *   Preço         = Custo Líquido / (1 − T − Margem)
 *
 * Cálculo reverso (quanto o fornecedor pode cobrar): Custo Líquido máximo =
 * Preço × (1 − T − m); os impostos da nota (IPI, ST, créditos...) acompanham o
 * Custo NF na proporção atual.
 *
 * @module modules/global/domain/acpp/price.rules
 */

const { round, num } = require('./input.rules');

/** [campo, sinal, tipo]: `nf` = o próprio custo NF; `p` = proporcional ao NF; `''` = fixo. */
const COST_COMPONENTS = Object.freeze([
    ['custo_nf', +1, 'nf'], ['cbs', +1, 'p'], ['ibs_uf', +1, 'p'], ['ibs_mun', +1, 'p'], ['imp_seletivo', +1, 'p'],
    ['ipi', +1, 'p'], ['icms_st', +1, 'p'], ['desp_nf', +1, 'p'], ['cred_cbs_ibs', -1, 'p'], ['cred_icms', -1, 'p'],
    ['cred_icms_antecip', -1, 'p'], ['cred_piscofins', -1, 'p'], ['cred_ipi', -1, 'p'], ['despesas', +1, ''],
    ['compror', +1, ''], ['verba_bonif', -1, ''], ['verba_acresc', +1, ''], ['descontos', -1, ''],
]);

const RATE_FIELDS = Object.freeze(['per_icms', 'per_outros_imp', 'per_desp_oper', 'per_comissao']);

const TEXT_FIELDS = new Set(['nomereduzido', 'metodoprecificacao', 'statusvenda']);

/**
 * Linha do Oracle (chaves MAIÚSCULAS) → objeto com chaves minúsculas, números
 * já convertidos, texto aparado e preço vazio como `null` (igual ao Simulador).
 */
function normalizeSimulationRow(row) {
    const o = {};
    for (const [k, v] of Object.entries(row || {})) {
        const key = k.toLowerCase();
        if (TEXT_FIELDS.has(key)) o[key] = String(v ?? '').trim();
        else if (key.startsWith('preco')) o[key] = v === null || v === undefined || v === '' ? null : num(v);
        else o[key] = num(v);
    }
    return o;
}

function netCost(o) {
    return COST_COMPONENTS.reduce((s, [k, sign]) => s + sign * (o[k] || 0), 0);
}

function rateT(o) {
    return RATE_FIELDS.reduce((s, k) => s + (o[k] || 0), 0) / 100;
}

/** Margem % de vender a `price`; `null` sem preço. */
function marginAt(price, cl, t) {
    return price && price > 0 ? ((price * (1 - t) - cl) / price) * 100 : null;
}

/** Preço para a margem `m` (%); `null` se a margem for inviável (1 − T − m ≤ 0). */
function priceForMargin(m, cl, t) {
    const d = 1 - t - m / 100;
    return d > 0 ? cl / d : null;
}

/**
 * Custo líquido e custo NF máximos para vender a `price` com margem `m`.
 * @returns {{maxNetCost:number, maxInvoiceCost:number}}
 */
function reverseCost(o, price, m, proportional = true) {
    const t = rateT(o);
    const maxNetCost = price * (1 - t - m / 100);
    const nf0 = o.custo_nf || 0;
    let fixed = 0, k = 0;
    for (const [field, sign, type] of COST_COMPONENTS) {
        if (type === 'nf') continue;
        const v = sign * (o[field] || 0);
        if (proportional && type === 'p' && nf0 > 0) k += v / nf0;
        else fixed += v;
    }
    return { maxNetCost, maxInvoiceCost: (maxNetCost - fixed) / (1 + k) };
}

/**
 * Os 18 componentes do custo, na ordem do Consinco, para a tela editar e
 * recalcular sozinha: `sign` +1 soma, −1 abate; `kind` `nf` é o próprio custo
 * NF, `p` acompanha o NF (impostos da nota) e `''` é valor fixo.
 */
function toCostComponents(o) {
    return COST_COMPONENTS.map(([key, sign, kind]) => ({ key, sign, kind, value: round(o[key] || 0, 6) }));
}

/** Embalagens da família → `{quantity, name}`, sem repetir quantidade. */
function toPackages(rows) {
    const seen = new Set();
    const out = [];
    for (const r of rows) {
        const quantity = num(r.QTDEMBALAGEM);
        if (!(quantity > 0) || seen.has(quantity)) continue;
        seen.add(quantity);
        out.push({ quantity, name: String(r.EMBALAGEM ?? '').trim() });
    }
    return out;
}

/**
 * Resposta da simulação (porte de `consultas.py:simular_preco`).
 *
 * @param {object} o - linha normalizada (`normalizeSimulationRow`)
 * @param {{product:number, description:string, store:number, pack:number,
 *          price?:number|null, targetMargin?:number|null}} ctx
 */
function toPriceSimulation(o, { product, description, store, pack, price = null, targetMargin = null }) {
    const cl = netCost(o), t = rateT(o);
    const regular = o.preco_normal || 0, promo = o.preco_promoc || 0, registered = o.per_margem_cadastro || 0;

    const out = {
        product,
        description,
        store: o.nomereduzido || store,
        pack,
        invoice_cost: round(o.custo_nf, 4),
        net_cost: round(cl, 4),
        consinco_net_cost: round(o.custo_liquido_bd, 4),
        pricing_method: o.metodoprecificacao || '',
        components: toCostComponents(o),
        rates_pct: {
            icms: round(o.per_icms, 4),
            other_taxes: round(o.per_outros_imp, 4),
            operating_expense: round(o.per_desp_oper, 4),
            commission: round(o.per_comissao, 4),
            total: round(t * 100, 4),
        },
        regular_price: regular ? round(regular) : null,
        regular_price_margin_pct: round(marginAt(regular, cl, t)),
        promo_price: promo ? round(promo) : null,
        promo_price_margin_pct: promo ? round(marginAt(promo, cl, t)) : null,
        registered_margin_pct: round(registered, 4),
        price_for_registered_margin: round(priceForMargin(registered, cl, t)),
        break_even_price: round(priceForMargin(0, cl, t)),
        sale_status: o.statusvenda || '',
    };
    if (price !== null && price !== undefined) {
        out.at_given_price = { price: round(price), margin_pct: round(marginAt(price, cl, t)) };
    }
    if (targetMargin !== null && targetMargin !== undefined) {
        out.for_target_margin = { margin_pct: round(targetMargin), price: round(priceForMargin(targetMargin, cl, t)) };
    }
    if (price !== null && price !== undefined && targetMargin !== null && targetMargin !== undefined) {
        const r = reverseCost(o, price, targetMargin);
        out.reverse_calculation = {
            price: round(price),
            margin_pct: round(targetMargin),
            max_net_cost: round(r.maxNetCost, 4),
            max_invoice_cost: round(r.maxInvoiceCost, 4),
            feasible: r.maxInvoiceCost > 0,
            note: 'Impostos da nota (IPI, ST, despesas NF, créditos) acompanham o Custo NF na proporção atual.',
        };
    }
    return out;
}

const COMPETITOR_PRICE_TYPES = { N: 'Normal', P: 'Promoção' };

/**
 * Preços de concorrentes ativos, convertidos para a embalagem pedida, com a
 * margem que teríamos vendendo a cada preço com o custo atual.
 *
 * @param {object[]} rows - CONCORRENTE, DTAPESQUISA, DTAVALIDADE, TIPO, PRECO, QTDEMBPRECO
 * @param {object} o      - linha de simulação normalizada
 * @param {{product:number, description:string, store:number, pack:number}} ctx
 */
function toCompetitorPrices(rows, o, { product, description, store, pack }) {
    const cl = netCost(o), t = rateT(o);
    const competitors = rows.map(r => {
        const p = (num(r.PRECO) / (num(r.QTDEMBPRECO) || 1)) * pack;
        const type = String(r.TIPO ?? '').trim();
        return {
            competitor: String(r.CONCORRENTE ?? '').trim(),
            surveyed_at: r.DTAPESQUISA ?? null,
            valid_until: r.DTAVALIDADE ?? null,
            type: COMPETITOR_PRICE_TYPES[type] || type,
            price: round(p),
            /** Embalagem em que o preço foi pesquisado (o `price` já vem convertido para `pack`). */
            surveyed_pack: num(r.QTDEMBPRECO) || 1,
            our_margin_at_this_price_pct: round(marginAt(p, cl, t)),
        };
    });
    const regular = o.preco_normal || 0;
    return {
        product,
        description,
        store: o.nomereduzido || store,
        pack,
        our_regular_price: regular ? round(regular) : null,
        our_margin_pct: round(marginAt(regular, cl, t)),
        competitors,
        note: competitors.length
            ? 'Somente pesquisas dentro da validade.'
            : 'Nenhum preço de concorrente ativo para este produto nesta loja.',
    };
}

module.exports = {
    COST_COMPONENTS,
    normalizeSimulationRow,
    netCost,
    rateT,
    marginAt,
    priceForMargin,
    reverseCost,
    toCostComponents,
    toPackages,
    toPriceSimulation,
    toCompetitorPrices,
};
