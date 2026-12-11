'use strict';

/**
 * @fileoverview Análise de Estoque (relatório em fila, Excel + PDF) — a parte
 * de regra, sem banco nem arquivo. Porte de `motor/estoque.py` da ferramenta
 * Python: `preparar`, `alocar_validade`, `classificar`, `_hist_preparar`,
 * `comparar`, `preparar_outros` e `_resumo`. Mesmas regras, mesmos textos.
 *
 * Um item (linha do estoque de hoje, local LOJA) depois de passar por aqui:
 *
 * ```
 * { store, storeName, product, description, n1, n2, n3,
 *   stock, reserved, dailySales, cost, lastSale, lastReceipt, purchaseStatus,
 *   shelfLife, buyer, buyerStatus, recipe, supplier, internalSupplier,
 *   // validade pelos lotes recebidos (alocateValidity)
 *   hasLot, nextExpiry, qtyExpired, qty30, qty60, qtyNoLot, daysToExpiry,
 *   daysToSell, notSoldInTime, valueExpired, value30, value60,
 *   // classificação (classifyItems)
 *   available, days, value, daysNoSale, daysSinceReceipt, excessValue,
 *   dailyCost, situation }
 * ```
 *
 * `situation` é o rótulo em português da lista `STOCK_SITUATIONS` (é o que a
 * planilha e o PDF escrevem). Datas são `AAAA-MM-DD`; ausência é `null`
 * (o NaN do pandas).
 *
 * @module modules/global/domain/acpp/report/stock-report
 */

const { num, squish } = require('../input.rules');
const { daysBetween } = require('../period.rules');
const { pyTitle, rsMil, nc, fixed } = require('./report-format');

/** Na ordem de prioridade da classificação (e das tabelas de resumo). */
const STOCK_SITUATIONS = Object.freeze([
    'Estoque negativo', 'Em ruptura (zerado com venda)', 'Próximo de ruptura', 'Excesso de estoque',
    'Sem venda (com estoque)', 'Risco de vencimento (estimado)', 'Normal',
]);

const S = Object.freeze({
    NEGATIVE: 'Estoque negativo',
    STOCKOUT: 'Em ruptura (zerado com venda)',
    NEAR: 'Próximo de ruptura',
    EXCESS: 'Excesso de estoque',
    NO_SALES: 'Sem venda (com estoque)',
    EXPIRY: 'Risco de vencimento (estimado)',
    NORMAL: 'Normal',
});

/** Limites padrão (dias de venda), os do `config.ini` do Python. */
const DEFAULT_STOCK_REPORT_LIMITS = Object.freeze({ stockout: 7, excess: 90, noSales: 30 });

const _date = v => {
    const s = String(v ?? '').trim();
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};
/** Número ou `null` (o `pd.to_numeric(errors='coerce')` sem `fillna`). */
const _numOrNull = v => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

/**
 * Fornecedor como o Python escreve: `str.title()`, vazio vira
 * "(sem fornecedor)" e empresa da rede vira "Peg Pese X (interno)".
 */
function supplierName(raw, internal) {
    let s = pyTitle(squish(raw));
    if (s === '') s = '(sem fornecedor)';
    return internal ? `Peg Pese ${s} (interno)` : s;
}

// ---------------------------------------------------------------- preparar
/**
 * Linhas do Oracle (chaves MAIÚSCULAS) da foto de hoje → itens. `preparar`.
 * @param {object[]} rows
 */
function prepareStockItems(rows) {
    return rows.map(r => {
        const internal = squish(r.FORN_INTERNO) === 'S';
        return {
            store: Math.trunc(num(r.NROEMPRESA)),
            storeName: squish(r.LOJA),
            product: Math.trunc(num(r.SEQPRODUTO)),
            description: squish(r.PRODUTO),
            n1: squish(r.N1),
            n2: squish(r.N2),
            n3: squish(r.N3),
            stock: num(r.ESTQ),
            reserved: num(r.RESERVA),
            dailySales: num(r.VDADIA),
            cost: num(r.CUSTO),
            lastSale: _date(r.DTAULTVENDA),
            lastReceipt: _date(r.DTAULTENTRADA),
            purchaseStatus: squish(r.STATUSCOMPRA),
            shelfLife: _numOrNull(r.PRAZO),
            buyer: pyTitle(squish(r.COMPRADOR)),
            buyerStatus: squish(r.COMP_STATUS),
            recipe: squish(r.RECEITA),
            supplier: supplierName(r.FORNECEDOR, internal),
            internalSupplier: internal,
        };
    });
}

// ---------------------------------------------------------------- validade
const VALIDITY_DEFAULTS = Object.freeze({
    hasLot: false, nextExpiry: null, qtyExpired: 0, qty30: 0, qty60: 0, qtyNoLot: 0,
    daysToExpiry: null, daysToSell: null, notSoldInTime: false, valueExpired: 0, value30: 0, value60: 0,
});

/**
 * Mesma lógica do Consinco (`alocar_validade`): o que já saiu é dos lotes
 * que vencem primeiro; o estoque que sobrou fica com os lotes de validade
 * mais distante. Só entra o que vence de hoje em diante.
 *
 * @param {object[]} items - de `prepareStockItems`
 * @param {object[]} lots - NROEMPRESA, SEQPRODUTO, VALIDADE, QTD
 * @param {string} today - `AAAA-MM-DD`
 * @returns {object[]} itens com os campos de validade
 */
function allocateValidity(items, lots, today) {
    const groups = new Map();
    for (const l of lots || []) {
        const validity = _date(l.VALIDADE);
        const qty = num(l.QTD);
        if (!validity || !(qty > 0) || validity < today) continue;
        const key = `${Math.trunc(num(l.NROEMPRESA))}|${Math.trunc(num(l.SEQPRODUTO))}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ validity, qty });
    }
    for (const g of groups.values()) g.sort((a, b) => (a.validity < b.validity ? 1 : a.validity > b.validity ? -1 : 0));

    return items.map(it => {
        const out = { ...it, ...VALIDITY_DEFAULTS };
        const g = it.stock > 0 ? groups.get(`${it.store}|${it.product}`) : undefined;
        if (g) {
            let rest = it.stock;
            out.hasLot = true;
            let next = null;
            for (const { validity, qty } of g) {
                if (rest <= 0) break;
                const use = Math.min(rest, qty);
                rest -= use;
                next = validity;
                const days = daysBetween(today, validity);
                if (days < 0) out.qtyExpired += use;
                else if (days <= 30) out.qty30 += use;
                else if (days <= 60) out.qty60 += use;
            }
            out.nextExpiry = next;
            out.qtyNoLot = Math.max(rest, 0);
        }
        out.daysToExpiry = out.nextExpiry ? daysBetween(today, out.nextExpiry) : null;
        out.daysToSell = out.qty30 > 0 && it.dailySales > 0 ? out.qty30 / it.dailySales : null;
        out.notSoldInTime = out.qty30 > 0
            && (it.dailySales <= 0 || (out.daysToSell !== null && out.daysToExpiry !== null && out.daysToSell > out.daysToExpiry));
        out.valueExpired = out.qtyExpired * it.cost;
        out.value30 = out.qty30 * it.cost;
        out.value60 = out.qty60 * it.cost;
        return out;
    });
}

// ---------------------------------------------------------------- classificar
/**
 * `classificar`: situação de cada item, valor, excesso e venda/dia a custo.
 * Zerados sem venda recente (fora de linha) saem da análise.
 *
 * @param {object[]} items - com os campos de validade
 * @param {{stockout:number, excess:number, noSales:number}} limits
 * @param {string} today
 */
function classifyItems(items, limits, today) {
    const { stockout, excess, noSales } = limits;
    const out = [];
    for (const it of items) {
        const available = it.stock > 0 ? Math.max(it.stock - it.reserved, 0) : it.stock;
        const days = it.dailySales > 0 ? available / it.dailySales : null;
        const value = it.stock > 0 ? it.stock * it.cost : 0;
        const daysNoSale = it.lastSale ? daysBetween(it.lastSale, today) : null;
        const daysSinceReceipt = it.lastReceipt ? daysBetween(it.lastReceipt, today) : null;

        let s;
        if (it.stock < 0) {
            s = S.NEGATIVE;
        } else if (it.stock === 0) {
            // A média do Consinco não zera quando o item para de vender: só é
            // ruptura se vendeu de verdade nos últimos dias (mesmo limite do sem venda).
            const sold = it.lastSale !== null && daysNoSale <= noSales;
            s = it.dailySales > 0 && sold ? S.STOCKOUT : S.NORMAL;
        } else if (it.dailySales <= 0 || it.lastSale === null || daysNoSale > noSales) {
            s = S.NO_SALES;
        } else if (days < stockout) {
            s = S.NEAR;
        } else if (!it.hasLot && it.shelfLife !== null && it.shelfLife > 0 && days > it.shelfLife) {
            s = S.EXPIRY;
        } else if (days > excess) {
            s = S.EXCESS;
        } else {
            s = S.NORMAL;
        }
        if (it.stock === 0 && s === S.NORMAL) continue;

        let excessValue = 0;
        if ((s === S.EXCESS || s === S.EXPIRY) && days !== null && days > excess) {
            excessValue = Math.max((available - excess * it.dailySales) * it.cost, 0);
        }
        if (s === S.NO_SALES) excessValue = value;

        out.push({
            ...it,
            available,
            days,
            value,
            daysNoSale,
            daysSinceReceipt,
            excessValue,
            dailyCost: it.dailySales * it.cost,
            situation: s,
        });
    }
    return out;
}

// ---------------------------------------------------------------- outros locais
/**
 * `preparar_outros`: saldos fora do local LOJA (troca, produção...). Só
 * informativo — não entra em nenhum cálculo.
 * @param {object[]|null} rows
 */
function prepareOtherLocations(rows) {
    return (rows || []).map(r => {
        const qty = num(r.QTD);
        const cost = num(r.CUSTO);
        const supplier = pyTitle(squish(r.FORNECEDOR));
        return {
            store: Math.trunc(num(r.NROEMPRESA)),
            storeName: squish(r.LOJA),
            product: Math.trunc(num(r.SEQPRODUTO)),
            description: squish(r.PRODUTO),
            location: squish(r.LOCAL).toUpperCase(),
            qty,
            cost,
            value: qty * cost,
            n1: squish(r.N1),
            n2: squish(r.N2),
            buyer: pyTitle(squish(r.COMPRADOR)),
            supplier: supplier === '' ? '(sem fornecedor)' : supplier,
        };
    });
}

// ---------------------------------------------------------------- comparação
/**
 * `_hist_preparar`: estoque de uma data (linhas da consulta de histórico).
 * @param {object[]} rows - NROEMPRESA, SEQPRODUTO, QTD, ENTRADAS, CUSTO + atributos
 */
function prepareHistory(rows) {
    return rows.map(r => {
        const internal = squish(r.FORN_INTERNO) === 'S';
        return {
            store: Math.trunc(num(r.NROEMPRESA)),
            product: Math.trunc(num(r.SEQPRODUTO)),
            qty: num(r.QTD),
            entries: num(r.ENTRADAS),
            cost: num(r.CUSTO),
            storeName: squish(r.LOJA),
            description: squish(r.PRODUTO),
            n1: squish(r.N1),
            n2: squish(r.N2),
            buyer: pyTitle(squish(r.COMPRADOR)),
            supplier: supplierName(r.FORNECEDOR, internal),
            internalSupplier: internal,
        };
    });
}

const ATTRS = ['storeName', 'description', 'n1', 'n2', 'buyer', 'supplier', 'internalSupplier'];

/**
 * `comparar`: estoque nas datas 1 e 2, variação do valor aberta em
 * quantidade e custo. Custo que falta numa data é o da outra.
 *
 * Linha: store, product, + atributos, q1, q2, c1, c2, entries, v1, v2, dv,
 * effQty, effCost, entriesValue. Ordem: loja e produto (o `merge` outer do
 * pandas ordena as chaves).
 *
 * @param {object[]} h1 - `prepareHistory` da data 1
 * @param {object[]} h2 - `prepareHistory` da data 2 (com as entradas do período)
 */
function compareDates(h1, h2) {
    const rows = new Map();
    const get = (r) => {
        const key = `${r.store}|${r.product}`;
        let c = rows.get(key);
        if (!c) {
            c = { store: r.store, product: r.product, q1: 0, q2: 0, c1: 0, c2: 0, entries: 0, attrs: null };
            rows.set(key, c);
        }
        return c;
    };
    // Atributos: os da data 2 primeiro (o `drop_duplicates` fica com o primeiro).
    for (const r of h2) {
        const c = get(r);
        c.q2 = r.qty; c.c2 = r.cost; c.entries = r.entries;
        if (!c.attrs) c.attrs = r;
    }
    for (const r of h1) {
        const c = get(r);
        c.q1 = r.qty; c.c1 = r.cost;
        if (!c.attrs) c.attrs = r;
    }
    const out = [];
    for (const c of rows.values()) {
        const c1 = c.c1 > 0 ? c.c1 : c.c2;
        const c2 = c.c2 > 0 ? c.c2 : c.c1;
        const q1 = Math.max(c.q1, 0);
        const q2 = Math.max(c.q2, 0);
        const v1 = q1 * c1;
        const v2 = q2 * c2;
        if (v1 === 0 && v2 === 0 && c.entries === 0) continue;
        const attrs = Object.fromEntries(ATTRS.map(a => [a, c.attrs[a]]));
        out.push({
            store: c.store, product: c.product, ...attrs,
            q1: c.q1, q2: c.q2, c1, c2, entries: c.entries,
            v1, v2, dv: v2 - v1,
            effQty: (q2 - q1) * c1,
            effCost: q2 * (c2 - c1),
            entriesValue: c.entries * c2,
        });
    }
    out.sort((a, b) => a.store - b.store || a.product - b.product);
    return out;
}

// ---------------------------------------------------------------- textos
const sum = (list, f) => list.reduce((s, x) => s + (f(x) || 0), 0);
/** `f'{n:,}'.replace(',', '.')` — inteiro com ponto de milhar. */
const intBr = n => fixed(n, 0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
/** Ordenação estável, decrescente por `f`. */
const byDesc = (list, f) => [...list].sort((a, b) => f(b) - f(a));

/**
 * `_resumo`: a frase do estoque total e um item por situação que apareceu.
 * @param {object[]} items - classificados
 * @param {{stockout:number, excess:number, noSales:number}} limits
 * @returns {{lead: string, topics: [string, string][]}}
 */
function stockSummary(items, limits) {
    const pos = items.filter(d => d.stock > 0);
    const total = sum(pos, d => d.value);
    const cdia = sum(items.filter(d => d.dailySales > 0), d => d.dailyCost);
    const coverage = cdia > 0 ? total / cdia : null;
    const lead = `O estoque analisado vale ${rsMil(total)} a preço de custo, em ${intBr(pos.length)} itens com saldo`
        + (coverage ? `, o que cobre cerca de ${fixed(coverage, 0)} dias de venda.` : '.');

    const of = s => items.filter(d => d.situation === s);
    const topics = [];

    const exc = of(S.EXCESS);
    if (exc.length) {
        const top = byDesc(exc, d => d.excessValue).slice(0, 3);
        const recent = exc.filter(d => d.daysSinceReceipt !== null && d.daysSinceReceipt <= 7).length;
        topics.push([S.EXCESS,
            `${exc.length} itens com mais de ${limits.excess} dias de estoque; `
            + `o que passa desse limite soma ${rsMil(sum(exc, d => d.excessValue))}. Maiores: `
            + top.map(r => nc(r.description, r.product)
                + (r.daysSinceReceipt !== null ? ` (última entrada há ${r.daysSinceReceipt} dias)` : '')).join('; ')
            + '.'
            + (recent ? ` ${recent} desses itens tiveram entrada nos últimos 7 dias (mercadoria recém-recebida).` : '')]);
    }
    const sg = of(S.NO_SALES);
    if (sg.length) {
        topics.push([S.NO_SALES, `${sg.length} itens com estoque e sem vender há mais de ${limits.noSales} dias (ou sem venda média), `
            + `somando ${rsMil(sum(sg, d => d.value))} parados.`]);
    }
    const rup = items.filter(d => d.situation === S.STOCKOUT || d.situation === S.NEAR);
    if (rup.length) {
        topics.push(['Ruptura', `${of(S.STOCKOUT).length} itens estão zerados e venderam nos últimos ${limits.noSales} dias, e `
            + `${of(S.NEAR).length} têm menos de ${limits.stockout} dias de estoque. `
            + `Juntos, vendem cerca de ${rsMil(sum(rup, d => d.dailyCost))} por dia a preço de custo.`]);
    }
    const neg = of(S.NEGATIVE);
    if (neg.length) {
        const produced = neg.filter(d => d.recipe === 'Produzido').length;
        const input = neg.filter(d => d.recipe === 'Insumo').length;
        const bought = neg.length - produced - input;
        const parts = [];
        if (bought) parts.push(`${bought} de compra (nota de entrada ou transferência não lançada, ou erro de embalagem)`);
        if (produced) parts.push(`${produced} produzidos na loja (têm receita: produção não apontada)`);
        if (input) parts.push(`${input} usados como insumo de receita (produção baixou mais do que entrou)`);
        topics.push([S.NEGATIVE, `${neg.length} itens com saldo negativo no sistema (saída maior que a entrada registrada): `
            + `${parts.join('; ')}.`]);
    }
    const rv = of(S.EXPIRY);
    if (rv.length) {
        topics.push([S.EXPIRY, `${rv.length} itens sem data de validade informada no recebimento têm mais dias de estoque do que o prazo de validade do cadastro do produto `
            + `(${rsMil(sum(rv, d => d.value))} em estoque). É uma estimativa: para esses itens não há data de vencimento registrada na conferência.`]);
    }
    return { lead, topics };
}

module.exports = {
    STOCK_SITUATIONS,
    STOCK_SITUATION: S,
    DEFAULT_STOCK_REPORT_LIMITS,
    supplierName,
    prepareStockItems,
    allocateValidity,
    classifyItems,
    prepareOtherLocations,
    prepareHistory,
    compareDates,
    stockSummary,
};
