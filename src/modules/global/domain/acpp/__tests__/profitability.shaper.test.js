/**
 * Lucratividade: soma DW + hoje, totais que fecham, grupos e "others".
 */

const { toProfitabilityResult, mergeRows, periodTotals } = require('../profitability.shaper');

const row = (per, key, sales, profit, extra = {}) => ({
    PER: per, GKEY: key, GNAME: extra.name ?? null, QTY: extra.qty ?? 1, SALES: sales, NET_COST: sales - profit,
    TAXES: 0, PROFIT: profit, PROMO_SALES: 0, EXPENSE: 0, DOCS: extra.docs ?? 1,
});

const ctx = (over = {}) => ({
    storesLabel: 'Todas as lojas', periodLabel: 'P', basePeriodLabel: null, groupBy: 'total',
    orderBy: 'sales', order: 'desc', limit: 15, criteria: 'c', ...over,
});

describe('mergeRows — DW (até ontem) + base produção (hoje) na mesma chave', () => {
    test('soma as duas fontes e mantém o primeiro nome', () => {
        const m = mergeRows([row('P', 10, 100, 30, { name: 'ARROZ  5KG' }), row('P', 10, 50, 10, { name: null })]);
        const g = m.get('P|10');
        expect(g.SALES).toBe(150);
        expect(g.PROFIT).toBe(40);
        expect(g.name).toBe('ARROZ 5KG');
    });
    test('chave numérica e texto viram a mesma chave', () => {
        const m = mergeRows([row('P', 10, 1, 1), row('P', '10', 1, 1)]);
        expect(m.size).toBe(1);
    });
});

describe('toProfitabilityResult', () => {
    test('total com período base e variação', () => {
        const r = toProfitabilityResult(
            [row('P', null, 1000, 346), row('B', null, 800, 275.6)],
            ctx({ basePeriodLabel: 'B' }),
        );
        expect(r.totals.period).toMatchObject({ sales: 1000, profit: 346, margin_pct: 34.6 });
        expect(r.totals.base).toMatchObject({ sales: 800, profit: 275.6, margin_pct: 34.45 });
        expect(r.change).toEqual({ margin_pp: 0.15, profit: 70.4, sales_pct: 25 });
        expect(r.groups).toBeUndefined();
    });

    test('sem venda no período avisa', () => {
        expect(toProfitabilityResult([], ctx()).warning).toMatch(/Nenhuma venda/);
    });

    test('grupos cortados no limite + others: os totais fecham', () => {
        const rows = [1, 2, 3, 4, 5].map(k => row('P', k, k * 100, k * 10, { name: `P${k}` }));
        const r = toProfitabilityResult(rows, ctx({ groupBy: 'product', limit: 2 }));
        expect(r.total_groups).toBe(5);
        expect(r.groups.map(g => g.id)).toEqual([5, 4]);
        expect(r.others).toMatchObject({ groups: 3, sales: 600, profit: 60, margin_pct: 10 });
        const sum = r.groups.reduce((s, g) => s + g.sales, 0) + r.others.sales;
        expect(sum).toBe(r.totals.period.sales);
    });

    test('margem de grupo com venda simbólica (< R$ 1) é null e vai para o fim', () => {
        const r = toProfitabilityResult(
            [row('P', 1, 0.5, 0.4), row('P', 2, 100, 5), row('P', 3, 100, 50)],
            ctx({ groupBy: 'product', orderBy: 'margin' }),
        );
        expect(r.groups.map(g => g.id)).toEqual([3, 2, 1]);
        expect(r.groups[2].margin_pct).toBeNull();
    });

    test('ordenação crescente e por variação', () => {
        const rows = [row('P', 1, 100, 10), row('B', 1, 100, 30), row('P', 2, 100, 20), row('B', 2, 100, 10)];
        const r = toProfitabilityResult(rows, ctx({ groupBy: 'product', orderBy: 'profit_change', order: 'asc', basePeriodLabel: 'B' }));
        expect(r.groups.map(g => [g.id, g.profit_change])).toEqual([[1, -20], [2, 10]]);
        expect(r.groups[0].margin_change_pp).toBe(-20);
    });

    test('mês/dia por venda sai em ordem cronológica', () => {
        const rows = [row('P', '2026-11-02', 10, 1), row('P', '2026-11-01', 500, 1), row('P', '2026-11-03', 50, 1)];
        const r = toProfitabilityResult(rows, ctx({ groupBy: 'day' }));
        expect(r.groups.map(g => g.id)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    });

    test('nomes: canal, loja, oferta e grupo sem chave', () => {
        const names = groupBy => toProfitabilityResult(
            [row('P', groupBy === 'channel' ? 'ifood' : groupBy === 'promotion' ? 'S' : 7, 10, 1), row('P', null, 5, 1)],
            ctx({ groupBy, storeNames: new Map([[7, 'LOJA SETE']]) }),
        ).groups.map(g => g.name);
        expect(names('channel')).toEqual(['iFood', '(sem canal)']);
        expect(names('store')).toEqual(['LOJA SETE', '(sem loja)']);
        expect(names('promotion')).toEqual(['Em oferta', 'Preço normal']);
    });

    test('documentos somados', () => {
        expect(periodTotals(mergeRows([row('P', 1, 1, 1, { docs: 3 }), row('P', 2, 1, 1, { docs: 4 })]), 'P').documents).toBe(7);
    });
});
