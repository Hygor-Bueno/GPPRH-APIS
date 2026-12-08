/**
 * Relatório de Lucratividade — ponte da margem (porte de `decomposicao.py`).
 *
 * Casos montados à mão com resultado conhecido. O porte também foi conferido
 * contra o motor Python original em 30 conjuntos aleatórios (≈160 mil
 * comparações, diferença zero) antes de entrar no repositório.
 */

const {
    buildLeaves, decompose, analyzeMargin, productNames, byProduct, bySupplier, byChannel, byDepartment,
    cadastreAlerts, brMoney,
} = require('../report/margin-bridge');
const { EFFECTS, ALERT_TYPES } = require('../report/report.constants');

/** Linha de venda já preparada (`SalesRow`). */
const sale = (period, product, sales, profit, over = {}) => ({
    period, cgo: 111, channel: 'pdv', n1: 'MERCEARIA', n2: 'BISCOITOS', n3: 'N3', product,
    productName: `PRODUTO ${product}`, pack: 'UN', promo: 'normal',
    qty: 10, sales, cost: sales - profit, tax: 0, profit, promoSales: 0, expense: 0, docs: 1,
    buyer: 'Maria', buyerStatus: 'A', supplierCode: 10, supplier: 'Ambev S/A', supplierInternal: false,
    ...over,
});

const effectSum = l => EFFECTS.reduce((a, e) => a + l[e], 0);

describe('decompose — efeitos de taxa numa folha só', () => {
    test('custo subiu R$ 1 por unidade: −10 p.p. no efeito custo, nada no resto', () => {
        const r = analyzeMargin([
            sale('P1', 1, 100, 30, { cost: 60, tax: 10 }),
            sale('P2', 1, 100, 20, { cost: 70, tax: 10 }),
        ]);
        expect(r.totals.effects.cost).toBeCloseTo(-0.1, 12);
        for (const e of EFFECTS.filter(x => x !== 'cost')) expect(r.totals.effects[e]).toBeCloseTo(0, 12);
        expect(r.totals.all.margin0).toBeCloseTo(0.3, 12);
        expect(r.totals.all.margin1).toBeCloseTo(0.2, 12);
    });

    test('preço subiu de R$ 10 para R$ 12 com o mesmo custo: +10 p.p. no efeito preço', () => {
        const r = analyzeMargin([
            sale('P1', 1, 100, 30, { cost: 60, tax: 10 }),
            sale('P2', 1, 120, 48, { cost: 60, tax: 12 }),
        ]);
        expect(r.totals.effects.price).toBeCloseTo(0.1, 12);
        expect(r.totals.effects.cost).toBeCloseTo(0, 12);
        expect(r.totals.effects.tax).toBeCloseTo(0, 12);
        expect(r.totals.effects.other).toBeCloseTo(0, 12);
    });

    test('imposto passou de 10% para 15% da venda: −5 p.p. no efeito imposto', () => {
        const r = analyzeMargin([
            sale('P1', 1, 100, 30, { cost: 60, tax: 10 }),
            sale('P2', 1, 100, 25, { cost: 60, tax: 15 }),
        ]);
        expect(r.totals.effects.tax).toBeCloseTo(-0.05, 12);
    });
});

describe('decompose — mix', () => {
    test('venda migrou para o produto de margem maior: tudo em mix produto', () => {
        const r = analyzeMargin([
            sale('P1', 1, 100, 50), sale('P1', 2, 100, 10),
            sale('P2', 1, 150, 75, { qty: 15 }), sale('P2', 2, 50, 5, { qty: 5 }),
        ]);
        expect(r.totals.effects.mix_product).toBeCloseTo(0.1, 12);
        expect(r.totals.effects.cost + r.totals.effects.price + r.totals.effects.other).toBeCloseTo(0, 12);
    });

    test('produto novo no período 2 entra no mix e não tem efeito de taxa', () => {
        const r = analyzeMargin([
            sale('P1', 1, 100, 30),
            sale('P2', 1, 100, 30), sale('P2', 2, 100, 50),
        ]);
        expect(r.totals.effects.mix_product).toBeCloseTo(0.1, 12);
        const novo = r.leaves.find(l => l.product === 2);
        expect(novo.cost).toBe(0);
        expect(novo.price).toBe(0);
    });

    test('mix de canal: iFood com margem menor ganhando espaço', () => {
        const r = analyzeMargin([
            sale('P1', 1, 100, 30), sale('P1', 1, 100, 10, { channel: 'ifood', cgo: 531 }),
            sale('P2', 1, 50, 15, { qty: 5 }), sale('P2', 1, 150, 15, { channel: 'ifood', cgo: 531, qty: 15 }),
        ]);
        expect(r.totals.effects.mix_channel).toBeLessThan(0);
        expect(effectSum(r.totals.effects)).toBeCloseTo(r.totals.recurring.margin1 - r.totals.recurring.margin0, 12);
    });
});

describe('analyzeMargin — totais', () => {
    const SALES = [
        sale('P1', 1, 1000, 300, { cost: 600, tax: 100, qty: 100 }),
        sale('P2', 1, 1100, 290, { cost: 700, tax: 110, qty: 100 }),
        sale('P1', 2, 500, 50, { promo: 'offer', promoSales: 40 }),
        sale('P2', 2, 800, 40, { promo: 'offer', promoSales: 90, qty: 20 }),
        sale('P1', 3, 300, 90, { n1: 'BEBIDAS', n2: 'CERVEJAS', supplierCode: 11, supplier: 'Nestle Brasil' }),
        sale('P2', 4, 200, 80, { n1: 'BEBIDAS', n2: 'CERVEJAS', supplierCode: 11, supplier: 'Nestle Brasil' }),
        sale('P1', 5, 400, 40, { channel: 'b2b', cgo: 518 }),
        sale('P2', 5, 900, 45, { channel: 'b2b', cgo: 518 }),
    ];

    test('os 9 efeitos fecham exatamente a variação da margem sem B2B', () => {
        const r = analyzeMargin(SALES);
        const { recurring } = r.totals;
        expect(effectSum(r.totals.effects)).toBeCloseTo(recurring.margin1 - recurring.margin0, 12);
        r.leaves.forEach(l => expect(l.total).toBeCloseTo(effectSum(l), 12));
    });

    test('B2B fica fora da ponte, mas entra na margem total', () => {
        const r = analyzeMargin(SALES);
        expect(r.b2bLeaves).toHaveLength(1);
        expect(r.leaves.some(l => l.channel === 'b2b')).toBe(false);
        expect(r.totals.b2b).toMatchObject({ sales0: 400, sales1: 900 });
        expect(r.totals.all.sales1).toBe(1100 + 800 + 200 + 900);
        expect(r.totals.all.margin1).toBeCloseTo((290 + 40 + 80 + 45) / 3000, 12);
    });

    test('oferta × preço normal', () => {
        const { promo } = analyzeMargin(SALES).totals;
        expect(promo.offer).toMatchObject({ sales0: 500, sales1: 800, promoSales1: 90 });
        expect(promo.offerShare0).toBeCloseTo(500 / 1800, 12);
        expect(promo.offerShare1).toBeCloseTo(800 / 2100, 12);
        expect(promo.offerMargin1).toBeCloseTo(40 / 800, 12);
    });

    test('sem venda num dos períodos: efeitos zerados, sem dividir por zero', () => {
        const r = decompose(buildLeaves([sale('P2', 1, 100, 30)]));
        expect(r[0].total).toBe(0);
    });

    test('por produto: causa, verba e cadastro; ordem do pior para o melhor', () => {
        const r = analyzeMargin(SALES);
        const names = productNames(SALES);
        const products = byProduct(r.leaves, names, new Map([[1, { verba0: 0, verba1: 25 }]]));
        expect(products.map(p => p.total)).toEqual([...products.map(p => p.total)].sort((a, b) => a - b));
        const p1 = products.find(p => p.product === 1);
        expect(p1).toMatchObject({ verba1: 25, productName: 'PRODUTO 1', supplier: 'Ambev S/A' });
        expect(p1.cause).toBe('Custo subiu');
        expect(products.find(p => p.product === 3).cause).toBe('Deixou de vender');
        expect(products.find(p => p.product === 4).cause).toBe('Começou a vender no período 2');

        const suppliers = bySupplier(products, r.totals.recurring.sales1);
        const ambev = suppliers.find(s => s.supplier === 'Ambev S/A');
        expect(ambev.items).toBe(2);
        expect(ambev.impact).toBeCloseTo(ambev.total * 2100, 9);
        // produto 2 baixou o preço de R$ 50 para R$ 40 (−5,7 p.p.); o custo líquido do grupo até ajudou
        expect(ambev.reason).toBe('Preço de venda');
        expect(ambev.groups['Preço de venda']).toBeLessThan(0);
        expect(ambev.groups['Custo de compra']).toBeGreaterThan(0);
    });

    test('canais e categorias', () => {
        const r = analyzeMargin(SALES);
        const ch = byChannel(r.leaves);
        expect(ch).toHaveLength(1);
        expect(ch[0]).toMatchObject({ channel: 'pdv', name: 'Loja física', share1: 1 });
        const deps = byDepartment(r.leaves);
        expect(deps.map(d => d.n1)).toEqual(['BEBIDAS', 'MERCEARIA']);
        expect(deps.reduce((a, d) => a + d.total, 0)).toBeCloseTo(effectSum(r.totals.effects), 12);
    });
});

describe('cadastreAlerts', () => {
    const SALES = [
        sale('P2', 1, 200, -20, { cost: 220 }),
        sale('P2', 2, 100, -10, { cost: 110 }),
        sale('P2', 3, 50, 50, { cost: 0 }),
        sale('P1', 4, 80, 90, { cost: -10, buyer: 'Antigo', buyerStatus: 'I' }),
    ];

    test('margem negativa com e sem verba, custo zerado/negativo e comprador inativo', () => {
        const r = analyzeMargin(SALES);
        const alerts = cadastreAlerts(r.allLeaves, productNames(SALES), new Map([[1, { verba0: 0, verba1: 50 }]]));
        const types = alerts.map(a => a.type);
        expect(types).toEqual([...types].sort());
        const verba = alerts.find(a => a.type === ALERT_TYPES.negativeMarginVerba);
        expect(verba.description).toBe('PRODUTO 1 — teve verba sell out de R$ 50,00 no período; com a verba, margem de 15,0%');
        expect(alerts.find(a => a.type === ALERT_TYPES.negativeMargin).product).toBe(2);
        expect(alerts.find(a => a.type === ALERT_TYPES.zeroCost)).toMatchObject({ product: 3, period: 'Período 2' });
        expect(alerts.find(a => a.type === ALERT_TYPES.negativeCost)).toMatchObject({ product: 4, period: 'Período 1' });
        expect(alerts.find(a => a.type === ALERT_TYPES.inactiveBuyer)).toMatchObject({
            product: 4, period: 'Cadastro atual', description: 'PRODUTO 4 — comprador Antigo (inativo)',
        });
    });

    test('brMoney', () => {
        expect(brMoney(1234.5)).toBe('1.234,50');
        expect(brMoney(-1234567.891)).toBe('-1.234.567,89');
        expect(brMoney(0)).toBe('0,00');
    });
});
