'use strict';

/**
 * @fileoverview Preparação das linhas do Oracle para o relatório de
 * Lucratividade (ACPP). Porte de `motor/extracao.py` (`_juntar`,
 * `_separar_validade`, `preparar`, `b2b_preparar`, `extrair_verbas`).
 *
 * Funções puras: recebem as linhas cruas (chaves em MAIÚSCULAS, como o
 * oracledb devolve) e devolvem objetos com nomes em inglês.
 *
 * @module modules/global/domain/acpp/report/report-data
 */

const { num, squish, titleCase } = require('../input.rules');
const { CHANNEL_CGOS } = require('../acpp.constants');
const { PROMO_OFFER, PROMO_NORMAL, VALIDITY_TYPES } = require('./report.constants');

const SALES_KEYS = Object.freeze(['PER', 'VENC', 'CGO', 'N1', 'N2', 'N3', 'SEQPRODUTO', 'PROMO']);
const SALES_SUMS = Object.freeze(['QTD', 'VLR', 'CTOLIQ', 'IMPOSTO', 'LUCRO', 'VLRPROMOC', 'DESPESA', 'NDOC']);
const B2B_KEYS = Object.freeze(['PER', 'SEQCLIENTE', 'N1', 'NA_ANALISE']);
const B2B_SUMS = Object.freeze(['NDOC', 'VLR', 'LUCRO']);

const CHANNEL_BY_CGO = new Map(
    Object.entries(CHANNEL_CGOS).flatMap(([channel, cgos]) => cgos.map(cgo => [cgo, channel])),
);

/** Canal de venda do CGO (`pdv`, `b2b`, `ifood`, `ecommerce` ou `other`). */
function channelOf(cgo) {
    return CHANNEL_BY_CGO.get(Number(cgo)) || 'other';
}

const _isNull = v => v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));

/** Maior valor ignorando nulos (como o `max` do pandas). */
function maxOf(a, b) {
    if (_isNull(a)) return _isNull(b) ? null : b;
    if (_isNull(b)) return a;
    return b > a ? b : a;
}

/**
 * Soma linhas na mesma chave: colunas de `sums` são somadas, as demais ficam
 * com o maior valor. Mantém a ordem da primeira ocorrência de cada chave.
 * @param {object[]} rows
 * @param {readonly string[]} keys
 * @param {readonly string[]} sums
 * @returns {object[]}
 */
function groupRows(rows, keys, sums) {
    const sumSet = new Set(sums);
    const out = new Map();
    for (const r of rows) {
        const k = keys.map(c => (_isNull(r[c]) ? '\u0000' : String(r[c]).trim())).join('\u0001');
        const hit = out.get(k);
        if (!hit) {
            const copy = { ...r };
            for (const c of sums) copy[c] = num(r[c]);
            out.set(k, copy);
            continue;
        }
        for (const [c, v] of Object.entries(r)) {
            if (keys.includes(c)) continue;
            hit[c] = sumSet.has(c) ? hit[c] + num(v) : maxOf(hit[c], v);
        }
    }
    return [...out.values()];
}

/**
 * Soma a venda do DW (até ontem) com a da base produção (hoje), na mesma chave.
 * @param {object[]} dwRows
 * @param {object[]} todayRows
 * @param {'sales'|'b2b'} kind
 */
function mergeSources(dwRows, todayRows, kind) {
    if (!todayRows?.length) return dwRows || [];
    if (!dwRows?.length) return todayRows;
    const [keys, sums] = kind === 'b2b' ? [B2B_KEYS, B2B_SUMS] : [SALES_KEYS, SALES_SUMS];
    return groupRows([...dwRows, ...todayRows], keys, sums);
}

/** `" A  B "` → `"A B"`; nulo → `''`. */
const _clean = v => (_isNull(v) ? '' : squish(v));

/** Nome do fornecedor como no relatório: título; do grupo → "Peg Pese X (interno)". */
function _supplierName(name, internal) {
    const n = titleCase(_clean(name)) || '(sem fornecedor)';
    return internal ? `Peg Pese ${n} (interno)` : n;
}

/**
 * A consulta vem aberta por origem de validade (`VENC` = E/V/D/N). Devolve as
 * linhas sem essa abertura (para a análise) e o recorte de validade/vencimento
 * por período × tipo × categoria × produto.
 * @param {object[]} rows - linhas cruas de `findReportSales` (já com hoje somado)
 * @returns {{base: object[], validity: object[]}}
 */
function splitValidity(rows) {
    const keys = SALES_KEYS.filter(k => k !== 'VENC');
    const base = groupRows(
        rows.map(r => {
            const { VENC, PROMOCAO_VENC, ...rest } = r; // eslint-disable-line no-unused-vars
            return rest;
        }),
        keys,
        SALES_SUMS,
    );

    const validityRows = rows
        .filter(r => Object.prototype.hasOwnProperty.call(VALIDITY_TYPES, String(r.VENC ?? 'N').trim()))
        .map(r => {
            const internal = _clean(r.FORN_INTERNO) === 'S';
            return {
                PER: r.PER,
                TIPO: String(r.VENC).trim(),
                N1: _clean(r.N1) || '(sem n1)',
                N2: _clean(r.N2) || '(sem n2)',
                SEQPRODUTO: Math.trunc(num(r.SEQPRODUTO)),
                PRODUTO: _clean(r.PRODUTO),
                SEQFORNEC: Math.trunc(num(r.SEQFORNEC)),
                FORNECEDOR: _supplierName(r.FORNECEDOR, internal),
                FORN_INTERNO: _clean(r.FORN_INTERNO),
                PROMOCAO: _clean(r.PROMOCAO_VENC),
                QTD: num(r.QTD), VLR: num(r.VLR), CTOLIQ: num(r.CTOLIQ), LUCRO: num(r.LUCRO), NDOC: num(r.NDOC),
            };
        });
    const validity = groupRows(validityRows, ['PER', 'TIPO', 'N1', 'N2', 'SEQPRODUTO'], ['QTD', 'VLR', 'CTOLIQ', 'LUCRO', 'NDOC'])
        .map(v => ({
            period: v.PER,
            type: v.TIPO,
            n1: v.N1,
            n2: v.N2,
            product: v.SEQPRODUTO,
            productName: v.PRODUTO,
            supplierCode: v.SEQFORNEC,
            supplier: v.FORNECEDOR,
            supplierInternal: v.FORN_INTERNO === 'S',
            promotion: v.PROMOCAO,
            qty: v.QTD,
            sales: v.VLR,
            cost: v.CTOLIQ,
            profit: v.LUCRO,
            docs: v.NDOC,
        }));
    return { base, validity };
}

const _orDefault = (v, def) => (_isNull(v) || v === '' ? def : String(v));

/**
 * Linha de venda pronta para a análise.
 * @typedef {{
 *   period:'P1'|'P2', cgo:number, channel:string, n1:string, n2:string, n3:string,
 *   product:number, productName:string, pack:string, promo:'offer'|'normal',
 *   qty:number, sales:number, cost:number, tax:number, profit:number, promoSales:number, expense:number, docs:number,
 *   buyer:string, buyerStatus:string, supplierCode:number, supplier:string, supplierInternal:boolean
 * }} SalesRow
 */

/**
 * @param {object[]} baseRows - saída `base` de `splitValidity`
 * @returns {SalesRow[]}
 */
function prepareSales(baseRows) {
    return baseRows.map(r => {
        const internal = _orDefault(r.FORN_INTERNO, 'N').trim() === 'S';
        return {
            period: String(r.PER).trim(),
            cgo: Math.trunc(num(r.CGO)),
            channel: channelOf(r.CGO),
            n1: _orDefault(r.N1, '(sem n1)'),
            n2: _orDefault(r.N2, '(sem n2)'),
            n3: _orDefault(r.N3, '(sem n3)'),
            product: Math.trunc(num(r.SEQPRODUTO)),
            productName: _orDefault(r.PRODUTO, '(sem produto)'),
            pack: _orDefault(r.EMB, '(sem emb)'),
            promo: String(r.PROMO ?? 'N').trim() === 'S' ? PROMO_OFFER : PROMO_NORMAL,
            qty: num(r.QTD),
            sales: num(r.VLR),
            cost: num(r.CTOLIQ),
            tax: num(r.IMPOSTO),
            profit: num(r.LUCRO),
            promoSales: num(r.VLRPROMOC),
            expense: num(r.DESPESA),
            docs: num(r.NDOC),
            buyer: titleCase(_clean(r.COMPRADOR)),
            buyerStatus: _orDefault(r.COMP_STATUS, 'A').trim(),
            supplierCode: Math.trunc(num(r.SEQFORNEC)),
            supplier: _supplierName(r.FORNECEDOR, internal),
            supplierInternal: internal,
        };
    });
}

/**
 * Clientes B2B por período e categoria.
 * @param {object[]} rows - linhas de `findReportB2bClients` (já com hoje somado)
 */
function prepareB2b(rows) {
    return rows.map(r => ({
        period: String(r.PER).trim(),
        client: Math.trunc(num(r.SEQCLIENTE)),
        clientName: _orDefault(r.CLIENTE, '(sem nome)'),
        n1: _orDefault(r.N1, '(SEM CATEGORIA)'),
        inAnalysis: String(r.NA_ANALISE ?? '').trim() === 'S',
        docs: num(r.NDOC),
        sales: num(r.VLR),
        profit: num(r.LUCRO),
    }));
}

/**
 * Verba sell out por produto: `Map<produto, {verba0, verba1}>`.
 * @param {object[]} rows - linhas de `findReportVerbas`
 */
function pivotVerbas(rows) {
    const out = new Map();
    for (const r of rows || []) {
        const product = Math.trunc(num(r.SEQPRODUTO));
        const v = out.get(product) || { verba0: 0, verba1: 0 };
        if (String(r.PER).trim() === 'P1') v.verba0 += num(r.VLRVERBA);
        else v.verba1 += num(r.VLRVERBA);
        out.set(product, v);
    }
    return out;
}

module.exports = {
    channelOf,
    maxOf,
    groupRows,
    mergeSources,
    splitValidity,
    prepareSales,
    prepareB2b,
    pivotVerbas,
};
