'use strict';

/**
 * @fileoverview Planilha Excel da análise de Lucratividade (exceljs). Porte de
 * `motor/planilha.py` + `validade.aba_planilha` da ferramenta Python: mesmas
 * abas, colunas, fórmulas e formatos, para o comprador reconhecer o arquivo.
 *
 * Entrada: o retorno do `ProfitabilityReportBuilder.build` (análise + rótulos)
 * e o de `buildReportTexts`.
 *
 * @module modules/global/infrastructure/acpp/report/profitability-excel
 */

const ExcelJS = require('exceljs');

const {
    EFFECTS, EFFECT_NAMES, EFFECT_GROUPS, EFFECT_READING,
} = require('../../../domain/acpp/report/report.constants');
const { fixed, pp } = require('../../../domain/acpp/report/report-format');

// ------------------------------------------------------------------ estilos
const font = (o = {}) => ({ name: 'Arial', size: 10, ...o });
const F = font();
const FB = font({ bold: true });
const FH = font({ bold: true, color: { argb: 'FFFFFFFF' } });
const FT = font({ size: 14, bold: true });
const FI = font({ size: 9, italic: true, color: { argb: 'FF555555' } });
const solid = hex => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${hex}` } });
const HFILL = solid('1F3864');
const SFILL = solid('D9E1F2');
const NEG = solid('F8D7DA');
const POS = solid('D4EDDA');
const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
const BOX = { top: thin, bottom: thin, left: thin, right: thin };
const RS = '#,##0.00;(#,##0.00);-';
const RS0 = '#,##0;(#,##0);-';
const PCT = '0.00%;(0.00%);-';
const PP = '+0.000%;-0.000%;-';
const QT = '#,##0.000;(#,##0.000);-';
const WRAP_TOP = { wrapText: true, vertical: 'top' };

// ------------------------------------------------------------------ utilitários
const r2 = x => Number(fixed(x, 2));
const r3 = x => Number(fixed(x, 3));
const r4 = x => Number(fixed(x, 4));
const f2 = x => fixed(x, 2);
/** Fórmula exceljs (sem o "="). */
const fx = s => ({ formula: s });
/** Valor ou nulo quando zero (o `round(x, 2) or None` do Python). */
const orNull = x => (r2(x || 0) || null);
/** 1 → "A", 27 → "AA". */
function col(n) {
    let s = '';
    for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
    return s;
}
const thousands0 = x => fixed(x, 0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
/** `str.isupper()` do Python. */
const isUpper = s => Boolean(s) && s === s.toUpperCase() && s !== s.toLowerCase();
const capFirst = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function set(ws, row, column, value, fontStyle) {
    const c = ws.getCell(row, column);
    c.value = value === undefined ? null : value;
    if (fontStyle) c.font = fontStyle;
    return c;
}

/**
 * O exceljs não grava largura igual à padrão dele (9) e o Excel cai nos 8,43
 * do arquivo; 9,01 sai igual na tela e fica gravado.
 */
const colWidth = w => (w === 9 ? 9.01 : w);

function header(ws, row, cols, widths) {
    cols.forEach((name, i) => {
        const c = set(ws, row, i + 1, name, FH);
        c.fill = HFILL;
        c.border = BOX;
        c.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
    });
    ws.getRow(row).height = 32;
    if (widths) widths.forEach((w, i) => { ws.getColumn(i + 1).width = colWidth(w); });
}

function style(ws, row, ncol, fmts, { bold = false, fill = null } = {}) {
    for (let i = 1; i <= ncol; i++) {
        const c = ws.getCell(row, i);
        c.font = bold ? FB : F;
        c.border = BOX;
        if (fmts[i - 1]) c.numFmt = fmts[i - 1];
        if (fill) c.fill = fill;
    }
}

function title(ws, text, note, { merge, height } = {}) {
    set(ws, 1, 1, text, FT);
    const c = set(ws, 2, 1, note, FI);
    if (merge) {
        c.alignment = { wrapText: true };
        ws.mergeCells(merge);
        ws.getRow(2).height = height;
    }
}

/** Congela linhas/colunas antes de (row, column) e apaga as linhas de grade. */
function freeze(ws, row, column) {
    ws.views = [{ state: 'frozen', xSplit: column - 1, ySplit: row - 1, showGridLines: false }];
}

/** Soma campos numéricos por chave, mantendo a primeira linha do grupo. */
function groupSum(list, keyOf, fields) {
    const map = new Map();
    for (const it of list) {
        const k = keyOf(it);
        let g = map.get(k);
        if (!g) {
            g = { first: it };
            for (const f of fields) g[f] = 0;
            map.set(k, g);
        }
        for (const f of fields) g[f] += it[f] || 0;
    }
    return [...map.values()];
}

// ------------------------------------------------------------------ abas
function sheetSummary(wb, ctx, texts) {
    const ws = wb.addWorksheet('Resumo');
    const t = ctx.totals;
    const { all, recurring: rec, b2b } = t;
    const hasB2b = texts.hasB2b;
    title(ws, ctx.labels.title,
        `Período 1: ${ctx.labels.p1}   ·   Período 2: ${ctx.labels.p2}. Dados extraídos do banco de dados do Consinco, `
        + 'com os mesmos critérios do relatório 16127 (Análise ABC de Vendas Distribuição).',
        { merge: 'A2:F2', height: 30 });

    header(ws, 4, ['Indicador', 'Período 1', 'Período 2', 'Variação', 'Var %', ''], [46, 18, 18, 18, 14, 16]);
    [['Valor Total Líquido (R$)', all.sales0, all.sales1], ['Lucratividade Total (R$)', all.profit0, all.profit1]]
        .forEach(([name, a, b], k) => {
            const i = 5 + k;
            set(ws, i, 1, name);
            set(ws, i, 2, r2(a));
            set(ws, i, 3, r2(b));
            set(ws, i, 4, fx(`C${i}-B${i}`));
            set(ws, i, 5, fx(`IF(B${i}=0,0,C${i}/B${i}-1)`));
            style(ws, i, 5, [null, RS, RS, RS, PCT]);
        });
    set(ws, 7, 1, 'Lucrat. % Margem');
    set(ws, 7, 2, fx('IF(B5=0,0,TRUNC(B6/B5,4))'));
    set(ws, 7, 3, fx('IF(C5=0,0,TRUNC(C6/C5,4))'));
    set(ws, 7, 4, fx('C7-B7'));
    set(ws, 7, 5, 'p.p.');
    style(ws, 7, 4, [null, PCT, PCT, PP], { bold: true });

    // ---- ponte
    let r = 9;
    set(ws, r, 1, 'PONTE DA MARGEM: PERÍODO 1 → PERÍODO 2', FB);
    r += 1;
    header(ws, r, ['Componente', 'Impacto (p.p.)', 'Impacto (R$ de lucro)', 'O que significa', '', '']);
    ws.mergeCells(r, 4, r, 6);
    const bs = r + 1;
    const items = [['Margem do período 1', all.margin0, 'Ponto de partida']];
    if (hasB2b) {
        items.push(['Retira a venda B2B do período 1', rec.margin0 - all.margin0,
            `Tira as vendas por nota fiscal para empresas, para comparar a venda do dia a dia (loja + e-commerce + iFood), que deu ${pp(rec.margin0, 2, false)}%`]);
    }
    for (const e of EFFECTS) items.push([`   ${EFFECT_NAMES[e]}`, t.effects[e], EFFECT_READING[e]]);
    if (hasB2b) {
        items.push(['Inclui a venda B2B do período 2', all.margin1 - rec.margin1,
            `Vendas por nota fiscal para empresas no período 2: ${thousands0(b2b.sales1)} de venda a ${pp(b2b.margin1, 1, false)}% de margem`]);
    }
    items.forEach(([name, v, s], i) => {
        const rr = bs + i;
        set(ws, rr, 1, name);
        set(ws, rr, 2, v);
        set(ws, rr, 4, s);
        ws.mergeCells(rr, 4, rr, 6);
        if (i === 0) {
            style(ws, rr, 6, [null, PCT, null, null, null, null], { bold: true });
        } else {
            set(ws, rr, 3, fx(`B${rr}*$C$5`));
            style(ws, rr, 6, [null, PP, RS0, null, null, null]);
            if (v < -0.0005) ws.getCell(rr, 2).fill = NEG;
            if (v > 0.0005) ws.getCell(rr, 2).fill = POS;
        }
        ws.getCell(rr, 4).alignment = { wrapText: true, vertical: 'middle' };
        ws.getRow(rr).height = 28;
    });
    const be = bs + items.length - 1;
    let rr = be + 1;
    set(ws, rr, 1, 'Margem do período 2 (calculada)');
    set(ws, rr, 2, fx(`TRUNC(SUM(B${bs}:B${be}),4)`));
    set(ws, rr, 4, fx(`IF(ABS(SUM(B${bs}:B${be})-IF(C5=0,0,C6/C5))<0.00001,"Confere com o total do período 2","DIVERGÊNCIA")`));
    ws.mergeCells(rr, 4, rr, 6);
    style(ws, rr, 6, [null, PCT, null, null, null, null], { bold: true, fill: SFILL });

    // ---- loja + online
    if (hasB2b) {
        rr += 2;
        set(ws, rr, 1, 'LOJA + ONLINE (sem a venda B2B)', FB);
        rr += 1;
        header(ws, rr, ['Indicador', 'Período 1', 'Período 2', 'Variação', '', '']);
        const a1 = rr + 1;
        [['Valor Total Líquido (R$)', rec.sales0, rec.sales1], ['Lucratividade (R$)', rec.profit0, rec.profit1]]
            .forEach(([name, a, b], k) => {
                const x = a1 + k;
                set(ws, x, 1, name);
                set(ws, x, 2, r2(a));
                set(ws, x, 3, r2(b));
                set(ws, x, 4, fx(`C${x}-B${x}`));
                style(ws, x, 4, [null, RS, RS, RS]);
            });
        const x = a1 + 2;
        set(ws, x, 1, 'Lucrat. % Margem');
        set(ws, x, 2, fx(`IF(B${a1}=0,0,B${a1 + 1}/B${a1})`));
        set(ws, x, 3, fx(`IF(C${a1}=0,0,C${a1 + 1}/C${a1})`));
        set(ws, x, 4, fx(`C${x}-B${x}`));
        style(ws, x, 4, [null, PCT, PCT, PP], { bold: true });
        rr = x;
    }

    // ---- oferta × preço normal
    rr += 2;
    set(ws, rr, 1, 'OFERTA x PREÇO NORMAL (loja + online)', FB);
    rr += 1;
    const cols8 = ['Valor Período 1', 'Valor Período 2', 'Margem Período 1', 'Margem Período 2', 'Part. P1 / P2', 'Var. valor (R$)', 'Var. margem (p.p.)'];
    header(ws, rr, ['Tipo de venda', ...cols8]);
    const p0 = rr + 1;
    [['Preço normal', t.promo.normal], ['Em oferta', t.promo.offer]].forEach(([name, row], k) => {
        const x = p0 + k;
        set(ws, x, 1, name);
        set(ws, x, 2, r2(row.sales0));
        set(ws, x, 3, r2(row.sales1));
        set(ws, x, 4, fx(`IF(B${x}=0,0,${f2(row.profit0)}/B${x})`));
        set(ws, x, 5, fx(`IF(C${x}=0,0,${f2(row.profit1)}/C${x})`));
        set(ws, x, 6, fx(`TEXT(IF(SUM(B$${p0}:B$${p0 + 1})=0,0,B${x}/SUM(B$${p0}:B$${p0 + 1})),"0,0%")&" / "&TEXT(IF(SUM(C$${p0}:C$${p0 + 1})=0,0,C${x}/SUM(C$${p0}:C$${p0 + 1})),"0,0%")`));
        set(ws, x, 7, fx(`C${x}-B${x}`));
        set(ws, x, 8, fx(`IF(OR(B${x}=0,C${x}=0),"",E${x}-D${x})`));
        style(ws, x, 8, [null, RS, RS, PCT, PCT, null, RS, PP]);
    });
    ws.getColumn(7).width = 16;
    ws.getColumn(8).width = 16;

    // ---- por canal
    rr = p0 + 3;
    set(ws, rr, 1, 'POR CANAL DE VENDA (loja + online)', FB);
    rr += 1;
    header(ws, rr, ['Canal', ...cols8]);
    const c0 = rr + 1;
    ctx.channels.forEach((ch, k) => {
        const x = c0 + k;
        set(ws, x, 1, ch.name);
        set(ws, x, 2, r2(ch.sales0));
        set(ws, x, 3, r2(ch.sales1));
        set(ws, x, 4, fx(`IF(B${x}=0,0,${f2(ch.profit0)}/B${x})`));
        set(ws, x, 5, fx(`IF(C${x}=0,0,${f2(ch.profit1)}/C${x})`));
        set(ws, x, 6, `${fixed(ch.share0 * 100, 1)}% / ${fixed(ch.share1 * 100, 1)}%`.replaceAll('.', ','));
        set(ws, x, 7, fx(`C${x}-B${x}`));
        set(ws, x, 8, fx(`IF(OR(B${x}=0,C${x}=0),"",E${x}-D${x})`));
        style(ws, x, 8, [null, RS, RS, PCT, PCT, null, RS, PP]);
    });

    // ---- resumo executivo e perguntas
    rr = c0 + ctx.channels.length + 1;
    set(ws, rr, 1, 'RESUMO EXECUTIVO', FB);
    const blocks = [['Resultado', texts.summary.lead], ...texts.summary.topics];
    blocks.forEach(([q, a], i) => {
        const y = rr + 1 + i;
        const text = capFirst(a);
        set(ws, y, 1, q, FB).alignment = WRAP_TOP;
        set(ws, y, 2, text, F).alignment = WRAP_TOP;
        ws.mergeCells(y, 2, y, 6);
        ws.getRow(y).height = Math.max(30, 15 * (Math.floor(text.length / 95) + 1));
    });
    rr = rr + blocks.length + 2;
    set(ws, rr, 1, 'PERGUNTAS FREQUENTES SOBRE A VARIAÇÃO', FB);
    texts.faq.forEach(([q, a], i) => {
        const y = rr + 1 + i;
        set(ws, y, 1, `${i + 1}. ${q}`, FB).alignment = WRAP_TOP;
        set(ws, y, 2, a, F).alignment = WRAP_TOP;
        ws.mergeCells(y, 2, y, 6);
        ws.getRow(y).height = Math.max(45, 15 * (Math.floor(a.length / 95) + 1));
    });
    ws.views = [{ showGridLines: false }];
}

const LEVEL_NAME = { n1: 'Categoria', n2: 'Nível 2' };

function sheetLevel(wb, ctx, name, keys, sheetTitle) {
    const w = wb.addWorksheet(name);
    title(w, sheetTitle, 'Loja + online (sem B2B). Efeitos em pontos percentuais (p.p.) da margem; a soma da coluna "Impacto total" = variação da margem. Vermelho = tirou margem; verde = deu.');
    const fields = ['sales0', 'sales1', 'profit0', 'profit1', ...EFFECTS, 'total'];
    const g = groupSum(ctx.leaves, l => keys.map(k => l[k]).join('\u0001'), fields)
        .sort((a, b) => {
            for (const k of keys) {
                const c = cmp(a.first[k], b.first[k]);
                if (c) return c;
            }
            return 0;
        })
        .sort((a, b) => a.total - b.total);
    const nk = keys.length;
    const cols = [...keys.map(k => LEVEL_NAME[k]), 'Valor P1', 'Valor P2', 'Lucro P1', 'Lucro P2', 'Var. valor (R$)', 'Var. lucro (R$)',
        'Margem P1', 'Margem P2', 'Var. margem (p.p.)', 'Part. P1', 'Part. P2', 'Var. part. (p.p.)',
        ...EFFECTS.map(e => EFFECT_NAMES[e]), 'Impacto total (p.p.)', 'Impacto (R$)'];
    header(w, 4, cols, [...Array(nk).fill(22), 14, 14, 13, 13, 13, 13, 10, 10, 11, 9, 9, 11, ...Array(EFFECTS.length).fill(11), 12, 13]);
    const first = 5;
    const last = 4 + Math.max(g.length, 1);
    const L = q => col(nk + 1 + q);
    const [V0c, V1c, L0c, L1c, , , m0c, m1c, , w0c, w1c] = Array.from({ length: 12 }, (_, q) => L(q));
    const e0 = nk + 1 + 12;
    const tc = e0 + EFFECTS.length;
    const fmLine = [...Array(nk).fill(null), RS0, RS0, RS0, RS0, RS0, RS0, PCT, PCT, PP, PCT, PCT, PP, ...Array(EFFECTS.length).fill(PP), PP, RS0];
    const c = nk + 1;
    g.forEach((d, i) => {
        const y = first + i;
        keys.forEach((k, j) => set(w, y, j + 1, d.first[k]));
        ['sales0', 'sales1', 'profit0', 'profit1'].forEach((k, q) => set(w, y, c + q, r2(d[k])));
        set(w, y, c + 4, fx(`${V1c}${y}-${V0c}${y}`));
        set(w, y, c + 5, fx(`${L1c}${y}-${L0c}${y}`));
        set(w, y, c + 6, fx(`IF(${V0c}${y}=0,"",${L0c}${y}/${V0c}${y})`));
        set(w, y, c + 7, fx(`IF(${V1c}${y}=0,"",${L1c}${y}/${V1c}${y})`));
        set(w, y, c + 8, fx(`IF(OR(${V0c}${y}=0,${V1c}${y}=0),"",${m1c}${y}-${m0c}${y})`));
        set(w, y, c + 9, fx(`IF(${V0c}$${last + 1}=0,0,${V0c}${y}/${V0c}$${last + 1})`));
        set(w, y, c + 10, fx(`IF(${V1c}$${last + 1}=0,0,${V1c}${y}/${V1c}$${last + 1})`));
        set(w, y, c + 11, fx(`${w1c}${y}-${w0c}${y}`));
        EFFECTS.forEach((e, q) => set(w, y, e0 + q, d[e]));
        set(w, y, tc, fx(`SUM(${col(e0)}${y}:${col(tc - 1)}${y})`));
        set(w, y, tc + 1, fx(`${col(tc)}${y}*${V1c}$${last + 1}`));
        style(w, y, cols.length, fmLine);
        if (d.sales1 - d.sales0 < 0) w.getCell(y, c + 4).fill = NEG;
        if (d.profit1 - d.profit0 < 0) w.getCell(y, c + 5).fill = NEG;
        if (d.total < -0.0003) w.getCell(y, tc).fill = NEG;
        if (d.total > 0.0003) w.getCell(y, tc).fill = POS;
    });
    const y = last + 1;
    set(w, y, 1, 'TOTAL');
    for (let q = 0; q < 4; q++) set(w, y, c + q, fx(`SUM(${col(c + q)}${first}:${col(c + q)}${last})`));
    set(w, y, c + 4, fx(`${V1c}${y}-${V0c}${y}`));
    set(w, y, c + 5, fx(`${L1c}${y}-${L0c}${y}`));
    set(w, y, c + 6, fx(`IF(${V0c}${y}=0,0,${L0c}${y}/${V0c}${y})`));
    set(w, y, c + 7, fx(`IF(${V1c}${y}=0,0,${L1c}${y}/${V1c}${y})`));
    set(w, y, c + 8, fx(`${m1c}${y}-${m0c}${y}`));
    for (let q = 0; q <= EFFECTS.length; q++) set(w, y, e0 + q, fx(`SUM(${col(e0 + q)}${first}:${col(e0 + q)}${last})`));
    set(w, y, tc + 1, fx(`SUM(${col(tc + 1)}${first}:${col(tc + 1)}${last})`));
    style(w, y, cols.length, [...Array(nk).fill(null), RS0, RS0, RS0, RS0, RS0, RS0, PCT, PCT, PP, null, null, null,
        ...Array(EFFECTS.length).fill(PP), PP, RS0], { bold: true, fill: SFILL });
    freeze(w, 5, nk + 1);
    w.autoFilter = `A4:${col(cols.length)}${last}`;
}

function sheetItems(wb, ctx) {
    const V1R = ctx.totals.recurring.sales1;
    const ws = wb.addWorksheet('Itens');
    title(ws, 'Variação de lucratividade por Item — loja + online (do maior prejuízo para o maior ganho)',
        'Custo e preço unitários = custo líquido ÷ quantidade e venda líquida ÷ quantidade. "Impacto" = quanto o item mexeu na margem (p.p.) e o equivalente em R$ de lucro. Use o filtro para descer por Categoria e Nível 2.');
    const base = ['Categoria', 'Nível 2', 'Nível 3', 'Código', 'Produto', 'Emb.', 'Qtd P1', 'Qtd P2', 'Var. qtd', 'Valor P1', 'Valor P2', 'Var. valor (R$)',
        'Lucro P1', 'Lucro P2', 'Var. lucro (R$)', 'Margem P1', 'Margem P2', 'Var. margem', 'Custo unit. P1', 'Custo unit. P2', 'Variação do custo unit.',
        'Preço unit. P1', 'Preço unit. P2', 'Variação do preço unit.', '% em oferta P1', '% em oferta P2', 'Verba sell out P1 (R$)', 'Verba sell out P2 (R$)'];
    const cols = [...base, ...EFFECTS.map(e => EFFECT_NAMES[e]), 'Impacto total (p.p.)', 'Impacto (R$)', 'Causa principal', 'Comprador', 'Fornecedor'];
    const C = Object.fromEntries(cols.map((n, k) => [n, col(k + 1)]));
    const N = Object.fromEntries(cols.map((n, k) => [n, k + 1]));
    header(ws, 4, cols, [16, 22, 20, 8, 38, 6, 11, 11, 11, 12, 12, 12, 12, 12, 12, 9, 9, 9, 10, 10, 10, 10, 10, 10, 9, 9, 12, 12,
        ...Array(EFFECTS.length).fill(10), 11, 12, 30, 20, 34]);
    const fm = [null, null, null, '0', null, null, QT, QT, QT, RS, RS, RS, RS, RS, RS, PCT, PCT, PP, RS, RS, PCT, RS, RS, PCT, PCT, PCT, RS, RS,
        ...Array(EFFECTS.length).fill(PP), PP, RS0, null, null, null];
    const e0 = base.length + 1;
    const tc = e0 + EFFECTS.length;
    ctx.products.forEach((p, i) => {
        const y = 5 + i;
        const put = (name, v) => set(ws, y, N[name], v);
        const ref = name => `${C[name]}${y}`;
        put('Categoria', p.n1);
        put('Nível 2', p.n2);
        put('Nível 3', p.n3 ?? null);
        put('Código', p.product);
        put('Produto', p.productName ?? null);
        put('Emb.', p.pack ?? null);
        put('Qtd P1', r3(p.qty0));
        put('Qtd P2', r3(p.qty1));
        put('Valor P1', r2(p.sales0));
        put('Valor P2', r2(p.sales1));
        put('Lucro P1', r2(p.profit0));
        put('Lucro P2', r2(p.profit1));
        const [q0, q1, v0, v1, l0, l1] = ['Qtd P1', 'Qtd P2', 'Valor P1', 'Valor P2', 'Lucro P1', 'Lucro P2'].map(ref);
        const [m0, m1, cu0, cu1, pu0, pu1] = ['Margem P1', 'Margem P2', 'Custo unit. P1', 'Custo unit. P2', 'Preço unit. P1', 'Preço unit. P2'].map(ref);
        put('Var. qtd', fx(`${q1}-${q0}`));
        put('Var. valor (R$)', fx(`${v1}-${v0}`));
        put('Var. lucro (R$)', fx(`${l1}-${l0}`));
        put('Margem P1', fx(`IF(${v0}<=0,"",${l0}/${v0})`));
        put('Margem P2', fx(`IF(${v1}<=0,"",${l1}/${v1})`));
        put('Var. margem', fx(`IF(OR(${v0}<=0,${v1}<=0),"",${m1}-${m0})`));
        put('Custo unit. P1', p.qty0 > 0 ? r4(p.cost0 / p.qty0) : null);
        put('Custo unit. P2', p.qty1 > 0 ? r4(p.cost1 / p.qty1) : null);
        put('Variação do custo unit.', fx(`IF(OR(${cu0}="",${cu1}=""),"",IF(${cu0}<=0,"",${cu1}/${cu0}-1))`));
        put('Preço unit. P1', fx(`IF(${q0}<=0,"",${v0}/${q0})`));
        put('Preço unit. P2', fx(`IF(${q1}<=0,"",${v1}/${q1})`));
        put('Variação do preço unit.', fx(`IF(OR(${pu0}="",${pu1}=""),"",IF(${pu0}<=0,"",${pu1}/${pu0}-1))`));
        put('% em oferta P1', p.sales0 > 0 ? r4(p.promoSales0 / p.sales0) : null);
        put('% em oferta P2', p.sales1 > 0 ? r4(p.promoSales1 / p.sales1) : null);
        put('Verba sell out P1 (R$)', orNull(p.verba0));
        put('Verba sell out P2 (R$)', orNull(p.verba1));
        EFFECTS.forEach((e, k) => set(ws, y, e0 + k, p[e]));
        set(ws, y, tc, fx(`SUM(${col(e0)}${y}:${col(tc - 1)}${y})`));
        set(ws, y, tc + 1, fx(`${col(tc)}${y}*${f2(V1R)}`));
        set(ws, y, tc + 2, p.cause);
        set(ws, y, tc + 3, p.buyer || '');
        set(ws, y, tc + 4, p.supplier || '');
        for (let j = 1; j <= cols.length; j++) {
            const cell = ws.getCell(y, j);
            cell.font = F;
            if (fm[j - 1]) cell.numFmt = fm[j - 1];
        }
        if (p.sales1 - p.sales0 < 0) ws.getCell(y, N['Var. valor (R$)']).fill = NEG;
        if (p.profit1 - p.profit0 < 0) ws.getCell(y, N['Var. lucro (R$)']).fill = NEG;
    });
    freeze(ws, 5, 6);
    ws.autoFilter = `A4:${col(cols.length)}${4 + Math.max(ctx.products.length, 1)}`;
}

const ACTION_NEG = {
    'Custo subiu': 'Rever preço (repasse) ou negociar custo com o fornecedor',
    'Preço de venda caiu': 'Checar preço/oferta praticada x custo',
    'Mais venda em oferta': 'Rever profundidade da oferta / verba do fornecedor',
    'Ganhou volume': 'Item de margem abaixo da média ganhou volume — avaliar preço',
    'Perdeu volume': 'Item de margem acima da média perdeu volume — checar ruptura, exposição ou sazonalidade',
    'Começou a vender no período 2': 'Passou a vender com margem abaixo da média — validar custo e preço',
    'Deixou de vender': 'Item de margem alta parou de vender — checar ruptura/sazonalidade',
    'Imposto/outros': 'Conferir tributação/cadastro',
    Misto: 'Analisar caso a caso',
};
const ACTION_POS = {
    'Custo caiu': 'Manter negociação',
    'Preço de venda subiu': 'Repasse funcionou',
    'Menos venda em oferta': '-',
    'Ganhou volume': 'Item de margem acima da média ganhou volume',
    'Perdeu volume': 'Item de margem abaixo da média perdeu volume',
    'Começou a vender no período 2': 'Validar se o custo está correto',
    'Deixou de vender': 'Item de margem baixa saiu do mix',
};

function sheetTop(wb, ctx, name, list, sheetTitle) {
    const V1R = ctx.totals.recurring.sales1;
    const w = wb.addWorksheet(name);
    title(w, sheetTitle, 'Ordenado pelo impacto na margem. Variação do custo/preço = variação do valor unitário médio do período 1 para o 2.');
    const cols = ['#', 'Categoria', 'Nível 2', 'Código', 'Produto', 'Valor P1', 'Valor P2', 'Var. valor (R$)', 'Margem P1', 'Margem P2', 'Var. margem (p.p.)',
        'Variação do custo unit.', 'Variação do preço unit.', '% oferta P1', '% oferta P2', 'Impacto (p.p.)', 'Impacto (R$)', 'Causa principal', 'Ação sugerida', 'Comprador', 'Fornecedor'];
    header(w, 4, cols, [4, 16, 22, 8, 38, 12, 12, 12, 9, 9, 10, 10, 10, 9, 9, 10, 12, 26, 48, 20, 34]);
    list.forEach((p, i) => {
        const y = 5 + i;
        const both = p.qty0 > 0 && p.qty1 > 0;
        const cu = both && p.cost0 > 0 ? (p.cost1 / p.qty1) / (p.cost0 / p.qty0) - 1 : null;
        const pu = both && p.sales0 > 0 ? (p.sales1 / p.qty1) / (p.sales0 / p.qty0) - 1 : null;
        const mg0 = p.sales0 > 0 ? p.profit0 / p.sales0 : null;
        const mg1 = p.sales1 > 0 ? p.profit1 / p.sales1 : null;
        const vals = [i + 1, p.n1, p.n2, p.product, p.productName ?? null, r2(p.sales0), r2(p.sales1), r2(p.sales1 - p.sales0),
            mg0, mg1, mg0 !== null && mg1 !== null ? mg1 - mg0 : null, cu, pu,
            p.sales0 > 0 ? p.promoSales0 / p.sales0 : null, p.sales1 > 0 ? p.promoSales1 / p.sales1 : null,
            p.total, null, p.cause, (p.total < 0 ? ACTION_NEG : ACTION_POS)[p.cause] || '',
            p.buyer || '', p.supplier || ''];
        vals.forEach((v, j) => set(w, y, j + 1, v));
        set(w, y, 17, fx(`P${y}*${f2(V1R)}`));
        style(w, y, cols.length, [null, null, null, '0', null, RS0, RS0, RS0, PCT, PCT, PP, PCT, PCT, PCT, PCT, PP, RS0, null, null, null, null]);
    });
    const y = 5 + list.length;
    set(w, y, 5, 'TOTAL destes itens');
    set(w, y, 16, fx(`SUM(P5:P${Math.max(y - 1, 5)})`));
    set(w, y, 17, fx(`SUM(Q5:Q${Math.max(y - 1, 5)})`));
    style(w, y, cols.length, [...Array(15).fill(null), PP, RS0, null, null, null, null], { bold: true, fill: SFILL });
    freeze(w, 5, 6);
}

function sheetSuppliers(wb, ctx) {
    const list = ctx.suppliers || [];
    if (!list.length) return;
    const V1R = ctx.totals.recurring.sales1;
    const w = wb.addWorksheet('Fornecedores');
    title(w, 'Resultado por fornecedor — loja + online (do que mais tirou lucratividade para o que mais deu)',
        'Fornecedor = fornecedor principal do produto no momento da venda. Lucro = lucratividade em R$ do relatório. '
        + '"Impacto (R$)" = quanto o fornecedor mexeu na margem total, em R$ de lucro; as colunas de motivo abrem esse impacto. '
        + 'Ordene por "Lucro P2" para ver quem mais deu lucro e filtre "Lucro P2" negativo para ver quem deu prejuízo. '
        + 'A coluna "Tipo" separa fornecedores externos dos internos (produção própria da loja e transferências de outras unidades, como o CEASA).',
        { merge: 'A2:N2', height: 42 });
    const groups = EFFECT_GROUPS.map(g => g.name);
    const cols = ['Cód. fornecedor', 'Fornecedor', 'Itens', 'Venda P1', 'Venda P2', 'Var. venda (R$)', 'Lucro P1', 'Lucro P2', 'Var. lucro (R$)',
        'Margem P1', 'Margem P2', 'Var. margem (p.p.)', 'Verba sell out P2 (R$)', ...groups.map(g => `${g} (R$)`), 'Impacto (R$)', 'Motivo principal', 'Tipo'];
    header(w, 4, cols, [10, 40, 7, 13, 13, 13, 12, 12, 12, 9, 9, 10, 13, ...Array(groups.length).fill(13), 13, 26, 34]);
    const fmts = ['0', null, '0', RS0, RS0, RS0, RS0, RS0, RS0, PCT, PCT, PP, RS0, ...Array(groups.length).fill(RS0), RS0, null, null];
    list.forEach((s, i) => {
        const y = 5 + i;
        const vals = [s.supplierCode, s.supplier, s.items, r2(s.sales0), r2(s.sales1), r2(s.sales1 - s.sales0),
            r2(s.profit0), r2(s.profit1), r2(s.profitChange), s.margin0, s.margin1,
            s.margin0 !== null && s.margin1 !== null ? s.margin1 - s.margin0 : null,
            orNull(s.verba1),
            ...groups.map(g => r2(s.groups[g] * V1R)),
            r2(s.impact), s.reason,
            s.supplierInternal ? 'Interno (produção própria / transferência)' : 'Externo'];
        vals.forEach((v, j) => set(w, y, j + 1, v));
        style(w, y, cols.length, fmts);
        w.getCell(y, cols.length - 2).fill = s.impact < 0 ? NEG : POS;
        if (s.profit1 < 0) w.getCell(y, 8).fill = NEG;
    });
    freeze(w, 5, 3);
    w.autoFilter = `A4:${col(cols.length)}${4 + list.length}`;
}

function sheetB2b(wb, ctx) {
    const names = ctx.names || new Map();
    const fields = ['qty0', 'qty1', 'sales0', 'sales1', 'profit0', 'profit1'];
    const items = groupSum(ctx.b2bLeaves, l => [l.n1, l.n2, l.product].join('\u0001'), fields)
        .filter(g => Math.abs(g.sales0) > 0 || Math.abs(g.sales1) > 0)
        .sort((a, b) => b.sales1 - a.sales1);
    const w = wb.addWorksheet('B2B');
    title(w, 'Venda por nota fiscal para empresas (B2B) — por item',
        'Somente as categorias analisadas. Margens em vermelho (≥ 60% ou ≤ 5%) pedem conferência de custo. Os clientes estão na tabela abaixo dos itens.');
    header(w, 4, ['Categoria', 'Nível 2', 'Código', 'Produto', 'Valor P1', 'Lucro P1', 'Valor P2', 'Lucro P2', 'Margem P2'], [16, 24, 8, 40, 13, 13, 13, 13, 10]);
    items.forEach((g, i) => {
        const y = 5 + i;
        const { n1, n2, product } = g.first;
        [n1, n2, product, names.get(product)?.productName ?? null, r2(g.sales0), r2(g.profit0), r2(g.sales1), r2(g.profit1)]
            .forEach((v, j) => set(w, y, j + 1, v));
        set(w, y, 9, fx(`IF(G${y}=0,"",H${y}/G${y})`));
        style(w, y, 9, [null, null, '0', null, RS, RS, RS, RS, PCT]);
        if (g.sales1 > 0 && (g.profit1 / g.sales1 >= 0.6 || g.profit1 / g.sales1 <= 0.05)) w.getCell(y, 9).fill = NEG;
    });
    let y = 5 + items.length + 2;
    const clients = ctx.b2bClients || [];
    if (clients.length) {
        set(w, y, 1, 'CLIENTES B2B (todas as categorias)', FB);
        y += 1;
        header(w, y, ['Período', 'Cliente', 'NFs', 'Valor nas categorias analisadas', 'Valor fora da análise', 'Valor total', 'Margem total', '', '']);
        const agg = new Map();
        for (const c of clients) {
            const k = `${c.period}\u0001${c.clientName}`;
            const a = agg.get(k) || { period: c.period, name: c.clientName, docs: 0, vin: 0, vout: 0, v: 0, l: 0 };
            a.docs += c.docs;
            if (c.inAnalysis) a.vin += c.sales; else a.vout += c.sales;
            a.v += c.sales;
            a.l += c.profit;
            agg.set(k, a);
        }
        const rows = [...agg.values()].sort((a, b) => cmp(a.period, b.period) || b.v - a.v);
        for (const d of rows) {
            y += 1;
            [d.period === 'P1' ? 'Período 1' : 'Período 2', d.name, Math.trunc(d.docs), r2(d.vin), r2(d.vout), r2(d.v)]
                .forEach((v, j) => set(w, y, j + 1, v));
            set(w, y, 7, fx(`IF(F${y}=0,"",${f2(d.l)}/F${y})`));
            style(w, y, 7, [null, null, '0', RS, RS, RS, PCT]);
        }
        y += 2;
        const out = new Map();
        for (const c of clients.filter(x => !x.inAnalysis)) {
            const k = `${c.period}\u0001${c.n1}`;
            const o = out.get(k) || { period: c.period, n1: c.n1, v: 0 };
            o.v += c.sales;
            out.set(k, o);
        }
        if (out.size) {
            set(w, y, 1, 'CATEGORIAS FORA DA ANÁLISE (também fora do relatório 16127)', FB);
            for (const o of [...out.values()].sort((a, b) => cmp(a.period, b.period) || cmp(a.n1, b.n1))) {
                y += 1;
                set(w, y, 1, o.period === 'P1' ? 'Período 1' : 'Período 2');
                set(w, y, 2, o.n1);
                set(w, y, 4, r2(o.v));
                style(w, y, 4, [null, null, null, RS]);
            }
        }
    }
    freeze(w, 5, 5);
}

function sheetAlerts(wb, ctx) {
    const list = ctx.alerts || [];
    const w = wb.addWorksheet('Alertas Cadastro');
    title(w, 'Alertas de cadastro — lista completa',
        'Custo zerado infla a margem; custo negativo indica erro de lançamento; venda abaixo do custo puxa a margem para baixo. '
        + '"Com verba sell out" = vendeu abaixo do custo, mas teve verba de bonificação (Verba Bon. da Consulta Produtos) do fornecedor no período; '
        + 'as colunas da direita mostram o lucro e a margem considerando a verba. '
        + '"Comprador inativo" = a família do produto está vinculada a um comprador inativo no Consinco: passe a família para um comprador ativo '
        + '(o valor mostrado é a venda do período 2).');
    header(w, 4, ['Tipo de alerta', 'Período', 'Código', 'Produto', 'Valor', 'Lucro', 'Margem', 'Verba sell out no período (R$)', 'Lucro com a verba', 'Margem com a verba'],
        [44, 10, 8, 60, 13, 13, 10, 16, 14, 12]);
    list.forEach((a, i) => {
        const y = 5 + i;
        const vb = Number(a.verba || 0);
        [a.type, a.period, a.product, a.description, r2(a.sales), r2(a.profit)].forEach((v, j) => set(w, y, j + 1, v));
        set(w, y, 7, fx(`IF(E${y}=0,"",F${y}/E${y})`));
        set(w, y, 8, vb ? r2(vb) : null);
        set(w, y, 9, fx(`IF(H${y}="","",F${y}+H${y})`));
        set(w, y, 10, fx(`IF(OR(H${y}="",E${y}=0),"",I${y}/E${y})`));
        style(w, y, 10, [null, null, '0', null, RS, RS, PCT, RS, RS, PCT]);
        if (vb > 0 && String(a.type).startsWith('Margem')) w.getCell(y, 8).fill = POS;
    });
    freeze(w, 5, 1);
    w.autoFilter = `A4:J${4 + Math.max(list.length, 1)}`;
}

const VALIDITY_ROWS = [
    ['Venda nessas ofertas (R$)', 'sales', RS], ['Participação no faturamento', 'share', PCT], ['Lucratividade (R$)', 'profit', RS],
    ['Margem dessas vendas', 'margin', PCT], ['Margem do restante da venda', 'restMargin', PCT], ['Margem total', 'totalMargin', PCT],
    ['Efeito na lucratividade total (p.p.)', 'effect', '+0.00%;-0.00%;-'], ['Deixou de ganhar (R$)', 'lostProfit', RS],
    ['Itens', 'items', '0'], ['Quantidade vendida', 'qty', QT], ['Itens abaixo do custo', 'lossItems', '0'],
    ['Prejuízo desses itens (R$)', 'lossValue', RS],
];

function sheetValidity(wb, ctx) {
    const A = ctx.validity;
    if (!A) return;
    const w = wb.addWorksheet('Validade');
    title(w, 'Ofertas de validade e próximo ao vencimento',
        'Vendas com a etiqueta da aplicação "Produtos próximos ao vencimento" e vendas em promoções com validade/vencimento no nome. '
        + '"Deixou de ganhar" = venda × margem normal do item no período (fora dessas ofertas) − lucro obtido.',
        { merge: 'A2:H2', height: 30 });
    header(w, 4, ['Indicador', `Período 1 (${ctx.labels.p1})`, `Período 2 (${ctx.labels.p2})`]);
    const a = A.periods.P1;
    const b = A.periods.P2;
    VALIDITY_ROWS.forEach(([name, k, fm], i) => {
        const y = 5 + i;
        set(w, y, 1, name);
        set(w, y, 2, Number(a[k]));
        set(w, y, 3, Number(b[k]));
        style(w, y, 3, [null, fm, fm]);
    });
    let r = 5 + VALIDITY_ROWS.length + 1;
    set(w, r, 1, 'ITENS (os dois períodos)', FB);
    r += 1;
    const cols = ['Período', 'Código', 'Produto', 'Categoria', 'Nível 2', 'Fornecedor', 'Origem', 'Promoção', 'Qtd', 'Venda (R$)',
        'Lucro (R$)', 'Margem', 'Margem normal', 'Base da margem normal', 'Deixou de ganhar (R$)', 'Também no outro período'];
    header(w, r, cols, [9, 9, 40, 24, 24, 30, 30, 28, 11, 14, 14, 10, 12, 12, 15, 12]);
    const items = [...A.items].sort((x, y) => cmp(x.period, y.period) || y.lostProfit - x.lostProfit);
    items.forEach((x, j) => {
        const y = r + 1 + j;
        [x.period, x.product, x.productName, x.n1, x.n2, x.supplier, x.origin, x.promotion || '', x.qty, x.sales,
            x.profit, x.margin, x.normalMargin, x.normalBase, x.lostProfit, x.inBothPeriods ? 'Sim' : 'Não']
            .forEach((v, k) => set(w, y, k + 1, v));
        style(w, y, cols.length, [null, '0', null, null, null, null, null, null, QT, RS, RS, PCT, PCT, null, RS, null],
            { fill: x.profit < 0 ? NEG : null });
    });
    freeze(w, r + 1, 4);
    w.autoFilter = `A${r}:${col(cols.length)}${r + items.length}`;
}

const HOW_TO_READ = Object.freeze([
    'COMO LER ESTA PLANILHA',
    'Margem = Lucratividade % do relatório (lucratividade ÷ venda líquida). p.p. = pontos percentuais de margem. Impacto (R$) = p.p. × venda líquida do período 2.',
    'A variação da margem foi dividida em efeitos que somam exatamente o total.',
    'Efeito mix = (participação nas vendas no período 2 − participação no período 1) × (margem do grupo no período 1 − margem média no período 1). Vender mais de quem tem margem acima da média é positivo.',
    'O mix é calculado por canal de venda (loja física, e-commerce, iFood), categoria, nível 2, produto e oferta x preço normal.',
    'Mix canal: cada canal tem uma margem diferente. Se o canal de margem menor ganha participação, a lucratividade total cai mesmo sem mudar preço ou custo. A tabela Por canal de venda, na aba Resumo, mostra a divisão.',
    'Fornecedores: a aba Fornecedores soma os itens de cada fornecedor principal (loja + online). Lucro P2 = quem mais deu lucro; Lucro P2 negativo = prejuízo (vendeu abaixo do custo); Impacto (R$) = quanto o fornecedor mexeu na margem do período 1 para o 2, aberto por motivo.',
    'Validade: vendas com a etiqueta da aplicação Produtos próximos ao vencimento e em promoções com validade/vencimento no nome. Mostra a participação no faturamento, a margem, quanto deixou de ganhar frente à margem normal do item e se o item repetiu nos dois períodos.',
    'Alertas de cadastro: custo zerado (margem irreal), custo negativo (erro de lançamento) e venda abaixo do custo. Todos distorcem a comparação e devem ser corrigidos.',
    'Para cada item:',
    '   • Efeito custo = −(custo unitário P2 − custo unitário P1) ÷ preço unitário P2   → custo de compra',
    '   • Efeito preço = −custo unitário P1 × (1 ÷ preço unitário P2 − 1 ÷ preço unitário P1)   → precificação / repasse',
    '   • Efeito imposto = −(% de imposto P2 − % de imposto P1)',
    '   • Outros = despesas descontadas na lucratividade, devoluções, ajustes sem quantidade e arredondamentos',
    'Itens que começaram a vender no período 2 ou deixaram de vender entram como mix de produto.',
    'A venda por nota fiscal para empresas (B2B) é mostrada à parte, porque pedidos grandes e pontuais distorcem a comparação. Ela é venda real e faz parte do total.',
    '',
    'ORIGEM DOS DADOS',
    'Banco de dados do Consinco, com os mesmos critérios do relatório 16127 (Análise ABC de Vendas Distribuição).',
]);

function sheetHowToRead(wb) {
    const w = wb.addWorksheet('Como ler');
    w.getColumn(1).width = 120;
    HOW_TO_READ.forEach((s, i) => {
        const c = set(w, i + 1, 1, s, isUpper(s) ? FB : F);
        c.alignment = { wrapText: true };
    });
}

// ------------------------------------------------------------------ API
/**
 * Monta a pasta de trabalho completa.
 * @param {object} ctx - retorno de `ProfitabilityReportBuilder.build`
 * @param {ReturnType<typeof import('../../../domain/acpp/report/report-texts').buildReportTexts>} texts
 * @returns {import('exceljs').Workbook}
 */
function buildProfitabilityWorkbook(ctx, texts) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'GIPP — ACPP';
    wb.created = new Date();
    wb.calcProperties.fullCalcOnLoad = true;

    sheetSummary(wb, ctx, texts);
    sheetLevel(wb, ctx, 'Categorias', ['n1'], 'Variação de lucratividade por Categoria (Nível 1)');
    sheetLevel(wb, ctx, 'Nível 2', ['n1', 'n2'], 'Variação de lucratividade por Nível 2 da categoria');
    sheetItems(wb, ctx);
    sheetTop(wb, ctx, 'Top Problemas', ctx.products.slice(0, 60), '60 itens que mais tiraram lucratividade (loja + online)');
    sheetTop(wb, ctx, 'Top Ganhos', [...ctx.products].sort((a, b) => b.total - a.total).slice(0, 30),
        '30 itens que mais ajudaram a lucratividade (loja + online)');
    sheetSuppliers(wb, ctx);
    sheetB2b(wb, ctx);
    sheetAlerts(wb, ctx);
    sheetValidity(wb, ctx);
    sheetHowToRead(wb);

    for (const ws of wb.worksheets) {
        const views = ws.views && ws.views.length ? ws.views : [{}];
        ws.views = views.map(v => ({ ...v, showGridLines: false }));
    }
    return wb;
}

/**
 * Planilha pronta, em memória — quem grava é o `FileService`.
 * @param {object} ctx
 * @param {object} texts
 * @returns {Promise<Buffer>}
 */
async function renderProfitabilityXlsx(ctx, texts) {
    return Buffer.from(await buildProfitabilityWorkbook(ctx, texts).xlsx.writeBuffer());
}

module.exports = {
    buildProfitabilityWorkbook,
    renderProfitabilityXlsx,
    col,
    // estilos e utilitários reaproveitados pela planilha da Análise de Estoque
    F, FB, FT, FI, SFILL, NEG, RS, RS0, QT, WRAP_TOP,
    fx, isUpper, capFirst, cmp, colWidth, set, header, style, title, freeze,
};
