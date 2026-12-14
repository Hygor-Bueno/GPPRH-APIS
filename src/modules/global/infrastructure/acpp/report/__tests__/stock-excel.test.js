'use strict';

/**
 * Planilha da Análise de Estoque: abas (e ordem), cabeçalhos, formatos,
 * fórmulas do Resumo, sufixo da posição e abas de comparação logo depois do
 * Resumo. O ctx é montado com as funções de domínio de `stock-report`.
 */

const ExcelJS = require('exceljs');
const {
    DEFAULT_STOCK_REPORT_LIMITS, STOCK_SITUATIONS,
    prepareStockItems, allocateValidity, classifyItems, prepareOtherLocations,
    prepareHistory, compareDates, stockSummary,
} = require('../../../../domain/acpp/report/stock-report');
const { renderStockXlsx, otherLocationsSheetName } = require('../stock-excel');

const TODAY = '2026-12-10';
const POSITION = '10/12/2026 14:30';
const SUFFIX = ` — posição do estoque em ${POSITION}`;

const raw = (store, product, over = {}) => ({
    NROEMPRESA: store, LOJA: store === 1 ? 'LOJA A' : 'LOJA B', SEQPRODUTO: product, PRODUTO: `PRODUTO ${product}`,
    N1: 'MERCEARIA', N2: 'GRAOS', N3: 'X', ESTQ: 100, RESERVA: 0, VDADIA: 2, CUSTO: 10,
    DTAULTVENDA: '2026-12-09', DTAULTENTRADA: '2026-12-01', STATUSCOMPRA: 'A', PRAZO: null,
    COMPRADOR: 'MARIA SILVA', COMP_STATUS: 'A', RECEITA: '', FORNECEDOR: 'CAMIL ALIMENTOS', FORN_INTERNO: 'N',
    ...over,
});

const STOCK_ROWS = [
    // excesso: 1000 / 5 = 200 dias
    raw(1, 101, { PRODUTO: 'ARROZ 5KG', ESTQ: 1000, VDADIA: 5, CUSTO: 20 }),
    // próximo de ruptura: 2 dias
    raw(1, 102, { PRODUTO: 'FEIJAO 1KG', ESTQ: 10, VDADIA: 5, CUSTO: 7.5 }),
    // negativo, produzido na loja
    raw(1, 103, { PRODUTO: 'PAO FRANCES', N1: 'PADARIA', N2: 'PAES', ESTQ: -5, CUSTO: 1.2, RECEITA: 'Produzido', FORNECEDOR: '' }),
    // zerado com venda
    raw(1, 104, { PRODUTO: 'ACUCAR', ESTQ: 0, VDADIA: 3, CUSTO: 4 }),
    // sem venda
    raw(1, 105, { PRODUTO: 'MILHO', ESTQ: 50, VDADIA: 0, CUSTO: 2, DTAULTVENDA: '2026-09-01' }),
    // risco de vencimento estimado: 50 dias > prazo 30
    raw(1, 106, { PRODUTO: 'IOGURTE', N1: 'LATICINIOS', N2: 'IOGURTES', ESTQ: 100, VDADIA: 2, CUSTO: 3, PRAZO: 30, FORNECEDOR: 'DANONE' }),
    // com lote: 30 un vencem em 10 dias, a venda leva 15 → não vende a tempo
    raw(1, 107, { PRODUTO: 'LEITE', N1: 'LATICINIOS', N2: 'LEITES', ESTQ: 60, VDADIA: 2, CUSTO: 5, PRAZO: 15, FORNECEDOR: 'ITALAC' }),
    // outra loja: custo zerado e comprador inativo
    raw(2, 101, { PRODUTO: 'ARROZ 5KG', ESTQ: 5, VDADIA: 1, CUSTO: 0, COMP_STATUS: 'I' }),
];
const LOTS = [
    { NROEMPRESA: 1, SEQPRODUTO: 107, VALIDADE: '2026-12-20', QTD: 40 },
    { NROEMPRESA: 1, SEQPRODUTO: 107, VALIDADE: '2027-01-25', QTD: 30 },
];
const hist = (product, qty, cost, entries = 0, over = {}) => ({
    NROEMPRESA: 1, SEQPRODUTO: product, QTD: qty, ENTRADAS: entries, CUSTO: cost, LOJA: 'LOJA A',
    PRODUTO: `PRODUTO ${product}`, N1: 'MERCEARIA', N2: 'GRAOS', COMPRADOR: 'MARIA SILVA', FORNECEDOR: 'CAMIL ALIMENTOS', FORN_INTERNO: 'N',
    ...over,
});
const OTHERS = [
    { NROEMPRESA: 1, LOJA: 'LOJA A', SEQPRODUTO: 101, PRODUTO: 'ARROZ 5KG', LOCAL: 'troca', QTD: 3, CUSTO: 20, N1: 'MERCEARIA', N2: 'GRAOS', COMPRADOR: 'MARIA', FORNECEDOR: 'CAMIL' },
    { NROEMPRESA: 1, LOJA: 'LOJA A', SEQPRODUTO: 103, PRODUTO: 'PAO FRANCES', LOCAL: 'producao', QTD: -2, CUSTO: 1.2, N1: 'PADARIA', N2: 'PAES', COMPRADOR: '', FORNECEDOR: '' },
];

function buildCtx({ multi = true, comparison = true } = {}) {
    const limits = { ...DEFAULT_STOCK_REPORT_LIMITS };
    const rows = multi ? STOCK_ROWS : STOCK_ROWS.filter(r => r.NROEMPRESA === 1);
    const items = classifyItems(allocateValidity(prepareStockItems(rows), LOTS, TODAY), limits, TODAY);
    let comp = null;
    let dates = null;
    if (comparison !== false) {
        dates = { d1: '2026-11-01', d2: '2026-12-01' };
        comp = comparison === 'empty' ? [] : compareDates(
            prepareHistory([hist(101, 800, 19), hist(102, 40, 7), hist(106, 10, 3, 0, { N1: 'LATICINIOS', FORNECEDOR: 'DANONE' })]),
            prepareHistory([hist(101, 1000, 20, 300), hist(102, 10, 7.5, 5), hist(106, 100, 3, 90, { N1: 'LATICINIOS', FORNECEDOR: 'DANONE' })]),
        );
    }
    return {
        title: 'Análise de Estoque — LOJA A — 10/12/2026',
        position: POSITION,
        today: TODAY,
        limits,
        multiStore: multi,
        items,
        others: prepareOtherLocations(OTHERS),
        comparison: comp,
        dates,
        summary: stockSummary(items, limits),
    };
}

async function render(ctx) {
    const buf = await renderStockXlsx(ctx);
    expect(Buffer.isBuffer(buf)).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    return wb;
}

const value = (ws, ref) => {
    const v = ws.getCell(ref).value;
    return v && typeof v === 'object' && 'formula' in v ? `=${v.formula}` : v;
};
const rowValues = (ws, row, n) => Array.from({ length: n }, (_, i) => ws.getCell(row, i + 1).value);
const findRow = (ws, column, wanted) => {
    for (let r = 5; r <= ws.rowCount; r++) if (ws.getCell(r, column).value === wanted) return r;
    return null;
};

describe('renderStockXlsx — várias lojas, com comparação', () => {
    let ctx;
    let wb;
    beforeAll(async () => {
        ctx = buildCtx();
        wb = await render(ctx);
    });

    test('abas na ordem do Python, comparação logo depois do Resumo, sem linhas de grade', () => {
        expect(wb.worksheets.map(w => w.name)).toEqual([
            'Resumo', 'Comparação Categorias', 'Comparação Fornecedores', 'Comparação Itens',
            'Lojas', 'Categorias', 'Nível 2', 'Fornecedores',
            'Excesso', 'Ruptura', 'Negativos', 'Sem venda (com estoque)', 'Risco vencimento', 'Itens',
            'Validade', 'Alertas Cadastro', 'Locais Producao e Troca', 'Como ler',
        ]);
        for (const ws of wb.worksheets) expect(ws.views[0].showGridLines).toBe(false);
    });

    test('sufixo da posição no A1, menos em Comparação e Como ler', () => {
        expect(value(wb.getWorksheet('Resumo'), 'A1')).toBe(`${ctx.title}${SUFFIX}`);
        expect(value(wb.getWorksheet('Lojas'), 'A1')).toBe(`Estoque por loja${SUFFIX}`);
        expect(value(wb.getWorksheet('Itens'), 'A1')).toBe(`Todos os itens analisados${SUFFIX}`);
        expect(value(wb.getWorksheet('Locais Producao e Troca'), 'A1'))
            .toBe(`Estoque nos locais PRODUCAO, TROCA — só informativo${SUFFIX}`);
        expect(value(wb.getWorksheet('Comparação Categorias'), 'A1'))
            .toBe('Comparação por categoria — estoque em 01/11/2026 x 01/12/2026');
        expect(value(wb.getWorksheet('Comparação Itens'), 'A1'))
            .toBe('Comparação por item — estoque em 01/11/2026 x 01/12/2026 (da maior alta para a maior queda)');
        expect(value(wb.getWorksheet('Como ler'), 'A1')).toBe('COMO LER ESTA PLANILHA');
        expect(wb.getWorksheet('Como ler').getCell('A1').font.bold).toBe(true);
    });

    test('Resumo: situações, totais em fórmula SUM e resumo executivo', () => {
        const ws = wb.getWorksheet('Resumo');
        expect(ws.getCell('A2').value).toMatch(/^Foto do estoque/);
        expect(ws.getCell('A2').value).toContain('próximo de ruptura < 7 dias; excesso > 90 dias;');
        expect(ws.getRow(2).height).toBe(45);
        expect(rowValues(ws, 4, 6)).toEqual(['Situação', 'Itens', 'Valor em estoque (R$)', 'Valor acima do limite / parado (R$)',
            'Venda/dia a custo (R$)', null]);
        expect(STOCK_SITUATIONS.map((_, i) => ws.getCell(5 + i, 1).value)).toEqual(STOCK_SITUATIONS);
        // excesso: 1 item, 1000 × 20 = 20.000; acima do limite (1000 − 90 × 5) × 20 = 11.000; 5 × 20 = 100/dia
        expect(rowValues(ws, 8, 5)).toEqual(['Excesso de estoque', 1, 20000, 11000, 100]);
        expect(ws.getCell('B8').numFmt).toBe('0');
        expect(ws.getCell('C8').numFmt).toBe('#,##0;(#,##0);-');
        expect(value(ws, 'A12')).toBe('TOTAL');
        expect(['B', 'C', 'D', 'E'].map(c => value(ws, `${c}12`))).toEqual(['B', 'C', 'D', 'E'].map(c => `=SUM(${c}5:${c}11)`));
        expect(ws.getCell('B12').font.bold).toBe(true);
        expect(ws.getCell('E12').fill.fgColor.argb).toBe('FFD9E1F2');
        expect(value(ws, 'A14')).toBe('RESUMO EXECUTIVO');
        expect(value(ws, 'A15')).toBe('Estoque');
        expect(value(ws, 'B15')).toBe(ctx.summary.lead);
        expect(value(ws, 'A16')).toBe(ctx.summary.topics[0][0]);
        expect(ws.getCell('B16').alignment).toMatchObject({ wrapText: true, vertical: 'top' });
    });

    test('abas de resumo: chaves, ordem pelo valor, cobertura, congelamento e filtro', () => {
        const ws = wb.getWorksheet('Nível 2');
        expect(rowValues(ws, 3, 4)).toEqual(['Categoria', 'Nível 2', 'Itens', 'Valor em estoque (R$)']);
        expect(ws.getColumn(1).width).toBe(22);
        // MERCEARIA/GRAOS: 1000×20 + 10×7,5 + 50×2 + 5×0 = 20.175
        expect(rowValues(ws, 4, 4)).toEqual(['MERCEARIA', 'GRAOS', 5, 20175]);
        const values = [];
        for (let r = 4; ws.getCell(r, 1).value; r++) values.push(ws.getCell(r, 4).value);
        expect(values).toEqual([...values].sort((a, b) => b - a));
        expect(ws.views[0]).toMatchObject({ state: 'frozen', xSplit: 2, ySplit: 3 });
        expect(ws.autoFilter).toBe(`A3:L${3 + values.length}`);
        const lojas = wb.getWorksheet('Lojas');
        expect(rowValues(lojas, 4, 2)).toEqual(['LOJA A', 7]);
        // cobertura = valor ÷ venda/dia a custo; LOJA B tem custo zero → vazio
        expect(lojas.getCell('D5').value).toBeNull();
    });

    test('lista de itens: colunas, datas, formatos e destaque da situação', () => {
        const ws = wb.getWorksheet('Itens');
        expect(value(ws, 'A2')).toBe('Use o filtro da coluna Situação.');
        expect(rowValues(ws, 4, 6)).toEqual(['Loja', 'Categoria', 'Nível 2', 'PLU', 'Produto', 'Situação']);
        expect(ws.getCell(4, 23).value).toBe('Fornecedor');
        // ordem: categoria, nível 2, produto
        expect(rowValues(ws, 5, 5)).toEqual(['LOJA A', 'LATICINIOS', 'IOGURTES', 106, 'IOGURTE']);
        const r = findRow(ws, 5, 'FEIJAO 1KG');
        expect(ws.getCell(r, 6).value).toBe('Próximo de ruptura');
        expect(ws.getCell(r, 6).fill.fgColor.argb).toBe('FFF8D7DA');
        expect(ws.getCell(r, 11).value).toBe(2);
        expect(ws.getCell(r, 12).value).toBe(7.5);
        expect(ws.getCell(r, 12).numFmt).toBe('#,##0.00;(#,##0.00);-');
        const sale = ws.getCell(r, 15);
        expect(sale.value).toBeInstanceOf(Date);
        expect(sale.value.toISOString()).toBe('2026-12-09T00:00:00.000Z');
        expect(sale.numFmt).toBe('DD/MM/YYYY');
        expect(ws.getCell(r, 16).value).toBe(1);
        expect(ws.getCell(r, 21).value).toBeNull();   // receita vazia não grava valor
        expect(ws.views[0]).toMatchObject({ state: 'frozen', xSplit: 5, ySplit: 4 });
        expect(ws.autoFilter).toBe(`A4:W${4 + ctx.items.length}`);

        const exc = wb.getWorksheet('Excesso');
        expect(value(exc, 'A1')).toBe(`Excesso de estoque — mais de 90 dias de venda${SUFFIX}`);
        expect(rowValues(exc, 5, 5)).toEqual(['LOJA A', 'MERCEARIA', 'GRAOS', 101, 'ARROZ 5KG']);
        expect(exc.getCell('N5').value).toBe(11000);
        const ruptura = wb.getWorksheet('Ruptura');
        // pela venda/dia a custo: FEIJAO 37,5 > ACUCAR 12 > ARROZ (custo 0)
        expect([5, 6, 7].map(y => ruptura.getCell(y, 5).value)).toEqual(['FEIJAO 1KG', 'ACUCAR', 'ARROZ 5KG']);
        const neg = wb.getWorksheet('Negativos');
        expect(neg.getCell('G5').value).toBe(-5);
        expect(neg.getCell('G5').numFmt).toBe('#,##0.000;(#,##0.000);-');
        expect(neg.getCell('W5').value).toBe('(sem fornecedor)');
    });

    test('Validade: vencimento, quantidades e "não vende a tempo" destacado', () => {
        const ws = wb.getWorksheet('Validade');
        expect(rowValues(ws, 4, 7)).toEqual(['Loja', 'Categoria', 'Nível 2', 'PLU', 'Produto', 'Estoque', 'Próximo vencimento']);
        expect(ws.getCell('D5').value).toBe(107);
        expect(ws.getCell('G5').value.toISOString()).toBe('2026-12-20T00:00:00.000Z');
        expect(ws.getCell('G5').numFmt).toBe('DD/MM/YYYY');
        expect(ws.getCell('H5').value).toBe(10);
        expect(rowValues(ws, 5, 13).slice(8)).toEqual([30, 30, 0, 150, 150]);
        expect(ws.getCell('O5').value).toBe(15);
        expect(ws.getCell('P5').value).toBe('SIM');
        expect(ws.getCell('G5').fill.fgColor.argb).toBe('FFF8D7DA');
        expect(ws.getCell('P5').fill.fgColor.argb).toBe('FFF8D7DA');
        expect(ws.views[0]).toMatchObject({ state: 'frozen', xSplit: 5, ySplit: 4 });
        expect(ws.autoFilter).toBe('A4:R5');
    });

    test('Comparação: categorias pela variação, itens com rótulos das datas', () => {
        const cat = wb.getWorksheet('Comparação Categorias');
        expect(rowValues(cat, 4, 7)).toEqual(['Categoria', 'Estoque 01/11/2026 (R$)', 'Estoque 01/12/2026 (R$)', 'Variação (R$)',
            'Efeito quantidade (R$)', 'Efeito custo (R$)', 'Entradas no período (R$)']);
        // MERCEARIA: v1 = 800×19 + 40×7 = 15.480; v2 = 1000×20 + 10×7,5 = 20.075
        expect(rowValues(cat, 5, 4)).toEqual(['MERCEARIA', 15480, 20075, 4595]);
        expect(rowValues(cat, 6, 4)).toEqual(['LATICINIOS', 30, 300, 270]);
        expect(cat.getCell('B5').numFmt).toBe('#,##0;(#,##0);-');
        expect(cat.views[0]).toMatchObject({ state: 'frozen', xSplit: 1, ySplit: 4 });
        const forn = wb.getWorksheet('Comparação Fornecedores');
        expect(forn.getCell('A4').value).toBe('Fornecedor');
        expect(forn.getCell('A5').value).toBe('Camil Alimentos');
        const it = wb.getWorksheet('Comparação Itens');
        expect(rowValues(it, 4, 9).slice(5)).toEqual(['Qtd. 01/11/2026', 'Qtd. 01/12/2026', 'Custo 01/11/2026', 'Custo 01/12/2026']);
        expect([5, 6, 7].map(y => it.getCell(y, 4).value)).toEqual([101, 106, 102]);
        expect(it.getCell('L5').value).toBe(4800);
        expect(it.autoFilter).toBe('A4:R7');
    });

    test('Alertas de cadastro e locais fora da LOJA', () => {
        const al = wb.getWorksheet('Alertas Cadastro');
        expect(rowValues(al, 4, 3)).toEqual(['Loja', 'Tipo de alerta', 'Categoria']);
        expect(rowValues(al, 5, 2)).toEqual(['LOJA B', 'Custo zerado com estoque']);
        expect(al.getCell('B6').value).toBe('Comprador inativo (família vinculada a comprador inativo)');
        expect(al.getCell('H6').value).toBe('Maria Silva (inativo)');
        expect(al.views[0]).toMatchObject({ state: 'frozen', ySplit: 4 });
        expect(al.autoFilter).toBe('A4:I6');

        const o = wb.getWorksheet('Locais Producao e Troca');
        expect(rowValues(o, 4, 3)).toEqual(['Loja', 'Local', 'Categoria']);
        expect(rowValues(o, 5, 2)).toEqual(['LOJA A', 'PRODUCAO']);
        expect(o.getCell('G5').value).toBe(-2);
        expect(o.getCell('G5').fill.fgColor.argb).toBe('FFF8D7DA');
        expect(o.getCell('J5').value).toBeNull();   // comprador vazio não grava valor
        expect(o.getColumn(1).width).toBe(14);
    });

    test('Como ler com os limites', () => {
        const ws = wb.getWorksheet('Como ler');
        expect(ws.getColumn(1).width).toBe(120);
        expect(ws.getCell('A11').value).toBe('• Próximo de ruptura: menos de 7 dias de estoque.');
        expect(ws.getCell('A7').font.bold).toBeFalsy();
        expect(ws.getCell('A26').value).toBe('ORIGEM DOS DADOS');
        expect(ws.getCell('A26').font.bold).toBe(true);
    });
});

describe('renderStockXlsx — uma loja, sem comparação', () => {
    test('sem coluna Loja, sem aba Lojas e sem abas de comparação', async () => {
        const ctx = buildCtx({ multi: false, comparison: false });
        expect(ctx.comparison).toBeNull();
        const wb = await render(ctx);
        expect(wb.worksheets.map(w => w.name)).toEqual([
            'Resumo', 'Categorias', 'Nível 2', 'Fornecedores',
            'Excesso', 'Ruptura', 'Negativos', 'Sem venda (com estoque)', 'Risco vencimento', 'Itens',
            'Validade', 'Locais Producao e Troca', 'Como ler',
        ]);
        const itens = wb.getWorksheet('Itens');
        expect(rowValues(itens, 4, 4)).toEqual(['Categoria', 'Nível 2', 'PLU', 'Produto']);
        expect(itens.getColumn(1).width).toBe(16);
        expect(itens.views[0]).toMatchObject({ state: 'frozen', xSplit: 4, ySplit: 4 });
        expect(wb.getWorksheet('Validade').views[0]).toMatchObject({ xSplit: 4 });
        expect(wb.getWorksheet('Locais Producao e Troca').getCell('A4').value).toBe('Local');
        expect(value(wb.getWorksheet('Resumo'), 'A1')).toBe(`${ctx.title}${SUFFIX}`);
    });

    test('comparação pedida mas vazia não cria abas; sem posição não há sufixo', async () => {
        const ctx = { ...buildCtx({ multi: false, comparison: 'empty' }), position: null };
        const wb = await render(ctx);
        expect(wb.worksheets.some(w => w.name.startsWith('Comparação'))).toBe(false);
        expect(value(wb.getWorksheet('Resumo'), 'A1')).toBe(ctx.title);
    });

    test('nome da aba de outros locais limitado a 31 caracteres', () => {
        const name = otherLocationsSheetName([{ location: 'DEPOSITO CENTRAL' }, { location: 'TROCA E AVARIA' }]);
        expect(name).toBe('Locais Deposito Central e Troca');
        expect(name.length).toBe(31);
    });
});
