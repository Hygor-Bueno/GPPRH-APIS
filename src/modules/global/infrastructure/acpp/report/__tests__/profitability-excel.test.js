/**
 * Planilha da análise de Lucratividade: abas, ponte e fórmulas principais.
 * A paridade célula a célula com a ferramenta Python foi conferida fora do
 * repositório (40 cenários); aqui ficam as garantias que não podem regredir.
 */

const ExcelJS = require('exceljs');
const { ProfitabilityReportBuilder } = require('../../../../application/acpp/report/profitability-report.builder');
const { buildReportTexts } = require('../../../../domain/acpp/report/report-texts');
const { EFFECTS } = require('../../../../domain/acpp/report/report.constants');
const { buildProfitabilityWorkbook, renderProfitabilityXlsx, col } = require('../profitability-excel');
const { detect } = require('../../../../../../utils/file/mime-detector');
const { scanForBinaryThreats, checkZipBomb } = require('../../../../../../utils/file/scanners');

const catalog = {
    validStores: async () => [{ code: 1, name: 'MATRIZ' }],
    categoryTree: async () => ({ total: 0, categories: [] }),
    listBuyers: async () => ({ total: 0, buyers: [] }),
};
const clock = () => ({ date: '2026-12-08', time: '14:05' });

const raw = (per, product, vlr, lucro, over = {}) => ({
    PER: per, VENC: 'N', PROMOCAO_VENC: null, CGO: 111, N1: 'MERCEARIA', N2: 'BISCOITOS', N3: 'X', SEQPRODUTO: product,
    PRODUTO: `P${product}`, EMB: 'UN', PROMO: 'N', QTD: 10, VLR: vlr, CTOLIQ: vlr - lucro, IMPOSTO: 0, LUCRO: lucro,
    VLRPROMOC: 0, DESPESA: 0, NDOC: 1, COMPRADOR: 'MARIA', COMP_STATUS: 'A', SEQFORNEC: 1, FORNECEDOR: 'X', FORN_INTERNO: 'N',
    ...over,
});

async function build({ b2b = false, validity = false } = {}) {
    const dw = [
        raw('P1', 1, 1000, 300), raw('P2', 1, 1100, 280),
        raw('P1', 2, 500, 100, { N1: 'BEBIDAS', N2: 'CERVEJAS', FORNECEDOR: 'AMBEV', SEQFORNEC: 2 }),
        raw('P2', 2, 800, 120, { N1: 'BEBIDAS', N2: 'CERVEJAS', FORNECEDOR: 'AMBEV', SEQFORNEC: 2, PROMO: 'S', VLRPROMOC: 400 }),
        raw('P2', 3, 50, -10, { CTOLIQ: 0 }),
    ];
    if (b2b) dw.push(raw('P1', 1, 300, 30, { CGO: 518 }), raw('P2', 1, 600, 50, { CGO: 518 }));
    if (validity) dw.push(raw('P2', 1, 80, 5, { VENC: 'E' }));
    const repo = {
        findReportSales: async p => (p.source === 'dw' ? dw : []),
        findReportB2bClients: async () => (b2b ? [
            { PER: 'P2', SEQCLIENTE: 9, CLIENTE: 'EMPRESA X', N1: 'MERCEARIA', NA_ANALISE: 'S', NDOC: 2, VLR: 600, LUCRO: 50 },
            { PER: 'P2', SEQCLIENTE: 9, CLIENTE: 'EMPRESA X', N1: 'LIMPEZA', NA_ANALISE: 'N', NDOC: 1, VLR: 90, LUCRO: 9 },
        ] : []),
        findReportVerbas: async () => [{ PER: 'P2', SEQPRODUTO: 3, VLRVERBA: 20 }],
    };
    const builder = new ProfitabilityReportBuilder({ oracleRepository: repo, catalog, clock });
    const request = await builder.resolveRequest({ stores: '1', p1Start: '2026-10-01', p1End: '2026-10-10', p2Start: '2026-11-01', p2End: '2026-11-10' });
    const ctx = await builder.build(request);
    const texts = buildReportTexts(ctx);
    return { ctx, texts, wb: buildProfitabilityWorkbook(ctx, texts) };
}

const value = (ws, ref) => {
    const v = ws.getCell(ref).value;
    return v && typeof v === 'object' && 'formula' in v ? `=${v.formula}` : v;
};

describe('buildProfitabilityWorkbook', () => {
    test('abas na ordem da ferramenta Python, sem linhas de grade', async () => {
        const { wb } = await build({ b2b: true, validity: true });
        expect(wb.worksheets.map(w => w.name)).toEqual([
            'Resumo', 'Categorias', 'Nível 2', 'Itens', 'Top Problemas', 'Top Ganhos', 'Fornecedores', 'B2B',
            'Alertas Cadastro', 'Validade', 'Como ler',
        ]);
        for (const ws of wb.worksheets) expect(ws.views[0].showGridLines).toBe(false);
    });

    test('sem validade não cria a aba Validade', async () => {
        const { wb } = await build();
        expect(wb.getWorksheet('Validade')).toBeUndefined();
    });

    test('ponte: margem P1 + efeitos = margem P2, com a conferência em fórmula', async () => {
        const { ctx, wb } = await build();
        const ws = wb.getWorksheet('Resumo');
        expect(value(ws, 'A1')).toBe(ctx.labels.title);
        expect(value(ws, 'A11')).toBe('Margem do período 1');
        expect(value(ws, 'B11')).toBeCloseTo(ctx.totals.all.margin0, 12);
        const effects = EFFECTS.map((_, i) => ws.getCell(12 + i, 2).value);
        const sum = effects.reduce((a, b) => a + b, ws.getCell('B11').value);
        expect(sum).toBeCloseTo(ctx.totals.all.margin1, 12);
        const last = 12 + EFFECTS.length;
        expect(value(ws, `B${last}`)).toBe(`=TRUNC(SUM(B11:B${last - 1}),4)`);
        expect(value(ws, `D${last}`)).toMatch(/^=IF\(ABS\(SUM\(B11:B\d+\)-IF\(C5=0,0,C6\/C5\)\)<0.00001,"Confere/);
        expect(value(ws, 'C12')).toBe('=B12*$C$5');
    });

    test('com B2B: linhas de retirar e incluir o B2B e o bloco loja + online', async () => {
        const { ctx, texts, wb } = await build({ b2b: true });
        expect(texts.hasB2b).toBe(true);
        const ws = wb.getWorksheet('Resumo');
        expect(value(ws, 'A12')).toBe('Retira a venda B2B do período 1');
        expect(value(ws, `A${13 + EFFECTS.length}`)).toBe('Inclui a venda B2B do período 2');
        expect(value(ws, `D${13 + EFFECTS.length}`)).toMatch(/de venda a \d+,\d% de margem$/);
        const items = Array.from({ length: EFFECTS.length + 3 }, (_, i) => ws.getCell(11 + i, 2).value);
        expect(items.reduce((a, b) => a + b, 0)).toBeCloseTo(ctx.totals.all.margin1, 12);
        const b2b = wb.getWorksheet('B2B');
        const texts2 = [];
        b2b.eachRow(r => texts2.push(r.getCell(1).value));
        expect(texts2).toContain('CLIENTES B2B (todas as categorias)');
        expect(texts2).toContain('CATEGORIAS FORA DA ANÁLISE (também fora do relatório 16127)');
    });

    test('Itens: uma linha por produto, do maior prejuízo ao maior ganho, com impacto em fórmula', async () => {
        const { ctx, wb } = await build();
        const ws = wb.getWorksheet('Itens');
        const n = ctx.products.length;
        const codes = Array.from({ length: n }, (_, i) => ws.getCell(5 + i, 4).value);
        expect(codes).toEqual(ctx.products.map(p => p.product));
        const tc = 28 + EFFECTS.length + 1;
        expect(value(ws, `${col(tc)}5`)).toBe(`=SUM(AC5:${col(tc - 1)}5)`);
        expect(ws.autoFilter).toBe(`A4:${col(tc + 4)}${4 + n}`);
        expect(ws.views[0]).toMatchObject({ state: 'frozen', xSplit: 5, ySplit: 4 });
    });

    test('Alertas: custo zerado e verba sell out aparecem', async () => {
        const { wb } = await build();
        const ws = wb.getWorksheet('Alertas Cadastro');
        const rows = [];
        ws.eachRow((r, i) => { if (i >= 5) rows.push([r.getCell(1).value, r.getCell(3).value, r.getCell(8).value]); });
        expect(rows).toContainEqual(['Custo zerado (margem irreal)', 3, 20]);
    });

    test('gera um .xlsx que o exceljs lê de volta', async () => {
        const { wb } = await build({ b2b: true, validity: true });
        const buf = await wb.xlsx.writeBuffer();
        const back = new ExcelJS.Workbook();
        await back.xlsx.load(buf);
        expect(back.worksheets).toHaveLength(11);
    });

    test('renderProfitabilityXlsx devolve Buffer que o FileService aceita (MIME real e zip bomb)', async () => {
        const { ctx, texts } = await build({ b2b: true, validity: true });
        const buf = await renderProfitabilityXlsx(ctx, texts);
        expect(Buffer.isBuffer(buf)).toBe(true);
        expect(detect(buf, 'xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        expect(() => scanForBinaryThreats(buf, { allowWebScripts: false })).not.toThrow();
        expect(() => checkZipBomb(buf)).not.toThrow();
    });
});
