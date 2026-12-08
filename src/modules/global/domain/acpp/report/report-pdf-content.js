'use strict';

/**
 * @fileoverview Conteúdo do PDF da análise de Lucratividade, como uma lista de
 * blocos (título, parágrafo, tabela, gráfico…). Porte de
 * `motor/relatorio_pdf.py` + `validade.secao_pdf`: mesmas seções, na mesma
 * ordem, com os mesmos textos e colunas. Quem desenha (HTML + Puppeteer) fica
 * na infraestrutura — aqui é só dado, para dar para testar e comparar.
 *
 * Blocos:
 *   { type: 'title' | 'subtitle' | 'h2' | 'h3' | 'note', text }
 *   { type: 'p', text, bold? }                  — `bold` = prefixo em negrito
 *   { type: 'bullets', items: [{ bold?, text }], ordered? }
 *   { type: 'table', header: string[], rows: string[][], widths: number[] (cm) }
 *   { type: 'chart', start, end, steps: [{ label, value }] }
 *   { type: 'pagebreak' }
 *
 * @module modules/global/domain/acpp/report/report-pdf-content
 */

const { EFFECTS, ALERT_TYPES } = require('./report.constants');
const {
    pct, pctTrunc, pp, rsMil, nc, titleDep, pyTitle, qtyItems,
    deltaMoney: dv, deltaPct: dpct, deltaPp: dpp, deltaUnit,
} = require('./report-format');

/** Rótulos curtos das barras do gráfico da ponte (quebra de linha = `\n`). */
const CHART_LABELS = Object.freeze({
    mix_channel: 'Mix canal', mix_category: 'Mix\ncategoria', mix_level2: 'Mix\nnível 2', mix_product: 'Mix\nproduto',
    mix_offer: 'Oferta no\nmesmo item', cost: 'Custo de\ncompra', price: 'Preço de\nvenda', tax: 'Imposto', other: 'Outros',
});

const m = (l, v) => (Math.abs(v) > 0.005 ? l / v : 0);
const mg = v => (v === null || v === undefined ? '—' : pct(v, 1));
const byDesc = f => (a, b) => f(b) - f(a);
const byAsc = f => (a, b) => f(a) - f(b);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const table = (header, rows, widths) => ({ type: 'table', header, rows: rows.map(r => r.map(c => String(c))), widths });

/** "do item" / "dos 3 itens". */
const nOf = (n, sing, plur) => (n === 1 ? `do ${sing}` : `dos ${n} ${plur}`);

/** Até `n` exemplos "Nome (PLU 123)". */
function examples(list, n = 3) {
    return list.filter(([name]) => typeof name === 'string').slice(0, n).map(([name, code]) => nc(name, code)).join(', ');
}

function unitVariation(p) {
    const both = p.qty0 > 0 && p.qty1 > 0;
    return {
        cu: both && p.cost0 > 0 ? deltaUnit((p.cost1 / p.qty1) / (p.cost0 / p.qty0) - 1) : '—',
        pu: both && p.sales0 > 0 ? deltaUnit((p.sales1 / p.qty1) / (p.sales0 / p.qty0) - 1) : '—',
    };
}

function productRows(list, V1R) {
    return list.map(p => {
        const { cu, pu } = unitVariation(p);
        const m0 = p.sales0 > 0 ? pct(p.profit0 / p.sales0, 1) : 'sem venda';
        const m1 = p.sales1 > 0 ? pct(p.profit1 / p.sales1, 1) : 'sem venda';
        return [p.product, pyTitle(p.productName), p.buyer || '—', `${m0} → ${m1}`, cu, pu, rsMil(p.total * V1R), p.cause];
    });
}

const PRODUCT_HEADER = ['PLU', 'Produto', 'Comprador', 'Margem P1 → P2', 'Var. custo unit.', 'Var. preço unit.', 'Impacto (R$)', 'Causa'];
const PRODUCT_WIDTHS = [1.55, 3.95, 2.4, 2.3, 1.5, 1.5, 1.9, 2.9];

// ------------------------------------------------------------------ seções
function summarySection(out, ctx, texts) {
    const { all, recurring: rec, b2b } = ctx.totals;
    out.push({ type: 'h2', text: 'Resumo' });
    out.push({ type: 'p', text: texts.summary.lead });
    out.push({ type: 'bullets', items: texts.summary.topics.map(([title, text]) => ({ bold: `${title}:`, text })) });
    const rows = [
        ['Venda líquida', rsMil(all.sales0), rsMil(all.sales1), dv(all.sales0, all.sales1), dpct(all.sales0, all.sales1)],
        ['Lucratividade', rsMil(all.profit0), rsMil(all.profit1), dv(all.profit0, all.profit1), dpct(all.profit0, all.profit1)],
        ['Lucratividade %', pctTrunc(all.margin0), pctTrunc(all.margin1), dpp(all.margin0, all.margin1), ''],
    ];
    if (texts.hasB2b) {
        rows.push(['Lucratividade % sem B2B (loja + online)', pct(rec.margin0), pct(rec.margin1), dpp(rec.margin0, rec.margin1), '']);
        rows.push(['Venda B2B (nota fiscal para empresas)', rsMil(b2b.sales0), rsMil(b2b.sales1), dv(b2b.sales0, b2b.sales1), dpct(b2b.sales0, b2b.sales1)]);
    }
    out.push(table(['Indicador', 'Período 1', 'Período 2', 'Variação', 'Var. %'], rows, [6.4, 2.9, 2.9, 3.2, 2.6]));
}

function bridgeSection(out, ctx, texts) {
    const t = ctx.totals;
    const steps = [];
    if (texts.hasB2b) steps.push({ label: 'Retira B2B\nperíodo 1', value: t.recurring.margin0 - t.all.margin0 });
    for (const e of EFFECTS) steps.push({ label: CHART_LABELS[e], value: t.effects[e] });
    if (texts.hasB2b) steps.push({ label: 'Inclui B2B\nperíodo 2', value: t.all.margin1 - t.recurring.margin1 });
    out.push({ type: 'h2', text: 'Ponte da margem' });
    out.push({ type: 'chart', start: t.all.margin0, end: t.all.margin1, steps });
    out.push({ type: 'note', text: 'Como ler: cada barra mostra quanto um fator somou (verde) ou tirou (vermelho) da lucratividade, em pontos '
        + 'percentuais (p.p.). A soma de todas as barras é a diferença entre a margem do período 1 e a do período 2.' });
    const legend = [];
    if (texts.hasB2b) {
        legend.push(['Retira / Inclui B2B', 'Tira do período 1 e devolve no período 2 as vendas por nota fiscal para empresas, '
            + 'para comparar só a venda do dia a dia (loja + online)']);
    }
    legend.push(
        ['Mix canal', 'Mudou a divisão das vendas entre loja física, e-commerce e iFood, que têm margens diferentes (ver tabela por canal abaixo)'],
        ['Mix categoria', 'Categorias de margem maior ou menor ganharam ou perderam participação nas vendas'],
        ['Mix nível 2', 'Dentro de cada categoria, subcategorias de margem diferente ganharam ou perderam participação'],
        ['Mix produto', 'Dentro de cada subcategoria, produtos de margem diferente ganharam ou perderam participação, '
            + 'inclusive itens que começaram ou deixaram de vender'],
        ['Oferta no mesmo item', 'No mesmo produto, mudou a fatia vendida pelo preço de oferta'],
        ['Custo de compra', 'Mudança no custo unitário de compra dos produtos (saldo entre os que ficaram mais caros e os mais baratos)'],
        ['Preço de venda', 'Mudança no preço médio de venda dos produtos'],
        ['Imposto', 'Mudança na carga de impostos sobre a venda'],
        ['Outros', 'Despesas descontadas na lucratividade, devoluções, ajustes sem quantidade e arredondamentos'],
    );
    out.push({ ...table(['Barra', 'O que significa'], legend, [3.6, 14.4]), keepTogether: true });
}

function channelSection(out, ctx) {
    if (!ctx.channels.length) return;
    out.push({ type: 'h2', text: 'Vendas por canal (loja + online)' });
    const rows = ctx.channels.map(c => {
        const m0 = c.sales0 > 0 ? pct(c.margin0, 1) : '—';
        const m1 = c.sales1 > 0 ? pct(c.margin1, 1) : '—';
        const dm = c.sales0 > 0 && c.sales1 > 0 ? ` (${dpp(c.margin0, c.margin1, 2)})` : '';
        return [c.name, rsMil(c.sales0), rsMil(c.sales1), `${dv(c.sales0, c.sales1)} (${dpct(c.sales0, c.sales1)})`,
            `${pct(c.share0, 1)} → ${pct(c.share1, 1)} (${dpp(c.share0, c.share1, 1)})`, `${m0} → ${m1}${dm}`];
    });
    out.push(table(['Canal', 'Venda P1', 'Venda P2', 'Variação da venda', 'Participação P1 → P2 (variação)', 'Margem P1 → P2 (variação)'],
        rows, [2.0, 2.2, 2.2, 3.4, 4.1, 4.1]));
    out.push({ type: 'note', text: 'Quando um canal de margem menor ganha participação, a lucratividade total cai mesmo sem mudança de preço ou custo. '
        + 'Esse é o efeito da barra "Mix canal".' });
}

function faqSection(out, texts) {
    out.push({ type: 'h2', text: 'Perguntas frequentes sobre a variação' });
    texts.faq.forEach(([q, a], i) => out.push({ type: 'p', bold: `${i + 1}. ${q}`, text: a }));
}

function departmentSection(out, ctx) {
    out.push({ type: 'h2', text: 'Variação por categoria (loja + online)', breakIfLessThan: 5 });
    const rows = [...ctx.departments].sort(byAsc(d => d.total)).map(d => {
        const m0 = d.sales0 > 0 ? pct(d.margin0, 1) : '—';
        const m1 = d.sales1 > 0 ? pct(d.margin1, 1) : '—';
        const dm = d.sales0 > 0 && d.sales1 > 0 ? ` (${dpp(d.margin0, d.margin1, 2)})` : '';
        return [titleDep(d.n1), rsMil(d.sales0), rsMil(d.sales1), dv(d.sales0, d.sales1),
            `${m0} → ${m1}${dm}`, `${pct(d.share0, 1)} → ${pct(d.share1, 1)}`, pp(d.cost), pp(d.total)];
    });
    out.push(table(['Categoria', 'Venda P1', 'Venda P2', 'Var. venda', 'Margem P1 → P2 (variação)', 'Part. vendas P1 → P2', 'Efeito custo (p.p.)', 'Impacto total (p.p.)'],
        rows, [2.6, 1.9, 1.9, 2.0, 3.6, 2.6, 1.7, 1.7]));
}

function productSections(out, ctx) {
    const V1R = ctx.totals.recurring.sales1;
    out.push({ type: 'h2', text: 'Itens que mais tiraram margem', breakIfLessThan: 5 });
    out.push(table(PRODUCT_HEADER, productRows(ctx.products.slice(0, 15), V1R), PRODUCT_WIDTHS));
    out.push({ type: 'note', text: 'Impacto (R$) = quanto o item mexeu na margem, convertido em lucro sobre a venda do período 2. '
        + 'Lista completa com ação sugerida na aba Top Problemas da planilha.' });
    out.push({ type: 'h2', text: 'Itens que mais ajudaram', breakIfLessThan: 5 });
    out.push(table(PRODUCT_HEADER, productRows([...ctx.products].sort(byDesc(p => p.total)).slice(0, 10), V1R), PRODUCT_WIDTHS));
}

function supplierSection(out, ctx) {
    const all = ctx.suppliers || [];
    const internal = all.filter(s => s.supplierInternal);
    const fo = all.filter(s => !s.supplierInternal);
    if (!fo.length) return;
    out.push({ type: 'h2', text: 'Fornecedores (loja + online)', breakIfLessThan: 6 });
    out.push({ type: 'note', text: 'Resultado somado dos produtos de cada fornecedor principal externo. "Lucro" é a lucratividade em R$; '
        + '"Impacto" é quanto o fornecedor mexeu na margem do período 1 para o 2, em R$ de lucro.' });
    if (internal.length) {
        out.push({ type: 'note', text: 'Os itens supridos pela própria rede (produção própria da loja e transferências de outras unidades, como o CEASA) '
            + `ficam fora destas tabelas: ${internal.map(s => `${s.supplier}: ${rsMil(s.sales1)} de venda e ${rsMil(s.profit1)} de lucro no período 2`).join('; ')}.` });
    }
    out.push({ type: 'h3', text: 'Maior lucro no período 2' });
    out.push(table(['Fornecedor', 'Venda P2', 'Var. venda', 'Lucro P2', 'Var. lucro', 'Margem P1 → P2', 'Var. margem'],
        [...fo].sort(byDesc(s => s.profit1)).slice(0, 10).map(s => [
            s.supplier, rsMil(s.sales1), dv(s.sales0, s.sales1), rsMil(s.profit1), (s.profitChange >= 0 ? '+' : '') + rsMil(s.profitChange),
            `${mg(s.margin0)} → ${mg(s.margin1)}`, s.margin0 === null || s.margin1 === null ? '—' : dpp(s.margin0, s.margin1, 2),
        ]), [4.6, 2.1, 2.3, 2.1, 2.3, 2.6, 2.0]));
    const loss = fo.filter(s => s.profit1 < -1).sort(byAsc(s => s.profit1)).slice(0, 10);
    out.push({ type: 'h3', text: 'Prejuízo no período 2 (venderam abaixo do custo)' });
    if (loss.length) {
        out.push(table(['Fornecedor', 'Venda P2', 'Prejuízo P2', 'Margem P2', 'Verba sell out P2', 'Resultado com a verba', 'Itens'],
            loss.map(s => {
                const vb = s.verba1 || 0;
                return [s.supplier, rsMil(s.sales1), rsMil(s.profit1), mg(s.margin1), vb > 0 ? rsMil(vb) : '—', vb > 0 ? rsMil(s.profit1 + vb) : '—', s.items];
            }), [5.0, 2.2, 2.3, 2.0, 2.4, 2.6, 1.5]));
        out.push({ type: 'note', text: 'Prejuízo sem verba costuma indicar custo errado, preço errado ou oferta abaixo do custo. Com verba sell out, a venda abaixo do custo '
            + 'foi combinada com o fornecedor: confira se a verba cobre a diferença. Detalhe na aba Alertas Cadastro.' });
    } else {
        out.push({ type: 'p', text: 'Nenhum fornecedor deu prejuízo no período 2.' });
    }
    for (const [title, sub] of [
        ['Mais tiraram lucratividade (período 1 → 2)', fo.filter(s => s.total < 0).slice(0, 10)],
        ['Mais ajudaram a lucratividade (período 1 → 2)', fo.filter(s => s.total > 0).sort(byDesc(s => s.total)).slice(0, 10)],
    ]) {
        if (!sub.length) continue;
        out.push({ type: 'h3', text: title });
        out.push(table(['Fornecedor', 'Margem P1 → P2', 'Impacto (R$)', 'Motivo principal'],
            sub.map(s => [s.supplier, `${mg(s.margin0)} → ${mg(s.margin1)}`, rsMil(s.impact), s.reason]), [7.4, 3.2, 2.6, 4.8]));
    }
    out.push({ type: 'note', text: 'Lista completa, com o motivo aberto em R$ (custo, preço, ofertas, mix), na aba Fornecedores da planilha.' });
}

function validitySection(out, A) {
    if (!A) return;
    const a = A.periods.P1;
    const b = A.periods.P2;
    out.push({ type: 'h2', text: 'Ofertas de validade e próximo ao vencimento', breakIfLessThan: 7 });
    out.push({ type: 'note', text: 'Vendas feitas com a etiqueta da aplicação "Produtos próximos ao vencimento" e vendas em promoções cujo nome cita '
        + 'validade ou vencimento (inclusive com erros de digitação, como "Validdae" ou "Valiade").' });
    const diffItems = b.items - a.items;
    out.push(table(['Indicador', 'Período 1', 'Período 2', 'Variação'], [
        ['Venda nessas ofertas', rsMil(a.sales), rsMil(b.sales), `${dv(a.sales, b.sales)} (${dpct(a.sales, b.sales)})`],
        ['Participação no faturamento', pct(a.share, 2), pct(b.share, 2), dpp(a.share, b.share)],
        ['Lucratividade dessas vendas (R$)', rsMil(a.profit), rsMil(b.profit), dv(a.profit, b.profit)],
        ['Margem dessas vendas', pct(a.margin, 1), pct(b.margin, 1), dpp(a.margin, b.margin, 1)],
        ['Margem do restante da venda', pct(a.restMargin, 1), pct(b.restMargin, 1), dpp(a.restMargin, b.restMargin, 1)],
        ['Efeito na lucratividade total', `${pp(a.effect)} p.p.`, `${pp(b.effect)} p.p.`, dpp(a.effect, b.effect)],
        ['Deixou de ganhar (vs. margem normal)', rsMil(a.lostProfit), rsMil(b.lostProfit), dv(a.lostProfit, b.lostProfit)],
        ['Itens', String(a.items), String(b.items), `${diffItems >= 0 ? '+' : ''}${diffItems}`],
        ['Itens vendidos abaixo do custo', `${a.lossItems} (${rsMil(a.lossValue)})`, `${b.lossItems} (${rsMil(b.lossValue)})`, ''],
    ], [6.2, 3.6, 3.6, 4.6]));
    out.push({ type: 'note', text: '"Efeito na lucratividade total" = lucratividade com essas vendas − lucratividade sem elas. '
        + '"Deixou de ganhar" = quanto a mais de lucro essas vendas dariam com a margem normal do mesmo item no período.' });

    if (A.origins.length) {
        out.push({ type: 'h3', text: 'Por origem' });
        out.push(table(['Origem', 'Venda P1', 'Venda P2', 'Variação', 'Margem P1 → P2', 'Itens P1 → P2'],
            A.origins.map(o => [o.origin, rsMil(o.sales0), rsMil(o.sales1), dpct(o.sales0, o.sales1),
                `${o.sales0 ? pct(m(o.profit0, o.sales0), 1) : '—'} → ${o.sales1 ? pct(m(o.profit1, o.sales1), 1) : '—'}`, `${o.items0} → ${o.items1}`]),
            [5.4, 2.3, 2.3, 2.0, 3.2, 2.8]));
    }
    const cats = A.categories.slice(0, 10);
    if (cats.length) {
        out.push({ type: 'h3', text: 'Por categoria' });
        out.push(table(['Categoria', 'Venda P1', 'Venda P2', '% da venda da categoria P1 → P2', 'Margem P2', 'Deixou de ganhar P2'],
            cats.map(c => [titleDep(c.n1), rsMil(c.sales0), rsMil(c.sales1), `${pct(c.share0, 1)} → ${pct(c.share1, 1)}`,
                c.sales1 ? pct(m(c.profit1, c.sales1), 1) : '—', rsMil(c.lostProfit1)]),
            [5.0, 2.3, 2.3, 3.6, 2.2, 2.6]));
    }
    const i2 = A.items.filter(i => i.period === 'P2').sort(byDesc(i => i.lostProfit)).slice(0, 12);
    if (i2.length) {
        out.push({ type: 'h3', text: 'Itens que mais deixaram de ganhar no período 2', breakIfLessThan: 5 });
        out.push(table(['Produto', 'Origem', 'Venda P2', 'Margem P2', 'Margem normal', 'Deixou de ganhar', 'Também no P1'],
            i2.map(i => [nc(i.productName, i.product), i.originShort, rsMil(i.sales), pct(i.margin, 1), pct(i.normalMargin, 1),
                rsMil(i.lostProfit), i.inBothPeriods ? 'Sim' : 'Não']),
            [4.9, 2.9, 2.0, 1.9, 2.0, 2.3, 1.6]));
    }
    const sup = A.suppliers.slice(0, 8);
    if (sup.length) {
        out.push({ type: 'h3', text: 'Fornecedores com mais venda nessas ofertas no período 2' });
        out.push(table(['Fornecedor', 'Itens', 'Venda nessas ofertas', '% da venda do fornecedor', 'Margem', 'Deixou de ganhar'],
            sup.map(s => [s.supplier, s.items, rsMil(s.sales), pct(s.share, 1), pct(m(s.profit, s.sales), 1), rsMil(s.lostProfit)]),
            [5.6, 1.3, 2.9, 3.2, 1.9, 3.1]));
    }
    const obs = [];
    if (A.recurring) {
        obs.push(`${A.recurring} dos ${A.itemsP2} itens do período 2 também foram para oferta de validade no período 1. `
            + 'Repetição costuma indicar compra acima do giro ou produto chegando com validade curta: vale revisar o pedido '
            + 'ou negociar troca com o fornecedor.');
    }
    if (b.lossItems) {
        obs.push(`${b.lossItems} itens foram vendidos abaixo do custo nessas ofertas no período 2 (${rsMil(b.lossValue)} de prejuízo). `
            + 'Em validade isso é esperado, mas o valor mostra o custo de não vender a tempo.');
    }
    if (b.share > 0 && a.share > 0 && b.share > a.share * 1.2) {
        obs.push('A participação dessas ofertas no faturamento cresceu mais de 20%: acompanhe os itens recorrentes e as categorias da tabela acima.');
    }
    if (obs.length) out.push({ type: 'bullets', items: obs.map(text => ({ text })) });
    out.push({ type: 'note', text: 'Lista completa, item a item e nos dois períodos, na aba Validade da planilha.' });
}

function b2bSection(out, ctx, texts) {
    const cli = ctx.b2bClients || [];
    if (!texts.hasB2b || !cli.length) return;
    out.push({ type: 'h2', text: 'Vendas B2B (nota fiscal para empresas)', breakIfLessThan: 5 });
    const agg = new Map();
    for (const c of cli) {
        const k = `${c.period}\u0001${c.clientName}`;
        const g = agg.get(k) || { period: c.period, name: c.clientName, docs: 0, sales: 0, profit: 0 };
        g.docs += c.docs;
        g.sales += c.sales;
        g.profit += c.profit;
        agg.set(k, g);
    }
    const rows = [];
    for (const per of [...new Set([...agg.values()].map(g => g.period))].sort()) {
        [...agg.values()].filter(g => g.period === per).sort(byDesc(g => g.sales)).slice(0, 5)
            .forEach(g => rows.push([per === 'P1' ? 'P1' : 'P2', pyTitle(g.name), Math.trunc(g.docs), rsMil(g.sales),
                g.sales ? pct(g.profit / g.sales, 1) : '—']));
    }
    out.push(table(['Período', 'Cliente', 'NFs', 'Valor (todas as categorias)', 'Margem'], rows, [1.8, 7.7, 1.3, 3.8, 2.2]));
    for (const [per, label] of [['P1', 'período 1'], ['P2', 'período 2']]) {
        const byCat = new Map();
        for (const c of cli.filter(x => !x.inAnalysis && x.period === per)) byCat.set(c.n1, (byCat.get(c.n1) || 0) + c.sales);
        if (!byCat.size) continue;
        const list = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
        const total = list.reduce((s, [, v]) => s + v, 0);
        out.push({ type: 'note', text: `Ficaram fora da análise no ${label}, por não fazerem parte das categorias do relatório: `
            + `${list.map(([k, v]) => `${titleDep(k)} (${rsMil(v)})`).join(', ')}. Total de ${rsMil(total)}.` });
    }
}

function alertSection(out, ctx) {
    const al = ctx.alerts || [];
    out.push({ type: 'h2', text: 'Alertas de cadastro', breakIfLessThan: 5 });
    out.push({ type: 'note', text: 'Itens com problema no custo cadastrado, nos dois períodos. Eles distorcem a margem e devem ser corrigidos.' });
    if (!al.length) {
        out.push({ type: 'p', text: 'Nenhum alerta: não houve item com custo zerado, custo negativo ou vendido abaixo do custo nos dois períodos.' });
    } else {
        const rows = [];
        for (const type of [ALERT_TYPES.zeroCost, ALERT_TYPES.negativeCost, ALERT_TYPES.negativeMargin, ALERT_TYPES.negativeMarginVerba]) {
            const x = al.filter(a => a.type === type);
            if (!x.length) continue;
            const cells = ['Período 1', 'Período 2'].map(per => {
                const y = x.filter(a => a.period === per);
                return y.length ? `${qtyItems(y.length)} · ${rsMil(y.reduce((s, a) => s + a.sales, 0))}` : 'nenhum';
            });
            const seen = new Set();
            const ex = [...x].sort(byDesc(a => a.sales)).filter(a => !seen.has(a.product) && seen.add(a.product)).slice(0, 3)
                .map(a => nc(String(a.description).split(' — ')[0], a.product)).join(', ');
            rows.push([type, ...cells, ex]);
        }
        if (rows.length) out.push(table(['Tipo de alerta', 'Período 1', 'Período 2', 'Exemplos'], rows, [5.0, 2.9, 2.9, 7.2]));
    }
    if (al.some(a => a.type === ALERT_TYPES.negativeMarginVerba)) {
        out.push({ type: 'note', text: '"Com verba sell out": o item vendeu abaixo do custo, mas teve verba de bonificação (Verba Bon. da Consulta Produtos) '
            + 'negociada com o fornecedor no mesmo período. A verba cobre parte ou todo o prejuízo, por isso não é erro de cadastro. '
            + 'A planilha mostra o valor da verba e a margem considerando a verba.' });
    }
    out.push({ type: 'note', text: 'Lista completa na aba Alertas Cadastro da planilha.' });
    out.push({ type: 'note', text: 'Mais detalhes, produto a produto, estão na planilha Excel gerada junto com este PDF. A explicação de cada aba '
        + 'e de cada coluna está na aba "Como ler" da planilha.', spaceBefore: true });
}

const STEP_EFFECTS = ['cost', 'price', 'mix_offer', 'mix_product', 'mix_level2', 'tax'];
const STEP_EFFECT_NAMES = {
    cost: 'aumento de custo', price: 'queda de preço de venda', mix_offer: 'mais venda em oferta',
    mix_product: 'troca de mix entre produtos', mix_level2: 'troca de mix entre subcategorias', tax: 'imposto',
};

function nextSteps(ctx, texts) {
    const t = ctx.totals;
    const steps = [];
    const deps = ctx.departments;
    let base;
    let kind;
    if (deps.length > 1) {
        base = deps.map(d => ({ name: d.n1, ...d }));
        kind = ['categorias', 'Categoria'];
    } else {
        const g = new Map();
        for (const l of ctx.leaves) {
            const x = g.get(l.n2) || Object.fromEntries([['name', l.n2], ...[...EFFECTS, 'total'].map(e => [e, 0])]);
            for (const e of [...EFFECTS, 'total']) x[e] += l[e];
            g.set(l.n2, x);
        }
        base = [...g.values()].sort((a, b) => cmp(a.name, b.name));
        kind = ['subcategorias', 'Subcategoria'];
    }
    const neg = base.filter(r => r.total < -0.0001).sort(byAsc(r => r.total)).slice(0, 3);
    if (neg.length) {
        const parts = neg.map(r => {
            const main = STEP_EFFECTS.reduce((best, e) => (r[e] < r[best] ? e : best));
            return `${titleDep(r.name)} (tirou ${pp(-r.total, 2, false)} p.p., principalmente ${STEP_EFFECT_NAMES[main]})`;
        });
        steps.push((parts.length > 1 ? `Priorizar as ${kind[0]} que mais tiraram margem: ` : `${kind[1]} que mais tirou margem: `)
            + `${parts.join('; ')}.`);
    }
    const top = ctx.products.slice(0, 60).filter(p => p.total < 0);
    for (const [cause, phrase] of [
        ['Custo subiu', 'Revisar preço (repasse) ou negociar custo com o fornecedor {qt} da aba Top Problemas em que o custo subiu'],
        ['Preço de venda caiu', 'Conferir preço praticado x custo {qt} da aba Top Problemas em que o preço de venda caiu'],
        ['Mais venda em oferta', 'Rever a profundidade das ofertas (ou a verba do fornecedor) {qt} da aba Top Problemas que venderam mais em oferta'],
    ]) {
        const x = top.filter(p => p.cause === cause);
        if (x.length) steps.push(`${phrase.replace('{qt}', nOf(x.length, 'item', 'itens'))} (ex.: ${examples(x.map(p => [p.productName, p.product]))}).`);
    }
    if (texts.hasB2b) {
        const g = new Map();
        for (const l of ctx.b2bLeaves) {
            const x = g.get(l.product) || { product: l.product, sales1: 0, profit1: 0 };
            x.sales1 += l.sales1;
            x.profit1 += l.profit1;
            g.set(l.product, x);
        }
        const susp = [...g.values()].filter(x => x.sales1 > 0 && (x.profit1 / x.sales1 >= 0.6 || x.profit1 / x.sales1 <= 0.05))
            .sort((a, b) => a.product - b.product).sort(byDesc(x => x.sales1));
        if (susp.length) {
            const names = ctx.names || new Map();
            const ex = examples(susp.map(x => [names.get(x.product)?.productName, x.product]));
            steps.push(`Conferir o custo ${nOf(susp.length, 'item', 'itens')} ${susp.length === 1 ? 'vendido' : 'vendidos'} por B2B no período 2 com margem muito alta ou muito baixa`
                + `${ex ? ` (ex.: ${ex})` : ''} — aba B2B.`);
        }
    }
    const al = ctx.alerts || [];
    const a2 = al.filter(a => a.period === 'Período 2');
    const cz = a2.filter(a => a.type === ALERT_TYPES.zeroCost);
    const mn = a2.filter(a => a.type === ALERT_TYPES.negativeMargin);
    const mnv = a2.filter(a => a.type === ALERT_TYPES.negativeMarginVerba);
    const ng = al.filter(a => a.type === ALERT_TYPES.negativeCost);
    const sold = n => (n === 1 ? 'vendido' : 'vendidos');
    const ex = (list, split = false) => examples(list.map(a => [split ? String(a.description).split(' — ')[0] : a.description, a.product]));
    if (cz.length) steps.push(`Cadastrar o custo (ou o custo de produção) ${nOf(cz.length, 'item', 'itens')} ${sold(cz.length)} com custo zerado (ex.: ${ex(cz)}).`);
    if (ng.length) {
        steps.push(`Conferir os lançamentos ${nOf(ng.length, 'item', 'itens')} com custo negativo, que indica erro de lançamento (ex.: ${ex(ng)}). `
            + 'Corrigir esse custo deixa a comparação mais confiável.');
    }
    if (mn.length) steps.push(`Corrigir preço ou custo ${nOf(mn.length, 'item', 'itens')} ${sold(mn.length)} abaixo do custo sem verba sell out (ex.: ${ex(mn)}).`);
    if (mnv.length) {
        steps.push(`Conferir se a verba sell out cobre o prejuízo ${nOf(mnv.length, 'item', 'itens')} ${sold(mnv.length)} abaixo do custo com verba do fornecedor `
            + `(ex.: ${ex(mnv, true)}).`);
    }
    if (texts.hasB2b && t.b2b.sales1 > 0.05 * Math.max(t.all.sales1, 1)) {
        steps.push('Opcional: como houve venda B2B relevante, pode valer olhar o relatório 16127 também sem ela, só como apoio para '
            + 'enxergar a tendência da operação do dia a dia (o resultado oficial continua incluindo essas vendas).');
    }
    steps.push('Para aprofundar, gere novas análises na página escolhendo só as categorias ou subcategorias de interesse, outras lojas ou outros períodos.');
    return steps;
}

function finalSections(out, ctx, texts) {
    out.push({ type: 'pagebreak' });
    out.push({ type: 'h2', text: 'Metodologia' });
    out.push({ type: 'p', text: 'Os dados vêm do banco de dados do Consinco, com os mesmos critérios do relatório 16127 (Análise ABC de Vendas '
        + 'Distribuição): mesmos segmentos, tipos de operação e categorias. Margem = Lucratividade ÷ Valor líquido, como no relatório.' });
    out.push({ type: 'p', text: 'A variação da margem foi aberta em efeitos que somam exatamente o total, em cascata: canal de venda → '
        + 'categoria → nível 2 → produto → oferta ou preço normal. Em cada nível, o efeito mix de cada grupo é:' });
    out.push({ type: 'bullets', items: [{ text: 'Efeito mix = (participação nas vendas no período 2 − participação no período 1) × (margem do grupo no período 1 − '
        + 'margem média no período 1)' }] });
    out.push({ type: 'p', text: 'Ou seja: vender mais de quem tem margem acima da média dá efeito positivo; vender mais de quem tem margem abaixo '
        + 'da média dá efeito negativo. Para cada item, a variação foi dividida em:' });
    out.push({ type: 'bullets', items: [
        { text: 'Efeito custo = −(custo unitário P2 − custo unitário P1) ÷ preço unitário P2' },
        { text: 'Efeito preço = −custo unitário P1 × (1 ÷ preço unitário P2 − 1 ÷ preço unitário P1)' },
        { text: 'Efeito imposto = −(% de imposto P2 − % de imposto P1)' },
    ] });
    out.push({ type: 'p', text: 'Cada efeito do item é multiplicado pelo peso dele no período 2, então tudo soma a variação total. Itens que começaram ou deixaram de vender '
        + 'entram como mix de produto. "Outros" reúne despesas, devoluções e itens sem quantidade. '
        + 'Vendas simbólicas (menos de R$ 1 no período) não são tratadas como venda do item, para não gerar margens irreais.' });
    if (texts.hasB2b) {
        out.push({ type: 'p', text: 'A venda por nota fiscal para empresas (B2B) foi separada antes da decomposição, porque pedidos grandes e pontuais '
            + 'distorcem a comparação entre períodos. Ela é venda real e continua fazendo parte do resultado total.' });
    }
    out.push({ type: 'h2', text: 'Próximos passos' });
    out.push({ type: 'p', text: 'Sugestões montadas a partir dos números desta análise:' });
    out.push({ type: 'bullets', ordered: true, items: nextSteps(ctx, texts).map(text => ({ text })) });
}

/**
 * Monta os blocos do PDF.
 * @param {object} ctx - retorno de `ProfitabilityReportBuilder.build`
 * @param {ReturnType<typeof import('./report-texts').buildReportTexts>} texts
 * @returns {{ title: string, blocks: object[] }}
 */
function buildPdfContent(ctx, texts) {
    const out = [
        { type: 'title', text: ctx.labels.title },
        { type: 'subtitle', text: `Período 1: ${ctx.labels.p1} · Período 2: ${ctx.labels.p2}. Dados do banco de dados do Consinco, `
            + 'com os mesmos critérios do relatório 16127 (Análise ABC de Vendas Distribuição).' },
    ];
    summarySection(out, ctx, texts);
    bridgeSection(out, ctx, texts);
    channelSection(out, ctx);
    faqSection(out, texts);
    departmentSection(out, ctx);
    productSections(out, ctx);
    supplierSection(out, ctx);
    validitySection(out, ctx.validity);
    b2bSection(out, ctx, texts);
    alertSection(out, ctx);
    finalSections(out, ctx, texts);
    return { title: ctx.labels.title, blocks: out };
}

module.exports = { buildPdfContent, CHART_LABELS };
