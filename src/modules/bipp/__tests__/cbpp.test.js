'use strict';

/**
 * App CBPP do BIPP: valores só como parâmetro, listas fechadas no schema,
 * textos de cada regra e a forma das respostas.
 */

const { validateSchema } = require('../../../middlewares/validate.middleware');
const { cbppQuerySchema, cbppIssuesQuerySchema } = require('../../../schemas/bipp.schema');
const { parseFilters, buildWhere } = require('../application/cbpp/cbpp-filters');
const { CbppUseCases, GROUPS, trendWeeks } = require('../application/cbpp/cbpp.use-cases');
const { ISSUE_RULES, SITUATIONS, wrongRates, isActive, projectRate } = require('../domain/cbpp-issues.rules');

const placeholders = sql => (sql.match(/\?/g) || []).length;
const manifest = { generated_at: '2026-12-28T20:00:00Z', columns: { dim_rfb_status: [] } };
const useCases = query => new CbppUseCases({ query, readManifest: async () => manifest });

describe('CBPP — filtros e schema', () => {
    test('valores entram só como parâmetro', () => {
        const where = buildWhere(parseFilters({ store: '1,22', supplier: '987', date_from: '2026-11-01', date_to: '2026-11-30' }));
        expect(where.sql).not.toMatch(/987|2026/);
        expect(placeholders(where.sql)).toBe(where.params.length);
        expect(where.params).toEqual([1, 22, 987, '2026-11-01', '2026-11-30']);
    });

    test('saída não tem fornecedor e usa a data do movimento', () => {
        const where = buildWhere(parseFilters({ supplier: '987', date_from: '2026-11-01' }), { dateColumn: 'sale_date', supplier: false });
        expect(where.sql).toBe('WHERE sale_date >= CAST(? AS DATE)');
    });

    test('sem filtro, sem WHERE', () => {
        expect(buildWhere(parseFilters({})).sql).toBe('');
    });

    test.each([['store', '1 or 1=1'], ['supplier', '1;drop'], ['date_from', '01/11/2026']])('recusa %s=%s', (field, value) => {
        expect(validateSchema({ [field]: value }, cbppQuerySchema).length).toBeGreaterThan(0);
    });

    test('detalhe: regra, origem e agrupamento de lista fechada', () => {
        const ok = { rule: 'soda_reduced', source: 'entry' };
        expect(validateSchema({ ...ok, group: 'store', q: "D'água 100%", page: '2' }, cbppIssuesQuerySchema)).toHaveLength(0);
        expect(validateSchema({ source: 'entry' }, cbppIssuesQuerySchema).length).toBeGreaterThan(0);
        expect(validateSchema({ ...ok, rule: 'outra' }, cbppIssuesQuerySchema).length).toBeGreaterThan(0);
        expect(validateSchema({ ...ok, group: 'cbs' }, cbppIssuesQuerySchema).length).toBeGreaterThan(0);
        expect(validateSchema({ ...ok, page: '0' }, cbppIssuesQuerySchema).length).toBeGreaterThan(0);
    });
});

describe('CBPP — regras', () => {
    test('toda regra tem título, área, explicação e situação conhecida', () => {
        for (const rule of Object.values(ISSUE_RULES)) {
            expect(rule.title && rule.area && rule.evidence && rule.headline && rule.why && rule.question).toBeTruthy();
            expect(SITUATIONS).toContain(rule.situation);
        }
    });

    test('alíquota de 2027 em 0,90 vira alerta com prazo em 31/12', () => {
        const rates = [
            { rate_id: 1, rate: 0.9, expected_rate: 0.9, valid_from: '2025-01-01' },
            { rate_id: 11201, rate: 0.9, expected_rate: 10.4, valid_from: '2027-01-01' },
            { rate_id: 9, rate: 1, expected_rate: null, valid_from: '2030-01-01' },
        ];
        expect(wrongRates(rates)).toEqual([{ ...rates[1], due_date: '2026-12-31' }]);
        expect(wrongRates([{ ...rates[1], rate: 10.4 }])).toEqual([]);
    });

    test('parou = 14 dias sem caso novo', () => {
        expect(isActive('2026-12-14', '2026-12-27')).toBe(true);
        expect(isActive('2026-12-13', '2026-12-27')).toBe(false);
    });

    test('simulação da alíquota só antes da vigência e com saídas', () => {
        const now = { rate: 0.9, valid_from: '2025-01-01', valid_to: '2026-12-31' };
        const wrong = { rate: 0.9, expected_rate: 10.4, valid_from: '2027-01-01', valid_to: '2027-12-31' };
        const out = projectRate(900, '2026-11-30', wrong, [now, wrong]);
        expect(out.registered).toBeCloseTo(900);
        expect(out.expected).toBeCloseTo(10400);
        expect(projectRate(900, '2027-01-10', wrong, [now, wrong])).toBeNull();
        expect(projectRate(0, '2026-11-30', wrong, [now, wrong])).toBeNull();
    });
});

describe('CBPP — casos de uso', () => {
    test('resumo junta o texto da regra aos números, na ordem da tela', async () => {
        const query = jest.fn()
            .mockResolvedValueOnce([{ last_date: '2026-12-27' }])
            .mockResolvedValueOnce([{ notes: 2, base: 100, cbs: 0.9 }])
            .mockResolvedValueOnce([{ items: 5, base: 50, cbs: 0.45 }])
            .mockResolvedValueOnce([
                { rule: 'zero_reduction', source: 'entry', items: 9 },
                { rule: 'soda_reduced', source: 'sale', items: 3 },
                { rule: 'soda_reduced', source: 'entry', items: 1 },
                { rule: 'regra_nova', source: 'entry', items: 1 }])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([
                { rule: 'soda_reduced', source: 'entry', last_seen: '2026-12-07' },
                { rule: 'soda_reduced', source: 'sale', last_seen: '2026-12-27' },
                { rule: 'zero_reduction', source: 'entry', last_seen: '2026-12-26' }])
            .mockResolvedValueOnce([{ rule: 'soda_reduced', source: 'entry', week: '2026-12-07', items: 4, base: 10, impact: 2 }]);
        const out = await useCases(query).getSummary(parseFilters({ date_from: '2026-11-01', date_to: '2026-11-30' }));
        /* A última ocorrência não olha o período; a evolução olha as 13 semanas da carga. */
        expect(query.mock.calls[5][1]).toEqual([]);
        expect(query.mock.calls[6][1]).toEqual(['2026-09-28', '2026-12-27']);
        expect(out.issues.map(i => i.active)).toEqual([false, true, true]);
        expect(out.issues[0].trend).toHaveLength(13);
        expect(out.issues[0].trend[10]).toEqual({ week: '2026-12-07', items: 4, base: 10, impact: 2 });
        expect(out.issues[0].trend[12]).toEqual({ week: '2026-12-21', items: 0, base: 0, impact: 0 });
        expect(out.version).toBe(manifest.generated_at);
        expect(out.issues.map(i => [i.rule, i.source])).toEqual([
            ['soda_reduced', 'entry'], ['soda_reduced', 'sale'], ['zero_reduction', 'entry']]);
        expect(out.issues[0].title).toBe(ISSUE_RULES.soda_reduced.title);
        expect(out.sale.cbs).toBe(0.45);
    });

    const RFB = [
        { api: 'creditos', environment: 'producao', covered_from: '2026-12-01', settled_until: '2026-12-18', last_capture: '2026-12-28T07:00:00Z' },
        { api: 'debitos', environment: 'producao', covered_from: '2026-12-01', settled_until: '2026-12-18', last_capture: '2026-12-28T07:00:00Z' }];

    test('comparação: toda regra tem texto para leigo ou é da Receita, e o esperado sai do SQL certo', () => {
        const { ISSUE_RULES, expectedCbsSql } = require('../domain/cbpp-issues.rules');
        for (const [code, rule] of Object.entries(ISSUE_RULES)) {
            if (!rule.per_note) expect([code, Boolean(rule.explain), rule.outcomes?.length]).toEqual([code, true, 2]);
            if (rule.compare) expect([code, typeof rule.expected_label]).toEqual([code, 'string']);
        }
        expect(expectedCbsSql(true)).toContain("WHEN 'drink_reduced' THEN base * rate / 100");
        expect(expectedCbsSql(true)).toContain("WHEN 'transfer_taxed' THEN 0");
        expect(expectedCbsSql(true)).toContain("WHEN 'rfb_less' THEN coalesce(rfb_cbs, 0)");
        expect(expectedCbsSql(true)).toContain("WHEN 'no_scenario' THEN cbs + impact");
        expect(expectedCbsSql(true)).not.toContain('rfb_denied');
        expect(expectedCbsSql(false)).not.toContain('rfb_cbs');
    });

    test('cClassTrib: pares Consinco × fornecedor sem transferências; mart antigo devolve null', async () => {
        const query = jest.fn().mockResolvedValue([]);
        const columns = { dim_rfb_status: [], fact_issues: ['expected_base', 'cclasstrib', 'supplier_cclasstrib', 'supplier_simples'].map(name => ({ name })) };
        const uc = new CbppUseCases({ query, readManifest: async () => ({ generated_at: 'x', columns }) });
        const out = await uc.getIssues(parseFilters({ store: '1' }), { rule: 'no_scenario', source: 'entry', group: 'product', q: 'a' });
        expect(out.codes).toEqual([]);
        const [sql, params] = query.mock.calls[2];
        expect(sql).toMatch(/NOT \(source = 'entry' AND cgo IN/);
        expect(placeholders(sql)).toBe(params.length);
        expect((await useCases(query).getIssues(parseFilters({}), { rule: 'no_scenario', source: 'entry' })).codes).toBeNull();
    });

    test('mart anterior à Receita continua funcionando', async () => {
        const query = jest.fn().mockResolvedValue([]);
        const uc = new CbppUseCases({ query, readManifest: async () => ({ generated_at: 'x', columns: {} }) });
        expect((await uc.getSummary(parseFilters({}))).rfb).toBeNull();
        await uc.getIssues(parseFilters({}), { rule: 'soda_reduced', source: 'entry' });
        await uc.getIssues(parseFilters({}), { rule: 'soda_reduced', source: 'entry', group: 'store' });
        const sql = query.mock.calls.map(c => c[0]).join(' ');
        expect(sql).not.toMatch(/dim_rfb|fact_rfb|sum\(rfb_cbs\)|sum\(expected_base\)/);
    });

    test('Receita: sem consulta ainda, null', async () => {
        expect(await useCases(jest.fn().mockResolvedValue([])).getRfb(parseFilters({}))).toBeNull();
    });

    test('Receita: saídas só nos dias fechados e nas lojas da credencial', async () => {
        const query = jest.fn(async (sql) => (sql.includes('dim_rfb_status') ? RFB
            : sql.includes('fact_rfb_notes') ? [{ status: 'match', notes: 3, cbs: 9, rfb_cbs: 9 }]
                : sql.includes('fact_rfb_sales') ? [{ cbs: 80, documents: 7 }] : [{ cbs: 100 }]));
        const out = await useCases(query).getRfb(parseFilters({ store: '1', date_from: '2026-11-15', date_to: '2026-12-27' }));
        expect(out).toMatchObject({ environment: 'producao', stale: false, notes: [{ status: 'match', notes: 3 }],
            sale: { from: '2026-12-01', to: '2026-12-18', cbs: 100, rfb_cbs: 80, documents: 7 } });
        const ours = query.mock.calls.find(([sql]) => sql.includes('fact_sales'));
        expect(ours[0]).toContain('in_rfb');
        expect(ours[1]).toEqual([1, '2026-12-01', '2026-12-18']);
        /* Período anterior à cobertura, ou fornecedor escolhido: sem comparação de saídas. */
        expect((await useCases(query).getRfb(parseFilters({ date_from: '2026-11-01', date_to: '2026-11-30' }))).sale).toBeNull();
        expect((await useCases(query).getRfb(parseFilters({ supplier: '5' }))).sale).toBeNull();
    });

    test('Receita: consulta parada há mais de 48 horas fica marcada, e o caso não vira "parou" por isso', async () => {
        const old = RFB.map(s => ({ ...s, settled_until: '2026-12-01', last_capture: '2026-12-11T07:00:00Z' }));
        const query = jest.fn(async (sql) => {
            if (sql.includes('dim_rfb_status')) return old;
            if (sql.includes('fact_issues')) return sql.includes('last_seen') ? [{ rule: 'rfb_missing', source: 'entry', last_seen: '2026-11-30' }]
                : sql.includes('AS week') ? [] : [{ rule: 'rfb_missing', source: 'entry', last_date: '2026-11-30' }];
            return sql.includes('max(sale_date)') ? [{ last_date: '2026-12-27' }] : [];
        });
        const out = await useCases(query).getSummary(parseFilters({ supplier: '5' }));
        expect(out.rfb.stale).toBe(true);
        expect(out.issues[0]).toMatchObject({ rule: 'rfb_missing', active: true, per_note: true });
    });

    test('semanas começam na segunda, também quando a carga termina no domingo ou na segunda', () => {
        expect(trendWeeks('2026-12-27').at(-1)).toBe('2026-12-21');
        expect(trendWeeks('2026-12-28').at(-1)).toBe('2026-12-28');
    });

    test('com fornecedor, as saídas saem do recorte', async () => {
        const query = jest.fn().mockResolvedValue([]);
        expect((await useCases(query).getSummary(parseFilters({ supplier: '5' }))).sale).toBeNull();
    });

    test('detalhe: busca sem acento só como parâmetro e página com "tem mais"', async () => {
        const query = jest.fn()
            .mockResolvedValueOnce([{ item: 1 }, { item: 2 }, { item: 3 }])
            .mockResolvedValueOnce([{ rows: 5 }]);
        const out = await useCases(query).getIssues(parseFilters({ store: '1' }),
            { rule: 'soda_reduced', source: 'entry', q: 'Guaraná', page: '2', page_size: '2' });
        const [sql, params] = query.mock.calls[0];
        expect(sql).not.toMatch(/guaran/i);
        expect(params).toEqual(['soda_reduced', 'entry', 1, 'guarana', 3, 2]);
        expect(placeholders(sql)).toBe(params.length);
        expect(out.rows).toHaveLength(2);
        expect(out.has_more).toBe(true);
    });

    test.each(Object.keys(GROUPS))('detalhe agrupado por %s', async (group) => {
        const query = jest.fn().mockResolvedValue([]);
        const out = await useCases(query).getIssues(parseFilters({}), { rule: 'soda_reduced', source: 'entry', group });
        expect(query.mock.calls[0][0]).toContain(`GROUP BY ${GROUPS[group].key}`);
        /* O total de linhas é o de grupos, não o de itens. */
        expect(query.mock.calls[1][0]).toContain(`count(DISTINCT ${GROUPS[group].key}) AS rows`);
        expect(out).toMatchObject({ group, page: 1, page_size: 50, has_more: false });
    });

    test('sem mart publicado, devolve version null', async () => {
        const uc = new CbppUseCases({ query: jest.fn(), readManifest: async () => null });
        expect(await uc.getSummary(parseFilters({}))).toEqual({ version: null });
    });
});

describe('CBPP — Consinco e Protheus na mesma tela', () => {
    const column = name => ({ name });
    const both = { generated_at: 'y', columns: { fact_sales: [column('origin')], fact_issues: [column('origin'), column('product_code')] } };
    const uc = (query, mf = both) => new CbppUseCases({ query, readManifest: async () => mf });
    const sql = query => query.mock.calls.map(([text]) => text).join(' ');

    test('sistema é lista fechada e entra só como parâmetro', () => {
        expect(validateSchema({ origin: 'protheus' }, cbppQuerySchema)).toHaveLength(0);
        expect(validateSchema({ origin: 'outro' }, cbppQuerySchema).length).toBeGreaterThan(0);
        const where = buildWhere(parseFilters({ origin: 'protheus', store: '10102' }));
        expect(where).toEqual({ conds: ['origin = ?', 'store_id IN (?)'], params: ['protheus', 10102], sql: 'WHERE origin = ? AND store_id IN (?)' });
    });

    test('mart anterior ao Protheus: a escolha é ignorada e nenhuma consulta cita a coluna', async () => {
        const query = jest.fn().mockResolvedValue([]);
        const old = uc(query, { generated_at: 'x', columns: {} });
        await old.getSummary(parseFilters({ origin: 'protheus' }));
        await old.getFilters();
        expect(sql(query)).not.toMatch(/\borigin\b/);
        await old.getIssues(parseFilters({ origin: 'protheus' }), { rule: 'no_scenario', source: 'entry' });
        expect(sql(query)).not.toContain('origin = ?');
    });

    test('cada sistema simula com as próprias saídas e a própria alíquota', async () => {
        const rates = ['consinco', 'protheus'].flatMap(origin => [
            { origin, rate_id: 1, rate: 0.9, expected_rate: 0.9, valid_from: '2026-01-01', valid_to: '2026-12-31' },
            { origin, rate_id: 2, rate: 0.9, expected_rate: 10.4, valid_from: '2027-01-01', valid_to: '2027-12-31' }]);
        const query = jest.fn(async (text) => {
            if (text.includes('FROM cbpp.dim_rate')) return rates;
            if (text.includes('consinco_cbs')) return [{ items: 2, base: 300, cbs: 27, consinco_cbs: 18, protheus_cbs: 9 }];
            if (text.includes('AS last_date FROM cbpp.fact_sales')) return [{ last_date: '2026-12-30' }];
            return [];
        });
        const out = await uc(query).getSummary(parseFilters({ date_to: '2026-12-30' }));
        expect(out.wrong_rates.map(r => [r.origin, Math.round(r.projection.expected)])).toEqual([['consinco', 208], ['protheus', 104]]);
        const one = await uc(query).getSummary(parseFilters({ origin: 'protheus', date_to: '2026-12-30' }));
        expect(one.wrong_rates.map(r => r.origin)).toEqual(['protheus']);
    });

    test('a validação do cClassTrib deixa o Protheus de fora: lá não há o XML do fornecedor', async () => {
        const query = jest.fn().mockResolvedValue([]);
        await uc(query).getIssues(parseFilters({}), { rule: 'no_scenario', source: 'entry' });
        expect(query.mock.calls[2][0]).toContain("origin IS DISTINCT FROM 'protheus'");
    });
});
