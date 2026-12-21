'use strict';

/**
 * App ACPP do BIPP: lista branca da tabela dinâmica, filtros só como
 * parâmetro, lojas da análise por padrão e a forma dos KPIs.
 */

const { validateSchema } = require('../../../middlewares/validate.middleware');
const { acppSummaryQuerySchema, acppPivotQuerySchema } = require('../../../schemas/bipp.schema');
const { parseFilters, buildWhere } = require('../application/acpp/acpp-filters');
const { resolveLevels, levelSelect } = require('../application/acpp/acpp-pivot');
const { AcppUseCases, margin } = require('../application/acpp/acpp.use-cases');

const placeholders = sql => (sql.match(/\?/g) || []).length;

describe('ACPP — filtros', () => {
    test('sem loja, usa as lojas da análise (como o /acpp/profitability)', () => {
        const where = buildWhere(parseFilters({}));
        expect(where.sql).toContain('in_analysis');
        expect(where.params).toEqual([]);
    });

    test('valores entram só como parâmetro', () => {
        const where = buildWhere(parseFilters({
            store: '1,2', channel: 'pdv,b2b', cat1: '1405', date_from: '2026-12-01', date_to: '2026-12-15', promo: 's',
        }));
        expect(where.sql).not.toContain('1405');
        expect(where.sql).not.toContain('pdv');
        expect(where.sql).not.toContain('2026-12-01');
        expect(where.sql).toContain('is_promo');
        expect(where.sql).not.toContain('in_analysis');
        expect(placeholders(where.sql)).toBe(where.params.length);
        expect(where.params).toEqual([1, 2, 'pdv', 'b2b', 1405, '2026-12-01', '2026-12-15']);
    });

    test('período base troca o período da tela', () => {
        const where = buildWhere(parseFilters({ year: '2026', date_from: '2026-12-01' }), {
            period: { from: '2026-11-01', to: '2026-11-15' },
        });
        expect(where.params).toEqual(['2026-11-01', '2026-11-15']);
        expect(where.sql).not.toContain('"year"');
    });
});

describe('ACPP — schema', () => {
    test('aceita filtros válidos', () => {
        expect(validateSchema({ store: '1,2', channel: 'pdv,ifood', date_from: '2026-12-01', base_from: '2026-11-01' },
            acppSummaryQuerySchema)).toHaveLength(0);
    });

    test.each([
        ['channel', 'pdv;drop'],
        ['store', '1 or 1=1'],
        ['date_from', '01/12/2026'],
        ['promo', 'X'],
    ])('recusa %s=%s', (field, value) => {
        expect(validateSchema({ [field]: value }, acppSummaryQuerySchema).length).toBeGreaterThan(0);
    });

    test('dims exige formato de nome', () => {
        expect(validateSchema({ dims: 'cat1,cat2' }, acppPivotQuerySchema)).toHaveLength(0);
        expect(validateSchema({ dims: 'cat1;select' }, acppPivotQuerySchema).length).toBeGreaterThan(0);
    });
});

describe('ACPP — tabela dinâmica', () => {
    test('só níveis da lista branca', () => {
        expect(resolveLevels('cat1,cat2,product').map(l => l.id)).toEqual(['cat1', 'cat2', 'product']);
        expect(() => resolveLevels('sales')).toThrow(/desconhecido/);
        expect(() => resolveLevels('cat1,cat1')).toThrow(/repetido/);
        expect(() => resolveLevels('cat1,cat2,cat3,product,store,channel,year')).toThrow(/1 a 6/);
    });

    test('categoria nível 2 tem o rótulo do ACPP (DEPARTAMENTO > CATEGORIA)', () => {
        const sql = levelSelect(resolveLevels('cat2'), 50000);
        expect(sql).toContain("concat_ws(' > ', cat1_name, cat2_name)");
        expect(sql).toContain('sum(profit)');
    });
});

describe('ACPP — casos de uso', () => {
    const manifest = { generated_at: '2026-12-16T20:39:54Z' };

    test('KPIs com margem e variação contra o período base', async () => {
        const query = jest.fn()
            .mockResolvedValueOnce([{ qty: 10, sales: 1000, net_cost: 500, taxes: 200, profit: 250, promo_sales: 100, expense: 0, products: 3 }])
            .mockResolvedValueOnce([{ qty: 8, sales: 800, net_cost: 400, taxes: 160, profit: 160, promo_sales: 0, expense: 0, products: 2 }]);
        const uc = new AcppUseCases({ query, readManifest: async () => manifest });
        const out = await uc.getSummary(parseFilters({}), { from: '2026-11-01', to: '2026-11-15' });
        expect(out.version).toBe(manifest.generated_at);
        expect(out.period.margin_pct).toBe(25);
        expect(out.base.margin_pct).toBe(20);
        expect(out.change).toEqual({ sales_pct: 25, profit_pct: 56.25, qty_pct: 25, margin_pp: 5 });
    });

    test('sem mart publicado, devolve version null', async () => {
        const uc = new AcppUseCases({ query: jest.fn(), readManifest: async () => null });
        expect(await uc.getPivot(parseFilters({}), 'cat1')).toEqual({ version: null });
    });

    test('margem de venda simbólica não é calculada', () => {
        expect(margin(10, 0.5)).toBeNull();
        expect(margin(25, 100)).toBe(25);
    });
});
