'use strict';

/**
 * @fileoverview Textos automáticos do relatório de Lucratividade (resumo
 * executivo e perguntas frequentes) a partir dos números da análise. Porte
 * fiel de `motor/textos.py` (`gerar`, `_resumo`) e dos textos de
 * `motor/validade.py` (`resumo`, `faq`).
 *
 * @module modules/global/domain/acpp/report/report-texts
 */

const {
    fixed, pp, pct, pctTrunc, rsMil, varPct, joinList, pyTitle, titleDep, nc, qtyItems, effectText, MINUS,
} = require('./report-format');
const { EFFECTS, ALERT_TYPES } = require('./report.constants');

/** 0,05 p.p.: abaixo disso o efeito não vira tópico do resumo. */
const MIN_PP = 0.0005;

const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
const byAsc = f => (a, b) => f(a) - f(b);
const byDesc = f => (a, b) => f(b) - f(a);

/** Primeiro elemento com o maior valor de `f` (como `idxmax`/`max` do Python). */
function argMax(list, f) {
    let best = null;
    for (const x of list) if (best === null || f(x) > f(best)) best = x;
    return best;
}
function argMin(list, f) {
    let best = null;
    for (const x of list) if (best === null || f(x) < f(best)) best = x;
    return best;
}

/** Fornecedores com margem nula (venda < R$ 1) mostram "—". */
const pctOrDash = (x, d) => (x === null || x === undefined ? '—' : pct(x, d));

/**
 * @param {ReturnType<typeof import('./profitability-analysis').buildProfitabilityAnalysis> & {
 *   b2bClients: ReturnType<typeof import('./report-data').prepareB2b>
 * }} a
 * @returns {{summary: {lead: string, topics: [string, string][]}, faq: [string, string][], hasB2b: boolean, b2bEffect: number}}
 */
function buildReportTexts(a) {
    const t = a.totals;
    const e = t.effects;
    const all = t.all;
    const rec = t.recurring;
    const b2b = t.b2b;
    const P = a.products;
    const deps = a.departments;
    const V1R = rec.sales1;
    const mix = e.mix_channel + e.mix_category + e.mix_level2 + e.mix_product;
    const hasB2b = (b2b.sales1 + b2b.sales0) > 0.01 * Math.max(all.sales0, all.sales1, 1);
    const b2bEffect = (all.margin1 - rec.margin1) - (all.margin0 - rec.margin0);
    const ef = (v, short = false) => effectText(v, V1R, short);

    const summary = buildSummary(a, hasB2b, b2bEffect);
    const faq = [];
    const ec = e.cost;
    const ep = e.price;

    // 1. custo
    const both = P.filter(p => p.sales0 > 100 && p.sales1 > 100 && p.qty0 > 0 && p.qty1 > 0 && p.cost0 > 0)
        .map(p => ({ ...p, dcost: (p.cost1 / p.qty1) / (p.cost0 / p.qty0) - 1 }));
    const up = P.filter(p => p.cost < -1e-7);
    const down = P.filter(p => p.cost > 1e-7);
    const opening = `Ao todo, ${qtyItems(up.length)} ficaram mais caros (≈ ${rsMil(Math.abs(sum(up, p => p.cost)) * V1R)} a menos de lucro) e `
        + `${qtyItems(down.length)} ficaram mais baratos (≈ ${rsMil(sum(down, p => p.cost) * V1R)} a mais de lucro). `;
    if (ec < 0) {
        const highs = both.filter(p => p.cost < 0).sort(byAsc(p => p.cost)).slice(0, 6);
        const items = joinList(highs.map(p => `${nc(p.productName, p.product)}: ${p.dcost >= 0 ? '+' : ''}${fixed(p.dcost * 100, 0)}%`.replaceAll('-', MINUS)));
        let rep;
        if (ep > 0) {
            rep = `O preço de venda também subiu e ${ef(ep, true)}, `
                + (ep >= -ec ? 'mais do que compensando o aumento do custo.' : `cobrindo cerca de ${fixed0(ep / -ec * 100)}% do aumento do custo.`);
        } else if (ep < 0) {
            rep = `O preço de venda não acompanhou: caiu e ${ef(ep, true)}.`;
        } else {
            rep = 'O preço de venda praticamente não mudou.';
        }
        faq.push(['Vendemos com custo mais alto?',
            `Sim. No saldo, o custo de compra subiu e ${ef(ec)}. ${opening}${rep}`
            + (items ? ` Itens em que o custo mais pesou (variação do custo por unidade): ${items}.` : '')]);
    } else {
        faq.push(['Vendemos com custo mais alto?',
            `Não. No saldo, o custo de compra caiu e ${ef(ec)}. ${opening}`
            + `O preço de venda ${ep >= 0 ? 'subiu e ' : 'caiu e '}${ef(ep, true)}.`]);
    }

    // 2. ofertas
    const pr = t.promo;
    let txt = `A venda em oferta passou de ${pct(pr.offerShare0, 1)} para ${pct(pr.offerShare1, 1)} do faturamento. A margem das vendas em oferta foi de `
        + `${pct(pr.offerMargin0, 1)} para ${pct(pr.offerMargin1, 1)}, e a da venda a preço normal, de ${pct(pr.normalMargin0, 1)} para ${pct(pr.normalMargin1, 1)}. `;
    const pe = pr.weightEffect;
    const tn = pr.normalRateEffect;
    const to = pr.offerRateEffect;
    txt += 'Separando os efeitos: '
        + `${pr.offerShare1 < pr.offerShare0 ? 'vender menos' : 'vender mais'} em oferta ${ef(pe, true)}; `
        + `a mudança na margem da venda a preço normal ${ef(tn, true)}; `
        + `e a mudança na margem das próprias ofertas ${ef(to, true)}.`;
    faq.push(['As ofertas causaram a variação?', (pe + to > 0 ? 'Ajudaram. ' : 'Pesaram contra. ') + txt]);

    // 3. mix
    const dd = deps.map(d => ({ ...d, dw: d.share1 - d.share0 }));
    const mixParts = [
        dd.length > 1 ? `entre categorias ${ef(e.mix_category, true)}` : null,
        `entre subcategorias (nível 2) ${ef(e.mix_level2, true)}`,
        `entre produtos ${ef(e.mix_product, true)}`,
    ];
    const fell = all.margin1 < all.margin0;
    if (mix >= 0) {
        txt = `Não, no conjunto. A troca de mix (o que se vendeu mais e o que se vendeu menos) ${ef(mix)}: a mudança ${joinList(mixParts)}. `;
        if (fell) {
            const names = {
                cost: 'o custo de compra', price: 'o preço de venda', mix_offer: 'a venda em oferta',
                tax: 'os impostos', other: 'o grupo Outros', mix_channel: 'a divisão entre canais',
            };
            const negs = EFFECTS.filter(k => e[k] < -0.0002 && names[k]).sort(byAsc(k => e[k])).slice(0, 2);
            if (negs.length) {
                txt += 'Ou seja, a lucratividade não caiu por vender mais produtos de margem baixa: caiu porque, nos mesmos produtos, '
                    + `${joinList(negs.map(k => `${names[k]} ${ef(e[k], true)}`))}. `;
            }
        }
    } else {
        txt = `Sim. A troca de mix (o que se vendeu mais e o que se vendeu menos) ${ef(mix)}: a mudança ${joinList(mixParts)}. `;
    }
    const moved = dd.length > 1
        ? [...dd].sort(byDesc(d => Math.abs(d.mix_category))).filter(d => Math.abs(d.dw) > 0.005).slice(0, 3)
        : [];
    if (moved.length) {
        txt += `Maiores mudanças de participação: ${joinList(moved.map(d =>
            `${titleDep(d.n1)} (${pct(d.margin0, 1)} de margem) ${d.dw > 0 ? 'subiu' : 'caiu'} de ${pct(d.share0, 1)} para ${pct(d.share1, 1)} do faturamento`))}. `;
    }
    const sold = P.filter(p => p.sales0 >= 1 || p.sales1 >= 1);
    const V0s = Math.max(sum(sold, p => p.sales0), 1e-9);
    const V1s = Math.max(sum(sold, p => p.sales1), 1e-9);
    const worst = sold.filter(p => p.mix_product < 0).sort(byAsc(p => p.mix_product)).slice(0, 3).map(p => ({
        ...p,
        w0: p.sales0 / V0s,
        w1: p.sales1 / V1s,
        m: p.sales0 >= 1 ? p.profit0 / (p.sales0 > 0 ? p.sales0 : 1) : p.profit1 / (p.sales1 > 0 ? p.sales1 : 1),
    }));
    if (worst.length) {
        const avg = rec.margin0;
        const why = p => (p.m < avg
            ? `margem de ${pct(p.m, 1)}, abaixo da média de ${pct(avg, 1)}, e ganhou espaço: passou de ${pct(p.w0, 1)} para ${pct(p.w1, 1)} das vendas`
            : `margem de ${pct(p.m, 1)}, acima da média de ${pct(avg, 1)}, e perdeu espaço: passou de ${pct(p.w0, 1)} para ${pct(p.w1, 1)} das vendas`);
        txt += (mix >= 0 ? 'Mesmo assim, alguns produtos puxaram a média para baixo: ' : 'Produtos que mais puxaram a média para baixo: ')
            + `${worst.map(p => `${nc(p.productName, p.product)} — ${why(p)}`).join('; ')}. `;
    }
    txt += `Dentro dos mesmos produtos, a mudança na fatia vendida em oferta ${ef(e.mix_offer, true)}.`;
    faq.push(['Vendemos mais produtos de margem baixa?', txt]);

    // 4. categorias (ou subcategorias, quando só há uma categoria)
    let groups;
    let label;
    if (dd.length > 1) {
        groups = dd.map(d => [d.n1, d.total]);
        label = 'categorias';
    } else {
        const m = new Map();
        for (const l of a.leaves) m.set(l.n2, (m.get(l.n2) || 0) + l.total);
        groups = [...m.entries()].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
        label = 'subcategorias (nível 2)';
    }
    const neg = groups.filter(g => g[1] < -0.0003).sort(byAsc(g => g[1]));
    const pos = groups.filter(g => g[1] > 0.0003).sort(byDesc(g => g[1]));
    txt = neg.length
        ? `Tiraram lucratividade: ${joinList(neg.slice(0, 5).map(([n, v]) => `${titleDep(n)} (tirou ${pp(-v, 2, false)} p.p.)`))}. `
        : `Nenhuma das ${label} tirou lucratividade de forma relevante. `;
    txt += pos.length ? `Somaram lucratividade: ${joinList(pos.slice(0, 5).map(([n, v]) => `${titleDep(n)} (somou ${pp(v, 2, false)} p.p.)`))}.` : '';
    faq.push([`Como variaram as ${label}?`, txt]);

    // 5. produtos
    faq.push(['Quais produtos precisam de ação?',
        `Os que mais tiraram lucratividade: ${P.slice(0, 5).map(p =>
            `${nc(p.productName, p.product)} — ${p.cause.split(' (')[0].toLowerCase()}, ≈ ${rsMil(Math.abs(p.total) * V1R)} a menos de lucro`).join('; ')}`
        + '. A lista completa, com a ação sugerida para cada item, está na aba Top Problemas da planilha.']);

    // 6. canais
    const can = a.channels;
    if (can.length === 1) {
        faq.push(['Algum canal de venda mudou?', `Todas as vendas analisadas foram pelo canal ${can[0].name}.`]);
    } else if (can.length > 1) {
        const lines = joinList(can.map(c => `${c.name} ${pct(c.share0, 1)} → ${pct(c.share1, 1)} das vendas (margem ${pct(c.margin0, 1)} → ${pct(c.margin1, 1)})`));
        faq.push(['Algum canal de venda mudou?',
            `Participação de cada canal: ${lines}. Cada canal tem uma margem diferente; a mudança nessa divisão `
            + `${ef(e.mix_channel)}. É a barra "Mix canal" do gráfico.`]);
    }

    // 6b. fornecedores
    const internal = a.suppliers.filter(s => s.supplierInternal);
    const external = a.suppliers.filter(s => !s.supplierInternal);
    if (external.length) {
        const topProfit = [...external].sort(byDesc(s => s.profit1)).slice(0, 3);
        txt = `Maior lucro no período 2: ${topProfit.map(s => `${s.supplier} — ${rsMil(s.profit1)} de lucro, margem de ${pctOrDash(s.margin1, 1)}`).join('; ')}. `;
        const loss = external.filter(s => s.profit1 < -1).sort(byAsc(s => s.profit1)).slice(0, 3);
        if (loss.length) {
            txt += `Deram prejuízo no período 2 (venderam abaixo do custo): ${loss.map(s => `${s.supplier} — ${rsMil(Math.abs(s.profit1))} de prejuízo`
                + (s.verba1 > 0 ? `, mas com ${rsMil(s.verba1)} de verba sell out no período` : '')).join('; ')}. `;
        } else {
            txt += 'Nenhum fornecedor deu prejuízo no período 2. ';
        }
        const negS = external.filter(s => s.total < 0).slice(0, 3);
        if (negS.length) {
            txt += `Mais tiraram lucratividade do período 1 para o 2: ${negS.map(s =>
                `${s.supplier} — ≈ ${rsMil(Math.abs(s.impact))} a menos de lucro, principalmente ${s.reason.toLowerCase()}`).join('; ')}. `;
        }
        if (internal.length) {
            txt += 'Ficaram de fora desta comparação os itens supridos pela própria rede (produção própria da loja e transferências '
                + `de outras unidades, como o CEASA): ${internal.map(s => `${s.supplier} — ${rsMil(s.sales1)} de venda e ${rsMil(s.profit1)} de lucro no período 2`).join('; ')}. `;
        }
        txt += 'A lista completa está na aba Fornecedores da planilha.';
        faq.push(['Quais fornecedores externos deram mais e menos resultado?', txt]);
    }

    // 7. reais
    txt = `No total, a venda líquida variou ${pp(varPct(all.sales0, all.sales1), 1)}% (${rsMil(all.sales0)} → ${rsMil(all.sales1)}) `
        + `e a lucratividade em reais variou ${pp(varPct(all.profit0, all.profit1), 1)}% (${rsMil(all.profit0)} → ${rsMil(all.profit1)}).`;
    if (hasB2b) {
        txt += ` Sem o B2B, a loja + online variou ${pp(varPct(rec.sales0, rec.sales1), 1)}% na venda e `
            + `${pp(varPct(rec.profit0, rec.profit1), 1)}% na lucratividade. O B2B foi de ${rsMil(b2b.sales0)} para ${rsMil(b2b.sales1)}.`;
    }
    txt += ' A lucratividade % pode cair mesmo com mais lucro em reais (e vice-versa), quando a venda cresce mais do que o lucro.';
    faq.push(['O faturamento e o lucro em reais cresceram?', txt]);

    // 8. impostos e outros
    txt = Math.abs(e.tax) < 0.0005
        ? 'Não. A carga de impostos sobre a venda ficou praticamente igual.'
        : `Sim. A carga de impostos sobre a venda ${e.tax < 0 ? 'subiu' : 'caiu'} e ${ef(e.tax)}.`;
    txt += ` Já o grupo "Outros" (despesas descontadas na lucratividade, devoluções, ajustes sem quantidade e arredondamentos) ${ef(e.other, true)}.`;
    faq.push(['Os impostos e as despesas influenciaram?', txt]);

    // 9. cadastro
    const al = a.alerts;
    const a2 = al.filter(x => x.period === 'Período 2');
    const a1 = al.filter(x => x.period === 'Período 1');
    const z = a2.filter(x => x.type.startsWith('Custo zerado'));
    const ng = al.filter(x => x.type.startsWith('Custo negativo'));
    const n = a2.filter(x => x.type.startsWith('Margem'));
    txt = `No período 2, ${qtyItems(z.length)} ${z.length === 1 ? 'foi vendido' : 'foram vendidos'} com custo zerado (${rsMil(sum(z, x => x.sales))} de venda, margem irreal) e `
        + `${qtyItems(n.length)} abaixo do custo (${rsMil(sum(n, x => x.sales))} de venda).`;
    const nv = n.filter(x => x.type.includes('verba sell out'));
    if (nv.length) {
        txt += ` Desses, ${qtyItems(nv.length)} ${nv.length === 1 ? 'teve' : 'tiveram'} verba sell out do fornecedor no período `
            + `(${rsMil(sum(nv, x => x.verba))} de verba), o que explica vender abaixo do custo: é uma ação combinada com o fornecedor, `
            + `não erro de cadastro (ex.: ${joinList(nv.slice(0, 3).map(x => nc(x.description.split(' — ')[0], x.product)))}).`;
    }
    if (ng.length) {
        txt += ` Além disso, ${qtyItems(ng.length)} ${ng.length === 1 ? 'aparece' : 'aparecem'} com custo negativo, o que indica erro de lançamento `
            + `(ex.: ${joinList(ng.slice(0, 3).map(x => nc(x.description, x.product)))}). Isso distorce a comparação de custo e deve ser conferido.`;
    }
    const z1 = a1.filter(x => x.type.startsWith('Custo zerado'));
    const n1 = a1.filter(x => x.type.startsWith('Margem'));
    if (z1.length || n1.length) txt += ` No período 1 foram ${qtyItems(z1.length)} com custo zerado e ${qtyItems(n1.length)} abaixo do custo.`;
    txt += ' A lista completa, com o período de cada item, está na aba Alertas Cadastro.';
    faq.push(['Há erros de cadastro distorcendo o resultado?', txt]);

    if (a.validity) {
        summary.topics.push(validitySummary(a.validity));
        faq.push(validityFaq(a.validity));
    }
    return { summary, faq, hasB2b, b2bEffect };
}

/** `f'{x:.0f}'` do Python. */
const fixed0 = x => fixed(x, 0);

/** Resumo executivo: frase de abertura + tópicos [título, texto]. Cada tópico só entra quando faz sentido. */
function buildSummary(a, hasB2b, b2bEffect) {
    const t = a.totals;
    const e = t.effects;
    const all = t.all;
    const rec = t.recurring;
    const b2b = t.b2b;
    const P = a.products;
    const deps = a.departments;
    const V1R = rec.sales1;
    const profit = v => rsMil(Math.abs(v) * V1R);
    const effect = (v, short = false, plural = false) => effectText(v, V1R, short, plural);

    const rose = all.margin1 >= all.margin0;
    let lead = `A lucratividade ${rose ? 'subiu' : 'caiu'} de ${pctTrunc(all.margin0)} no período 1 `
        + `para ${pctTrunc(all.margin1)} no período 2 (${pp(all.margin1 - all.margin0)} p.p.).`;
    const b2bRelevant = hasB2b && Math.abs(b2bEffect) >= MIN_PP;
    if (b2bRelevant) {
        lead += ' Sem as vendas B2B (nota fiscal para empresas), a operação da loja + online '
            + `${rec.margin1 >= rec.margin0 ? 'subiu' : 'caiu'} de ${pct(rec.margin0)} para ${pct(rec.margin1)}.`;
    }
    const topics = [];

    // --- B2B ---
    if (b2bRelevant) {
        const atypical = b2b.sales1 > 3 * Math.max(b2b.sales0, 1) || b2b.sales0 > 3 * Math.max(b2b.sales1, 1);
        const [per, V, M] = b2b.sales1 >= b2b.sales0 ? ['P2', b2b.sales1, b2b.margin1] : ['P1', b2b.sales0, b2b.margin0];
        const lab = per === 'P2' ? 'período 2' : 'período 1';
        const otherLab = per === 'P2' ? 'período 1' : 'período 2';
        const otherV = per === 'P2' ? b2b.sales0 : b2b.sales1;
        let who = '';
        const byClient = new Map();
        for (const c of a.b2bClients || []) {
            if (c.period !== per || !c.inAnalysis) continue;
            byClient.set(c.clientName, (byClient.get(c.clientName) || 0) + c.sales);
        }
        const clients = [...byClient.entries()].sort(byDesc(x => x[1]));
        if (clients.length && clients[0][1] > 0) {
            who = clients[0][1] < 0.9 * V
                ? `, principalmente para ${pyTitle(clients[0][0])} (${rsMil(clients[0][1])})`
                : ` para ${pyTitle(clients[0][0])}`;
        }
        const txtB = `venda por nota fiscal para empresas de ${rsMil(V)} no ${lab}${who}, com ${pct(M, 1)} de margem. `
            + `Sozinha, ${effect(b2bEffect, true)}. `
            + (otherV >= 1 ? `No ${otherLab} essa venda foi de ${rsMil(otherV)}.` : `No ${otherLab} não houve venda B2B nessas categorias.`);
        topics.push([atypical ? 'Pedido atípico' : 'Vendas B2B', txtB]);
    }

    // --- custo e preço ---
    const ec = e.cost;
    const ep = e.price;
    const negKeys = EFFECTS.filter(k => e[k] < 0);
    const mainNeg = negKeys.length ? argMin(negKeys, k => e[k]) : null;
    if (Math.abs(ec) >= MIN_PP || Math.abs(ep) >= MIN_PP) {
        let title;
        let txt;
        const up = P.filter(p => p.cost < -1e-7);
        const down = P.filter(p => p.cost > 1e-7);
        if (ec <= -MIN_PP) {
            title = 'Custo de entrada subiu';
            txt = `o custo de compra subiu e ${effect(ec)}${mainNeg === 'cost' ? ' — foi o fator que mais pesou' : ''}.`;
            if (down.length) {
                txt += ` Esse é o saldo: ${qtyItems(up.length)} ficaram mais caros (≈ ${profit(sum(up, p => p.cost))} a menos de lucro) e `
                    + `${qtyItems(down.length)} ficaram mais baratos (≈ ${profit(sum(down, p => p.cost))} a mais).`;
            }
            if (ep >= MIN_PP) {
                const cov = ep / -ec;
                txt += ` O preço de venda também subiu e ${effect(ep, true)}`
                    + (cov >= 1 ? ', mais do que compensando o aumento do custo.' : `, cobrindo cerca de ${fixed0(cov * 100)}% do aumento do custo.`);
            } else if (ep <= -MIN_PP) {
                txt += ` O preço de venda ainda caiu e ${effect(ep, true)}.`;
            } else {
                txt += ' O preço de venda praticamente não acompanhou.';
            }
        } else if (ec >= MIN_PP) {
            title = 'Custo de entrada caiu';
            txt = `o custo de compra caiu e ${effect(ec)}.`;
            if (up.length) {
                txt += ` Esse é o saldo: ${qtyItems(down.length)} ficaram mais baratos (≈ ${profit(sum(down, p => p.cost))} a mais de lucro) e `
                    + `${qtyItems(up.length)} ficaram mais caros (≈ ${profit(sum(up, p => p.cost))} a menos).`;
            }
            if (ep <= -MIN_PP) txt += ` Parte do ganho foi para o preço de venda, que caiu e ${effect(ep, true)}.`;
            else if (ep >= MIN_PP) txt += ` O preço de venda também subiu e ${effect(ep, true)}.`;
        } else {
            title = ep > 0 ? 'Preço de venda subiu' : 'Preço de venda caiu';
            txt = `com o custo de compra praticamente estável no saldo, o preço de venda ${ep > 0 ? 'subiu' : 'caiu'} e ${effect(ep)}.`;
        }
        topics.push([title, txt]);
    }

    // --- ofertas e mix ---
    const om = e.mix_offer;
    const mx = e.mix_channel + e.mix_category + e.mix_level2 + e.mix_product;
    const pr = t.promo;
    const parts = [];
    if (Math.abs(om) >= MIN_PP) {
        const coherent = (pr.offerShare1 - pr.offerShare0) * om <= 0; // menos oferta → efeito positivo (e vice-versa)
        parts.push(coherent
            ? `a venda em oferta passou de ${pct(pr.offerShare0, 1)} para ${pct(pr.offerShare1, 1)} do faturamento e essa mudança ${effect(om, true)}`
            : `a venda em oferta passou de ${pct(pr.offerShare0, 1)} para ${pct(pr.offerShare1, 1)} do faturamento, mas, comparando `
              + `produto a produto, a divisão entre venda em oferta e a preço normal ${effect(om, true)}`);
    }
    if (Math.abs(mx) >= MIN_PP) {
        const d = deps.filter(x => x.sales0 > 0 && x.sales1 > 0);
        let mixPhrase = null;
        if (Math.abs(e.mix_category) >= MIN_PP && d.length > 1) {
            const dw = x => x.share1 - x.share0;
            const g = argMax(d, dw);
            const l = argMin(d, dw);
            if (dw(g) > 0.005 && dw(l) < -0.005) {
                mixPhrase = `${titleDep(g.n1)} (margem de ${pct(g.margin0, 1)}) ganhou participação nas vendas no lugar de `
                    + `${titleDep(l.n1)} (margem de ${pct(l.margin0, 1)})`;
            }
        }
        parts.push(mixPhrase ? `${mixPhrase}; a troca de mix ${effect(mx, true)}` : `a troca de mix entre produtos ${effect(mx, true)}`);
    }
    if (parts.length) {
        const total = om + mx;
        let title;
        let end;
        if (Math.abs(om) >= MIN_PP && Math.abs(mx) >= MIN_PP) {
            if (om * mx < 0 && Math.abs(total) < 0.5 * Math.max(Math.abs(om), Math.abs(mx))) title = 'Ofertas e mix se compensaram';
            else title = total > 0 ? 'Ofertas e mix ajudaram' : 'Ofertas e mix pesaram';
            end = ` No conjunto, ${effect(total, false, true)}.`;
        } else {
            title = Math.abs(om) >= MIN_PP ? (om > 0 ? 'Ofertas ajudaram' : 'Ofertas pesaram') : (mx > 0 ? 'Mix ajudou' : 'Mix pesou');
            end = ` (≈ ${profit(total)} ${total >= 0 ? 'a mais' : 'a menos'} de lucro).`;
        }
        topics.push([title, parts.join('; ') + (end.startsWith(' N') ? '.' : '') + end]);
    }

    // --- impostos / outros ---
    const io = e.tax + e.other;
    if (Math.abs(io) >= 0.001) topics.push(['Impostos e outros', `impostos, despesas e devoluções ${effect(io, false, true)}.`]);

    // --- fornecedores ---
    const ext = a.suppliers.filter(s => !s.supplierInternal);
    if (ext.length > 1) {
        const topS = argMax(ext, s => s.profit1);
        const worst = ext[0];
        let txt = `entre os fornecedores externos, o maior lucro no período 2 veio de ${topS.supplier} (${rsMil(topS.profit1)}, margem de ${pctOrDash(topS.margin1, 1)}).`;
        if (worst.total < -MIN_PP / 5) {
            txt += ` O que mais tirou lucratividade foi ${worst.supplier} (≈ ${rsMil(Math.abs(worst.impact))} a menos de lucro, `
                + `principalmente ${worst.reason.toLowerCase()}).`;
        }
        topics.push(['Fornecedores', txt]);
    }

    // --- onde atuar ---
    const negDeps = deps.filter(d => d.total < -MIN_PP / 2).sort(byAsc(d => d.total));
    const itemNames = joinList(P.filter(p => p.total < 0).slice(0, 5).map(p => nc(p.productName, p.product)));
    if (deps.length > 1 && negDeps.length) {
        const top3 = negDeps.slice(0, 3);
        const cats = joinList(top3.map(d => titleDep(d.n1)));
        const verb = top3.length === 1 ? 'concentrou' : 'concentram';
        topics.push(['Onde atuar', `${cats} ${verb} as perdas${itemNames ? `. Itens que mais pesaram: ${itemNames}.` : '.'}`]);
    } else if (itemNames) {
        topics.push(['Onde atuar', `itens que mais tiraram margem: ${itemNames}. Lista completa na aba Top Problemas.`]);
    }

    return { lead, topics };
}

// ─── Validade e vencimento (validade.py) ────────────────────────────────────

function _varText(a, b) {
    if (Math.abs(a) < 0.01) return 'não houve no período 1';
    const d = b / a - 1;
    return `${d >= 0 ? 'subiu' : 'caiu'} ${pct(Math.abs(d), 0)} (${rsMil(a)} → ${rsMil(b)})`;
}

/** Tópico do resumo: [título, texto]. */
function validitySummary(A) {
    const a = A.periods.P1;
    const b = A.periods.P2;
    const middle = b.lostProfit >= 0
        ? `Deixaram de ganhar ≈ ${rsMil(b.lostProfit)} frente à margem normal dos mesmos itens e `
        : `Mesmo assim, deram ≈ ${rsMil(-b.lostProfit)} a mais de lucro do que a margem normal dos mesmos itens e `;
    const txt = `ofertas de validade e próximo ao vencimento venderam ${rsMil(b.sales)} no período 2 (${pct(b.share, 1)} do faturamento), `
        + `com margem de ${pct(b.margin, 1)} contra ${pct(b.restMargin, 1)} do restante. ${middle}`
        + `${b.effect < 0 ? 'tiraram' : 'somaram'} ${pp(Math.abs(b.effect), 2, false)} p.p. `
        + `${b.effect < 0 ? 'da' : 'à'} lucratividade total. `
        + `Em relação ao período 1, a venda nessas ofertas ${_varText(a.sales, b.sales)}.`;
    return ['Validade e vencimento', txt];
}

/** Pergunta frequente: [pergunta, resposta]. */
function validityFaq(A) {
    const a = A.periods.P1;
    const b = A.periods.P2;
    return ['Quanto as ofertas de validade e próximo ao vencimento pesaram?',
        `No período 2 foram ${rsMil(b.sales)} (${pct(b.share, 1)} do faturamento), contra ${rsMil(a.sales)} `
        + `(${pct(a.share, 1)}) no período 1. Sem elas, a lucratividade do período 2 seria ${pctTrunc(b.restMargin)} em vez de `
        + `${pctTrunc(b.totalMargin)}. Detalhes na seção Validade e vencimento e na aba Validade da planilha.`];
}

module.exports = { buildReportTexts, MIN_PP, ALERT_TYPES };
