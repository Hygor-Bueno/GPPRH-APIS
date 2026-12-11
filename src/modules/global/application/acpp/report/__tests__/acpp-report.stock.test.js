'use strict';

/**
 * Análise de Estoque na fila: validação do pedido (dois modos), de onde vem
 * cada data, enfileirar e o worker gerando planilha + PDF de verdade (exceljs
 * e o HTML do PDF), com Consinco, MySQL e `_files` em memória.
 */

const ExcelJS = require('exceljs');
const { StockReportBuilder, filtersTitle } = require('../stock-report.builder');
const { AcppReportUseCases } = require('../acpp-report.use-cases');
const { AcppReportRunner } = require('../acpp-report.runner');
const { REPORT_KIND, downloadFileName, toPublicJob } = require('../../../../domain/acpp/report/report-job.rules');
const { buildStockPdfContent } = require('../../../../domain/acpp/report/stock-pdf-content');
const { renderStockXlsx } = require('../../../../infrastructure/acpp/report/stock-excel');
const { renderProfitabilityHtml } = require('../../../../infrastructure/acpp/report/profitability-pdf');

const TODAY = '2026-12-11';
const clock = () => ({ date: TODAY, time: '14:05' });
const SCOPE = {
    stores: [1, 2], storesLabel: 'Loja 1, Loja 2', categories: null, categoriesLabel: '',
    buyers: [3], buyersLabel: 'Joao', products: null, productsLabel: '', suppliers: null, suppliersLabel: '',
};
const scopeResolver = { resolveScope: jest.fn(async () => SCOPE) };

const item = over => ({
    NROEMPRESA: 1, LOJA: 'LOJA 1', SEQPRODUTO: 10, PRODUTO: 'ARROZ 5KG', N1: 'MERCEARIA', N2: 'GRAOS', N3: 'ARROZ',
    ESTQ: 100, RESERVA: 0, VDADIA: 2, CUSTO: 3, DTAULTVENDA: '2026-12-10', DTAULTENTRADA: '2026-12-01',
    PRAZO: null, FORNECEDOR: 'CAMIL', FORN_INTERNO: 'N', COMPRADOR: 'JOAO', ...over,
});
const hist = over => ({
    NROEMPRESA: 1, LOJA: 'LOJA 1', SEQPRODUTO: 10, PRODUTO: 'ARROZ 5KG', N1: 'MERCEARIA', N2: 'GRAOS',
    QTD: 50, CUSTO: 3, ENTRADAS: 0, FORNECEDOR: 'CAMIL', FORN_INTERNO: 'N', COMPRADOR: 'JOAO', ...over,
});

function oracleStub() {
    return {
        findStockReportItems: jest.fn(async () => [
            item({}),
            item({ NROEMPRESA: 2, LOJA: 'LOJA 2', SEQPRODUTO: 11, PRODUTO: 'FEIJAO', ESTQ: -4 }),
            item({ SEQPRODUTO: 12, PRODUTO: 'OLEO', ESTQ: 2000, VDADIA: 1 }),
        ]),
        findStockReportLots: jest.fn(async () => [{ NROEMPRESA: 1, SEQPRODUTO: 10, VALIDADE: '2026-12-20', QTD: 100 }]),
        findStockReportOtherLocations: jest.fn(async () => [
            { NROEMPRESA: 1, LOJA: 'LOJA 1', SEQPRODUTO: 10, PRODUTO: 'ARROZ 5KG', LOCAL: 'TROCA', QTD: 3, CUSTO: 3 },
        ]),
        findStockReportHistory: jest.fn(async p => (p.date === TODAY
            ? [hist({ QTD: 100, ENTRADAS: 80 }), hist({ SEQPRODUTO: 12, PRODUTO: 'OLEO', QTD: 2000 })]
            : [hist({}), hist({ SEQPRODUTO: 12, PRODUTO: 'OLEO', QTD: 500, CUSTO: 2 })])),
    };
}

const makeBuilder = (oracle = oracleStub()) => ({ oracle, builder: new StockReportBuilder({ oracleRepository: oracle, scopeResolver, clock }) });

describe('StockReportBuilder.resolveRequest', () => {
    const { builder } = makeBuilder();

    test('só hoje: sem Data 1, Data 2 = hoje', async () => {
        await expect(builder.resolveRequest({ mode: 'today', d1: '2026-01-01' })).resolves.toMatchObject({ mode: 'today', d1: null, d2: TODAY });
    });

    test('comparar: regras de datas do formulário do Python', async () => {
        await expect(builder.resolveRequest({ mode: 'compare', d1: '2026-11-01' })).resolves.toMatchObject({ d1: '2026-11-01', d2: TODAY });
        await expect(builder.resolveRequest({ mode: 'compare', d1: '2026-11-01', d2: '2026-12-12' })).rejects.toThrow('A Data 2 não pode ser depois de hoje.');
        await expect(builder.resolveRequest({ mode: 'compare', d1: '2026-12-01', d2: '2026-12-01' })).rejects.toThrow('A Data 1 precisa ser anterior à Data 2.');
        await expect(builder.resolveRequest({ mode: 'compare' })).rejects.toMatchObject({ statusCode: 400 });
        await expect(builder.resolveRequest({ mode: 'compare', d1: '2026-02-30' })).rejects.toThrow(/Data 1 inválida/);
        await expect(builder.resolveRequest({ mode: 'xx' })).rejects.toMatchObject({ statusCode: 400 });
    });

    test('filtro do título como o Python', () => {
        expect(filtersTitle({ categoriesLabel: 'Bebidas', buyersLabel: 'Ana' })).toBe('Bebidas — Comprador: Ana');
    });
});

describe('StockReportBuilder.build', () => {
    test('só hoje: não lê histórico', async () => {
        const { builder, oracle } = makeBuilder();
        const ctx = await builder.build({ ...SCOPE, mode: 'today', d1: null, d2: TODAY });
        expect(oracle.findStockReportHistory).not.toHaveBeenCalled();
        expect(ctx.comparison).toBeNull();
        expect(ctx.title).toBe('Análise de Estoque — Loja 1, Loja 2 — Comprador: Joao — 11/12/2026');
        expect(ctx.position).toBe('11/12/2026 14:05');
        expect(ctx.multiStore).toBe(true);
        expect(ctx.totals).toEqual({ value: 300 + 6000, items: 2, v1: null, v2: null });
    });

    test('comparar: Data 1 e Data 2 (com as entradas desde a Data 1)', async () => {
        const { builder, oracle } = makeBuilder();
        const ctx = await builder.build({ ...SCOPE, mode: 'compare', d1: '2026-11-01', d2: TODAY });
        expect(oracle.findStockReportHistory.mock.calls.map(c => [c[0].date, c[0].entriesSince ?? null, c[0].today])).toEqual([
            ['2026-11-01', null, TODAY], [TODAY, '2026-11-01', TODAY],
        ]);
        expect(ctx.title).toBe('Comparação de Estoque — Loja 1, Loja 2 — Comprador: Joao — 01/11/2026 x 11/12/2026');
        expect(ctx.dates).toEqual({ d1: '2026-11-01', d2: TODAY });
        expect(ctx.totals).toMatchObject({ v1: 150 + 1000, v2: 300 + 6000 });
    });

    test('sem item: 422; outros locais fora do ar vira aviso', async () => {
        const empty = oracleStub();
        empty.findStockReportItems.mockResolvedValueOnce([]);
        await expect(makeBuilder(empty).builder.build({ ...SCOPE, mode: 'today', d2: TODAY })).rejects.toMatchObject({ statusCode: 422 });

        const flaky = oracleStub();
        flaky.findStockReportOtherLocations.mockRejectedValueOnce(new Error('ORA-00942'));
        const ctx = await makeBuilder(flaky).builder.build({ ...SCOPE, mode: 'today', d2: TODAY });
        expect(ctx.others).toEqual([]);
        expect(ctx.warnings[0]).toContain('ORA-00942');
    });
});

/** Repositório em memória (mesmo contrato do MySQL). */
class MemoryRepo {
    constructor() { this.rows = []; }
    async create(job) {
        const id = this.rows.length + 1;
        this.rows.push({
            id, kind: job.kind, requested_by: job.requestedBy, requested_by_name: job.requestedByName,
            params: job.params, request: job.request, filters_label: job.filtersLabel,
            p1_start: job.p1?.start ?? null, p1_end: job.p1?.end ?? null, p2_start: job.p2.start, p2_end: job.p2.end,
            status: 'queued', message: job.message, cancel_requested: 0, created_at: '2026-12-11T10:00:00',
            finished_at: null, xlsx_file_id: null, pdf_file_id: null, summary: null, warnings: [],
        });
        return id;
    }
    async countActiveByUser() { return 0; }
    async findById(id) { return this.rows.find(r => r.id === Number(id)) || null; }
    async queuedIds() { return this.rows.filter(r => r.status === 'queued').map(r => r.id); }
    async list() { return [...this.rows].reverse(); }
    async recentDurations(kind) { return kind === REPORT_KIND.STOCK ? [60, 200] : []; }
    async nextQueued() { return this.rows.find(r => r.status === 'queued') || null; }
    async claim(id) { (await this.findById(id)).status = 'running'; return true; }
    async setMessage() {}
    async isCancelRequested() { return false; }
    async finishDone(id, data) {
        Object.assign(await this.findById(id), {
            status: 'done', summary: data.summary, margin0: data.margin0, xlsx_file_id: data.xlsxFileId, pdf_file_id: data.pdfFileId,
            warnings: data.warnings, finished_at: '2026-12-11T10:05:00',
        });
    }
    async finish(id, status, message, detail) { Object.assign(await this.findById(id), { status, message, detail }); }
}

describe('fila: pedir e gerar a Análise de Estoque', () => {
    const USER = { id: 7, name: 'Ana', permissions: ['ACPP_USE'] };

    test('enfileira com p1 vazio (só hoje) ou com as duas datas', async () => {
        const repo = new MemoryRepo();
        const uc = new AcppReportUseCases({
            repository: repo, builder: {}, stockBuilder: makeBuilder().builder, files: {}, config: { maxActivePerUser: 2, listLimit: 10 },
        });
        const today = await uc.createStockReport({ mode: 'today' }, USER);
        expect(today).toMatchObject({ kind: 'stock', mode: 'today', p1: null, p2: { start: TODAY, end: TODAY } });
        const cmp = await uc.createStockReport({ mode: 'compare', d1: '2026-11-01', d2: '2026-12-01' }, USER);
        expect(cmp).toMatchObject({ mode: 'compare', p1: { start: '2026-11-01' }, p2: { start: '2026-12-01' } });
        const list = await uc.listReports(USER);
        expect(list.estimates).toEqual({ profitability: null, stock: expect.objectContaining({ label: '1 a 4 min' }) });
    });

    test('nome dos arquivos como o Python', () => {
        const base = { kind: 'stock', request: { storesLabel: 'Loja 1', buyersLabel: 'Joao' }, created_at: '2026-12-11T10:00:00', finished_at: '2026-12-11T10:05:00' };
        expect(downloadFileName({ ...base, p1_start: null, p2_start: TODAY }, 'pdf')).toBe('Analise_Estoque_Loja_1_Joao_gerado_11-12-2026.pdf');
        expect(downloadFileName({ ...base, p1_start: '2026-11-01', p2_start: TODAY }, 'xlsx'))
            .toBe('Analise_Estoque_Loja_1_Joao_01-11-2026_x_11-12-2026_gerado_11-12-2026.xlsx');
        expect(toPublicJob({ ...base, id: 1, status: 'done', p1_start: null, summary: { value: 1 } }).summary).toEqual({ value: 1 });
    });

    test('o worker gera planilha e PDF reais e grava o resumo', async () => {
        const repo = new MemoryRepo();
        const { builder } = makeBuilder();
        const request = await builder.resolveRequest({ mode: 'compare', d1: '2026-11-01' });
        await repo.create({ kind: 'stock', requestedBy: 7, requestedByName: 'Ana', params: {}, request, p1: { start: request.d1, end: request.d1 }, p2: { start: TODAY, end: TODAY }, message: 'Na fila' });

        const saved = [];
        let html = '';
        const runner = new AcppReportRunner({
            repository: repo,
            builder: { build: jest.fn() },
            renderXlsx: jest.fn(),
            renderPdf: async (content) => { html = renderProfitabilityHtml(content); return Buffer.from('%PDF'); },
            kinds: {
                stock: {
                    builder,
                    renderXlsx: ctx => renderStockXlsx(ctx),
                    pdfContent: ctx => buildStockPdfContent(ctx),
                    result: ctx => ({ summary: ctx.totals }),
                },
            },
            files: { save: async (f) => { saved.push(f); return { fileId: 50 + saved.length }; } },
            config: { cancelCheckMs: 1000 },
            logger: { log() {}, warn() {}, error() {} },
        });

        await expect(runner.runNext()).resolves.toEqual({ id: 1, status: 'done' });
        const row = await repo.findById(1);
        expect(row).toMatchObject({ status: 'done', xlsx_file_id: 51, pdf_file_id: 52, margin0: null });
        expect(row.summary).toMatchObject({ value: 6300, items: 2, v1: 1150, v2: 6300 });

        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(saved[0].buffer);
        expect(wb.worksheets.map(w => w.name).slice(0, 4)).toEqual(['Resumo', 'Comparação Categorias', 'Comparação Fornecedores', 'Comparação Itens']);
        expect(html).toContain('Comparação de Estoque — Loja 1, Loja 2');
    });
});
