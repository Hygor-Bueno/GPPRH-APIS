'use strict';

/**
 * @fileoverview Constantes do relatório de Lucratividade (ACPP), portadas de
 * `AnaliseLucratividade/motor/decomposicao.py` e `validade.py`.
 *
 * @module modules/global/domain/acpp/report/report.constants
 */

/** Cascata da decomposição: canal → categoria → nível 2 → produto → oferta/preço normal. */
const LEVELS = Object.freeze(['channel', 'n1', 'n2', 'product', 'promo']);

/** Efeito de mix de cada nível. */
const MIX_EFFECT = Object.freeze({
    channel: 'mix_channel',
    n1: 'mix_category',
    n2: 'mix_level2',
    product: 'mix_product',
    promo: 'mix_offer',
});

/** Os 9 efeitos, na ordem da ponte da margem. Somados = margem P2 − margem P1. */
const EFFECTS = Object.freeze([
    'mix_channel', 'mix_category', 'mix_level2', 'mix_product', 'mix_offer',
    'cost', 'price', 'tax', 'other',
]);

const EFFECT_NAMES = Object.freeze({
    mix_channel: 'Mix canal de venda',
    mix_category: 'Mix categoria',
    mix_level2: 'Mix nível 2',
    mix_product: 'Mix produto',
    mix_offer: 'Mix oferta (mesmo item)',
    cost: 'Efeito custo',
    price: 'Efeito preço de venda',
    tax: 'Efeito imposto',
    other: 'Outros',
});

/** Grupos de efeito para o "motivo principal" do fornecedor (ordem = desempate). */
const EFFECT_GROUPS = Object.freeze([
    Object.freeze({ name: 'Custo de compra', effects: Object.freeze(['cost']) }),
    Object.freeze({ name: 'Preço de venda', effects: Object.freeze(['price']) }),
    Object.freeze({ name: 'Ofertas', effects: Object.freeze(['mix_offer']) }),
    Object.freeze({ name: 'Mix de produtos', effects: Object.freeze(['mix_channel', 'mix_category', 'mix_level2', 'mix_product']) }),
    Object.freeze({ name: 'Impostos e outros', effects: Object.freeze(['tax', 'other']) }),
]);

/** Abaixo disso (R$) o valor é tratado como zero. */
const EPS = 0.005;

/**
 * Valor mínimo (R$) para considerar que um item/grupo "vendeu" no período.
 * Evita que venda simbólica (R$ 0,01 com custo de R$ 18) gere margem absurda.
 */
const VAL_MIN = 1.0;

/** Promoção: `S` no Consinco vira `offer`; o resto, `normal`. */
const PROMO_OFFER = 'offer';
const PROMO_NORMAL = 'normal';

/** Canal B2B — fica fora da decomposição (é mostrado à parte). */
const CHANNEL_B2B = 'b2b';

/** Nome do canal nas tabelas do relatório. */
const REPORT_CHANNEL_NAMES = Object.freeze({
    pdv: 'Loja física',
    b2b: 'Venda NF-e (B2B)',
    ifood: 'iFood',
    ecommerce: 'E-commerce',
    other: 'Outros',
});

/**
 * Origem da venda de validade/vencimento:
 *  E = etiqueta da aplicação "Produtos próximos ao vencimento" (motivo certo);
 *  V = promoção com "vencimento" no nome; D = promoção com "validade" no nome.
 */
const VALIDITY_TYPES = Object.freeze({
    E: 'Etiqueta "próximo ao vencimento"',
    V: 'Promoção "vencimento"',
    D: 'Promoção "validade"',
});

const VALIDITY_SHORT = Object.freeze({ E: 'Etiqueta vencimento', V: 'Promo vencimento', D: 'Promo validade' });

/** R$ de venda normal mínima para usar a margem do próprio item como "margem normal". */
const VALIDITY_MIN_NORMAL = 20.0;

/** Tipos de alerta de cadastro (texto exibido; a ordem alfabética é a da tabela). */
const ALERT_TYPES = Object.freeze({
    zeroCost: 'Custo zerado (margem irreal)',
    negativeCost: 'Custo negativo (erro de lançamento)',
    negativeMargin: 'Margem negativa (vende abaixo do custo)',
    negativeMarginVerba: 'Margem negativa com verba sell out (fornecedor cobriu parte ou todo o prejuízo)',
    inactiveBuyer: 'Comprador inativo (família vinculada a comprador inativo)',
});

/** "O que significa" de cada efeito (tabela da ponte na planilha e legenda do PDF). */
const EFFECT_READING = Object.freeze({
    mix_channel: 'Mudou a divisão das vendas entre loja física, e-commerce e iFood, que têm margens diferentes (detalhe na tabela Por canal de venda)',
    mix_category: 'Categorias de margem maior ou menor ganharam/perderam participação nas vendas',
    mix_level2: 'Dentro de cada categoria, os níveis 2 de margem diferente ganharam/perderam participação',
    mix_product: 'Dentro de cada subcategoria, produtos de margem diferente ganharam/perderam participação (inclui itens que começaram ou deixaram de vender)',
    mix_offer: 'No mesmo produto, mudou a fatia vendida pelo preço de oferta',
    cost: 'Mudança no custo unitário de compra dos produtos',
    price: 'Mudança no preço médio de venda dos produtos',
    tax: 'Mudança nos impostos sobre a venda',
    other: 'Despesas descontadas na lucratividade, devoluções, ajustes sem quantidade e arredondamentos',
});

module.exports = {
    EFFECT_READING,
    LEVELS,
    MIX_EFFECT,
    EFFECTS,
    EFFECT_NAMES,
    EFFECT_GROUPS,
    EPS,
    VAL_MIN,
    PROMO_OFFER,
    PROMO_NORMAL,
    CHANNEL_B2B,
    REPORT_CHANNEL_NAMES,
    VALIDITY_TYPES,
    VALIDITY_SHORT,
    VALIDITY_MIN_NORMAL,
    ALERT_TYPES,
};
