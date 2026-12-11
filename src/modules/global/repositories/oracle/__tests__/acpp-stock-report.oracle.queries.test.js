/**
 * SQL da Análise de Estoque em fila — sem banco. O ponto central é de onde
 * vem cada data: passado no Consinco DW, hoje na base produção.
 */

const {
    buildStockReportItemsQuery, buildStockReportLotsQuery, buildStockReportOtherLocationsQuery, buildStockReportHistoryQuery,
} = require('../acpp-stock-report.oracle.queries');

const SCOPE = { stores: [1, 2], baseCategories: [1, 7], division: 1, categories: null, buyers: null, products: null, suppliers: null };
const TODAY = '2026-12-11';
const binds = sql => [...new Set([...sql.matchAll(/:([a-z][a-z_0-9]*)/g)].map(m => m[1]))].sort();

describe('foto de hoje, lotes e outros locais', () => {
    test('só a base produção, com receita, comprador ativo e fornecedor da rede', () => {
        const { sql, binds: b } = buildStockReportItemsQuery(SCOPE);
        expect(b).toEqual({ division: 1 });
        expect(binds(sql)).toEqual(['division']);
        expect(sql).toContain('consinco.mrl_produtoempresa pe');
        expect(sql).not.toContain('consincodw');
        expect(sql).toMatch(/'Produzido'/);
        expect(sql).toMatch(/'Insumo'/);
        expect(sql).toContain('mc.status comp_status');
        expect(sql).toContain('forn_interno');
        expect(sql).toContain('(nvl(pe.estqloja, 0) <> 0 or nvl(pe.medvdiageral, 0) > 0)');
    });

    test('filtros entram como lista de inteiros; fornecedor é filtrado por fora', () => {
        const { sql } = buildStockReportItemsQuery({ ...SCOPE, buyers: [3], products: [10, 11], suppliers: [99], categories: [55] });
        expect(sql).toContain('fd.seqcomprador in (3)');
        expect(sql).toContain('pe.seqproduto in (10,11)');
        expect(sql).toMatch(/where x\.seqfornec in \(99\)\s*$/);
        expect(sql).toContain('a.seqcategoria in (55)');
        expect(buildStockReportItemsQuery({ ...SCOPE, products: ['1; drop'] }).sql).not.toContain('drop');
        expect(() => buildStockReportItemsQuery({ ...SCOPE, products: ['abc'] })).toThrow();
    });

    test('lotes: cargas liberadas, últimos 24 meses, itens com estoque', () => {
        const { sql } = buildStockReportLotsQuery(SCOPE);
        expect(sql).toContain("r.statuscarga = 'L'");
        expect(sql).toContain('add_months(trunc(sysdate), -24)');
        expect(sql).toContain('nvl(pe.estqloja, 0) > 0');
        expect(binds(sql)).toEqual(['division']);
    });

    test('outros locais: tudo que não é LOJA, com saldo', () => {
        const { sql } = buildStockReportOtherLocationsQuery(SCOPE);
        expect(sql).toContain("l.tiplocal <> 'L' and pl.estoque <> 0");
    });
});

describe('estoque numa data (comparação)', () => {
    test('data passada → DW (fato_estoque), nada da base produção no saldo', () => {
        const { sql, binds: b } = buildStockReportHistoryQuery({ ...SCOPE, date: '2026-11-01', today: TODAY });
        expect(sql).toContain('consincodw.fato_estoque');
        expect(sql).not.toContain('mrl_custodiaemp');
        expect(sql).not.toContain('mrl_prodestoquedia');
        expect(b).toEqual({ division: 1, d_date: '2026-11-01' });
        expect(binds(sql)).toEqual(['d_date', 'division']);
    });

    test('hoje → base produção (estqloja + último custo do dia)', () => {
        const { sql } = buildStockReportHistoryQuery({ ...SCOPE, date: TODAY, today: TODAY });
        expect(sql).not.toContain('fato_estoque');
        expect(sql).toContain('mrl_custodiaemp');
        expect(sql).toContain('nvl(pe.estqloja, 0) qtd');
    });

    test('entradas até hoje: dias passados no DW, só o dia de hoje na produção', () => {
        const { sql, binds: b } = buildStockReportHistoryQuery({ ...SCOPE, date: TODAY, today: TODAY, entriesSince: '2026-11-01' });
        expect(b).toMatchObject({
            e_dw_start: '2026-11-02', e_dw_end: '2026-12-10', e_prod_start: TODAY, e_prod_end: TODAY,
        });
        expect(sql).toContain('consincodw.fato_compra');
        expect(sql).toContain('consincodw.fato_movtoestq');
        expect(sql).toContain('consinco.mrl_prodestoquedia');
        expect(binds(sql)).toEqual(Object.keys(b).sort());
    });

    test('duas datas passadas: entradas só no DW', () => {
        const { sql, binds: b } = buildStockReportHistoryQuery({ ...SCOPE, date: '2026-12-01', today: TODAY, entriesSince: '2026-11-01' });
        expect(b).toMatchObject({ e_dw_start: '2026-11-02', e_dw_end: '2026-12-01' });
        expect(b).not.toHaveProperty('e_prod_start');
        expect(sql).not.toContain('mrl_prodestoquedia');
    });

    test('Data 1 = ontem e Data 2 = hoje: nenhuma entrada no DW, só o dia de hoje', () => {
        const { sql, binds: b } = buildStockReportHistoryQuery({ ...SCOPE, date: TODAY, today: TODAY, entriesSince: '2026-12-10' });
        expect(b).not.toHaveProperty('e_dw_start');
        expect(b).toMatchObject({ e_prod_start: TODAY, e_prod_end: TODAY });
        expect(sql).not.toContain('fato_compra');
    });

    test('sem entriesSince: CTE de entradas vazia', () => {
        const { sql } = buildStockReportHistoryQuery({ ...SCOPE, date: '2026-11-01', today: TODAY });
        expect(sql).toContain('where 1 = 0');
    });
});
