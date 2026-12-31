'use strict';

/**
 * @fileoverview Regras de inconsistência da CBS (app CBPP): o que cada código
 * calculado pelo ETL significa para quem lê a tela.
 *
 * A CONTA de cada regra fica no ETL (`pipelines/cbpp/mart.py`, `RULES`,
 * `ENTRY_RULES` e `RFB_RULES`); aqui ficam título, área, situação e explicação, com os
 * MESMOS códigos. Código novo no ETL sem texto aqui não aparece na tela.
 *
 * O app só APONTA: quem decide e corrige é a área indicada.
 *
 * @module modules/bipp/domain/cbpp-issues.rules
 */

/**
 * Situação do apontamento:
 * - `confirmed`: o próprio dado gravado mostra o erro;
 * - `suspect`: foge do esperado, a área precisa confirmar;
 * - `waiting`: depende de informação que ainda não está no BI (Receita);
 * - `check`: tem explicação no cadastro, fica para conferência;
 * - `deadline`: precisa ser resolvido até uma data.
 */
const SITUATIONS = Object.freeze(['confirmed', 'suspect', 'waiting', 'check', 'deadline']);

/**
 * `impact_label` null = a regra não tem valor calculável. A ordem é a da tela.
 * `headline`, `why` e `question` contam o caso na tela: o que se vê, por que
 * importa e o que a área precisa responder. `explain` e `outcomes` explicam o
 * detalhe a quem não é da área: o que o sistema fez e o que muda em cada resposta.
 * "Sistema" é a Consinco ou o Protheus: a mesma regra vale para os dois. Só o texto que
 * manda mexer num cadastro diz de qual deles se trata.
 *
 * `compare` diz com o que a CBS gravada é comparada (o valor sai de `expectedCbsSql`):
 * no_reduction = a mesma conta sem a redução; no_tax = sem CBS; year_rate = com a
 * alíquota do ano; recalc = a conta refeita; general_rule = pela regra geral (cClassTrib
 * 000001, sem redução), sobre a base que o ETL refaz (`expected_base`); receita = o que a Receita apurou.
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
        compare: 'year_rate', expected_label: 'Com a alíquota do ano',
        explain: 'O sistema gravou nestes itens uma alíquota de CBS diferente da que vale no ano da operação. Refizemos a conta com a alíquota certa.',
        outcomes: [
            { when: 'Se a nota deveria ter a alíquota do ano', then: 'O Fiscal define como regularizar estes itens.' },
            { when: 'Se há motivo para a alíquota diferente', then: 'Não há nada a corrigir. Registre o motivo.' },
        ],
    },
    soda_reduced: {
        title: 'Refrigerante com redução de 60%',
        area: 'Fiscal e Comercial', situation: 'confirmed',
        impact_label: 'CBS a menos',
        evidence: 'Itens do NCM 2202.10.00 gravados com a redução de 60% dos alimentos. O cadastro atual dá tributação integral para esse NCM.',
        headline: 'Refrigerante foi tratado como alimento',
        why: 'A nota registra menos CBS do que o cadastro atual manda cobrar.',
        question: 'O que fazer com as notas já gravadas com a redução?',
        compare: 'no_reduction', expected_label: 'Sem a redução',
        explain: 'O sistema tratou refrigerante como alimento e deu 60% de redução, ou seja, calculou só 40% da CBS. O cadastro atual manda calcular a CBS inteira para refrigerante.',
        outcomes: [
            { when: 'Se as notas antigas precisam de correção', then: 'O Fiscal define como regularizar os itens da lista.' },
            { when: 'Se não precisam', then: 'Basta acompanhar. Caso novo aqui indica que o cadastro voltou a errar.' },
        ],
    },
    drink_reduced: {
        title: 'Bebidas do NCM 2202.99.00 com redução de 60%',
        area: 'Fiscal e Comercial', situation: 'suspect',
        impact_label: 'CBS a menos, se a redução não valer',
        evidence: 'Esse NCM reúne energético, suco e bebida láctea, e a redução não vale para todos. Conferir produto a produto.',
        headline: 'Energético e suco entraram na redução de alimento',
        why: 'Se a redução não valer para o produto, a CBS foi calculada a menos.',
        question: 'Quais destas bebidas têm direito à redução de 60%?',
        compare: 'no_reduction', expected_label: 'Sem a redução',
        explain: 'Estas bebidas têm o mesmo NCM, 2202.99.00, que junta produtos diferentes: energético, suco e bebida láctea. O sistema deu a todas a redução de 60% dos alimentos, ou seja, calculou só 40% da CBS. Nem todas têm esse direito.',
        outcomes: [
            { when: 'Se o produto tem direito à redução', then: 'O cálculo está certo. Não há nada a corrigir.' },
            { when: 'Se o produto não tem direito', then: 'Faltou CBS, no valor da diferença. Na Consinco, o produto precisa sair do cenário 24, se ainda estiver nele. No Protheus, da regra de redução.' },
        ],
    },
    calc_mismatch: {
        title: 'Conta da CBS não fecha',
        area: 'Fiscal', situation: 'confirmed',
        impact_label: 'Diferença de CBS',
        evidence: 'Base, alíquota e redução gravadas no item não resultam na CBS gravada.',
        headline: 'A conta da CBS não fecha',
        why: 'O valor gravado não corresponde à base, à alíquota e à redução do próprio item.',
        question: 'Estas notas precisam de ajuste?',
        compare: 'recalc', expected_label: 'Conta refeita',
        explain: 'Refizemos a conta com a base, a alíquota e a redução gravadas no próprio item. O resultado não é a CBS que o sistema gravou.',
        outcomes: [
            { when: 'Se a CBS gravada está errada', then: 'O Fiscal define como regularizar a nota.' },
            { when: 'Se a CBS gravada está certa', then: 'A base, a alíquota ou a redução do item é que está errada.' },
        ],
    },
    /* Consinco x Receita, uma linha por nota (campo `per_note`). */
    rfb_missing: {
        title: 'Compra que a Receita não mostra',
        area: 'Fiscal', situation: 'suspect', per_note: true,
        impact_label: 'Crédito que não apareceu',
        evidence: 'Nota de fornecedor com CBS na Consinco, emitida há mais de 10 dias, que não está na lista de créditos da Receita.',
        headline: 'A Receita não mostra o crédito de algumas compras',
        why: 'Sem aparecer na Receita, a CBS destas notas não abate o que a empresa paga.',
        question: 'Por que estas notas não estão na apuração da Receita?',
        compare: 'receita', expected_label: 'Na Receita',
    },
    rfb_excise_missing: {
        title: 'Bebida alcoólica e fumo sem crédito na Receita',
        area: 'Fiscal', situation: 'suspect', per_note: true,
        impact_label: 'CBS da nota, incluindo outros itens',
        evidence: 'Nota com bebida alcoólica ou fumo, emitida há mais de 10 dias, que não está na lista de créditos da Receita. O valor é o da nota inteira.',
        headline: 'A Receita não mostra o crédito de notas com bebida alcoólica ou fumo',
        why: 'A Receita pode estar negando este crédito. A apropriação pode depender do evento 211150, nota a nota.',
        question: 'Estas notas dão direito ao crédito e precisam do evento 211150?',
        compare: 'receita', expected_label: 'Na Receita',
    },
    rfb_less: {
        title: 'Receita com CBS menor que a Consinco',
        area: 'Fiscal', situation: 'suspect', per_note: true,
        impact_label: 'Crédito a menos na Receita',
        evidence: 'A mesma nota tem CBS menor na Receita do que na Consinco. Diferenças de arredondamento ficam de fora.',
        headline: 'A Receita dá menos crédito do que a Consinco calculou',
        why: 'O crédito que vale é o da Receita. A diferença não vai abater a CBS.',
        question: 'O erro está no nosso cadastro ou na nota do fornecedor?',
        compare: 'receita', expected_label: 'Na Receita',
    },
    rfb_more: {
        title: 'Receita com CBS maior que a Consinco',
        area: 'Fiscal e Cadastro', situation: 'suspect', per_note: true,
        impact_label: 'CBS a menos na Consinco',
        evidence: 'A mesma nota tem CBS maior na Receita do que na Consinco. Diferenças de arredondamento ficam de fora.',
        headline: 'A Consinco calculou menos CBS do que a Receita',
        why: 'Costuma indicar redução ou alíquota errada no nosso cadastro, que também afeta a venda do produto.',
        question: 'Qual cadastro precisa mudar nos produtos destas notas?',
        compare: 'receita', expected_label: 'Na Receita',
    },
    rfb_only: {
        title: 'Nota na Receita sem entrada na Consinco',
        area: 'Fiscal', situation: 'suspect', per_note: true,
        impact_label: 'Crédito sem entrada na Consinco',
        evidence: 'NF-e de fornecedor na lista de créditos da Receita, emitida há mais de 10 dias, sem entrada válida na Consinco. Pode estar lançada no Protheus. A Receita não informa a loja.',
        headline: 'A Receita tem notas que a Consinco não tem',
        why: 'Pode ser compra não lançada, nota lançada em outro sistema ou nota emitida contra a empresa por engano.',
        question: 'Estas compras são nossas e onde foram lançadas?',
        compare: 'receita', expected_label: 'Na Receita',
    },
    rfb_denied: {
        title: 'Crédito que a Receita não deixa usar',
        area: 'Fiscal', situation: 'suspect', per_note: true,
        impact_label: 'Crédito que não pode ser usado',
        evidence: 'A Receita apurou o crédito, mas marcou parte dele como inapropriável ou prescrita.',
        headline: 'A Receita bloqueou parte do crédito de algumas notas',
        why: 'Este valor não vai abater a CBS a pagar.',
        question: 'O que motivou o bloqueio destas notas?',
    },
    rfb_pending: {
        title: 'Crédito ainda não liberado pela Receita',
        area: 'Fiscal', situation: 'check', per_note: true,
        impact_label: 'Crédito a apropriar',
        evidence: 'A Receita reconhece o crédito, mas ele está como "a apropriar", em nota emitida há mais de 10 dias.',
        headline: 'Há crédito reconhecido que ainda não pode ser usado',
        why: 'Pode depender de o fornecedor pagar a CBS dele.',
        question: 'O crédito está parado por falta de pagamento do fornecedor?',
    },
    excise_credit: {
        title: 'Crédito de bebida alcoólica e fumo',
        area: 'Fiscal', situation: 'waiting',
        impact_label: 'Crédito em risco',
        evidence: 'CBS das compras de bebida alcoólica e fumo. A Receita pode negar esse crédito (LC 214, art. 57). Conferir no portal da apuração.',
        headline: 'O crédito de bebida alcoólica e fumo pode ser negado',
        why: 'Se a Receita negar, esse valor deixa de abater a CBS a pagar.',
        question: 'A Receita reconheceu o crédito destas notas?',
        compare: 'no_tax', expected_label: 'Se a Receita negar',
        explain: 'O sistema calculou a CBS destas compras normalmente. Em regra, a CBS da compra vira crédito, um valor que abate a CBS que a empresa tem a pagar. Para bebida alcoólica e fumo, a Receita pode negar esse crédito.',
        outcomes: [
            { when: 'Se a Receita aceitar o crédito', then: 'O valor calculado vale. Não há nada a corrigir.' },
            { when: 'Se a Receita negar', then: 'O crédito é zero, e a empresa deixa de abater o valor da diferença.' },
        ],
    },
    transfer_taxed: {
        title: 'Transferência entre lojas com CBS',
        area: 'Fiscal', situation: 'suspect',
        impact_label: 'CBS calculada',
        evidence: 'Entradas por transferência com CBS calculada. Na Consinco, CGOs 105, 114 e 154 sem o cenário de transferência (22). No Protheus, CFOPs de transferência sem a regra DCBST.',
        headline: 'Transferência entre lojas está calculando CBS',
        why: 'Mercadoria que só muda de loja está gerando CBS nas notas.',
        question: 'Transferência entre as nossas lojas deve calcular CBS?',
        compare: 'no_tax', expected_label: 'Se não calcular',
        explain: 'Mercadoria que só mudou de uma loja nossa para outra está calculando CBS, como se fosse compra. A Consinco tem um cenário próprio para transferência (22) e o Protheus tem uma regra própria (DCBST), mas eles não foram usados nestas notas.',
        outcomes: [
            { when: 'Se transferência não deve calcular CBS', then: 'Na Consinco, os CGOs 105, 114 e 154 precisam usar o cenário de transferência. No Protheus, a regra é a DCBST.' },
            { when: 'Se deve calcular', then: 'O cálculo está certo. Este apontamento pode ser desligado.' },
        ],
    },
    no_scenario: {
        title: 'Compra sem regra de CBS',
        area: 'Fiscal e Cadastro', situation: 'suspect',
        impact_label: 'CBS que faltou calcular',
        evidence: 'Itens de nota de fornecedor sem cenário (Consinco) ou sem regra fiscal de CBS (Protheus), sem base e sem CBS. O Fiscal orientou usar a regra geral (cClassTrib 000001), sem redução.',
        headline: 'Há compras sem nenhuma regra de CBS',
        why: 'Sem regra, a nota entra sem base e sem CBS, e o crédito pode se perder.',
        question: 'Quais destes itens não seguem a regra geral?',
        compare: 'general_rule', expected_label: 'Pela regra geral',
        explain: 'O sistema não achou nenhuma regra de CBS para estes itens (na Consinco, a regra se chama cenário). Por isso não gravou base, alíquota nem CBS. Segundo o Fiscal, item sem cenário normalmente segue a regra geral (cClassTrib 000001), que cobra a CBS inteira. Refizemos a conta assim: do valor do item saem o desconto e o ICMS, PIS e Cofins da nota, e entram as despesas.',
        outcomes: [
            { when: 'Se o item segue a regra geral', then: 'Na Consinco, o Cadastro precisa ligar o produto ao cenário da regra geral, cClassTrib 000001. No Protheus, falta uma regra de CBS que alcance esta compra.' },
            { when: 'Se é exceção', then: 'O Fiscal indica a regra certa. A diferença mostrada aqui deixa de valer para ele.' },
        ],
    },
    /* Só do Protheus. */
    sale_no_rule: {
        title: 'Venda sem regra de CBS (Protheus)',
        area: 'Fiscal e Cadastro', situation: 'suspect',
        impact_label: 'CBS que faltou calcular',
        evidence: 'Itens de venda do Protheus sem nenhuma regra fiscal de CBS. Transferências, devoluções, brindes e baixas de estoque ficam de fora.',
        headline: 'Há vendas do Protheus sem CBS',
        why: 'A nota saiu sem o valor da CBS. Quando a cobrança começar, isso vira imposto a menos.',
        question: 'Por que estas vendas não têm regra de CBS?',
        compare: 'general_rule', expected_label: 'Pela regra geral',
        explain: 'O Protheus não achou nenhuma regra de CBS para estas vendas e não gravou base, alíquota nem CBS. Refizemos a conta pela regra geral (cClassTrib 000001), que cobra a CBS inteira: do valor do item saem ICMS, PIS e Cofins, e entram as despesas.',
        outcomes: [
            { when: 'Se a venda segue a regra geral', then: 'Falta uma regra de CBS no Protheus que alcance a filial, o cliente, o produto e a operação destas vendas.' },
            { when: 'Se a venda não paga CBS', then: 'O Fiscal indica o motivo e a regra certa, para a nota sair com o código correspondente.' },
        ],
    },
    double_rule: {
        title: 'Item em duas regras de CBS (Protheus)',
        area: 'Fiscal', situation: 'confirmed',
        impact_label: 'CBS da regra que sobrou',
        evidence: 'O mesmo item tem dois cálculos de CBS no Protheus. A nota levou só um deles, e é esse que aparece como CBS gravada.',
        headline: 'O mesmo item caiu em duas regras de CBS',
        why: 'O Protheus guardou dois valores de CBS para o mesmo item. A apuração pode somar os dois, e a nota pode ter saído com a regra errada.',
        question: 'Qual das duas regras vale para estes itens?',
        explain: 'Duas regras de CBS alcançaram o mesmo item, por exemplo a geral e a de redução de 60%. O Protheus calculou as duas. A nota levou uma só.',
        outcomes: [
            { when: 'Se a nota levou a regra certa', then: 'Falta tirar o cálculo que sobrou e ajustar as regras para não se cruzarem.' },
            { when: 'Se a nota levou a regra errada', then: 'O Fiscal define como regularizar as notas da lista.' },
        ],
    },
    zero_reduction: {
        title: 'Base com CBS zero (redução de 100%)',
        area: 'Fiscal', situation: 'check',
        impact_label: null,
        evidence: 'CBS zerada pela redução de 100%, como cesta básica e hortifrúti. Conferir se o NCM do produto está na lista da lei.',
        headline: 'Muitas compras entram com CBS zero',
        why: 'A redução de 100% só vale para os produtos da lista da lei.',
        question: 'Estes produtos estão na lista de cesta básica e hortifrúti?',
        compare: 'no_reduction', expected_label: 'Sem a redução', diff_label: 'CBS que a redução zerou',
        explain: 'O sistema deu redução de 100%, e a CBS destes itens ficou zero. Isso está certo para cesta básica e hortifrúti. A lista serve para conferir se entrou produto que não devia. A diferença é o máximo possível, não um erro confirmado.',
        outcomes: [
            { when: 'Se o produto está na lista da lei', then: 'O cálculo está certo. Não há nada a corrigir.' },
            { when: 'Se o produto não está na lista', then: 'Faltou CBS. O cadastro do produto precisa mudar de regra.' },
        ],
    },
});

const ISSUE_CODES = Object.freeze(Object.keys(ISSUE_RULES));

/** Entrada por transferência entre lojas: CGOs da Consinco e CFOPs do Protheus (os mesmos de `TRANSFER_CGOS` no ETL). */
const TRANSFER_CGOS = Object.freeze([105, 114, 154, 1151, 1152, 1208, 1209, 1408, 1409, 2151, 2152, 2208, 2209, 2408, 2409]);

/** CBS com que cada linha é comparada, em SQL. NULL = não há comparação. */
const EXPECTED_BY_COMPARE = {
    no_reduction: 'base * rate / 100',
    no_tax: '0',
    year_rate: 'cbs + impact',
    recalc: 'cbs + impact',
    general_rule: 'cbs + impact',
    receita: 'coalesce(rfb_cbs, 0)',
};

/**
 * @param {boolean} hasRfb - o mart tem a coluna `rfb_cbs`?
 * @returns {string} expressão SQL sobre `fact_issues`
 */
function expectedCbsSql(hasRfb) {
    const cases = ISSUE_CODES
        .filter(code => ISSUE_RULES[code].compare && (hasRfb || ISSUE_RULES[code].compare !== 'receita'))
        .map(code => `WHEN '${code}' THEN ${EXPECTED_BY_COMPARE[ISSUE_RULES[code].compare]}`);
    return `CAST(CASE rule ${cases.join(' ')} END AS DOUBLE)`;
}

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

module.exports = { SITUATIONS, ISSUE_RULES, ISSUE_CODES, QUIET_DAYS, wrongRates, isActive, projectRate, expectedCbsSql, TRANSFER_CGOS };
