'use strict';

/**
 * @fileoverview Conteúdo do PDF da Análise de Estoque, como uma lista de
 * blocos (mesmo formato de `report-pdf-content`). Porte de `motor/estoque.py`:
 * `gerar_pdf` (só o estoque de hoje), `_gerar_pdf_comparacao` (duas datas),
 * `_pdf_extra`, `_pdf_comparacao`, `_pdf_validade` e `_pdf_outros`. Mesmas
 * seções, na mesma ordem, com os mesmos textos, colunas, limites e
 * proporções de largura. Quem desenha é `infrastructure/.../profitability-pdf`.
 *
 * Blocos (além dos de `report-pdf-content`):
 *   { type: 'table', ..., highlight?: [rowIndex, colIndex][] }
 *     — célula pintada de vermelho claro (o `BACKGROUND #F8D7DA` do reportlab);
 *       `rowIndex` conta a partir de 0 dentro de `rows` (sem o cabeçalho).
 *
 * O `CondPageBreak(N cm)` do reportlab vira `breakIfLessThan: N` no título
 * que vem logo depois, como no PDF de Lucratividade.
 *
 * @module modules/global/domain/acpp/report/stock-pdf-content
 */

const { STOCK_SITUATIONS, STOCK_SITUATION: S } = require('./stock-report');
const { rsMil, titleDep, pyTitle, fixed, MINUS } = require('./report-format');

// ------------------------------------------------------------------ formatação
const isNum = v => v !== null && v !== undefined && !Number.isNaN(v);

/** Inteiro de `fixed` com ponto de milhar e vírgula decimal ("-1234.5" → "-1.234,5"). */
function _brFixed(v, dec) {
    const [i, f] = fixed(v, dec).split('.');
    const sign = i.startsWith('-') ? '-' : '';
    const body = (sign ? i.slice(1) : i).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return sign + body + (f !== undefined ? `,${f}` : '');
}

/** `num` do Python: `f'{v:,.{dec}f}'` no padrão brasileiro; ausente → "—". Negativo com hífen. */
const num = (v, dec = 0) => (isNum(v) ? _brFixed(v, dec) : '—');

/** `qn` / `num` de `_pdf_outros`: inteiro com ponto de milhar e sinal "−". */
const qn = v => _brFixed(v, 0).replace('-', MINUS);

/** "+R$ 1,2 mil" / "−R$ 950". */
const sinal = v => (v >= 0 ? '+' : MINUS) + rsMil(Math.abs(v));

/** 'AAAA-MM-DD' → "DD/MM/AAAA" (`%d/%m/%Y`). */
const dmy = s => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
/** 'AAAA-MM-DD' → "DD/MM/AA" (`%d/%m/%y`). */
const dmyShort = s => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;

// ------------------------------------------------------------------ utilitários
const sum = (list, f) => list.reduce((s, x) => s + (isNum(f(x)) ? f(x) : 0), 0);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Ordenação estável (o `Array.prototype.sort` é estável). */
const sortBy = (list, compare) => [...list].sort(compare);
const desc = f => (a, b) => f(b) - f(a);
const asc = f => (a, b) => f(a) - f(b);

/**
 * `groupby` do pandas: grupos na ordem crescente da chave (tupla comparada
 * posição a posição).
 * @param {object[]} list
 * @param {(x: object) => string[]} keyOf
 * @returns {{ key: string[], items: object[] }[]}
 */
function groupBy(list, keyOf) {
    const map = new Map();
    for (const x of list) {
        const key = keyOf(x);
        const k = key.join('\u0001');
        if (!map.has(k)) map.set(k, { key, items: [] });
        map.get(k).items.push(x);
    }
    return [...map.values()].sort((a, b) => {
        for (let i = 0; i < a.key.length; i++) {
            const c = cmp(a.key[i], b.key[i]);
            if (c) return c;
        }
        return 0;
    });
}

/** Larguras proporcionais que somam 18 cm (o `tab`/`lista` do Python). */
const fit18 = widths => {
    const tot = widths.reduce((s, w) => s + w, 0);
    return widths.map(w => (w * 18) / tot);
};

const table = (header, rows, widths, extra = {}) => ({
    type: 'table', header, rows: rows.map(r => r.map(c => String(c))), widths, ...extra,
});

const plu = p => String(Math.trunc(p));
const buyerOr = r => r.buyer || '—';

// ------------------------------------------------------------------ partes comuns
/** Tabela "Situação / Itens / Valor..." do estoque de hoje. */
function situationTable(items) {
    const rows = STOCK_SITUATIONS.map(st => {
        const x = items.filter(d => d.situation === st);
        return [st, num(x.length), rsMil(sum(x, d => d.value)), st !== S.NORMAL ? rsMil(sum(x, d => d.excessValue)) : '—',
            rsMil(sum(x, d => d.dailyCost))];
    });
    return table(['Situação', 'Itens', 'Valor em estoque', 'Acima do limite / parado', 'Venda/dia a custo'], rows, [5.6, 1.8, 3.4, 3.9, 3.3]);
}

/** Resumo `_resumo`: frase de abertura + um tópico (negrito "Título:") por situação. */
function summaryBlocks(out, summary, extraBullets = []) {
    out.push({ type: 'p', text: summary.lead });
    const items = [...summary.topics.map(([title, text]) => ({ bold: `${title}:`, text })), ...extraBullets];
    if (items.length) out.push({ type: 'bullets', items });
}

// ------------------------------------------------------------------ PDF de hoje
/** Tópicos "Estoque no local X (fora dos cálculos)" do Resumo. */
function otherLocationBullets(others) {
    if (!others || !others.length) return [];
    return groupBy(others, o => [o.location]).map(({ key: [loc], items: x }) => {
        const p = x.filter(o => o.qty > 0);
        const n = x.filter(o => o.qty < 0);
        const t = [];
        if (p.length) t.push(`${qn(p.length)} itens com saldo, somando ${qn(sum(p, o => o.qty))} un/kg (${rsMil(sum(p, o => o.value))})`);
        if (n.length) t.push(`${qn(n.length)} itens negativos (${qn(sum(n, o => o.qty))} un/kg)`);
        return { bold: `Estoque no local ${loc} (fora dos cálculos):`, text: `${t.join('; ')}.` };
    });
}

/** `bloco`: estoque por loja ou por categoria (15 maiores valores). */
function groupBlock(items, keyOf, label, isCategory) {
    const groups = groupBy(items, d => [keyOf(d)]).map(({ key: [k], items: x }) => {
        const valor = sum(x, d => d.value);
        const custoDia = sum(x, d => d.dailyCost);
        return {
            k, valor, custoDia,
            exc: sum(x, d => d.excessValue),
            zer: x.filter(d => d.situation === S.STOCKOUT).length,
            prox: x.filter(d => d.situation === S.NEAR).length,
            neg: x.filter(d => d.situation === S.NEGATIVE).length,
            cob: custoDia > 0 ? valor / custoDia : null,
        };
    });
    const rows = sortBy(groups, desc(g => g.valor)).slice(0, 15).map(g => [
        isCategory ? titleDep(g.k) : g.k, rsMil(g.valor), num(g.cob), rsMil(g.exc), num(g.zer), num(g.prox), num(g.neg),
    ]);
    return table([label, 'Valor em estoque', 'Dias de cobertura', 'Acima do limite / parado', 'Zerados com venda', 'Próx. ruptura', 'Negativos'],
        rows, [4.2, 2.6, 2.0, 2.9, 2.1, 2.0, 2.2]);
}

/**
 * `lista`: uma lista item a item (título h2, tabela com larguras somando 18 cm e nota).
 * @param {object[]} out
 * @param {boolean} multiStore
 * @param {string} title
 * @param {object[]} x - itens já ordenados e cortados
 * @param {[string, (r: object) => string|number, number][]} cols
 * @param {string} [note]
 */
function itemList(out, multiStore, title, x, cols, note) {
    if (!x.length) return;
    out.push({ type: 'h2', text: title, breakIfLessThan: 5 });
    const header = [...(multiStore ? ['Loja'] : []), ...cols.map(c => c[0])];
    const rows = x.map(r => [...(multiStore ? [r.storeName] : []), ...cols.map(([, fn]) => fn(r))]);
    out.push(table(header, rows, fit18([...(multiStore ? [1.9] : []), ...cols.map(c => c[2])])));
    if (note) out.push({ type: 'note', text: note });
}

function itemLists(out, items, limits, multiStore) {
    const P = ['PLU', r => plu(r.product), 1.6];
    const prod = (w = 4.6) => ['Produto', r => pyTitle(r.description), w];
    const comprador = (w = 2.3) => ['Comprador', buyerOr, w];
    const forn = (w = 3.0) => ['Fornecedor', r => r.supplier, w];
    const ent = ['Última entrada', r => (r.lastReceipt === null ? '—' : `${dmyShort(r.lastReceipt)} (${num(r.daysSinceReceipt)}d)`), 3.0];
    const of = (...st) => items.filter(d => st.includes(d.situation));
    const L = (title, x, cols, note) => itemList(out, multiStore, title, x, cols, note);

    L(`Excesso de estoque (mais de ${limits.excess} dias)`, sortBy(of(S.EXCESS), desc(d => d.excessValue)).slice(0, 20),
        [P, prod(3.7), ['Dias', r => num(r.days), 1.6], ['Valor em estoque', r => rsMil(r.value), 2.2],
            ['Acima do limite', r => rsMil(r.excessValue), 2.2], ent, comprador(2.4), forn(2.5)],
        '"Última entrada" = data da última nota/recebimento do item e há quantos dias foi. Entrada muito recente pode explicar o estoque alto. '
        + 'Lista completa na aba Excesso da planilha.');
    L('Ruptura: zerados com venda e próximos de zerar', sortBy(of(S.STOCKOUT, S.NEAR), desc(d => d.dailyCost)).slice(0, 20),
        [P, prod(3.3), ['Estoque', r => num(r.stock, 0), 2.0], ['Venda/dia', r => num(r.dailySales, 1), 2.2],
            ['Venda/dia a custo', r => rsMil(r.dailyCost), 2.4], ['Dias', r => num(r.days), 1.3], comprador(2.3), forn(2.6)],
        'Ordenado pela venda por dia em reais a preço de custo (venda/dia × custo unitário), do maior para o menor: os primeiros são os que mais '
        + 'deixam de vender se faltarem. Lista completa na aba Ruptura.');
    L('Estoque negativo', sortBy(of(S.NEGATIVE), asc(d => d.stock)).slice(0, 20),
        [P, prod(4.0), ['Estoque', r => num(r.stock, 0), 1.8], ['Última entrada', r => (r.lastReceipt === null ? '—' : dmy(r.lastReceipt)), 2.0],
            ['Origem', r => ({ Produzido: 'Produzido (receita)', Insumo: 'Insumo de receita' }[r.recipe] || 'Compra'), 2.2], comprador(), forn()],
        'Saída maior que a entrada registrada. Itens de compra: confira notas de entrada, transferências pendentes e embalagem. '
        + 'Itens com receita (padaria, confeitaria etc.): confira o apontamento de produção. Lista completa na aba Negativos.');
    L(`Sem venda (com estoque) — sem vender há mais de ${limits.noSales} dias`, sortBy(of(S.NO_SALES), desc(d => d.value)).slice(0, 20),
        [P, prod(), ['Valor parado', r => rsMil(r.value), 2.0], ['Última venda', r => (r.lastSale === null ? '—' : dmyShort(r.lastSale)), 1.8],
            ent, comprador(), forn()],
        'Avaliar promoção, transferência para outra loja, devolução ou troca com o fornecedor. Lista completa na aba "Sem venda (com estoque)".');
    const parado = sortBy(items.filter(d => d.stock > 0 && d.daysNoSale !== null),
        (a, b) => (b.daysNoSale - a.daysNoSale) || (b.value - a.value)).slice(0, 20);
    L('Há mais tempo sem vender (com estoque)', parado,
        [P, prod(4.0), ['Dias sem venda', r => num(r.daysNoSale), 1.8], ['Última venda', r => dmy(r.lastSale), 2.2],
            ['Estoque', r => num(r.stock, 0), 1.9], ['Valor', r => rsMil(r.value), 2.1], comprador(), forn(2.6)],
        'Itens com estoque ordenados pela última venda mais antiga. Itens que nunca venderam não entram aqui (estão na aba "Sem venda (com estoque)"). '
        + 'Na planilha, ordene a coluna "Dias sem venda" da aba Itens para ver todos.');
    L('Risco de vencimento (estimado)', sortBy(of(S.EXPIRY), desc(d => d.value)).slice(0, 20),
        [P, prod(3.6), ['Dias de estoque', r => num(r.days), 1.9], ['Prazo validade', r => num(r.shelfLife), 1.9],
            ['Valor em estoque', r => rsMil(r.value), 2.2], ent, comprador(2.4), forn(2.5)],
        'Estimativa: dias de estoque maiores que o prazo de validade do cadastro do produto (itens sem data de vencimento informada no recebimento).');
}

/** "Fornecedores externos": maior valor acima do limite e mais itens em ruptura. */
function supplierSection(out, items) {
    const fo = groupBy(items.filter(d => !d.internalSupplier), d => [d.supplier]).map(({ key: [k], items: x }) => ({
        k,
        valor: sum(x, d => d.value),
        exc: sum(x, d => d.excessValue),
        custoDia: sum(x, d => d.dailyCost),
        rup: x.filter(d => d.situation === S.STOCKOUT || d.situation === S.NEAR).length,
    }));
    if (!fo.length) return;
    out.push({ type: 'h2', text: 'Fornecedores externos', breakIfLessThan: 5 });
    out.push({ type: 'h3', text: 'Maior valor acima do limite / parado' });
    out.push(table(['Fornecedor', 'Valor em estoque', 'Acima do limite / parado', 'Dias de cobertura'],
        sortBy(fo, desc(f => f.exc)).slice(0, 10).map(f => [f.k, rsMil(f.valor), rsMil(f.exc), num(f.custoDia > 0 ? f.valor / f.custoDia : null)]),
        [8.0, 3.2, 3.8, 3.0]));
    out.push({ type: 'h3', text: 'Mais itens em ruptura ou perto dela' });
    out.push(table(['Fornecedor', 'Itens em ruptura / próximos', 'Valor em estoque'],
        sortBy(fo.filter(f => f.rup > 0), desc(f => f.rup)).slice(0, 10).map(f => [f.k, num(f.rup), rsMil(f.valor)]),
        [9.0, 5.0, 4.0]));
    out.push({ type: 'note', text: 'Lista completa na aba Fornecedores da planilha (inclui os fornecedores internos da rede).' });
}

/** `_pdf_validade`: validade pela data informada no recebimento. */
function validitySection(out, items, multiStore) {
    const v = items.filter(d => d.hasLot);
    if (!v.length) return;
    out.push({ type: 'h2', text: 'Validade (data informada no recebimento)', breakIfLessThan: 6 });
    const v30 = v.filter(d => d.qty30 > 0);
    const v60 = v.filter(d => d.qty60 > 0);
    const nat = v.filter(d => d.notSoldInTime);
    out.push({ type: 'p', text:
        `${v.length} itens com estoque têm data de vencimento (de hoje em diante) informada na conferência de recebimento. `
        + `Vencem em até 30 dias: ${v30.length} itens (${rsMil(sum(v30, d => d.value30))}). Vencem entre 31 e 60 dias: ${v60.length} itens `
        + `(${rsMil(sum(v60, d => d.value60))}). O que já foi vendido sai dos recebimentos que vencem primeiro.`
        + (nat.length ? ` Pela venda média, ${nat.length} itens não vendem a tempo o que vence em até 30 dias (${rsMil(sum(nat, d => d.value30))}): `
            + 'candidatos a promoção, transferência ou troca com o fornecedor.' : '') });
    // NAO_VENDE_A_TEMPO desc, DIAS_VENC asc, VALOR_30 desc (lexsort estável)
    const x = sortBy(v30, (a, b) => (Number(b.notSoldInTime) - Number(a.notSoldInTime))
        || (a.daysToExpiry - b.daysToExpiry) || (b.value30 - a.value30)).slice(0, 30);
    if (x.length) {
        const header = [...(multiStore ? ['Loja'] : []), 'PLU', 'Produto', 'Vence em', 'Dias', 'Qtd. vence em 30 dias', 'Valor', 'Venda/dia',
            'Dias p/ vender', 'Comprador'];
        const col = header.length - 2; // "Dias p/ vender"
        const highlight = [];
        const rows = x.map((r, i) => {
            if (r.notSoldInTime) highlight.push([i, col]);
            return [...(multiStore ? [r.storeName] : []), plu(r.product), pyTitle(r.description), dmyShort(r.nextExpiry), num(r.daysToExpiry),
                num(r.qty30), rsMil(r.value30), num(r.dailySales, 1), r.dailySales <= 0 ? 'sem venda' : num(r.daysToSell), buyerOr(r)];
        });
        out.push(table(header, rows, fit18([...(multiStore ? [1.8] : []), 1.5, 4.0, 1.8, 1.2, 2.0, 1.9, 1.7, 1.9, 2.4]),
            highlight.length ? { highlight } : {}));
        out.push({ type: 'note', text: 'Primeiro os que não vendem a tempo (em vermelho em "Dias p/ vender": a venda média leva mais dias do que '
            + 'faltam para vencer), depois os demais, do vencimento mais próximo. Vencimentos já passados não entram.' });
    }
    out.push({ type: 'note', text: 'Lista completa na aba Validade da planilha.' });
}

/** `_aba_outros`: nome da aba da planilha (até 31 caracteres). */
function otherLocationsSheet(names) {
    return Array.from(`Locais ${names.map(pyTitle).join(' e ')}`).slice(0, 31).join('');
}

/** `_pdf_outros`: saldos fora do local LOJA, só informativo. */
function otherLocationsSection(out, others, multiStore) {
    if (!others || !others.length) return;
    const names = [...new Set(others.map(o => o.location))].sort(cmp);
    out.push({ type: 'h2', text: `Estoque nos locais ${names.join(', ')} (só informativo)`, breakIfLessThan: 5 });
    out.push({ type: 'p', text: 'Saldos fora do local LOJA. Não entram em nenhum número desta análise; estão aqui para conferência. '
        + `Lista item a item na aba "${otherLocationsSheet(names)}" da planilha.` });
    const rows = groupBy(others, o => (multiStore ? [o.storeName, o.location] : [o.location])).map(({ items: x }) => {
        const p = x.filter(o => o.qty > 0);
        const n = x.filter(o => o.qty < 0);
        return [...(multiStore ? [x[0].storeName] : []), x[0].location, qn(p.length), qn(sum(p, o => o.qty)), rsMil(sum(p, o => o.value)),
            qn(n.length), n.length ? qn(sum(n, o => o.qty)) : '—'];
    });
    out.push(table([...(multiStore ? ['Loja'] : []), 'Local', 'Itens com saldo', 'Quantidade (un/kg)', 'Valor', 'Itens negativos', 'Qtd. negativa'],
        rows, fit18([...(multiStore ? [2.5] : []), 3.0, 2.4, 2.8, 2.6, 2.4, 2.6])));
}

const METHOD_TODAY = [
    'Estoque = saldo do local LOJA no Consinco (área de venda + estoque) na hora em que a análise foi gerada. Saldos em outros locais (troca, '
        + 'produção etc.) aparecem com o nome do local, só como informação, e não entram nos cálculos.',
    'Venda/dia = venda média diária do Consinco (a mesma da tela Consulta Produtos). Dias de estoque = disponível (estoque − reservado) ÷ venda/dia, '
        + 'como a coluna "Em dias" da Consulta Produtos.',
    'Valor = estoque × custo líquido unitário do Consinco. "Acima do limite" = valor do estoque que passa do limite de dias de excesso; '
        + 'nos itens sem venda, é todo o valor parado.',
    'Cada item entra em uma só situação, nesta ordem: negativo, zerado com venda, sem venda (com estoque), próximo de ruptura, risco de vencimento, excesso.',
    'Validade: pela data de vencimento informada na conferência de recebimento. Considera-se que o que já foi vendido saiu dos recebimentos que vencem primeiro; '
        + 'o estoque que sobrou é dos recebimentos com vencimento mais distante. Vencimentos já passados não entram. "Risco de vencimento (estimado)" só vale '
        + 'para itens sem vencimento informado no recebimento.',
    'Comparação entre datas: estoque e custo em cada data (datas passadas: fim do dia; hoje: saldo atual). Efeito quantidade = (qtd. 2 − qtd. 1) × custo 1; '
        + 'efeito custo = qtd. 2 × (custo 2 − custo 1).',
    'Mais detalhes, item a item, na planilha Excel gerada junto com este PDF (aba "Como ler").',
];

/** `gerar_pdf` sem comparação. */
function todayPdf(ctx) {
    const { items, limits, multiStore } = ctx;
    const out = [
        { type: 'title', text: ctx.title },
        { type: 'subtitle', text: `Posição do estoque em ${ctx.position}. Somente o local LOJA (área de venda + estoque), valorizado pelo custo líquido do Consinco. `
            + 'Dias de estoque = disponível (estoque − reservado) ÷ venda média diária do Consinco, como na Consulta Produtos.' },
        { type: 'h2', text: 'Resumo' },
    ];
    summaryBlocks(out, ctx.summary, otherLocationBullets(ctx.others));
    out.push(situationTable(items));
    out.push({ type: 'note', text: `Limites: próximo de ruptura = menos de ${limits.stockout} dias de estoque; excesso = mais de ${limits.excess} dias; `
        + `sem venda (com estoque) = sem vender há mais de ${limits.noSales} dias. Cada item entra em uma só situação.` });

    if (multiStore) {
        out.push({ type: 'h2', text: 'Estoque por loja', breakIfLessThan: 5 });
        out.push(groupBlock(items, d => d.storeName, 'Loja', false));
    }
    out.push({ type: 'h2', text: 'Estoque por categoria', breakIfLessThan: 5 });
    out.push(groupBlock(items, d => d.n1, 'Categoria', true));

    itemLists(out, items, limits, multiStore);
    supplierSection(out, items);
    validitySection(out, items, multiStore); // `_pdf_extra` (aqui nunca há comparação)
    otherLocationsSection(out, ctx.others, multiStore);

    out.push({ type: 'h2', text: 'Como a análise é feita', breakIfLessThan: 5 });
    out.push({ type: 'bullets', items: METHOD_TODAY.map(text => ({ text })) });
    return { title: ctx.title, blocks: out };
}

// ------------------------------------------------------------------ PDF de comparação
/** Soma das colunas de valor da comparação num grupo. */
const compTotals = x => ({
    v1: sum(x, c => c.v1), v2: sum(x, c => c.v2), dv: sum(x, c => c.dv),
    effQty: sum(x, c => c.effQty), effCost: sum(x, c => c.effCost), entriesValue: sum(x, c => c.entriesValue),
});

/** `_pdf_comparacao`: resumo em perguntas, categorias, fornecedores e itens. */
function comparisonSections(out, comp, dates, multiStore) {
    const lab1 = dmy(dates.d1);
    const lab2 = dmy(dates.d2);
    const { v1: V1, v2: V2, effQty: eq, effCost: ec, entriesValue: ent } = compTotals(comp);
    const saidas = V1 + ent - V2; // aproximado: o que saiu (venda, transferência, perda...) a custo
    const pct = V1 ? (V2 / V1 - 1) * 100 : 0;
    const zerou = comp.filter(c => c.q1 > 0 && c.q2 <= 0);
    const novos = comp.filter(c => c.q1 <= 0 && c.q2 > 0);
    const cat = sortBy(groupBy(comp, c => [c.n1]).map(({ key: [k], items: x }) => ({ k, ...compTotals(x) })), desc(g => g.dv));
    const fo = groupBy(comp.filter(c => !c.internalSupplier), c => [c.supplier]).map(({ key: [k], items: x }) => ({ k, ...compTotals(x) }));

    // ---- Resumo da comparação
    out.push({ type: 'h2', text: 'Resumo da comparação' });
    const perguntas = [
        ['O estoque aumentou ou diminuiu?',
            // como no Python, `.replace('.', ',', 1)` vale para todo o trecho até o "%"
            `${V2 >= V1 ? 'Aumentou' : 'Diminuiu'}: passou de ${rsMil(V1)} em ${lab1} para ${rsMil(V2)} em ${lab2} (${pct >= 0 ? '+' : MINUS}${fixed(Math.abs(pct), 1)}%`
                .replace('.', ',') + `), uma diferença de ${sinal(V2 - V1)}.`],
        ['Foi quantidade ou custo?',
            `Efeito quantidade (mais ou menos unidades em estoque): ${sinal(eq)}. Efeito custo (as mesmas unidades com custo diferente): ${sinal(ec)}. `
            + (Math.abs(eq) >= Math.abs(ec) ? 'A maior parte veio da quantidade.' : 'A maior parte veio do custo.')],
        ['Quanto entrou e quanto saiu?',
            `Entraram ${rsMil(ent)} (compras, transferências e devoluções, a custo) e saíram cerca de ${rsMil(Math.max(saidas, 0))} `
            + '(vendas, transferências, quebras etc.). ' + (ent > saidas ? 'Entrou mais do que saiu.' : 'Saiu mais do que entrou.')],
    ];
    let txt = '';
    const sobe = cat.filter(g => g.dv > 0).slice(0, 3);
    const desce = sortBy(cat.filter(g => g.dv < 0), asc(g => g.dv)).slice(0, 3);
    if (sobe.length) txt += `Mais aumentaram: ${sobe.map(g => `${titleDep(g.k)} (${sinal(g.dv)})`).join('; ')}. `;
    if (desce.length) txt += `Mais diminuíram: ${desce.map(g => `${titleDep(g.k)} (${sinal(g.dv)})`).join('; ')}.`;
    perguntas.push(['Quais categorias mais variaram?', txt || 'Nenhuma variação relevante.']);
    const fe = sortBy(fo, desc(f => f.entriesValue));
    if (fe.length && fe[0].entriesValue > 0) {
        perguntas.push(['Qual fornecedor entregou mais?', `${fe.slice(0, 3).map(f => `${f.k} (${rsMil(f.entriesValue)})`).join('; ')}.`]);
    }
    const fs = sortBy(fo, desc(f => f.dv));
    if (fs.length && fs[0].dv > 0) {
        perguntas.push(['Estoque de qual fornecedor mais cresceu?',
            `${fs.filter(f => f.dv > 0).slice(0, 3).map(f => `${f.k} (${sinal(f.dv)})`).join('; ')}.`]);
    }
    perguntas.push(['Quantos itens zeraram ou voltaram?',
        `${qn(zerou.length)} itens tinham estoque em ${lab1} e estavam zerados em ${lab2} (${rsMil(sum(zerou, c => c.v1))} em ${lab1}); `
        + `${qn(novos.length)} estavam zerados em ${lab1} e tinham estoque em ${lab2} (${rsMil(sum(novos, c => c.v2))}).`]);
    out.push({ type: 'bullets', items: perguntas.map(([bold, text]) => ({ bold, text })) });

    // ---- Por categoria
    out.push({ type: 'h2', text: 'Variação por categoria', breakIfLessThan: 5 });
    const catRows = cat.map(g => [titleDep(g.k), rsMil(g.v1), rsMil(g.v2), sinal(g.dv), sinal(g.effQty), sinal(g.effCost), rsMil(g.entriesValue)]);
    catRows.push(['Total', rsMil(V1), rsMil(V2), sinal(V2 - V1), sinal(eq), sinal(ec), rsMil(ent)]);
    out.push(table(['Categoria', `Estoque ${lab1}`, `Estoque ${lab2}`, 'Variação', 'Efeito quantidade', 'Efeito custo', 'Entradas'],
        catRows, fit18([3.8, 2.5, 2.5, 2.4, 2.5, 2.4, 2.3])));
    const n2 = groupBy(comp, c => [c.n1, c.n2]).map(({ key: [a, b], items: x }) => ({ a, b, ...compTotals(x) }));
    if (n2.length > 1) {
        const x = [
            ...sortBy(n2.filter(g => g.dv > 0), desc(g => g.dv)).slice(0, 8),
            ...sortBy(n2.filter(g => g.dv < 0), asc(g => g.dv)).slice(0, 8),
        ];
        if (x.length) {
            out.push({ type: 'h3', text: 'Nível 2 que mais variaram (aumentos e reduções)', breakIfLessThan: 5 });
            out.push(table(['Categoria', 'Nível 2', `Estoque ${lab1}`, `Estoque ${lab2}`, 'Variação'],
                x.map(g => [titleDep(g.a), titleDep(g.b), rsMil(g.v1), rsMil(g.v2), sinal(g.dv)]), fit18([3.6, 4.6, 2.8, 2.8, 2.6])));
        }
    }

    // ---- Fornecedores
    if (fo.length) {
        out.push({ type: 'h2', text: 'Fornecedores', breakIfLessThan: 5 });
        for (const [title, x] of [
            ['Quem mais entregou no período', fe.slice(0, 10)],
            ['Estoque que mais cresceu', fs.filter(f => f.dv > 0).slice(0, 10)],
            ['Estoque que mais diminuiu', sortBy(fo.filter(f => f.dv < 0), asc(f => f.dv)).slice(0, 10)],
        ]) {
            if (!x.length) continue;
            out.push({ type: 'h3', text: title, breakIfLessThan: 4 });
            out.push(table(['Fornecedor', 'Entradas no período', `Estoque ${lab1}`, `Estoque ${lab2}`, 'Variação'],
                x.map(f => [f.k, rsMil(f.entriesValue), rsMil(f.v1), rsMil(f.v2), sinal(f.dv)]), fit18([6.2, 2.9, 2.9, 2.9, 2.6])));
        }
        out.push({ type: 'note', text: 'Só fornecedores externos (as empresas da rede ficam de fora). Fornecedor = fornecedor principal da família do produto.' });
    }

    // ---- Itens
    const itens = (title, x, note) => {
        if (!x.length) return;
        out.push({ type: 'h3', text: title, breakIfLessThan: 5 });
        out.push(table([...(multiStore ? ['Loja'] : []), 'PLU', 'Produto', `Qtd. ${lab1} → ${lab2}`, 'Variação', 'Ef. qtd.', 'Ef. custo', 'Fornecedor'],
            x.map(r => [...(multiStore ? [r.storeName] : []), plu(r.product), pyTitle(r.description), `${num(r.q1)} → ${num(r.q2)}`, sinal(r.dv),
                sinal(r.effQty), sinal(r.effCost), r.supplier]),
            fit18([...(multiStore ? [1.8] : []), 1.5, 4.2, 2.6, 2.0, 1.9, 1.9, 3.2])));
        if (note) out.push({ type: 'note', text: note });
    };
    out.push({ type: 'h2', text: 'Itens', breakIfLessThan: 5 });
    itens('Itens que mais aumentaram o estoque', sortBy(comp, desc(c => c.dv)).slice(0, 15));
    itens('Itens que mais diminuíram o estoque', sortBy(comp, asc(c => c.dv)).slice(0, 15));
    itens(`Itens que zeraram (tinham estoque em ${lab1}, zerados em ${lab2})`, sortBy(zerou, desc(c => c.v1)).slice(0, 15),
        'Ordenado pelo valor que havia na primeira data. Confira se é falta de compra ou item que saiu de linha.');
    itens(`Itens que voltaram a ter estoque (zerados em ${lab1})`, sortBy(novos, desc(c => c.v2)).slice(0, 15));
    out.push({ type: 'note', text: 'Lista completa, item a item, nas abas Comparação Itens, Comparação Categorias e Comparação Fornecedores da planilha.' });
}

const METHOD_COMPARISON = [
    'Estoque de cada data = saldo do local LOJA no fim do dia (ou no momento da análise, quando a data é hoje).',
    'Valor = quantidade × custo líquido do Consinco naquela data. Efeito quantidade = (qtd. data 2 − qtd. data 1) × custo da data 1; '
        + 'efeito custo = qtd. data 2 × (custo data 2 − custo data 1). Os dois somados dão a variação.',
    'Entradas = notas de entrada (compras e transferências recebidas) e lançamentos de entrada no estoque do período, a custo da data 2. '
        + 'Saídas ≈ estoque da data 1 + entradas − estoque da data 2 (vendas, transferências enviadas, quebras, consumo...).',
    'Fornecedor = fornecedor principal da família do produto; empresas da rede ficam fora dos rankings de fornecedor.',
    'Quando a Data 2 é hoje, o estoque dela é o saldo atual (o mesmo da "situação de hoje"); a venda do dia ainda está acontecendo.',
];

/** `_gerar_pdf_comparacao`: foco nas diferenças; a foto de hoje entra só como resumo no fim. */
function comparisonPdf(ctx) {
    const { d1, d2 } = ctx.dates;
    const rot = x => (x >= ctx.today ? `${dmy(x)} (posição do momento da análise)` : `${dmy(x)} (fim do dia)`);
    const out = [
        { type: 'title', text: ctx.title },
        { type: 'subtitle', text: `Estoque do local LOJA em ${rot(d1)} comparado com ${rot(d2)}, `
            + `valorizado pelo custo líquido de cada data. Gerado em ${ctx.position}.` },
    ];
    comparisonSections(out, ctx.comparison, ctx.dates, ctx.multiStore);

    out.push({ type: 'h2', text: 'Situação do estoque hoje (resumo)', breakIfLessThan: 6 });
    summaryBlocks(out, ctx.summary);
    out.push(situationTable(ctx.items));
    out.push({ type: 'note', text: 'As listas item a item da situação de hoje (excesso, ruptura, negativos, validade...) estão na planilha Excel gerada junto, '
        + 'ou gere a análise com a opção "Só o estoque de hoje" para ter o PDF completo.' });

    out.push({ type: 'h2', text: 'Como a comparação é feita', breakIfLessThan: 5 });
    out.push({ type: 'bullets', items: METHOD_COMPARISON.map(text => ({ text })) });
    return { title: ctx.title, blocks: out };
}

/**
 * Monta os blocos do PDF da Análise de Estoque. Com comparação (lista não
 * vazia) é o PDF das diferenças entre as duas datas; senão, o do estoque de hoje.
 *
 * @param {object} ctx
 * @param {string} ctx.title
 * @param {string} ctx.position - 'DD/MM/AAAA HH:MM'
 * @param {string} ctx.today - 'AAAA-MM-DD'
 * @param {{stockout:number, excess:number, noSales:number}} ctx.limits
 * @param {boolean} ctx.multiStore
 * @param {object[]} ctx.items - `classifyItems`
 * @param {object[]} ctx.others - `prepareOtherLocations`
 * @param {object[]|null} ctx.comparison - `compareDates` (null = não pedida)
 * @param {{d1: string, d2: string}|null} ctx.dates
 * @param {{lead: string, topics: [string, string][]}} ctx.summary - `stockSummary`
 * @returns {{ title: string, blocks: object[] }}
 */
function buildStockPdfContent(ctx) {
    if (ctx.comparison && ctx.comparison.length) return comparisonPdf(ctx);
    return todayPdf(ctx);
}

module.exports = { buildStockPdfContent };
