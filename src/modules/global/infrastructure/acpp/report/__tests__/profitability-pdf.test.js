/**
 * PDF da análise de Lucratividade: blocos (seções na ordem da ferramenta
 * Python) e HTML/SVG. O Puppeteer não roda aqui — é dublado.
 */

const { ProfitabilityReportBuilder } = require('../../../../application/acpp/report/profitability-report.builder');
const { buildReportTexts } = require('../../../../domain/acpp/report/report-texts');
const { buildPdfContent } = require('../../../../domain/acpp/report/report-pdf-content');
const { renderProfitabilityHtml, renderProfitabilityPdf, waterfallSvg, PDF_MARGIN } = require('../profitability-pdf');

const catalog = {
    validStores: async () => [{ code: 1, name: 'MATRIZ' }],
    categoryTree: async () => ({ total: 0, categories: [] }),
    listBuyers: async () => ({ total: 0, buyers: [] }),
};

const raw = (per, product, vlr, lucro, over = {}) => ({
    PER: per, VENC: 'N', PROMOCAO_VENC: null, CGO: 111, N1: 'MERCEARIA', N2: 'BISCOITOS', N3: 'X', SEQPRODUTO: product,
    PRODUTO: `P${product}`, EMB: 'UN', PROMO: 'N', QTD: 10, VLR: vlr, CTOLIQ: vlr - lucro, IMPOSTO: 0, LUCRO: lucro,
    VLRPROMOC: 0, DESPESA: 0, NDOC: 1, COMPRADOR: 'MARIA', COMP_STATUS: 'A', SEQFORNEC: 1, FORNECEDOR: 'X', FORN_INTERNO: 'N',
    ...over,
});

async function content({ b2b = false } = {}) {
    const dw = [
        raw('P1', 1, 1000, 300), raw('P2', 1, 1100, 280),
        raw('P1', 2, 500, 100, { N1: 'BEBIDAS & CIA', N2: 'CERVEJAS', FORNECEDOR: 'AMBEV <SA>', SEQFORNEC: 2 }),
        raw('P2', 2, 800, 120, { N1: 'BEBIDAS & CIA', N2: 'CERVEJAS', FORNECEDOR: 'AMBEV <SA>', SEQFORNEC: 2 }),
        raw('P2', 3, 50, -10, { CTOLIQ: 0 }),
        raw('P2', 1, 80, 5, { VENC: 'E' }),
    ];
    if (b2b) dw.push(raw('P1', 1, 300, 30, { CGO: 518 }), raw('P2', 1, 600, 50, { CGO: 518 }));
    const repo = {
        findReportSales: async p => (p.source === 'dw' ? dw : []),
        findReportB2bClients: async () => (b2b ? [{ PER: 'P2', SEQCLIENTE: 9, CLIENTE: 'EMPRESA X', N1: 'LIMPEZA', NA_ANALISE: 'N', NDOC: 1, VLR: 90, LUCRO: 9 }] : []),
        findReportVerbas: async () => [],
    };
    const builder = new ProfitabilityReportBuilder({ oracleRepository: repo, catalog, clock: () => ({ date: '2026-12-08', time: '14:05' }) });
    const request = await builder.resolveRequest({ stores: '1', p1Start: '2026-10-01', p1End: '2026-10-10', p2Start: '2026-11-01', p2End: '2026-11-10' });
    const ctx = await builder.build(request);
    return { ctx, content: buildPdfContent(ctx, buildReportTexts(ctx)) };
}

const h2 = c => c.blocks.filter(b => b.type === 'h2').map(b => b.text);

describe('buildPdfContent', () => {
    test('seções na ordem da ferramenta Python', async () => {
        const { content: c } = await content({ b2b: true });
        expect(h2(c)).toEqual([
            'Resumo', 'Ponte da margem', 'Vendas por canal (loja + online)', 'Perguntas frequentes sobre a variação',
            'Variação por categoria (loja + online)', 'Itens que mais tiraram margem', 'Itens que mais ajudaram',
            'Fornecedores (loja + online)', 'Ofertas de validade e próximo ao vencimento', 'Vendas B2B (nota fiscal para empresas)',
            'Alertas de cadastro', 'Metodologia', 'Próximos passos',
        ]);
        expect(c.blocks[0]).toEqual({ type: 'title', text: c.title });
        expect(c.blocks.findIndex(b => b.type === 'pagebreak')).toBe(c.blocks.findIndex(b => b.text === 'Metodologia') - 1);
    });

    test('gráfico da ponte: degraus somam da margem P1 até a P2', async () => {
        const { ctx, content: c } = await content({ b2b: true });
        const chart = c.blocks.find(b => b.type === 'chart');
        expect(chart.steps[0].label).toBe('Retira B2B\nperíodo 1');
        expect(chart.steps.at(-1).label).toBe('Inclui B2B\nperíodo 2');
        const sum = chart.steps.reduce((s, x) => s + x.value, chart.start);
        expect(sum).toBeCloseTo(ctx.totals.all.margin1, 12);
    });

    test('sem B2B não há seção B2B nem degraus de B2B', async () => {
        const { content: c } = await content();
        expect(h2(c)).not.toContain('Vendas B2B (nota fiscal para empresas)');
        expect(c.blocks.find(b => b.type === 'chart').steps).toHaveLength(9);
    });

    test('alerta de custo zerado e próximos passos', async () => {
        const { content: c } = await content();
        const alerts = c.blocks.find(b => b.type === 'table' && b.header[0] === 'Tipo de alerta');
        expect(alerts.rows[0]).toEqual(['Custo zerado (margem irreal)', 'nenhum', '1 item · R$ 50', 'P3 (PLU 3)']);
        const steps = c.blocks.find(b => b.type === 'bullets' && b.ordered);
        expect(steps.items.map(i => i.text)).toContain('Cadastrar o custo (ou o custo de produção) do item vendido com custo zerado (ex.: P3 (PLU 3)).');
        expect(steps.items.at(-1).text).toMatch(/^Para aprofundar/);
    });
});

describe('HTML e PDF', () => {
    test('escapa texto vindo do banco', async () => {
        const { content: c } = await content();
        const html = renderProfitabilityHtml(c);
        expect(html).toContain('Ambev &lt;Sa&gt;');
        expect(html).toContain('Bebidas &amp; Cia');
        expect(html).not.toContain('<SA>');
        expect(html).toMatch(/^<!DOCTYPE html>/);
    });

    test('SVG da ponte: uma barra por degrau + a final', () => {
        const svg = waterfallSvg({ start: 0.25, end: 0.24, steps: [{ label: 'A', value: 0.002 }, { label: 'B\nC', value: -0.012 }] });
        expect((svg.match(/<rect /g) || []).length).toBe(3);
        expect(svg).toContain('25,00%');
        expect(svg).toContain('24,00%');
        expect(svg).toContain('+0,20');
        expect(svg).toContain('−1,20');
        expect(svg).toContain('#6CC46C');
        expect(svg).toContain('#E07B7B');
    });

    test('usa o renderer compartilhado com a margem e o rodapé do relatório', async () => {
        const { content: c } = await content();
        const renderer = { renderPdf: jest.fn(async () => Buffer.from('%PDF')) };
        const buf = await renderProfitabilityPdf(renderer, c);
        expect(buf.toString()).toBe('%PDF');
        const arg = renderer.renderPdf.mock.calls[0][0];
        expect(arg.margin).toBe(PDF_MARGIN);
        expect(arg.footerTemplate).toContain('class="pageNumber"');
        expect(arg.footerTemplate).toContain('Análise de Lucratividade');
    });
});
