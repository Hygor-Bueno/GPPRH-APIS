'use strict';

/**
 * @fileoverview Tabela dinâmica do ACPP — níveis numa LISTA BRANCA.
 *
 * A tela escolhe os níveis pelo nome (`dims=cat1,cat2,product`); a expressão
 * SQL de cada um mora aqui e nunca vem do cliente. As medidas são todas somas,
 * então a tela soma para cima e calcula a margem (lucro ÷ venda) em cada nível
 * — margem não se soma.
 *
 * Mesmas dimensões do `group_by` da rota `/acpp/profitability`, com os
 * mesmos rótulos (categoria nível 2 = "DEPARTAMENTO > CATEGORIA").
 *
 * @module modules/bipp/application/acpp/acpp-pivot
 */

const { AppError } = require('../../../../errors/app.error');

const MAX_LEVELS = 6;
const MAX_ROWS = 20_000;

const CHANNEL_LABEL = `CASE channel WHEN 'pdv' THEN 'Loja física (PDV)' WHEN 'b2b' THEN 'Venda NF-e (B2B)'
    WHEN 'ifood' THEN 'iFood' WHEN 'ecommerce' THEN 'E-commerce' ELSE 'Outros' END`;

/**
 * `key` = o que identifica a linha (e alimenta o filtro `filter`, se houver);
 * `label` = o texto.
 */
const DIMENSIONS = Object.freeze({
    channel:  { name: 'Canal', key: 'channel', label: CHANNEL_LABEL, filter: 'channel' },
    store:    { name: 'Loja', key: 'store_id', label: 'store_name', filter: 'store' },
    cat1:     { name: 'Departamento', key: 'cat1_id', label: 'cat1_name', filter: 'cat1' },
    cat2:     { name: 'Categoria', key: 'cat2_id', label: "concat_ws(' > ', cat1_name, cat2_name)", filter: 'cat2' },
    cat3:     { name: 'Subcategoria', key: 'cat3_id', label: "concat_ws(' > ', cat1_name, cat2_name, cat3_name)", filter: 'cat3' },
    buyer:    { name: 'Comprador', key: 'buyer_id', label: 'buyer_name', filter: 'buyer' },
    supplier: { name: 'Fornecedor', key: 'supplier_id', label: 'supplier_name', filter: 'supplier' },
    product:  { name: 'Produto', key: 'product_id', label: "concat(product_id, ' - ', product_name)", filter: 'product' },
    promo:    { name: 'Promoção', key: "CASE WHEN is_promo THEN 'S' ELSE 'N' END",
                label: "CASE WHEN is_promo THEN 'Em promoção' ELSE 'Sem promoção' END", filter: 'promo' },
    year:     { name: 'Ano', key: '"year"', label: '"year"', filter: 'year' },
    month:    { name: 'Mês', key: "strftime(sale_date, '%Y-%m')", label: "strftime(sale_date, '%m/%Y')" },
    day:      { name: 'Dia', key: "strftime(sale_date, '%Y-%m-%d')", label: "strftime(sale_date, '%d/%m/%Y')" },
});

/** Medidas — todas somáveis para cima. */
const MEASURES = `
    coalesce(sum(qty), 0)::DOUBLE         AS qty,
    coalesce(sum(sales), 0)::DOUBLE       AS sales,
    coalesce(sum(net_cost), 0)::DOUBLE    AS net_cost,
    coalesce(sum(taxes), 0)::DOUBLE       AS taxes,
    coalesce(sum(profit), 0)::DOUBLE      AS profit,
    coalesce(sum(promo_sales), 0)::DOUBLE AS promo_sales,
    coalesce(sum(expense), 0)::DOUBLE     AS expense`;

/** Lista da tela → definições, conferindo a lista branca. */
function resolveLevels(dims) {
    const keys = String(dims || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!keys.length || keys.length > MAX_LEVELS) {
        throw new AppError(`Escolha de 1 a ${MAX_LEVELS} níveis.`, 400, { code: 'BIPP_PIVOT_LEVELS' });
    }
    if (new Set(keys).size !== keys.length) {
        throw new AppError('Nível repetido.', 400, { code: 'BIPP_PIVOT_LEVELS' });
    }
    return keys.map((key) => {
        const def = DIMENSIONS[key];
        if (!def) throw new AppError(`Nível desconhecido: ${key}.`, 400, { code: 'BIPP_PIVOT_LEVELS' });
        return { id: key, ...def };
    });
}

/** SELECT das chaves/rótulos (k0, l0, k1, l1...) e das medidas, sobre a visão `f`. */
function pivotSelect(levels) {
    const cols = levels.map((lv, i) => `CAST(${lv.key} AS VARCHAR) AS k${i}, CAST(${lv.label} AS VARCHAR) AS l${i}`);
    return `SELECT ${cols.join(', ')}, ${MEASURES}
              FROM f
             GROUP BY ALL
             ORDER BY sales DESC
             LIMIT ${MAX_ROWS + 1}`;
}

/** Catálogo para a tela: os níveis que o ACPP oferece. */
function describeDimensions() {
    return Object.entries(DIMENSIONS).map(([id, d]) => ({ id, name: d.name, filter: d.filter ?? null }));
}

module.exports = { resolveLevels, pivotSelect, describeDimensions, DIMENSIONS, MEASURES, MAX_LEVELS, MAX_ROWS };
