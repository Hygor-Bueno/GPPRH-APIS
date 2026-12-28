'use strict';

/**
 * @fileoverview Regras de inconsistência da CBS (app CBPP): o que cada código
 * calculado pelo ETL significa para quem lê a tela.
 *
 * A CONTA de cada regra fica no ETL (`pipelines/cbpp/mart.py`, `RULES` e
 * `ENTRY_RULES`); aqui ficam título, área, situação e explicação, com os
 * MESMOS códigos. Código novo no ETL sem texto aqui não aparece na tela.
 *
 * O app só APONTA: quem decide e corrige é a área indicada.
 *
 * @module modules/bipp/domain/cbpp-issues.rules
 */

/**
 * Situação do apontamento:
 * - `confirmed`: o próprio dado da Consinco mostra o erro;
 * - `suspect`: foge do esperado, a área precisa confirmar;
 * - `waiting`: depende de informação que ainda não está no BI (Receita);
 * - `check`: tem explicação no cadastro, fica para conferência;
 * - `deadline`: precisa ser resolvido até uma data.
 */
const SITUATIONS = Object.freeze(['confirmed', 'suspect', 'waiting', 'check', 'deadline']);

/**
 * `impact_label` null = a regra não tem valor calculável. A ordem é a da tela.
 * `headline`, `why` e `question` contam o caso na tela: o que se vê, por que
 * importa e o que a área precisa responder.
 */
const ISSUE_RULES = Object.freeze({
    rate_mismatch: {
        title: 'Alíquota diferente da alíquota do ano',
        area: 'Fiscal', situation: 'confirmed',
        impact_label: 'Diferença de CBS',
        evidence: 'O item foi gravado com alíquota de CBS diferente da que vale no ano da operação (0,9% em 2026 e 10,4% em 2027).',
        headline: 'A alíquota gravada não é a do ano',
        why: 'A CBS da nota sai diferente da que a lei cobra.',
        question: 'Estas notas precisam de ajuste?',
    },
    soda_reduced: {
        title: 'Refrigerante com redução de 60%',
        area: 'Fiscal e Comercial', situation: 'confirmed',
        impact_label: 'CBS a menos',
        evidence: 'Itens do NCM 2202.10.00 gravados com a redução de 60% dos alimentos. O cadastro atual dá tributação integral para esse NCM.',
        headline: 'Refrigerante foi tratado como alimento',
        why: 'A nota registra menos CBS do que o cadastro atual manda cobrar.',
        question: 'O que fazer com as notas já gravadas com a redução?',
    },
    drink_reduced: {
        title: 'Bebidas do NCM 2202.99.00 com redução de 60%',
        area: 'Fiscal e Comercial', situation: 'suspect',
        impact_label: 'CBS a menos, se a redução não valer',
        evidence: 'Esse NCM reúne energético, suco e bebida láctea, e a redução não vale para todos. Conferir produto a produto.',
        headline: 'Energético e suco entraram na redução de alimento',
        why: 'Se a redução não valer para o produto, a CBS foi calculada a menos.',
        question: 'Quais destas bebidas têm direito à redução de 60%?',
    },
    calc_mismatch: {
        title: 'Conta da CBS não fecha',
        area: 'Fiscal', situation: 'confirmed',
        impact_label: 'Diferença de CBS',
        evidence: 'Base, alíquota e redução gravadas no item não resultam na CBS gravada.',
        headline: 'A conta da CBS não fecha',
        why: 'O valor gravado não corresponde à base, à alíquota e à redução do próprio item.',
        question: 'Estas notas precisam de ajuste?',
    },
    excise_credit: {
        title: 'Crédito de bebida alcoólica e fumo',
        area: 'Fiscal', situation: 'waiting',
        impact_label: 'Crédito em risco',
        evidence: 'CBS das compras de bebida alcoólica e fumo. A Receita pode negar esse crédito (LC 214, art. 57). Conferir no portal da apuração.',
        headline: 'O crédito de bebida alcoólica e fumo pode ser negado',
        why: 'Se a Receita negar, esse valor deixa de abater a CBS a pagar.',
        question: 'A Receita reconheceu o crédito destas notas?',
    },
    transfer_taxed: {
        title: 'Transferência entre lojas com CBS',
        area: 'Fiscal', situation: 'suspect',
        impact_label: 'CBS calculada',
        evidence: 'Entradas por transferência (CGOs 105, 114 e 154) com CBS calculada, sem usar o cenário de transferência de mercadorias (22).',
        headline: 'Transferência entre lojas está calculando CBS',
        why: 'Mercadoria que só muda de loja está gerando CBS nas notas.',
        question: 'Transferência entre as nossas lojas deve calcular CBS?',
    },
    no_scenario: {
        title: 'Compra sem cenário de CBS',
        area: 'Fiscal e Cadastro', situation: 'suspect',
        impact_label: null,
        evidence: 'Itens de nota de fornecedor sem cenário, sem base e sem CBS. Pode ser fornecedor do Simples Nacional ou falta de cadastro.',
        headline: 'Há compras sem nenhuma regra de CBS',
        why: 'Sem cenário, a nota entra sem base e sem CBS, e o crédito pode se perder.',
        question: 'O fornecedor é do Simples Nacional ou falta cadastro?',
    },
    zero_reduction: {
        title: 'Base com CBS zero (redução de 100%)',
        area: 'Fiscal', situation: 'check',
        impact_label: null,
        evidence: 'CBS zerada pela redução de 100% do cenário, como cesta básica e hortifrúti. Conferir se o NCM do produto está na lista da lei.',
        headline: 'Muitas compras entram com CBS zero',
        why: 'A redução de 100% só vale para os produtos da lista da lei.',
        question: 'Estes produtos estão na lista de cesta básica e hortifrúti?',
    },
});

const ISSUE_CODES = Object.freeze(Object.keys(ISSUE_RULES));

/** Véspera de uma data ISO: último dia para corrigir uma alíquota que passa a valer nela. */
function dayBefore(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

/**
 * Alíquotas cadastradas que não são as da lei no período delas.
 * @param {{ rate: number, valid_from: string, valid_to: string|null, expected_rate: number|null }[]} rates
 */
function wrongRates(rates) {
    return rates
        .filter(r => r.expected_rate != null && Math.abs(r.rate - r.expected_rate) > 0.001)
        .map(r => ({ ...r, due_date: dayBefore(r.valid_from) }));
}

/** Sem caso novo por tantos dias (até a última data da carga), o apontamento "parou". */
const QUIET_DAYS = 14;

/** O apontamento ainda aparece nas notas recentes? */
function isActive(lastSeen, lastDate) {
    return (Date.parse(lastDate) - Date.parse(lastSeen)) / 86400000 < QUIET_DAYS;
}

/**
 * As mesmas saídas do recorte com a alíquota cadastrada e com a esperada.
 * É simulação: supõe as mesmas vendas e reduções, antes dos créditos.
 *
 * @param {number|null|undefined} cbs - CBS gravada nas saídas do recorte
 * @param {string|null} dateTo - fim do recorte
 * @param {Object} wrong - item de `wrongRates`
 * @param {Object[]} rates - todas as alíquotas cadastradas
 * @returns {{ registered: number, expected: number }|null} null = não dá para simular
 */
function projectRate(cbs, dateTo, wrong, rates) {
    if (!cbs || !dateTo || dateTo >= wrong.valid_from) return null;
    const current = rates.find(r => r.valid_from <= dateTo && (!r.valid_to || r.valid_to >= dateTo));
    if (!current?.rate) return null;
    return { registered: cbs * wrong.rate / current.rate, expected: cbs * wrong.expected_rate / current.rate };
}

module.exports = { SITUATIONS, ISSUE_RULES, ISSUE_CODES, QUIET_DAYS, wrongRates, isActive, projectRate };
