/**
 * Fórmulas do Simulador de Preços, classificação de estoque e cadastros.
 */

const {
    normalizeSimulationRow, netCost, rateT, marginAt, priceForMargin, reverseCost, toPriceSimulation, toCompetitorPrices,
    toPackages,
} = require('../price.rules');
const { classifyStock, toStockResult } = require('../stock.rules');
const {
    buildCategoryTree, searchCategories, toProductMatches, toBuyers, productSearchParams,
} = require('../catalog.shaper');
const { STOCK_LIMITS } = require('../acpp.constants');

const SIM_ROW = {
    NROEMPRESA: 1, NOMEREDUZIDO: ' MATRIZ ', METODOPRECIFICACAO: 'L', STATUSVENDA: 'A',
    CUSTO_NF: 10, IPI: 1, ICMS_ST: 0, DESP_NF: 0, CRED_ICMS: 1.2, CRED_PISCOFINS: 0.5, DESPESAS: 0.2,
    VERBA_BONIF: 0.5, PER_ICMS: 18, PER_OUTROS_IMP: 9.25, PER_DESP_OPER: 5, PER_COMISSAO: 0,
    PER_MARGEM_CADASTRO: 20, PRECO_NORMAL: 19.9, PRECO_PROMOC: null,
};

describe('preço e margem — Simulador', () => {
    const o = normalizeSimulationRow(SIM_ROW);

    test('normaliza a linha do Oracle', () => {
        expect(o.nomereduzido).toBe('MATRIZ');
        expect(o.preco_promoc).toBeNull();
        expect(o.cbs).toBeUndefined();
    });
    test('custo líquido com sinal e T', () => {
        expect(netCost(o)).toBeCloseTo(10 + 1 - 1.2 - 0.5 + 0.2 - 0.5, 10);
        expect(rateT(o)).toBeCloseTo(0.3225, 10);
    });
    test('preço para margem é o inverso da margem no preço', () => {
        const cl = netCost(o), t = rateT(o);
        const p = priceForMargin(20, cl, t);
        expect(marginAt(p, cl, t)).toBeCloseTo(20, 10);
        expect(priceForMargin(80, cl, t)).toBeNull(); // 1 − T − m ≤ 0
        expect(marginAt(0, cl, t)).toBeNull();
    });
    test('cálculo reverso: com o custo NF máximo a margem fica exatamente a pedida', () => {
        const { maxInvoiceCost } = reverseCost(o, 19.9, 15);
        const k = maxInvoiceCost / o.custo_nf;
        const scaled = { ...o, custo_nf: maxInvoiceCost, ipi: o.ipi * k, cred_icms: o.cred_icms * k, cred_piscofins: o.cred_piscofins * k };
        expect(marginAt(19.9, netCost(scaled), rateT(o))).toBeCloseTo(15, 8);
    });
    test('resposta completa com cálculo reverso', () => {
        const r = toPriceSimulation(o, { product: 123, description: 'ARROZ', store: 1, pack: 1, price: 19.9, targetMargin: 15 });
        expect(r.store).toBe('MATRIZ');
        expect(r.regular_price).toBe(19.9);
        expect(r.promo_price).toBeNull();
        expect(r.at_given_price.margin_pct).toBe(r.regular_price_margin_pct);
        expect(r.reverse_calculation.feasible).toBe(true);
        expect(r.rates_pct.total).toBe(32.25);
    });
    test('componentes do custo na ordem do Consinco, com sinal e tipo', () => {
        const r = toPriceSimulation({ ...o, custo_liquido_bd: 9.1 }, { product: 1, description: '', store: 1, pack: 1 });
        expect(r.components).toHaveLength(18);
        expect(r.components[0]).toEqual({ key: 'custo_nf', sign: 1, kind: 'nf', value: 10 });
        expect(r.components.find(c => c.key === 'cred_icms')).toEqual({ key: 'cred_icms', sign: -1, kind: 'p', value: 1.2 });
        expect(r.components.find(c => c.key === 'cbs').value).toBe(0);
        const sum = r.components.reduce((s, c) => s + c.sign * c.value, 0);
        expect(sum).toBeCloseTo(r.net_cost, 4);
        expect(r.consinco_net_cost).toBe(9.1);
        expect(r.pricing_method).toBe('L');
    });
    test('embalagens sem repetir quantidade, ignorando zero', () => {
        expect(toPackages([
            { QTDEMBALAGEM: 1, EMBALAGEM: 'UN ' }, { QTDEMBALAGEM: 1, EMBALAGEM: 'UN' },
            { QTDEMBALAGEM: 0, EMBALAGEM: 'X' }, { QTDEMBALAGEM: 12, EMBALAGEM: 'CX' },
        ])).toEqual([{ quantity: 1, name: 'UN' }, { quantity: 12, name: 'CX' }]);
    });
    test('concorrentes: preço convertido para a embalagem pedida', () => {
        const r = toCompetitorPrices(
            [{ CONCORRENTE: 'X ', DTAPESQUISA: '01/12/2026', DTAVALIDADE: '31/12/2026', TIPO: 'P', PRECO: 60, QTDEMBPRECO: 6 }],
            o, { product: 1, description: '', store: 1, pack: 12 },
        );
        expect(r.competitors[0]).toMatchObject({ competitor: 'X', type: 'Promoção', price: 120, surveyed_pack: 6 });
        expect(toCompetitorPrices([], o, { product: 1, description: '', store: 1, pack: 1 }).note).toMatch(/Nenhum/);
    });
});

describe('estoque — classificação da Análise de Estoque', () => {
    const today = '2026-12-08';
    const it = over => ({ stock: 100, reserved: 0, dailySales: 2, cost: 5, lastSale: '2026-12-07', shelfLifeDays: 0, ...over });
    const s = over => classifyStock(it(over), today, STOCK_LIMITS).situation;

    test('cada situação', () => {
        expect(s({ stock: -3 })).toBe('negative_stock');
        expect(s({ stock: 0 })).toBe('stockout');
        expect(s({ stock: 0, lastSale: '2026-10-01' })).toBe('normal');           // zerado e parado: fora de linha
        expect(s({ lastSale: '2026-10-01' })).toBe('no_sales');
        expect(s({ dailySales: 0 })).toBe('no_sales');
        expect(s({ stock: 10 })).toBe('near_stockout');                          // 5 dias < 7
        expect(s({ shelfLifeDays: 30 })).toBe('expiry_risk');                     // 50 dias > 30 de validade
        expect(s({ stock: 400 })).toBe('excess');                                 // 200 dias > 90
        expect(s({})).toBe('normal');
    });
    test('reserva reduz o disponível; excesso é valorizado a custo', () => {
        const c = classifyStock(it({ stock: 400, reserved: 100 }), today, STOCK_LIMITS);
        expect(c.available).toBe(300);
        expect(c.excessValue).toBe((300 - 90 * 2) * 5);
    });
    test('resposta: ordem de gravidade, resumo e filtro por situação', () => {
        const rows = [
            { LOJA: 'L1', SEQPRODUTO: 1, PRODUTO: 'A', ESTQ: 400, RESERVA: 0, VDADIA: 2, CUSTO: 5, DTAULTVENDA: '2026-12-07', PRAZO: null },
            { LOJA: 'L1', SEQPRODUTO: 2, PRODUTO: 'B', ESTQ: -1, RESERVA: 0, VDADIA: 1, CUSTO: 5, DTAULTVENDA: '2026-12-07', PRAZO: null },
            { LOJA: 'L1', SEQPRODUTO: 3, PRODUTO: 'C', ESTQ: 0, RESERVA: 0, VDADIA: 0, CUSTO: 5, DTAULTVENDA: null, PRAZO: null },
        ];
        const base = { storesLabel: 'L1', today, limits: STOCK_LIMITS, limit: 10, hasProductFilter: false };
        const r = toStockResult(rows, base);
        expect(r.items.map(i => i.situation)).toEqual(['negative_stock', 'excess']); // o 3 (zerado, parado) some
        expect(r.summary_by_situation.map(x => x.situation)).toEqual(['negative_stock', 'excess']);
        expect(r.date).toBe('08/12/2026');
        expect(toStockResult(rows, { ...base, situation: 'excess' }).items).toHaveLength(1);
        expect(toStockResult(rows, { ...base, hasProductFilter: true }).total_items).toBe(3);
    });
});

describe('cadastros', () => {
    const tree = buildCategoryTree([
        { SEQCATEGORIA: 1, SEQCATEGORIAPAI: null, NIVELHIERARQUIA: 1, CATEGORIA: 'MERCEARIA' },
        { SEQCATEGORIA: 10, SEQCATEGORIAPAI: 1, NIVELHIERARQUIA: 2, CATEGORIA: 'BEBIDAS' },
        { SEQCATEGORIA: 100, SEQCATEGORIAPAI: 10, NIVELHIERARQUIA: 3, CATEGORIA: 'CERVEJAS' },
        { SEQCATEGORIA: 101, SEQCATEGORIAPAI: 10, NIVELHIERARQUIA: 3, CATEGORIA: 'ÁGUAS' },
    ]);

    test('árvore com caminho completo', () => {
        expect(tree.find(c => c.code === 100).path).toBe('MERCEARIA > BEBIDAS > CERVEJAS');
    });
    test('árvore liga cada nó ao pai; raiz e pai fora da lista viram null', () => {
        expect(tree.find(c => c.code === 100).parent).toBe(10);
        expect(tree.find(c => c.code === 1).parent).toBeNull();
        const orphan = buildCategoryTree([{ SEQCATEGORIA: 7, SEQCATEGORIAPAI: 999, NIVELHIERARQUIA: 2, CATEGORIA: 'X' }]);
        expect(orphan[0].parent).toBeNull();
    });
    test('busca: quem bate no próprio nome vem primeiro, depois nível mais alto', () => {
        const r = searchCategories(tree, 'bebidas', 10);
        expect(r.categories[0].code).toBe(10);
        expect(r.total).toBe(3);
        expect(searchCategories(tree, 'agua', 10).categories[0].code).toBe(101);
    });
    test('produto aparece uma vez por forma achada, com código e embalagem', () => {
        const r = toProductMatches([
            { SEQPRODUTO: 5, DESCCOMPLETA: 'X', TIPO: 'PLU', CODIGO: '5', QTDEMBALAGEM: null },
            { SEQPRODUTO: 5, DESCCOMPLETA: 'X', TIPO: 'EAN', CODIGO: '789', QTDEMBALAGEM: 1 },
            { SEQPRODUTO: 5, DESCCOMPLETA: 'X', TIPO: 'DUN', CODIGO: '1789', QTDEMBALAGEM: 12 },
            { SEQPRODUTO: 5, DESCCOMPLETA: 'X', TIPO: 'EAN', CODIGO: '789', QTDEMBALAGEM: 1 },
            { SEQPRODUTO: 6, DESCCOMPLETA: 'Y', TIPO: 'Descricao', CODIGO: '6', QTDEMBALAGEM: null },
        ], 10);
        expect(r.products).toEqual([
            { code: 5, description: 'X', matched_by: 'PLU', matched_code: '5', pack: null },
            { code: 5, description: 'X', matched_by: 'EAN', matched_code: '789', pack: 1 },
            { code: 5, description: 'X', matched_by: 'DUN', matched_code: '1789', pack: 12 },
            { code: 6, description: 'Y', matched_by: 'Descrição', matched_code: '6', pack: null },
        ]);
    });
    test('modo da busca decide onde procurar', () => {
        expect(productSearchParams('7891234567890')).toMatchObject({ usePlu: false, codeTypes: ['E', 'D', 'B'], useDescription: false });
        expect(productSearchParams('72721')).toMatchObject({ usePlu: true, plu: 72721, codeTypes: ['E', 'D', 'B'] });
        expect(productSearchParams('arroz')).toMatchObject({ usePlu: false, codeTypes: [], useDescription: true });
        expect(productSearchParams('72721', 'plu')).toMatchObject({ usePlu: true, codeTypes: [], useDescription: false });
        expect(productSearchParams('789', 'ean')).toMatchObject({ usePlu: false, codeTypes: ['E', 'D'] });
        expect(productSearchParams('AB12', 'internal')).toMatchObject({ usePlu: false, codeTypes: ['B'], useDescription: false });
        expect(productSearchParams('123', 'description')).toMatchObject({ usePlu: false, codeTypes: [], useDescription: true });
        expect(() => productSearchParams('arroz', 'plu')).toThrow('PLU');
        expect(() => productSearchParams('1234567890', 'plu')).toThrow('PLU');
        expect(() => productSearchParams('abc', 'ean')).toThrow('EAN');
    });
    test('compradores: ativos primeiro e filtro por nome', () => {
        const rows = [
            { SEQCOMPRADOR: 1, COMPRADOR: 'ZECA', STATUS: 'A', FAMILIAS: 3 },
            { SEQCOMPRADOR: 2, COMPRADOR: 'ANA', STATUS: 'I', FAMILIAS: 1 },
            { SEQCOMPRADOR: 3, COMPRADOR: 'BIA', STATUS: 'A', FAMILIAS: 2 },
        ];
        expect(toBuyers(rows).buyers.map(b => b.code)).toEqual([3, 1, 2]);
        expect(toBuyers(rows, 'ana').buyers.map(b => b.name)).toEqual(['Ana']);
    });
});
