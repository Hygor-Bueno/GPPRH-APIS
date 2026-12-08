/**
 * Montagem do SQL do ACPP — sem banco. Garante binds no lugar de texto do
 * usuário, lista fechada de dimensões e a trava de servidor.
 */

const {
    buildProfitabilityQuery, buildProductSearchQuery, buildSupplierSearchQuery, buildStockQuery, buildCategoryTreeQuery,
    buildReportSalesQuery, buildReportB2bQuery, buildReportVerbasQuery,
} = require('../acpp.oracle.queries');
const { isExpectedHost, isCallTimeout } = require('../acpp.oracle.connection');

const BASE = {
    stores: [1, 2], period: { start: '2026-11-01', end: '2026-11-10' }, base: null,
    segments: [1, 6, 7], cgos: [111, 518], baseCategories: [1, 7], groupBy: 'total', source: 'dw',
};

describe('buildProfitabilityQuery', () => {
    test('datas vão como bind, nunca no texto', () => {
        const { sql, binds } = buildProfitabilityQuery({ ...BASE, base: { start: '2026-10-01', end: '2026-10-10' } });
        expect(binds).toEqual({ p_start: '2026-11-01', p_end: '2026-11-10', b_start: '2026-10-01', b_end: '2026-10-10' });
        expect(sql).not.toMatch(/2026-1[01]-/);
        expect(sql).toMatch(/from consinco\.dwv_baseabcvenda b/);
    });

    test('GROUP BY sem bind variable (evita ORA-00979)', () => {
        const { sql } = buildProfitabilityQuery({ ...BASE, groupBy: 'product', base: { start: '2026-10-01', end: '2026-10-10' } });
        const groupBy = sql.slice(sql.lastIndexOf('group by'));
        expect(groupBy).toBe('group by per, gkey');
    });

    test('critérios do relatório e filtros entram como listas de inteiros', () => {
        const { sql } = buildProfitabilityQuery({ ...BASE, products: [10, 20], buyers: [3], suppliers: [99], categories: [55] });
        expect(sql).toMatch(/b\.nroempresa in \(1,2\)/);
        expect(sql).toMatch(/b\.nrosegmento in \(1,6,7\)/);
        expect(sql).toMatch(/b\.codgeraloper in \(111,518\)/);
        expect(sql).toMatch(/fc\.s1 in \(1,7\)/);
        expect(sql).toMatch(/b\.seqproduto in \(10,20\)/);
        expect(sql).toMatch(/fd\.seqcomprador in \(3\)/);
        expect(sql).toMatch(/b\.seqfornecedorprincipal in \(99\)/);
        expect(sql).toMatch(/a\.seqcategoria in \(55\)/);
    });

    test('hoje vem da base produção, com a data como bind', () => {
        const { sql, binds } = buildProfitabilityQuery({ ...BASE, source: 'today', today: '2026-12-08' });
        expect(binds.d_today).toBe('2026-12-08');
        expect(sql).toMatch(/consinco\.etlv_basevenda/);
        expect(sql).not.toMatch(/dwv_baseabcvenda/);
    });

    test('fornecedor junta o cadastro de pessoa; canal usa os CGOs das constantes', () => {
        expect(buildProfitabilityQuery({ ...BASE, groupBy: 'supplier' }).sql).toMatch(/left join consinco\.ge_pessoa pf/);
        expect(buildProfitabilityQuery({ ...BASE, groupBy: 'channel' }).sql).toMatch(/in \(531\) then 'ifood'/);
    });

    test('dimensão fora da lista é recusada', () => {
        expect(() => buildProfitabilityQuery({ ...BASE, groupBy: 'x; drop table' })).toThrow(/group_by/);
    });

    test('lista de códigos só deixa inteiro entrar no texto', () => {
        // buildIntList usa parseInt: o lixo depois do número é descartado, nunca concatenado.
        const { sql } = buildProfitabilityQuery({ ...BASE, products: ['1) or (1=1'] });
        expect(sql).toMatch(/b\.seqproduto in \(1\)/);
        expect(sql).not.toMatch(/1=1/);
        expect(() => buildProfitabilityQuery({ ...BASE, products: ['abc'] })).toThrow(/inteiros/);
    });
});

describe('buscas', () => {
    test('produto: texto do usuário só em bind; tipos de código de lista fechada', () => {
        const { sql, binds } = buildProductSearchQuery({
            usePlu: false, plu: -1, code: "x' or '1'='1", codeTypes: ['E', "Z'"], useDescription: true, pattern: '%COCA%',
        });
        expect(sql).not.toMatch(/or '1'='1/);
        expect(sql).toMatch(/c\.tipcodigo in \('E'\)/);
        expect(binds).toMatchObject({ use_plu: 0, use_desc: 1, pattern: '%COCA%' });
    });

    test('fornecedor por código também procura pelo nome', () => {
        const { sql, binds } = buildSupplierSearchQuery({ pattern: '%123%', code: 123, limit: 20 });
        expect(sql).toMatch(/p\.seqpessoa = :code or/);
        expect(binds).toEqual({ pattern: '%123%', code: 123, max_rows: 20 });
        expect(buildSupplierSearchQuery({ pattern: '%A%', code: null, limit: 5 }).binds).not.toHaveProperty('code');
    });

    test('árvore de categorias parte dos departamentos do relatório', () => {
        const { sql, binds } = buildCategoryTreeQuery([1, 7], 1);
        expect(sql).toMatch(/START WITH seqcategoria IN \(1,7\)/);
        expect(binds).toEqual({ division: 1 });
    });

    test('estoque: fornecedor filtra por fora; divisão como bind', () => {
        const { sql, binds } = buildStockQuery({ stores: [1], baseCategories: [1], division: 1, suppliers: [9] });
        expect(sql).toMatch(/where x\.seqfornec in \(9\)/);
        expect(binds).toEqual({ division: 1 });
    });
});

describe('trava de servidor', () => {
    test('só aceita o servidor esperado (com ou sem domínio)', () => {
        expect(isExpectedHost('srvora01', 'srvora01')).toBe(true);
        expect(isExpectedHost('SRVORA01.pegpese.local', 'srvora01')).toBe(true);
        expect(isExpectedHost('srvora02', 'srvora01')).toBe(false);
        expect(isExpectedHost('srvora011', 'srvora01')).toBe(false);
        expect(isExpectedHost(null, 'srvora01')).toBe(false);
    });
    test('sem servidor esperado (trava desligada) aceita qualquer um', () => {
        expect(isExpectedHost('srvora02', null)).toBe(true);
    });
});

describe('relatório de Lucratividade (worker)', () => {
    const REPORT = {
        stores: [1, 2], p1: { start: '2026-10-01', end: '2026-10-10' }, p2: { start: '2026-11-01', end: '2026-11-10' },
        segments: [1, 6, 7], cgos: [111, 518], baseCategories: [1, 7], source: 'dw',
    };
    const BINDS = { p1_start: '2026-10-01', p1_end: '2026-10-10', p2_start: '2026-11-01', p2_end: '2026-11-10' };

    test('vendas: datas por bind e GROUP BY sem bind (evita ORA-00979)', () => {
        const { sql, binds } = buildReportSalesQuery(REPORT);
        expect(binds).toEqual(BINDS);
        expect(sql).not.toMatch(/2026-1[01]-/);
        expect(sql.slice(sql.lastIndexOf('group by'))).toBe('group by per, venc, cgo, n1, n2, n3, seqproduto, promo');
        expect(sql).toMatch(/from consinco\.dwv_baseabcvenda b/);
        expect(sql).toMatch(/consinco\.map_prodcodigovencimento/);
        expect(sql).toMatch(/regexp_like\(upper\(promocao\), 'VENC\|VCTO/);
    });

    test('vendas: filtros opcionais como listas de inteiros', () => {
        const { sql } = buildReportSalesQuery({ ...REPORT, buyers: [3], products: [10, 11], suppliers: [99], categories: [1405] });
        expect(sql).toMatch(/fd\.seqcomprador in \(3\)/);
        expect(sql).toMatch(/b\.seqproduto in \(10,\s?11\)/);
        expect(sql).toMatch(/b\.seqfornecedorprincipal in \(99\)/);
        expect(sql).toMatch(/a\.seqcategoria in \(1405\)/);
        expect(sql).toMatch(/codgeraloper in \(111,\s?518\)/);
    });

    test('hoje vem da base produção com o bind d_today', () => {
        const { sql, binds } = buildReportSalesQuery({ ...REPORT, source: 'today', today: '2026-11-10' });
        expect(binds.d_today).toBe('2026-11-10');
        expect(sql).toMatch(/consinco\.etlv_basevenda/);
        expect(sql).not.toMatch(/dwv_baseabcvenda/);
    });

    test('B2B: só CGO 518/529, comprador restringe, produto só marca na_analise', () => {
        const { sql, binds } = buildReportB2bQuery({ ...REPORT, buyers: [3], products: [10] });
        expect(binds).toEqual(BINDS);
        expect(sql).toMatch(/codgeraloper in \(518,\s?529\) and fd\.seqcomprador in \(3\)/);
        expect(sql).toMatch(/then 'S' else 'N' end na_analise/);
        expect(sql.slice(sql.lastIndexOf('group by'))).toBe('group by per, seqcliente, n1, na_analise');
    });

    test('verbas sell out por período e produto', () => {
        const { sql, binds } = buildReportVerbasQuery(REPORT);
        expect(binds).toEqual(BINDS);
        expect(sql).toMatch(/consinco\.mrl_lecustoverba/);
        expect(sql).toMatch(/having sum\(vlr\) <> 0/);
    });
});

describe('tempo máximo da consulta', () => {
    test('reconhece o NJS-123 do node-oracledb 6 e os códigos antigos', () => {
        // Formato real do log de 08/12/2026: code NJS-123, errorNum 0.
        expect(isCallTimeout({ code: 'NJS-123', errorNum: 0, message: 'NJS-123: call timeout of 120000 ms exceeded' })).toBe(true);
        expect(isCallTimeout({ code: 'DPI-1067' })).toBe(true);
        expect(isCallTimeout({ errorNum: 3156 })).toBe(true);
        expect(isCallTimeout({ message: 'DPI-1067: call timeout ... ORA-03156: OCI call timed out' })).toBe(true);
        expect(isCallTimeout({ code: 'ORA-00942', errorNum: 942, message: 'ORA-00942: table or view does not exist' })).toBe(false);
        expect(isCallTimeout(null)).toBe(false);
    });
});
