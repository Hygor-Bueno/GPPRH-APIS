/**
 * Relatório de Lucratividade — preparação das linhas do Oracle e análise de
 * validade/vencimento (porte de `extracao.py` e `validade.py`).
 */

const {
    mergeSources, splitValidity, prepareSales, prepareB2b, pivotVerbas, channelOf,
} = require('../report/report-data');
const { analyzeValidity } = require('../report/validity');
const { buildProfitabilityAnalysis } = require('../report/profitability-analysis');

/** Linha crua, como o oracledb devolve. */
const raw = (over = {}) => ({
    PER: 'P2', VENC: 'N', PROMOCAO_VENC: null, CGO: 111, N1: 'MERCEARIA', N2: 'BISCOITOS', N3: 'RECHEADOS',
    SEQPRODUTO: 1, PRODUTO: 'BISCOITO  X', EMB: 'UN', PROMO: 'N',
    QTD: 10, VLR: 100, CTOLIQ: 60, IMPOSTO: 10, LUCRO: 30, VLRPROMOC: 0, DESPESA: 0, NDOC: 3,
    COMPRADOR: 'MARIA  DA SILVA', COMP_STATUS: 'A', SEQFORNEC: 10, FORNECEDOR: 'NESTLE  BRASIL', FORN_INTERNO: 'N',
    ...over,
});

describe('report-data', () => {
    test('mergeSources soma DW + hoje na mesma chave', () => {
        const m = mergeSources([raw()], [raw({ VLR: 50, LUCRO: 5, NDOC: 1 }), raw({ SEQPRODUTO: 2 })], 'sales');
        expect(m).toHaveLength(2);
        expect(m[0]).toMatchObject({ VLR: 150, LUCRO: 35, NDOC: 4 });
        expect(mergeSources([raw()], [], 'sales')).toHaveLength(1);
    });

    test('splitValidity junta as origens na venda e separa o recorte de validade', () => {
        const { base, validity } = splitValidity([
            raw(),
            raw({ VENC: 'D', PROMOCAO_VENC: 'VALIDADE  CURTA', VLR: 20, LUCRO: -2 }),
            raw({ VENC: 'E', VLR: 10, LUCRO: 1, FORNECEDOR: 'CENTRAL', FORN_INTERNO: 'S' }),
        ]);
        expect(base).toHaveLength(1);
        expect(base[0]).toMatchObject({ VLR: 130, LUCRO: 29 });
        expect(base[0].VENC).toBeUndefined();
        expect(validity).toHaveLength(2);
        expect(validity.find(v => v.type === 'D')).toMatchObject({ promotion: 'VALIDADE CURTA', supplier: 'Nestle Brasil', sales: 20 });
        expect(validity.find(v => v.type === 'E')).toMatchObject({ supplier: 'Peg Pese Central (interno)', supplierInternal: true });
    });

    test('prepareSales: canal, nomes e valores padrão', () => {
        const [s] = prepareSales([raw({ N2: null, COMPRADOR: null, FORNECEDOR: null, PROMO: 'S', CGO: 531 })]);
        expect(s).toMatchObject({
            channel: 'ifood', n2: '(sem n2)', buyer: '', supplier: '(sem fornecedor)', promo: 'offer', product: 1,
        });
        const [i] = prepareSales([raw({ FORNECEDOR: 'peg pese  CD', FORN_INTERNO: 'S' })]);
        expect(i.supplier).toBe('Peg Pese Peg Pese Cd (interno)');
        expect(channelOf(518)).toBe('b2b');
        expect(channelOf(999)).toBe('other');
    });

    test('prepareB2b e pivotVerbas', () => {
        const [c] = prepareB2b([{ PER: 'P1', SEQCLIENTE: 7, CLIENTE: null, N1: 'BEBIDAS', NA_ANALISE: 'S', NDOC: 2, VLR: 10, LUCRO: 1 }]);
        expect(c).toMatchObject({ period: 'P1', client: 7, clientName: '(sem nome)', inAnalysis: true });
        const v = pivotVerbas([{ PER: 'P1', SEQPRODUTO: 3, VLRVERBA: 5 }, { PER: 'P2', SEQPRODUTO: 3, VLRVERBA: 7 }]);
        expect(v.get(3)).toEqual({ verba0: 5, verba1: 7 });
    });
});

describe('analyzeValidity', () => {
    const build = rows => {
        const { base, validity } = splitValidity(rows);
        return { sales: prepareSales(base), validity };
    };

    test('sem venda de validade: null', () => {
        const { sales, validity } = build([raw({ PER: 'P1' }), raw()]);
        expect(analyzeValidity(validity, sales)).toBeNull();
    });

    test('"deixou de ganhar" usa a margem normal do próprio item', () => {
        const { sales, validity } = build([
            raw({ PER: 'P1' }),
            raw(), // normal: 100 de venda, 30 de lucro → margem normal 30%
            raw({ VENC: 'V', PROMOCAO_VENC: 'PROMO VENCIMENTO', VLR: 50, LUCRO: 5 }),
        ]);
        const A = analyzeValidity(validity, sales);
        const [item] = A.items;
        expect(item).toMatchObject({ period: 'P2', normalBase: 'item', originShort: 'Promo vencimento', inBothPeriods: false });
        expect(item.normalMargin).toBeCloseTo(0.3, 12);
        expect(item.lostProfit).toBeCloseTo(50 * 0.3 - 5, 12);
        expect(A.periods.P2.sales).toBe(50);
        expect(A.periods.P2.share).toBeCloseTo(50 / 150, 12);
        expect(A.periods.P2.restMargin).toBeCloseTo(0.3, 12);
        expect(A.periods.P2.effect).toBeCloseTo(35 / 150 - 0.3, 12);
        expect(A.origins).toEqual([expect.objectContaining({ type: 'V', sales1: 50, items1: 1 })]);
        expect(A.suppliers[0]).toMatchObject({ supplier: 'Nestle Brasil', items: 1 });
    });

    test('sem venda normal do item, cai para a categoria', () => {
        const { sales, validity } = build([
            raw({ PER: 'P1' }),
            raw({ SEQPRODUTO: 2, VLR: 200, LUCRO: 40 }),
            raw({ VENC: 'E', VLR: 10, LUCRO: 0 }),
        ]);
        const A = analyzeValidity(validity, sales);
        expect(A.items[0].normalBase).toBe('categoria');
        expect(A.items[0].normalMargin).toBeCloseTo(0.2, 12);
    });
});

describe('buildProfitabilityAnalysis', () => {
    test('monta todas as peças', () => {
        const { base, validity } = splitValidity([
            raw({ PER: 'P1' }), raw({ VLR: 120, LUCRO: 40 }),
            raw({ PER: 'P1', SEQPRODUTO: 2, CGO: 518, VLR: 300, LUCRO: 15 }),
            raw({ SEQPRODUTO: 2, CGO: 518, VLR: 400, LUCRO: 40 }),
        ]);
        const a = buildProfitabilityAnalysis({ sales: prepareSales(base), validity });
        expect(Object.keys(a)).toEqual(
            ['totals', 'leaves', 'b2bLeaves', 'names', 'products', 'departments', 'channels', 'suppliers', 'alerts', 'validity'],
        );
        expect(a.totals.all.margin0).toBeCloseTo(45 / 400, 12);
        expect(a.totals.all.margin1).toBeCloseTo(80 / 520, 12);
        expect(a.products).toHaveLength(1);
        expect(a.validity).toBeNull();
    });
});
