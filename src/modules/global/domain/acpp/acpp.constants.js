'use strict';

/**
 * @fileoverview Critérios fixos do ACPP (Análise Comercial Peg Pese).
 *
 * Os números de venda/lucratividade seguem o relatório 16127 do Consinco
 * (Análise ABC de Vendas Distribuição), os mesmos da ferramenta Python
 * "Análise de Lucratividade". Mudar algo aqui muda o número que o comprador vê
 * e deixa de bater com o relatório — só mexer junto com o comercial.
 *
 * @module modules/global/domain/acpp/acpp.constants
 */

/** Segmentos de venda considerados. */
const REPORT_SEGMENTS = Object.freeze([1, 6, 7]);

/** CGOs (operações) de venda considerados. */
const REPORT_CGOS = Object.freeze([111, 307, 518, 522, 528, 529, 531, 532]);

/** Departamentos (categorias nível 1) da análise. */
const REPORT_BASE_CATEGORIES = Object.freeze([1, 1405, 7, 2015, 127, 354, 1988, 1922, 1227, 123, 216, 1111]);

/** Lojas fora da análise (CD, escritório, lojas inativas). */
const EXCLUDED_STORES = Object.freeze([6, 30, 31, 40, 41]);

/** Divisão do Consinco. */
const DIVISION = 1;

/** Maior período aceito numa consulta (dias corridos). */
const MAX_PERIOD_DAYS = 92;

/** Abaixo disso (R$) a margem do grupo não é calculada — evita % absurdo de venda simbólica. */
const MIN_VALUE_FOR_PCT = 1.0;

/** Canal de venda → CGOs. */
const CHANNEL_CGOS = Object.freeze({
    pdv:       Object.freeze([111, 307, 522, 528]),
    b2b:       Object.freeze([518, 529]),
    ifood:     Object.freeze([531]),
    ecommerce: Object.freeze([532]),
});

const CHANNEL_NAMES = Object.freeze({
    pdv:       'Loja física (PDV)',
    b2b:       'Venda NF-e (B2B)',
    ifood:     'iFood',
    ecommerce: 'E-commerce',
    other:     'Outros',
});

const CHANNELS = Object.freeze(Object.keys(CHANNEL_CGOS));

/** Dimensões aceitas em `group_by` (a expressão SQL de cada uma fica nas queries). */
const GROUP_BY = Object.freeze([
    'total', 'channel', 'store', 'category_level1', 'category_level2', 'category_level3',
    'product', 'supplier', 'buyer', 'month', 'day', 'promotion',
]);

/** Ordenações aceitas em `order_by`. As `*_change` exigem período base. */
const ORDER_BY = Object.freeze(['sales', 'profit', 'margin', 'quantity', 'profit_change', 'margin_change', 'sales_change']);
const ORDER_BY_NEEDS_BASE = Object.freeze(['profit_change', 'margin_change', 'sales_change']);

/** Limites da classificação de estoque (dias de venda) — mesmos da Análise de Estoque. */
const STOCK_LIMITS = Object.freeze({ stockout_days: 7, excess_days: 90, no_sales_days: 30 });

/**
 * Estoque sem filtro de item (todas as categorias): só até este número de
 * lojas. Cada loja tem dezenas de milhares de itens com estoque ou venda, e a
 * classificação roda na API — a rede inteira de uma vez pesaria no Oracle e na
 * memória do processo que atende as telas.
 */
const STOCK_UNFILTERED_MAX_STORES = 3;

/** Fuso das lojas: "hoje" é o dia de São Paulo, não o do container (UTC). */
const TIME_ZONE = 'America/Sao_Paulo';

const PROFITABILITY_CRITERIA =
    'Lucratividade líquida do Consinco (venda − custo líquido − impostos − despesa operacional − verbas), ' +
    'critérios do relatório 16127. Inclui B2B e todos os canais, salvo filtro.';

module.exports = {
    REPORT_SEGMENTS,
    REPORT_CGOS,
    REPORT_BASE_CATEGORIES,
    EXCLUDED_STORES,
    DIVISION,
    MAX_PERIOD_DAYS,
    MIN_VALUE_FOR_PCT,
    CHANNEL_CGOS,
    CHANNEL_NAMES,
    CHANNELS,
    GROUP_BY,
    ORDER_BY,
    ORDER_BY_NEEDS_BASE,
    STOCK_LIMITS,
    STOCK_UNFILTERED_MAX_STORES,
    TIME_ZONE,
    PROFITABILITY_CRITERIA,
};
