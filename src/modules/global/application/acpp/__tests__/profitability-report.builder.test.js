/**
 * Relatório de Lucratividade — validação do pedido e leitura (DW + hoje),
 * com repositório em memória — nunca o banco real.
 */

const { ProfitabilityReportBuilder } = require('../report/profitability-report.builder');

const STORES = [{ code: 1, name: 'MATRIZ' }, { code: 2, name: 'LOJA 2' }];
const TREE = [
    { code: 1, parent: null, name: 'MERCEARIA', path: 'MERCEARIA' },
    { code: 7, parent: null, name: 'BEBIDAS', path: 'BEBIDAS' },
    { code: 70, parent: 7, name: 'CERVEJAS - LATA', path: 'BEBIDAS > CERVEJAS - LATA' },
];
const BUYERS = [{ code: 3, name: 'Maria', active: true }, { code: 4, name: 'Antigo', active: false }];
const catalog = {
    validStores: jest.fn(async () => STORES),
    categoryTree: jest.fn(async () => ({ total: TREE.length, categories: TREE })),
    listBuyers: jest.fn(async () => ({ total: BUYERS.length, buyers: BUYERS })),
};
const clock = () => ({ date: '2026-12-08', time: '14:05' });

const raw = (per, product, vlr, lucro, over = {}) => ({
    PER: per, VENC: 'N', PROMOCAO_VENC: null, CGO: 111, N1: 'MERCEARIA', N2: 'BISCOITOS', N3: 'X', SEQPRODUTO: product,
    PRODUTO: `P${product}`, EMB: 'UN', PROMO: 'N', QTD: 10, VLR: vlr, CTOLIQ: vlr - lucro, IMPOSTO: 0, LUCRO: lucro,
    VLRPROMOC: 0, DESPESA: 0, NDOC: 1, COMPRADOR: 'MARIA', COMP_STATUS: 'A', SEQFORNEC: 1, FORNECEDOR: 'X', FORN_INTERNO: 'N',
    ...over,
});

const REQ = { stores: '1', p1Start: '2026-10-01', p1End: '2026-10-10', p2Start: '2026-11-01', p2End: '2026-11-10' };

function setup({ dw = [], today = [], verbas = [], verbasError = null } = {}) {
    const repo = {
        findReportSales: jest.fn(async p => (p.source === 'dw' ? dw : today)),
        findReportB2bClients: jest.fn(async () => []),
        findReportVerbas: jest.fn(async () => {
            if (verbasError) throw verbasError;
            return verbas;
        }),
    };
    return { repo, builder: new ProfitabilityReportBuilder({ oracleRepository: repo, catalog, clock, queryTimeoutMs: 1234 }) };
}

describe('resolveRequest', () => {
    test('valida períodos e resolve lojas', async () => {
        const { builder } = setup();
        const r = await builder.resolveRequest(REQ);
        expect(r).toMatchObject({
            stores: [1], storesLabel: 'MATRIZ', p1: { start: '2026-10-01', end: '2026-10-10' },
            categories: null, buyers: null, products: null, suppliers: null,
        });
    });

    test('períodos sobrepostos, futuros ou longos demais', async () => {
        const { builder } = setup();
        await expect(builder.resolveRequest({ ...REQ, p2Start: '2026-10-05' })).rejects.toThrow(/sobrepor/);
        await expect(builder.resolveRequest({ ...REQ, p2End: '2026-12-09' })).rejects.toThrow(/depois de hoje/);
        await expect(builder.resolveRequest({ ...REQ, p1Start: '2026-06-01' })).rejects.toThrow(/máximo é 92/);
    });

    test('categoria dentro de outra escolhida é absorvida; todas as raízes = sem filtro', async () => {
        const { builder } = setup();
        const a = await builder.resolveRequest({ ...REQ, categories: '7,70' });
        expect(a.categories).toEqual([7]);
        expect(a.categoriesLabel).toBe('Bebidas');
        const b = await builder.resolveRequest({ ...REQ, categories: '70' });
        expect(b.categoriesLabel).toBe('Cervejas – Lata');
        const c = await builder.resolveRequest({ ...REQ, categories: '1,7' });
        expect(c.categories).toBeNull();
        await expect(builder.resolveRequest({ ...REQ, categories: '999' })).rejects.toThrow(/fora da análise/);
    });

    test('compradores: nome com "(inativo)"; todos = sem filtro', async () => {
        const { builder } = setup();
        expect((await builder.resolveRequest({ ...REQ, buyers: '4' })).buyersLabel).toBe('Antigo (inativo)');
        expect((await builder.resolveRequest({ ...REQ, buyers: '3,4' })).buyers).toBeNull();
        await expect(builder.resolveRequest({ ...REQ, buyers: '9' })).rejects.toThrow(/não encontrado/);
    });
});

describe('build', () => {
    test('até ontem: só o DW, com tempo máximo e critérios do relatório', async () => {
        const { repo, builder } = setup({ dw: [raw('P1', 1, 100, 30), raw('P2', 1, 100, 20)] });
        const progress = [];
        const ctx = await builder.build(await builder.resolveRequest(REQ), { onProgress: m => progress.push(m) });
        expect(repo.findReportSales).toHaveBeenCalledTimes(1);
        const [params, options] = repo.findReportSales.mock.calls[0];
        expect(params).toMatchObject({ stores: [1], source: 'dw', segments: [1, 6, 7] });
        expect(params.cgos).toEqual([111, 307, 518, 522, 528, 529, 531, 532]);
        expect(options.timeoutMs).toBe(1234);
        expect(ctx.totals.all.margin0).toBeCloseTo(0.3, 12);
        expect(ctx.labels.title).toBe('Análise de Lucratividade — MATRIZ — 01/10/2026 a 10/10/2026 x 01/11/2026 a 10/11/2026');
        expect(progress[0]).toMatch(/Consultando/);
        expect(ctx.partialToday).toBeNull();
    });

    test('com hoje: soma a base produção e marca parcial', async () => {
        const { repo, builder } = setup({
            dw: [raw('P1', 1, 100, 30), raw('P2', 1, 100, 20)],
            today: [raw('P2', 1, 50, 10)],
        });
        const req = await builder.resolveRequest({ ...REQ, p2Start: '2026-12-01', p2End: '2026-12-08' });
        const ctx = await builder.build(req);
        expect(repo.findReportSales).toHaveBeenCalledTimes(2);
        expect(repo.findReportSales.mock.calls[1][0]).toMatchObject({ source: 'today', today: '2026-12-08' });
        expect(ctx.totals.all.sales1).toBe(150);
        expect(ctx.labels.p2).toMatch(/hoje parcial, até 14:05/);
    });

    test('sem venda ou com um período vazio: 422 com mensagem clara', async () => {
        const vazio = setup();
        await expect(vazio.builder.build(await vazio.builder.resolveRequest(REQ))).rejects.toMatchObject({
            statusCode: 422, code: 'ACPP_REPORT_NO_SALES',
        });
        const soP2 = setup({ dw: [raw('P2', 1, 100, 20)] });
        await expect(soP2.builder.build(await soP2.builder.resolveRequest(REQ))).rejects.toThrow(/Um dos períodos não tem vendas/);
    });

    test('falha nas verbas não derruba a análise (vira aviso)', async () => {
        const { builder } = setup({ dw: [raw('P1', 1, 100, 30), raw('P2', 1, 100, 20)], verbasError: new Error('ORA-00942') });
        const ctx = await builder.build(await builder.resolveRequest(REQ));
        expect(ctx.warnings).toEqual(['Não foi possível ler as verbas sell out (ORA-00942).']);
    });
});
