/**
 * Regras da Análise de Estoque em fila (porte de `motor/estoque.py`):
 * validade pelos lotes, classificação, comparação entre datas e o resumo.
 */

const {
    STOCK_SITUATION: S, DEFAULT_STOCK_REPORT_LIMITS: LIM, supplierName, prepareStockItems, allocateValidity,
    classifyItems, prepareHistory, compareDates, stockSummary,
} = require('../report/stock-report');

const TODAY = '2026-12-11';
const row = over => ({
    NROEMPRESA: 1, LOJA: 'LOJA 1', SEQPRODUTO: 10, PRODUTO: 'ARROZ 5KG', N1: 'MERCEARIA', N2: 'GRAOS', N3: 'ARROZ',
    ESTQ: 100, RESERVA: 0, VDADIA: 2, CUSTO: 3, DTAULTVENDA: '2026-12-10', DTAULTENTRADA: '2026-12-01',
    PRAZO: null, FORNECEDOR: 'CAMIL', FORN_INTERNO: 'N', COMPRADOR: 'JOAO', ...over,
});
const classify = (rows, lots = []) => classifyItems(allocateValidity(prepareStockItems(rows), lots, TODAY), LIM, TODAY);

describe('fornecedor', () => {
    test('vazio e empresa da rede', () => {
        expect(supplierName('  ', false)).toBe('(sem fornecedor)');
        expect(supplierName('CD MATRIZ', true)).toBe('Peg Pese Cd Matriz (interno)');
    });
});

describe('allocateValidity', () => {
    test('o estoque fica com os lotes de validade mais distante; lote vencido não entra', () => {
        const [it] = allocateValidity(prepareStockItems([row({ ESTQ: 100, VDADIA: 1 })]), [
            { NROEMPRESA: 1, SEQPRODUTO: 10, VALIDADE: '2026-12-31', QTD: 40 },
            { NROEMPRESA: 1, SEQPRODUTO: 10, VALIDADE: '2027-06-01', QTD: 50 },
            { NROEMPRESA: 1, SEQPRODUTO: 10, VALIDADE: '2026-12-01', QTD: 500 },
        ], TODAY);
        expect(it).toMatchObject({ hasLot: true, nextExpiry: '2026-12-31', qty30: 40, qtyNoLot: 10, daysToExpiry: 20 });
        expect(it.daysToSell).toBe(40);
        expect(it.notSoldInTime).toBe(true);
        expect(it.value30).toBe(120);
    });

    test('sem lote ou sem estoque: nada de validade', () => {
        const [it] = allocateValidity(prepareStockItems([row({ ESTQ: 0 })]), [{ NROEMPRESA: 1, SEQPRODUTO: 10, VALIDADE: '2026-12-31', QTD: 9 }], TODAY);
        expect(it).toMatchObject({ hasLot: false, nextExpiry: null, notSoldInTime: false });
    });
});

describe('classifyItems', () => {
    test('situações na ordem de prioridade', () => {
        const items = classify([
            row({ SEQPRODUTO: 1, ESTQ: -5 }),
            row({ SEQPRODUTO: 2, ESTQ: 0, VDADIA: 1 }),
            row({ SEQPRODUTO: 3, ESTQ: 0, VDADIA: 1, DTAULTVENDA: '2026-10-01' }), // fora de linha: sai
            row({ SEQPRODUTO: 4, ESTQ: 5, VDADIA: 1 }),
            row({ SEQPRODUTO: 5, ESTQ: 1000, VDADIA: 1 }),
            row({ SEQPRODUTO: 6, ESTQ: 10, VDADIA: 0 }),
            row({ SEQPRODUTO: 7, ESTQ: 60, VDADIA: 1, PRAZO: 30 }),
            row({ SEQPRODUTO: 8, ESTQ: 30, VDADIA: 1 }),
        ]);
        expect(Object.fromEntries(items.map(i => [i.product, i.situation]))).toEqual({
            1: S.NEGATIVE, 2: S.STOCKOUT, 4: S.NEAR, 5: S.EXCESS, 6: S.NO_SALES, 7: S.EXPIRY, 8: S.NORMAL,
        });
        const excess = items.find(i => i.product === 5);
        expect(excess.excessValue).toBe((1000 - 90) * 3);
        expect(items.find(i => i.product === 6).excessValue).toBe(30);
    });

    test('item com lote recebido não é "risco de vencimento (estimado)"', () => {
        const [it] = classify([row({ ESTQ: 60, VDADIA: 1, PRAZO: 30 })], [{ NROEMPRESA: 1, SEQPRODUTO: 10, VALIDADE: '2027-01-30', QTD: 60 }]);
        expect(it.situation).toBe(S.NORMAL);
    });

    test('dias de estoque usam o disponível (estoque − reservado)', () => {
        const [it] = classify([row({ ESTQ: 100, RESERVA: 40, VDADIA: 2 })]);
        expect(it.available).toBe(60);
        expect(it.days).toBe(30);
        expect(it.value).toBe(300);
    });
});

describe('compareDates', () => {
    test('custo que falta numa data é o da outra; efeito quantidade e custo', () => {
        const h1 = prepareHistory([
            { NROEMPRESA: 1, SEQPRODUTO: 10, QTD: 10, CUSTO: 2, ENTRADAS: 0, PRODUTO: 'A', FORNECEDOR: 'X' },
            { NROEMPRESA: 1, SEQPRODUTO: 11, QTD: 5, CUSTO: 0, ENTRADAS: 0, PRODUTO: 'B' },
        ]);
        const h2 = prepareHistory([
            { NROEMPRESA: 1, SEQPRODUTO: 10, QTD: 20, CUSTO: 3, ENTRADAS: 15, PRODUTO: 'A', FORNECEDOR: 'X' },
            { NROEMPRESA: 1, SEQPRODUTO: 11, QTD: 0, CUSTO: 4, ENTRADAS: 0, PRODUTO: 'B' },
            { NROEMPRESA: 1, SEQPRODUTO: 12, QTD: 0, CUSTO: 0, ENTRADAS: 0, PRODUTO: 'C' },
        ]);
        const comp = compareDates(h1, h2);
        expect(comp.map(r => r.product)).toEqual([10, 11]);
        expect(comp[0]).toMatchObject({ v1: 20, v2: 60, dv: 40, effQty: 20, effCost: 20, entriesValue: 45, supplier: 'X' });
        expect(comp[1]).toMatchObject({ c1: 4, c2: 4, v1: 20, v2: 0 });
    });
});

describe('stockSummary', () => {
    test('frase do total e um tópico por situação', () => {
        const items = classify([row({ SEQPRODUTO: 1, ESTQ: -5, RECEITA: 'Produzido' }), row({ SEQPRODUTO: 5, ESTQ: 1000, VDADIA: 1 })]);
        const { lead, topics } = stockSummary(items, LIM);
        expect(lead).toBe('O estoque analisado vale R$ 3,0 mil a preço de custo, em 1 itens com saldo, o que cobre cerca de 333 dias de venda.');
        expect(topics.map(t => t[0])).toEqual([S.EXCESS, S.NEGATIVE]);
        expect(topics[1][1]).toContain('1 produzidos na loja');
    });
});
