'use strict';

/**
 * @fileoverview Planilha Excel da Análise de Estoque (exceljs). Porte de
 * `gerar_planilha`, `_planilha_extra`, `_planilha_outros` e `_aba_outros` de
 * `motor/estoque.py` da ferramenta Python: mesmas abas (e ordem), títulos,
 * notas, colunas, larguras, formatos, cores, fórmulas, painéis congelados e
 * filtros, para o comprador reconhecer o arquivo.
 *
 * Entrada (`ctx`), montada com as funções de `domain/acpp/report/stock-report`:
 *
 * ```
 * { title, position: 'DD/MM/AAAA HH:MM', today: 'AAAA-MM-DD',
 *   limits: { stockout, excess, noSales }, multiStore,
 *   items,        // classifyItems
 *   others,       // prepareOtherLocations
 *   comparison,   // compareDates; null = comparação não pedida
 *   dates,        // { d1, d2 } 'AAAA-MM-DD' (sempre que comparison !== null)
 *   summary }     // stockSummary: { lead, topics }
 * ```
 *
 * Detalhes do pandas reproduzidos: `groupby` ordena as chaves antes da
 * ordenação explícita e soma com compensação (Kahan); `Series.sum` é a soma
 * em pares do numpy; `round` de `numpy.float64` (só nos totais da aba Resumo)
 * é multiplicar, arredondar para o par e dividir; nos demais, `round` do
 * Python (`fixed`). Ordenações estáveis, ausentes (NaN) por último.
 *
 * @module modules/global/infrastructure/acpp/report/stock-excel
 */

const ExcelJS = require('exceljs');

const { STOCK_SITUATIONS } = require('../../../domain/acpp/report/stock-report');
const { fixed, pyTitle } = require('../../../domain/acpp/report/report-format');
const {
    F, FB, FT, FI, SFILL, NEG, RS, RS0, QT, WRAP_TOP,
    fx, isUpper, capFirst, cmp, col, set, header, style, title, freeze,
} = require('./profitability-excel');

const DATE = 'DD/MM/YYYY';
const NORMAL = 'Normal';
/** As seis situações contadas nas abas de resumo (todas menos "Normal"). */
const COUNTED = STOCK_SITUATIONS.filter(s => s !== NORMAL);

// ------------------------------------------------------------------ utilitários
const isNull = x => x === null || x === undefined || Number.isNaN(x);
/** `round(x, n)` do Python. */
const rnd = (x, n) => Number(fixed(x, n));
const r0 = x => rnd(x, 0);
const r2 = x => rnd(x, 2);
const r3 = x => rnd(x, 3);
const r4 = x => rnd(x, 4);
/** `None if pd.isna(x) else f(x)`. */
const opt = (x, f) => (isNull(x) ? null : f(x));
const int = x => Math.trunc(x);

/** Arredonda para o inteiro mais próximo, empate para o par (`rint`). */
function rint(y) {
    const f = Math.floor(y);
    const diff = y - f;
    if (diff < 0.5) return f;
    if (diff > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
}

/** `round(numpy.float64, n)`: multiplica por 10ⁿ, `rint` e divide. */
function npRound(x, n) {
    const p = 10 ** n;
    return rint(x * p) / p;
}

/** `Series.sum()` (soma em pares do numpy, blocos de 8 acumuladores). */
function npSum(values) {
    const pw = (lo, n) => {
        if (n < 8) {
            let res = 0;
            for (let i = 0; i < n; i++) res += values[lo + i];
            return res;
        }
        if (n <= 128) {
            const r = values.slice(lo, lo + 8);
            let i = 8;
            for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += values[lo + i + j];
            let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
            for (; i < n; i++) res += values[lo + i];
            return res;
        }
        let n2 = Math.floor(n / 2);
        n2 -= n2 % 8;
        return pw(lo, n2) + pw(lo + n2, n - n2);
    };
    return 0 + pw(0, values.length);
}

/**
 * `AAAA-MM-DD` → Date à meia-noite UTC. O exceljs converte a data pelo
 * `getTime()` (UTC), então o Excel mostra o mesmo dia em qualquer fuso do servidor.
 */
const xlDate = s => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00Z`) : null);
/** `AAAA-MM-DD` → `DD/MM/AAAA` (o `f'{d:%d/%m/%Y}'`). */
const br = s => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;

/**
 * Grava o valor; texto vazio vira célula sem valor — o openpyxl não grava
 * valor de célula com `''`.
 */
function put(ws, row, column, value, fontStyle) {
    return set(ws, row, column, value === '' ? null : value, fontStyle);
}

function putRow(ws, row, values) {
    values.forEach((v, j) => put(ws, row, j + 1, v));
}

/** Cabeçalho com título vazio sem valor, como no openpyxl. */
function head(ws, row, cols, widths) {
    header(ws, row, cols.map(c => (c === '' ? null : c)), widths);
}

/** `sort_values` estável; cada chave: `[campo, crescente?]`. NaN por último. */
function sortBy(list, keys) {
    return [...list].sort((a, b) => {
        for (const [f, asc] of keys) {
            const x = a[f];
            const y = b[f];
            const nx = isNull(x);
            const ny = isNull(y);
            if (nx || ny) {
                if (nx && ny) continue;
                return nx ? 1 : -1;
            }
            const c = cmp(x, y);
            if (c) return asc ? c : -c;
        }
        return 0;
    });
}

/**
 * `groupby(chaves)` com soma (compensada, como o `group_sum` do pandas) e
 * contagem por situação. Grupos em ordem crescente das chaves.
 */
function groupRows(list, keys, fields) {
    const map = new Map();
    for (const it of list) {
        const k = keys.map(f => it[f]);
        const id = k.join('\u0001');
        let g = map.get(id);
        if (!g) {
            g = { keys: k, size: 0, sum: {}, comp: {}, count: {} };
            for (const f of fields) { g.sum[f] = 0; g.comp[f] = 0; }
            map.set(id, g);
        }
        g.size += 1;
        for (const f of fields) {
            const v = it[f];
            if (isNull(v)) continue;
            const y = v - g.comp[f];
            const t = g.sum[f] + y;
            g.comp[f] = t - g.sum[f] - y;
            g.sum[f] = t;
        }
        if (it.situation !== undefined) g.count[it.situation] = (g.count[it.situation] || 0) + 1;
    }
    return [...map.values()].sort((a, b) => {
        for (let i = 0; i < keys.length; i++) {
            const c = cmp(a.keys[i], b.keys[i]);
            if (c) return c;
        }
        return 0;
    });
}

// ------------------------------------------------------------------ Resumo
function sheetSummary(wb, ctx) {
    const ws = wb.addWorksheet('Resumo');
    const lim = ctx.limits;
    title(ws, ctx.title,
        'Foto do estoque no momento em que a análise foi gerada (somente o local LOJA: área de venda + estoque), valorizado pelo custo líquido do Consinco. '
        + `Dias de estoque = disponível (estoque − reservado) ÷ venda média diária do Consinco, como na Consulta Produtos. Limites: próximo de ruptura < ${lim.stockout} dias; `
        + `excesso > ${lim.excess} dias; sem venda (com estoque) = sem vender há mais de ${lim.noSales} dias.`,
        { merge: 'A2:F2', height: 45 });
    head(ws, 4, ['Situação', 'Itens', 'Valor em estoque (R$)', 'Valor acima do limite / parado (R$)', 'Venda/dia a custo (R$)', ''],
        [34, 10, 20, 24, 20, 4]);
    const fm = [null, '0', RS0, RS0, RS0];
    let y = 5;
    for (const s of STOCK_SITUATIONS) {
        const x = ctx.items.filter(d => d.situation === s);
        const total = f => npRound(npSum(x.map(d => d[f])), 2);
        putRow(ws, y, [s, x.length, total('value'), total('excessValue'), total('dailyCost')]);
        style(ws, y, 5, fm);
        y += 1;
    }
    put(ws, y, 1, 'TOTAL');
    for (const c of [2, 3, 4, 5]) {
        const L = col(c);
        put(ws, y, c, fx(`SUM(${L}5:${L}${y - 1})`));
    }
    style(ws, y, 5, fm, { bold: true, fill: SFILL });
    y += 2;
    put(ws, y, 1, 'RESUMO EXECUTIVO', FB);
    const blocks = [['Estoque', ctx.summary.lead], ...ctx.summary.topics];
    blocks.forEach(([name, text], i) => {
        const yy = y + 1 + i;
        put(ws, yy, 1, name, FB).alignment = WRAP_TOP;
        put(ws, yy, 2, capFirst(text), F).alignment = WRAP_TOP;
        ws.mergeCells(yy, 2, yy, 6);
        ws.getRow(yy).height = Math.max(30, 15 * (Math.floor(Array.from(text).length / 95) + 1));
    });
}

// ------------------------------------------------------------------ por loja / categoria / fornecedor
const KEY_NAME = { n1: 'Categoria', n2: 'Nível 2', supplier: 'Fornecedor', storeName: 'Loja' };

function sheetBy(wb, ctx, name, keys, sheetTitle) {
    const w = wb.addWorksheet(name);
    put(w, 1, 1, sheetTitle, FT);
    const g = groupRows(ctx.items, keys, ['value', 'dailyCost', 'excessValue']);
    for (const r of g) {
        r.coverage = r.sum.dailyCost > 0 ? r.sum.value / r.sum.dailyCost : null;
        r.value = r.sum.value;
    }
    const rows = sortBy(g, [['value', false]]);
    const nk = keys.length;
    const cols = [...keys.map(k => KEY_NAME[k]),
        'Itens', 'Valor em estoque (R$)', 'Dias de cobertura', 'Valor acima do limite / parado (R$)', 'Negativos',
        'Zerados com venda', 'Próx. ruptura', 'Excesso', 'Sem venda (com estoque)', 'Risco vencimento'];
    head(w, 3, cols, [...Array(nk).fill(22), 10, 17, 13, 22, 13, 14, 13, 12, 16, 14]);
    const fm = [...Array(nk).fill(null), '0', RS0, '0', RS0, ...Array(6).fill('0')];
    rows.forEach((r, i) => {
        const yy = 4 + i;
        putRow(w, yy, [...r.keys, r.size, r2(r.sum.value), opt(r.coverage, r0), r2(r.sum.excessValue),
            ...COUNTED.map(s => r.count[s] || 0)]);
        style(w, yy, cols.length, fm);
    });
    freeze(w, 4, nk + 1);
    w.autoFilter = `A3:${col(cols.length)}${3 + Math.max(rows.length, 1)}`;
}

// ------------------------------------------------------------------ listas de itens
function itemColumns(multi) {
    const loja = multi ? ['Loja'] : [];
    return {
        cols: [...loja, 'Categoria', 'Nível 2', 'PLU', 'Produto', 'Situação', 'Estoque (un/kg)', 'Reservado', 'Disponível', 'Venda/dia',
            'Dias de estoque', 'Custo unit. (R$)', 'Valor em estoque (R$)', 'Acima do limite / parado (R$)',
            'Última venda', 'Dias sem venda', 'Última entrada', 'Dias desde a última entrada', 'Prazo validade (dias)', 'Status compra', 'Receita',
            'Comprador', 'Fornecedor'],
        widths: [...(multi ? [12] : []), 16, 20, 8, 40, 26, 12, 11, 11, 10, 10, 11, 14, 16, 11, 10, 11, 12, 10, 9, 12, 18, 34],
        fm: [...(multi ? [null] : []), null, null, '0', null, null, QT, QT, QT, QT, '0', RS, RS, RS, DATE, '0', DATE, '0', '0',
            null, null, null, null],
    };
}

function sheetItems(wb, ctx, name, list, sheetTitle, note) {
    const multi = ctx.multiStore;
    const { cols, widths, fm } = itemColumns(multi);
    const w = wb.addWorksheet(name);
    title(w, sheetTitle, note);
    head(w, 4, cols, widths);
    const sitCol = cols.indexOf('Situação') + 1;
    list.forEach((r, i) => {
        const yy = 5 + i;
        putRow(w, yy, [...(multi ? [r.storeName] : []),
            r.n1, r.n2, int(r.product), r.description, r.situation, r3(r.stock), r3(r.reserved), r3(r.available), r3(r.dailySales),
            opt(r.days, r0), r4(r.cost), r2(r.value), r2(r.excessValue),
            xlDate(r.lastSale), opt(r.daysNoSale, int), xlDate(r.lastReceipt), opt(r.daysSinceReceipt, int),
            opt(r.shelfLife, int), r.purchaseStatus, r.recipe || '', r.buyer, r.supplier]);
        style(w, yy, cols.length, fm);
        if (r.situation !== NORMAL) w.getCell(yy, sitCol).fill = NEG;
    });
    freeze(w, 5, cols.indexOf('Produto') + 2);
    w.autoFilter = `A4:${col(cols.length)}${4 + Math.max(list.length, 1)}`;
}

// ------------------------------------------------------------------ Validade
function sheetValidity(wb, ctx) {
    const list = ctx.items.filter(d => d.hasLot);
    if (!list.length) return;
    const multi = ctx.multiStore;
    const loja = multi ? ['Loja'] : [];
    const v = sortBy(list, [['nextExpiry', true]]);
    const w = wb.addWorksheet('Validade');
    title(w, 'Validade pela data informada no recebimento — o que vence de hoje em diante, do mais próximo para o mais distante',
        'Vencimentos já passados não entram. O que já foi vendido sai dos recebimentos que vencem primeiro; o estoque que sobrou é dos recebimentos '
        + 'com vencimento mais distante. "Dias p/ vender" = quantos dias a venda média leva para vender o que vence em até 30 dias; '
        + '"Não vende a tempo" = SIM quando isso passa da data de vencimento.');
    const cols = [...loja, 'Categoria', 'Nível 2', 'PLU', 'Produto', 'Estoque', 'Próximo vencimento', 'Dias até vencer',
        'Qtd. vence em 30 dias', 'Qtd. vence em 31-60 dias', 'Qtd. sem vencimento informado', 'Valor vence 30 dias (R$)', 'Valor vence 31-60 dias (R$)',
        'Venda/dia', 'Dias p/ vender', 'Não vende a tempo', 'Comprador', 'Fornecedor'];
    head(w, 4, cols, [...(multi ? [12] : []), 16, 20, 8, 40, 11, 12, 10, 12, 13, 13, 14, 15, 10, 10, 11, 18, 34]);
    const fm = [...(multi ? [null] : []), null, null, '0', null, QT, DATE, '0', QT, QT, QT, RS, RS, QT, '0', null, null, null];
    const late = cols.indexOf('Não vende a tempo') + 1;
    v.forEach((r, i) => {
        const y = 5 + i;
        putRow(w, y, [...(multi ? [r.storeName] : []), r.n1, r.n2, int(r.product), r.description, r3(r.stock),
            xlDate(r.nextExpiry), opt(r.daysToExpiry, int),
            r3(r.qty30), r3(r.qty60), r3(r.qtyNoLot),
            r2(r.value30), r2(r.value60), r3(r.dailySales),
            opt(r.daysToSell, r0), r.notSoldInTime ? 'SIM' : '',
            r.buyer, r.supplier]);
        style(w, y, cols.length, fm);
        if (r.notSoldInTime) {
            w.getCell(y, loja.length + 6).fill = NEG;
            w.getCell(y, late).fill = NEG;
        }
    });
    freeze(w, 5, loja.length + 5);
    w.autoFilter = `A4:${col(cols.length)}${4 + v.length}`;
}

// ------------------------------------------------------------------ Comparação
const COMP_FIELDS = ['v1', 'v2', 'dv', 'effQty', 'effCost', 'entriesValue'];
const COMP_KEY_NAME = { n1: 'Categoria', supplier: 'Fornecedor' };

function sheetComparison(wb, ctx) {
    const comp = ctx.comparison;
    const multi = ctx.multiStore;
    const loja = multi ? ['Loja'] : [];
    const lab1 = br(ctx.dates.d1);
    const lab2 = br(ctx.dates.d2);
    for (const [name, keys, sheetTitle] of [['Comparação Categorias', ['n1'], 'Comparação por categoria'],
        ['Comparação Fornecedores', ['supplier'], 'Comparação por fornecedor principal']]) {
        const g = groupRows(comp, keys, COMP_FIELDS);
        for (const r of g) r.dv = r.sum.dv;
        const rows = sortBy(g, [['dv', false]]);
        const w = wb.addWorksheet(name);
        title(w, `${sheetTitle} — estoque em ${lab1} x ${lab2}`,
            'Variação = efeito quantidade + efeito custo. Entradas = o que entrou entre as datas (compras, transferências e devoluções), ao custo da data 2.');
        const cols = [...keys.map(k => COMP_KEY_NAME[k]), `Estoque ${lab1} (R$)`, `Estoque ${lab2} (R$)`, 'Variação (R$)',
            'Efeito quantidade (R$)', 'Efeito custo (R$)', 'Entradas no período (R$)'];
        head(w, 4, cols, [...Array(keys.length).fill(34), 17, 17, 15, 17, 15, 18]);
        rows.forEach((r, i) => {
            const y = 5 + i;
            putRow(w, y, [...r.keys, ...COMP_FIELDS.map(f => r2(r.sum[f]))]);
            style(w, y, cols.length, [...Array(keys.length).fill(null), ...Array(6).fill(RS0)]);
        });
        freeze(w, 5, 2);
        w.autoFilter = `A4:${col(cols.length)}${4 + rows.length}`;
    }

    const w = wb.addWorksheet('Comparação Itens');
    put(w, 1, 1, `Comparação por item — estoque em ${lab1} x ${lab2} (da maior alta para a maior queda)`, FT);
    const cols = [...loja, 'Categoria', 'Nível 2', 'PLU', 'Produto', `Qtd. ${lab1}`, `Qtd. ${lab2}`, `Custo ${lab1}`, `Custo ${lab2}`,
        `Valor ${lab1} (R$)`, `Valor ${lab2} (R$)`, 'Variação (R$)', 'Efeito quantidade (R$)', 'Efeito custo (R$)',
        'Entradas (qtd.)', 'Entradas (R$)', 'Comprador', 'Fornecedor'];
    head(w, 4, cols, [...(multi ? [12] : []), 16, 20, 8, 40, 11, 11, 10, 10, 13, 13, 13, 14, 12, 11, 12, 18, 34]);
    const fm = [...(multi ? [null] : []), null, null, '0', null, QT, QT, RS, RS, RS0, RS0, RS0, RS0, RS0, QT, RS0, null, null];
    const cc = sortBy(comp, [['dv', false]]);
    cc.forEach((r, i) => {
        const y = 5 + i;
        putRow(w, y, [...(multi ? [r.storeName] : []), r.n1, r.n2, int(r.product), r.description,
            r3(r.q1), r3(r.q2), r4(r.c1), r4(r.c2),
            r2(r.v1), r2(r.v2), r2(r.dv), r2(r.effQty), r2(r.effCost), r3(r.entries), r2(r.entriesValue),
            r.buyer, r.supplier]);
        style(w, y, cols.length, fm);
    });
    freeze(w, 5, loja.length + 5);
    w.autoFilter = `A4:${col(cols.length)}${4 + cc.length}`;
}

// ------------------------------------------------------------------ Alertas de cadastro
const INACTIVE = 'I';

function sheetAlerts(wb, ctx) {
    const al = [];
    for (const r of ctx.items) {
        if (r.stock > 0 && r.cost === 0) al.push(['Custo zerado com estoque', r]);
        if (r.cost < 0) al.push(['Custo negativo (erro de lançamento)', r]);
        if (r.buyerStatus === INACTIVE) al.push(['Comprador inativo (família vinculada a comprador inativo)', r]);
    }
    if (!al.length) return;
    const multi = ctx.multiStore;
    const w = wb.addWorksheet('Alertas Cadastro');
    title(w, 'Alertas de cadastro do estoque',
        'Custo zerado ou negativo distorce o valor do estoque. "Comprador inativo" = a família do produto está vinculada a um comprador '
        + 'inativo no Consinco: passe a família para um comprador ativo.');
    const cols = [...(multi ? ['Loja'] : []), 'Tipo de alerta', 'Categoria', 'PLU', 'Produto', 'Estoque', 'Custo unit. (R$)', 'Comprador', 'Fornecedor'];
    head(w, 4, cols, [...(multi ? [12] : []), 48, 18, 8, 40, 11, 12, 22, 34]);
    const fm = [...(multi ? [null] : []), null, null, '0', null, QT, RS, null, null];
    al.forEach(([type, r], i) => {
        const y = 5 + i;
        putRow(w, y, [...(multi ? [r.storeName] : []), type, r.n1, int(r.product), r.description, r3(r.stock), r4(r.cost),
            (r.buyer || '') + (r.buyerStatus === INACTIVE ? ' (inativo)' : ''), r.supplier]);
        style(w, y, cols.length, fm);
    });
    freeze(w, 5, 1);
    w.autoFilter = `A4:${col(cols.length)}${4 + al.length}`;
}

// ------------------------------------------------------------------ outros locais (informativo)
const uniqueSorted = list => [...new Set(list)].sort(cmp);

/** `_aba_outros`: "Locais Troca e Producao" (máx. 31 caracteres). */
function otherLocationsSheetName(others) {
    const name = `Locais ${uniqueSorted(others.map(o => o.location)).map(pyTitle).join(' e ')}`;
    return Array.from(name).slice(0, 31).join('');
}

function sheetOtherLocations(wb, ctx) {
    const o = ctx.others || [];
    if (!o.length) return;
    const multi = ctx.multiStore;
    const w = wb.addWorksheet(otherLocationsSheetName(o));
    title(w, `Estoque nos locais ${uniqueSorted(o.map(x => x.location)).join(', ')} — só informativo`,
        'Estes saldos NÃO entram em nenhum cálculo da análise (que usa só o local LOJA). '
        + 'Servem para conferir itens parados na troca, saldos negativos na produção etc.');
    const cols = [...(multi ? ['Loja'] : []), 'Local', 'Categoria', 'Nível 2', 'PLU', 'Produto', 'Saldo', 'Custo unit. (R$)', 'Valor (R$)', 'Comprador', 'Fornecedor'];
    head(w, 4, cols, [...(multi ? [14] : []), 16, 18, 22, 9, 42, 11, 13, 14, 18, 30]);
    const fm = [...(multi ? [null] : []), null, null, null, '0', null, QT, RS, RS, null, null];
    const balance = cols.indexOf('Saldo') + 1;
    const x = sortBy(o, [['storeName', true], ['location', true], ['value', false]]);
    x.forEach((r, i) => {
        const y = 5 + i;
        putRow(w, y, [...(multi ? [r.storeName] : []), r.location, r.n1, r.n2, int(r.product), r.description, r3(r.qty),
            r4(r.cost), r2(r.value), r.buyer, r.supplier]);
        style(w, y, cols.length, fm);
        if (r.qty < 0) w.getCell(y, balance).fill = NEG;
    });
    w.autoFilter = `A4:${col(cols.length)}${4 + Math.max(x.length, 1)}`;
    freeze(w, 5, 1);
}

// ------------------------------------------------------------------ Como ler
function howToRead(lim) {
    return [
        'COMO LER ESTA PLANILHA',
        'Estoque = saldo do local LOJA no Consinco (área de venda + estoque) no momento em que a análise foi gerada. Saldos em outros locais (troca, produção etc.) aparecem numa aba com o nome do local (ex.: "Locais Troca"), só como informação, sem entrar nos cálculos.',
        'Venda/dia = venda média diária do Consinco (a mesma da tela Consulta Produtos). Disponível = Estoque − Reservado (pedidos a expedir etc.). Dias de estoque = Disponível ÷ Venda/dia, igual à coluna "Em dias" da Consulta Produtos.',
        'Valor em estoque = Estoque × custo líquido unitário do Consinco. Venda/dia a custo = Venda/dia × custo: o quanto o item gira por dia.',
        'Dias de cobertura (abas de resumo) = Valor em estoque ÷ Venda/dia a custo.',
        '', 'SITUAÇÕES (cada item entra em uma só, nesta ordem de prioridade)',
        '• Estoque negativo: saldo abaixo de zero. A coluna "Receita" mostra se o item é produzido na loja ou usado como insumo de receita; nesses casos o negativo costuma ser apontamento de produção.',
        `• Em ruptura (zerado com venda): saldo zero, tem venda média e vendeu nos últimos ${lim.noSales} dias. Itens zerados sem venda recente (fora de linha) não entram.`,
        `• Sem venda (com estoque): tem estoque, mas não vendeu nos últimos ${lim.noSales} dias ou não tem venda média.`,
        `• Próximo de ruptura: menos de ${lim.stockout} dias de estoque.`,
        '• Risco de vencimento: mais dias de estoque do que o prazo de validade cadastrado no produto.',
        `• Excesso de estoque: mais de ${lim.excess} dias de estoque. "Acima do limite" = valor do que passa desse limite.`,
        '• Normal: nenhuma das anteriores.',
        '', 'VALIDADE (aba Validade)',
        'Usa a data de vencimento informada pelo conferente na conferência de recebimento (últimos 24 meses). Cada recebimento tem sua quantidade e seu vencimento; '
        + 'considera-se que o que já foi vendido saiu dos recebimentos que vencem primeiro e que o estoque que sobrou é dos recebimentos com vencimento mais distante. '
        + 'Vencimentos já passados não entram: o foco é o que vence de hoje em diante.',
        '"Sem vencimento informado" = parte do estoque que não tem data de vencimento registrada no recebimento.',
        '', 'COMPARAÇÃO ENTRE DATAS (abas Comparação)',
        'Estoque e custo de cada item em cada data (datas passadas: fim do dia; hoje: saldo atual). Variação do valor = efeito quantidade + efeito custo:',
        '• Efeito quantidade = (quantidade na data 2 − quantidade na data 1) × custo da data 1.',
        '• Efeito custo = quantidade na data 2 × (custo da data 2 − custo da data 1).',
        'Entradas = quantidades que entraram no estoque entre as duas datas (compras, transferências e devoluções), valorizadas pelo custo da data 2.',
        '', 'ORIGEM DOS DADOS',
        'Banco do Consinco: estoque e custos por loja (MRL_PRODUTOEMPRESA), categorias (Mix), comprador da família e fornecedor principal da família.',
    ];
}

function sheetHowToRead(wb, ctx) {
    const w = wb.addWorksheet('Como ler');
    w.getColumn(1).width = 120;
    howToRead(ctx.limits).forEach((s, i) => {
        put(w, i + 1, 1, s, isUpper(s) ? FB : F).alignment = { wrapText: true };
    });
}

// ------------------------------------------------------------------ API
/**
 * Monta a pasta de trabalho completa.
 * @param {object} ctx - ver o cabeçalho do módulo
 * @returns {import('exceljs').Workbook}
 */
function buildStockWorkbook(ctx) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'GIPP — ACPP';
    wb.created = new Date();
    wb.calcProperties.fullCalcOnLoad = true;

    const L = ctx.limits;
    const items = ctx.items;
    const of = (...s) => items.filter(d => s.includes(d.situation));
    const hasComparison = Array.isArray(ctx.comparison) && ctx.comparison.length > 0;

    sheetSummary(wb, ctx);
    // O Python cria as abas de comparação no fim e depois as move para logo
    // depois do Resumo; aqui já nascem nessa posição.
    if (hasComparison) sheetComparison(wb, ctx);
    if (ctx.multiStore) sheetBy(wb, ctx, 'Lojas', ['storeName'], 'Estoque por loja');
    sheetBy(wb, ctx, 'Categorias', ['n1'], 'Estoque por categoria (ordenado pelo valor em estoque)');
    sheetBy(wb, ctx, 'Nível 2', ['n1', 'n2'], 'Estoque por nível 2 da categoria');
    sheetBy(wb, ctx, 'Fornecedores', ['supplier'], 'Estoque por fornecedor principal');

    sheetItems(wb, ctx, 'Excesso', sortBy(of('Excesso de estoque'), [['excessValue', false]]),
        `Excesso de estoque — mais de ${L.excess} dias de venda`, '"Acima do limite" = valor do estoque que passa do limite de dias. Ordenado por esse valor.');
    sheetItems(wb, ctx, 'Ruptura', sortBy(of('Em ruptura (zerado com venda)', 'Próximo de ruptura'), [['dailyCost', false]]),
        `Ruptura — zerados com venda e itens com menos de ${L.stockout} dias de estoque`, 'Ordenado pela venda diária (a custo): os primeiros são os que mais fazem falta na gôndola.');
    sheetItems(wb, ctx, 'Negativos', sortBy(of('Estoque negativo'), [['stock', true]]),
        'Estoque negativo — saldo abaixo de zero no sistema', 'Venda registrada sem entrada: confira notas de entrada, transferências pendentes e embalagem de venda.');
    sheetItems(wb, ctx, 'Sem venda (com estoque)', sortBy(of('Sem venda (com estoque)'), [['value', false]]),
        `Sem venda (com estoque) — sem vender há mais de ${L.noSales} dias (ou sem venda média)`, 'Estoque parado. Avaliar promoção, transferência para outra loja, devolução ou troca com o fornecedor.');
    sheetItems(wb, ctx, 'Risco vencimento', sortBy(of('Risco de vencimento (estimado)'), [['value', false]]),
        'Risco de vencimento — mais dias de estoque do que o prazo de validade cadastrado',
        'Estimativa pelo prazo de validade do cadastro do produto, para itens sem data de vencimento informada na conferência de recebimento.');
    sheetItems(wb, ctx, 'Itens', sortBy(items, [['n1', true], ['n2', true], ['description', true]]),
        'Todos os itens analisados', 'Use o filtro da coluna Situação.');

    sheetValidity(wb, ctx);
    sheetAlerts(wb, ctx);
    sheetOtherLocations(wb, ctx);
    sheetHowToRead(wb, ctx);

    for (const ws of wb.worksheets) {
        const views = ws.views && ws.views.length ? ws.views : [{}];
        ws.views = views.map(v => ({ ...v, showGridLines: false }));
    }
    // Deixa claro em cada aba de quando é o estoque.
    if (ctx.position) {
        for (const ws of wb.worksheets) {
            if (ws.name === 'Como ler' || ws.name.startsWith('Comparação')) continue;
            const a1 = ws.getCell('A1');
            if (typeof a1.value !== 'string') continue;
            a1.value = `${a1.value} — posição do estoque em ${ctx.position}`;
        }
    }
    return wb;
}

/**
 * Planilha pronta, em memória — quem grava é o `FileService`.
 * @param {object} ctx
 * @returns {Promise<Buffer>}
 */
async function renderStockXlsx(ctx) {
    return Buffer.from(await buildStockWorkbook(ctx).xlsx.writeBuffer());
}

module.exports = { buildStockWorkbook, renderStockXlsx, otherLocationsSheetName };
