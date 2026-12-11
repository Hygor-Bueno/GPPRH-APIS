/**
 * PDF da Análise de Estoque (porte de `gerar_pdf` / `_gerar_pdf_comparacao`
 * de `motor/estoque.py`): seções nos dois modos, células formatadas como o
 * Python, destaque em "Dias p/ vender" e o HTML do destaque.
 */

const {
    DEFAULT_STOCK_REPORT_LIMITS, prepareStockItems, allocateValidity, classifyItems,
    prepareOtherLocations, prepareHistory, compareDates, stockSummary,
} = require('../report/stock-report');
const { buildStockPdfContent } = require('../report/stock-pdf-content');
const { renderProfitabilityHtml } = require('../../../infrastructure/acpp/report/profitability-pdf');

const TODAY = '2026-12-11';
const limits = DEFAULT_STOCK_REPORT_LIMITS;

/** Linha do estoque de hoje, como o oracledb devolve. */
const raw = (over = {}) => ({
    NROEMPRESA: 1, LOJA: 'MATRIZ', SEQPRODUTO: 1, PRODUTO: 'ITEM', N1: 'MERCEARIA', N2: 'BISCOITOS', N3: 'X',
    ESTQ: 10, RESERVA: 0, VDADIA: 1, CUSTO: 1, DTAULTVENDA: '2026-12-10', DTAULTENTRADA: '2026-12-01', STATUSCOMPRA: 'A',
    PRAZO: null, COMPRADOR: 'MARIA', COMP_STATUS: 'A', RECEITA: '', FORNECEDOR: 'NESTLE', FORN_INTERNO: 'N',
    ...over,
});

/** Linha do histórico de uma data. */
const hist = (over = {}) => ({
    NROEMPRESA: 1, SEQPRODUTO: 1, QTD: 10, ENTRADAS: 0, CUSTO: 1, LOJA: 'MATRIZ', PRODUTO: 'ARROZ', N1: 'MERCEARIA', N2: 'GRAOS',
    COMPRADOR: 'MARIA', FORNECEDOR: 'CAMIL', FORN_INTERNO: 'N', ...over,
});

function buildCtx({ multiStore = false, withComparison = false, emptyComparison = false } = {}) {
    const rows = [
        // excesso: 1000 un / 2 por dia = 500 dias; acima do limite = (1000 − 90 × 2) × 12,5 = 10.250
        raw({ SEQPRODUTO: 1, PRODUTO: 'ARROZ TIO JOAO 5KG', ESTQ: 1000, VDADIA: 2, CUSTO: 12.5 }),
        raw({ SEQPRODUTO: 2, PRODUTO: 'FEIJAO', ESTQ: 0, VDADIA: 3, CUSTO: 2, DTAULTVENDA: '2026-12-09', N1: 'BEBIDAS - FRIAS', FORNECEDOR: 'AMBEV' }),
        raw({ SEQPRODUTO: 3, PRODUTO: 'PAO FRANCES', ESTQ: -5, RECEITA: 'Produzido', COMPRADOR: '', FORNECEDOR: 'PADARIA', FORN_INTERNO: 'S' }),
        raw({ SEQPRODUTO: 4, PRODUTO: 'VINHO', ESTQ: 10, VDADIA: 0, CUSTO: 3, DTAULTVENDA: '2026-10-01', DTAULTENTRADA: null }),
        // validade: 100 un vencem em 10 dias, a venda leva 50 → não vende a tempo
        raw({ SEQPRODUTO: 5, PRODUTO: 'IOGURTE', ESTQ: 100, VDADIA: 2, CUSTO: 4 }),
        // validade: 10 un vencem em 14 dias, a venda leva 2 → vende a tempo
        raw({ SEQPRODUTO: 6, PRODUTO: 'QUEIJO', ESTQ: 10, VDADIA: 5, CUSTO: 1 }),
    ];
    if (multiStore) rows.push(raw({ NROEMPRESA: 2, LOJA: 'FILIAL', SEQPRODUTO: 7, PRODUTO: 'CAFE', ESTQ: 2500, VDADIA: 10, CUSTO: 20 }));
    const lots = [
        { NROEMPRESA: 1, SEQPRODUTO: 5, VALIDADE: '2026-12-21', QTD: 100 },
        { NROEMPRESA: 1, SEQPRODUTO: 6, VALIDADE: '2026-12-25', QTD: 10 },
    ];
    const items = classifyItems(allocateValidity(prepareStockItems(rows), lots, TODAY), limits, TODAY);
    const others = prepareOtherLocations([
        { NROEMPRESA: 1, LOJA: 'MATRIZ', SEQPRODUTO: 1, PRODUTO: 'ARROZ', LOCAL: 'troca', QTD: 3, CUSTO: 2, N1: 'M', N2: 'B', COMPRADOR: 'X', FORNECEDOR: 'Y' },
        { NROEMPRESA: 1, LOJA: 'MATRIZ', SEQPRODUTO: 3, PRODUTO: 'PAO', LOCAL: 'producao', QTD: -1234, CUSTO: 1, N1: 'M', N2: 'B', COMPRADOR: 'X', FORNECEDOR: 'Y' },
    ]);
    let comparison = null;
    let dates = null;
    if (withComparison) {
        const coca = { SEQPRODUTO: 2, PRODUTO: 'COCA', N1: 'BEBIDAS', N2: 'REFRI', FORNECEDOR: 'COCA COLA' };
        const h1 = prepareHistory([hist({ QTD: 100, CUSTO: 10 }), hist({ ...coca, QTD: 50, CUSTO: 4 })]);
        const h2 = prepareHistory([
            hist({ QTD: 300, CUSTO: 11, ENTRADAS: 250 }), hist({ ...coca, QTD: 0, CUSTO: 4 }),
            hist({ SEQPRODUTO: 3, PRODUTO: 'PAO', N1: 'PADARIA', N2: 'PAES', FORNECEDOR: 'PADARIA', FORN_INTERNO: 'S', QTD: 20, CUSTO: 0.5, ENTRADAS: 20 }),
        ]);
        comparison = emptyComparison ? [] : compareDates(h1, h2);
        dates = { d1: '2026-12-01', d2: TODAY };
    }
    return {
        title: 'Análise de Estoque — Matriz — 11/12/2026', position: '11/12/2026 14:05', today: TODAY, limits, multiStore,
        items, others, comparison, dates, summary: stockSummary(items, limits),
    };
}

const texts = (c, type) => c.blocks.filter(b => b.type === type).map(b => b.text);
/** Tabela logo depois do título `text`. */
const tableAfter = (c, text) => c.blocks.slice(c.blocks.findIndex(b => b.text === text)).find(b => b.type === 'table');
const col = (t, name) => t.header.indexOf(name);

describe('buildStockPdfContent — estoque de hoje', () => {
    test('seções na ordem de gerar_pdf', () => {
        const c = buildStockPdfContent(buildCtx());
        expect(c.title).toBe('Análise de Estoque — Matriz — 11/12/2026');
        expect(c.blocks[0]).toEqual({ type: 'title', text: c.title });
        expect(c.blocks[1].text).toMatch(/^Posição do estoque em 11\/12\/2026 14:05\. Somente o local LOJA/);
        expect(texts(c, 'h2')).toEqual([
            'Resumo', 'Estoque por categoria', 'Excesso de estoque (mais de 90 dias)', 'Ruptura: zerados com venda e próximos de zerar',
            'Estoque negativo', 'Sem venda (com estoque) — sem vender há mais de 30 dias', 'Há mais tempo sem vender (com estoque)',
            'Fornecedores externos', 'Validade (data informada no recebimento)', 'Estoque nos locais PRODUCAO, TROCA (só informativo)',
            'Como a análise é feita',
        ]);
        expect(texts(c, 'h3')).toEqual(['Maior valor acima do limite / parado', 'Mais itens em ruptura ou perto dela']);
        // CondPageBreak do reportlab → breakIfLessThan no título seguinte
        expect(c.blocks.find(b => b.text === 'Estoque por categoria').breakIfLessThan).toBe(5);
        expect(c.blocks.find(b => b.text === 'Validade (data informada no recebimento)').breakIfLessThan).toBe(6);
    });

    test('resumo com os tópicos de stockSummary e os outros locais (fora dos cálculos)', () => {
        const ctx = buildCtx();
        const c = buildStockPdfContent(ctx);
        const i = c.blocks.findIndex(b => b.text === 'Resumo');
        expect(c.blocks[i + 1]).toEqual({ type: 'p', text: ctx.summary.lead });
        const bullets = c.blocks[i + 2];
        expect(bullets.type).toBe('bullets');
        expect(bullets.items.slice(0, ctx.summary.topics.length)).toEqual(ctx.summary.topics.map(([t, text]) => ({ bold: `${t}:`, text })));
        expect(bullets.items.slice(ctx.summary.topics.length)).toEqual([
            { bold: 'Estoque no local PRODUCAO (fora dos cálculos):', text: '1 itens negativos (−1.234 un/kg).' },
            { bold: 'Estoque no local TROCA (fora dos cálculos):', text: '1 itens com saldo, somando 3 un/kg (R$ 6).' },
        ]);
    });

    test('tabela de situações e listas formatadas como no Python', () => {
        const c = buildStockPdfContent(buildCtx());
        const sit = c.blocks.find(b => b.type === 'table');
        expect(sit.header).toEqual(['Situação', 'Itens', 'Valor em estoque', 'Acima do limite / parado', 'Venda/dia a custo']);
        expect(sit.widths).toEqual([5.6, 1.8, 3.4, 3.9, 3.3]);
        expect(sit.rows.map(r => r[0])).toEqual(['Estoque negativo', 'Em ruptura (zerado com venda)', 'Próximo de ruptura', 'Excesso de estoque',
            'Sem venda (com estoque)', 'Risco de vencimento (estimado)', 'Normal']);
        // 10,25 mil: empate exato arredonda para o par (format do Python), não para cima
        expect(sit.rows[3]).toEqual(['Excesso de estoque', '1', 'R$ 12,5 mil', 'R$ 10,2 mil', 'R$ 25']);
        expect(sit.rows[6][3]).toBe('—');

        const exc = tableAfter(c, 'Excesso de estoque (mais de 90 dias)');
        expect(exc.rows).toEqual([['1', 'Arroz Tio Joao 5Kg', '500', 'R$ 12,5 mil', 'R$ 10,2 mil', '01/12/26 (10d)', 'Maria', 'Nestle']]);
        expect(exc.widths.reduce((s, w) => s + w, 0)).toBeCloseTo(18, 10);
        expect(exc.widths[0] / exc.widths[1]).toBeCloseTo(1.6 / 3.7, 10);

        const rup = tableAfter(c, 'Ruptura: zerados com venda e próximos de zerar');
        expect(rup.rows.map(r => r[0])).toEqual(['2', '6']); // venda/dia a custo: 6 > 5
        expect(rup.rows[0][col(rup, 'Venda/dia')]).toBe('3,0');

        const neg = tableAfter(c, 'Estoque negativo');
        expect(neg.rows).toEqual([['3', 'Pao Frances', '-5', '01/12/2026', 'Produzido (receita)', '—', 'Peg Pese Padaria (interno)']]);

        const parado = tableAfter(c, 'Há mais tempo sem vender (com estoque)');
        expect(parado.rows.map(r => r[0])).toEqual(['4', '1', '5', '6']); // dias sem venda desc, depois valor desc
        expect(parado.rows[1][col(parado, 'Estoque')]).toBe('1.000');

        const cat = tableAfter(c, 'Estoque por categoria');
        expect(cat.rows.map(r => r[0])).toEqual(['Mercearia', 'Bebidas – Frias']);

        const outros = tableAfter(c, 'Estoque nos locais PRODUCAO, TROCA (só informativo)');
        expect(outros.rows).toEqual([['PRODUCAO', '0', '0', 'R$ 0', '1', '−1.234'], ['TROCA', '1', '3', 'R$ 6', '0', '—']]);
        expect(c.blocks.some(b => b.type === 'p' && b.text.includes('na aba "Locais Producao e Troca" da planilha'))).toBe(true);

        const forn = tableAfter(c, 'Maior valor acima do limite / parado');
        expect(forn.rows.map(r => r[0])).not.toContain('Peg Pese Padaria (interno)');
    });

    test('validade: quem não vende a tempo vem primeiro e "Dias p/ vender" fica destacado', () => {
        const c = buildStockPdfContent(buildCtx());
        const v = tableAfter(c, 'Validade (data informada no recebimento)');
        expect(v.header).toEqual(['PLU', 'Produto', 'Vence em', 'Dias', 'Qtd. vence em 30 dias', 'Valor', 'Venda/dia', 'Dias p/ vender', 'Comprador']);
        expect(v.rows).toEqual([
            ['5', 'Iogurte', '21/12/26', '10', '100', 'R$ 400', '2,0', '50', 'Maria'],
            ['6', 'Queijo', '25/12/26', '14', '10', 'R$ 10', '5,0', '2', 'Maria'],
        ]);
        expect(v.highlight).toEqual([[0, col(v, 'Dias p/ vender')]]);
        const p = c.blocks[c.blocks.findIndex(b => b.text === 'Validade (data informada no recebimento)') + 1];
        expect(p.text).toContain('Pela venda média, 1 itens não vendem a tempo o que vence em até 30 dias (R$ 400)');
    });

    test('várias lojas: "Estoque por loja" e coluna Loja nas listas', () => {
        const c = buildStockPdfContent(buildCtx({ multiStore: true }));
        expect(texts(c, 'h2').slice(0, 3)).toEqual(['Resumo', 'Estoque por loja', 'Estoque por categoria']);
        expect(tableAfter(c, 'Estoque por loja').rows.map(r => r[0])).toEqual(['FILIAL', 'MATRIZ']);
        const v = tableAfter(c, 'Validade (data informada no recebimento)');
        expect(v.header[0]).toBe('Loja');
        expect(v.highlight).toEqual([[0, col(v, 'Dias p/ vender')]]);
        expect(tableAfter(c, 'Estoque negativo').header[0]).toBe('Loja');
    });

    test('comparação pedida mas vazia gera o PDF de hoje', () => {
        const ctx = buildCtx({ withComparison: true, emptyComparison: true });
        expect(buildStockPdfContent(ctx)).toEqual(buildStockPdfContent({ ...ctx, comparison: null, dates: null }));
    });
});

describe('buildStockPdfContent — comparação entre datas', () => {
    test('seções na ordem de _gerar_pdf_comparacao', () => {
        const c = buildStockPdfContent(buildCtx({ withComparison: true }));
        expect(c.blocks[1].text).toBe('Estoque do local LOJA em 01/12/2026 (fim do dia) comparado com 11/12/2026 (posição do momento da análise), '
            + 'valorizado pelo custo líquido de cada data. Gerado em 11/12/2026 14:05.');
        expect(texts(c, 'h2')).toEqual([
            'Resumo da comparação', 'Variação por categoria', 'Fornecedores', 'Itens', 'Situação do estoque hoje (resumo)', 'Como a comparação é feita',
        ]);
        expect(texts(c, 'h3')).toEqual([
            'Nível 2 que mais variaram (aumentos e reduções)', 'Quem mais entregou no período', 'Estoque que mais cresceu', 'Estoque que mais diminuiu',
            'Itens que mais aumentaram o estoque', 'Itens que mais diminuíram o estoque',
            'Itens que zeraram (tinham estoque em 01/12/2026, zerados em 11/12/2026)', 'Itens que voltaram a ter estoque (zerados em 01/12/2026)',
        ]);
        // listas item a item da situação de hoje ficam só na planilha
        expect(texts(c, 'h2')).not.toContain('Validade (data informada no recebimento)');
    });

    test('perguntas do resumo e tabelas com sinal', () => {
        const c = buildStockPdfContent(buildCtx({ withComparison: true }));
        const q = c.blocks.find(b => b.type === 'bullets').items;
        expect(q.map(i => i.bold)).toEqual([
            'O estoque aumentou ou diminuiu?', 'Foi quantidade ou custo?', 'Quanto entrou e quanto saiu?', 'Quais categorias mais variaram?',
            'Qual fornecedor entregou mais?', 'Estoque de qual fornecedor mais cresceu?', 'Quantos itens zeraram ou voltaram?',
        ]);
        expect(q[0].text).toBe('Aumentou: passou de R$ 1,2 mil em 01/12/2026 para R$ 3,3 mil em 11/12/2026 (+175,8%), uma diferença de +R$ 2,1 mil.');
        expect(q[3].text).toBe('Mais aumentaram: Mercearia (+R$ 2,3 mil); Padaria (+R$ 10). Mais diminuíram: Bebidas (−R$ 200).');
        expect(q[4].text).toBe('Camil (R$ 2,8 mil); Coca Cola (R$ 0).');

        const cat = tableAfter(c, 'Variação por categoria');
        expect(cat.header).toEqual(['Categoria', 'Estoque 01/12/2026', 'Estoque 11/12/2026', 'Variação', 'Efeito quantidade', 'Efeito custo', 'Entradas']);
        expect(cat.rows[cat.rows.length - 1]).toEqual(['Total', 'R$ 1,2 mil', 'R$ 3,3 mil', '+R$ 2,1 mil', '+R$ 1,8 mil', '+R$ 300', 'R$ 2,8 mil']);
        expect(cat.rows.find(r => r[0] === 'Bebidas')[3]).toBe('−R$ 200');

        const up = tableAfter(c, 'Itens que mais aumentaram o estoque');
        expect(up.header).toEqual(['PLU', 'Produto', 'Qtd. 01/12/2026 → 11/12/2026', 'Variação', 'Ef. qtd.', 'Ef. custo', 'Fornecedor']);
        expect(up.rows[0]).toEqual(['1', 'Arroz', '100 → 300', '+R$ 2,3 mil', '+R$ 2,0 mil', '+R$ 300', 'Camil']);

        // fornecedor interno fora dos rankings
        const forn = tableAfter(c, 'Quem mais entregou no período');
        expect(forn.rows.map(r => r[0])).toEqual(['Camil', 'Coca Cola']);
    });
});

describe('renderProfitabilityHtml — highlight', () => {
    test('célula destacada ganha o fundo #F8D7DA', () => {
        const content = buildStockPdfContent(buildCtx());
        const html = renderProfitabilityHtml(content);
        expect(html).toContain('<td style="background:#F8D7DA">50</td>');
        expect(html.match(/background:#F8D7DA/g)).toHaveLength(1);
        expect(html).toContain('<td>2</td><td>Maria</td></tr>'); // Queijo vende a tempo: sem destaque
    });

    test('tabela sem highlight sai igual a antes', () => {
        const block = { type: 'table', header: ['A', 'B'], rows: [['1', '<2>'], ['3', '4']], widths: [2, 3.5] };
        const expected = '<table class="" style="width:5.5cm"><colgroup><col style="width:2cm"><col style="width:3.5cm"></colgroup>'
            + '<thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>&lt;2&gt;</td></tr><tr><td>3</td><td>4</td></tr></tbody></table>';
        const html = renderProfitabilityHtml({ title: 'T', blocks: [block] });
        expect(html).toContain(`<body>${expected}</body>`);
        expect(renderProfitabilityHtml({ title: 'T', blocks: [{ ...block, highlight: [] }] })).toBe(html);
        expect(renderProfitabilityHtml({ title: 'T', blocks: [{ ...block, highlight: [[1, 0]] }] }))
            .toContain('<tr><td style="background:#F8D7DA">3</td><td>4</td></tr>');
    });
});
