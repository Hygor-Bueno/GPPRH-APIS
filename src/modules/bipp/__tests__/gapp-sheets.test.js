/**
 * Filtros, cache e casos de uso das pastas do GAPP — DuckDB simulado, nunca o mart real.
 */

const { parseFilters, buildWhere, cacheKey, MAX_PAGE_SIZE } = require('../application/gapp/gapp-filters');
const { createSheetCache } = require('../infrastructure/sheet-cache');
const { GappUseCases } = require('../application/gapp/gapp.use-cases');
const { validateSchema } = require('../../../middlewares/validate.middleware');
const { gappSheetQuerySchema } = require('../../../schemas/bipp.schema');

describe('parseFilters / buildWhere', () => {
    test('sem filtro: sem WHERE e página padrão', () => {
        const f = parseFilters({});
        expect(buildWhere(f, 'asset')).toEqual({ sql: '', params: [] });
        expect(f).toMatchObject({ page: 1, pageSize: 50 });
    });

    test('listas viram IN com placeholders, valores só em params', () => {
        const f = parseFilters({ store: '1,4', class: '7', status: 'ativo', plate: 'abc1d23' });
        const w = buildWhere(f, 'asset');
        expect(w.sql).toBe('WHERE unit_id IN (?, ?) AND id_active_class IN (?) AND upper(license_plates) IN (?) AND status_active = ?');
        expect(w.params).toEqual([1, 4, 7, 'ABC1D23', 'ATIVO']);
    });

    test('período: compra na pasta de ativo, despesa nas de despesa', () => {
        const f = parseFilters({ year: '2025,2026', month: '3', date_from: '2026-01-01' });
        expect(buildWhere(f, 'asset').sql).toContain('purchase_year IN (?, ?) AND purchase_month IN (?) AND date_purchase >= CAST(? AS DATE)');
        expect(buildWhere(f, 'expense').sql).toContain('exp_year IN (?, ?) AND exp_month IN (?) AND exp_date >= CAST(? AS DATE)');
    });

    test('ignorePeriod tira só o período; condição fixa vem primeiro', () => {
        const f = parseFilters({ year: '2026', store: '2' });
        const w = buildWhere(f, 'expense', { ignorePeriod: true, fixed: ['exp_type_id_fk = 1'] });
        expect(w).toEqual({ sql: 'WHERE exp_type_id_fk = 1 AND unit_id IN (?)', params: [2] });
    });

    test('tipo e motorista só valem nas pastas de despesa', () => {
        const f = parseFilters({ type: '1', driver: '9' });
        expect(buildWhere(f, 'asset').sql).toBe('');
        expect(buildWhere(f, 'expense').params).toEqual([1, 9]);
    });

    test('page_size tem teto', () => {
        expect(parseFilters({ page_size: '999' }).pageSize).toBe(MAX_PAGE_SIZE);
    });

    test('chave do cache muda com o filtro', () => {
        expect(cacheKey(parseFilters({ store: '1' }))).not.toBe(cacheKey(parseFilters({ store: '2' })));
    });
});

describe('schema dos filtros', () => {
    test.each([
        [{ store: '1,2', year: '2026', month: '12', date_from: '2026-01-31', page: '2', page_size: '100' }, 0],
        [{ store: "1) OR 1=1 --" }, 1],
        [{ month: '13' }, 1],
        [{ year: '26' }, 1],
        [{ plate: "ABC'1" }, 1],
        [{ status: 'QUALQUER' }, 1],
        [{ page: '0' }, 1],
    ])('%j → %i erro(s)', (query, errors) => {
        expect(validateSchema({ ...query }, gappSheetQuerySchema)).toHaveLength(errors);
    });
});

describe('createSheetCache', () => {
    test('pedidos iguais simultâneos viram uma consulta', async () => {
        const cache = createSheetCache();
        const fn = jest.fn(async () => 42);
        const [a, b] = await Promise.all([cache.wrap('k', fn), cache.wrap('k', fn)]);
        expect([a, b]).toEqual([42, 42]);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    test('falha não fica no cache', async () => {
        const cache = createSheetCache();
        await expect(cache.wrap('k', async () => { throw new Error('x'); })).rejects.toThrow('x');
        expect(await cache.wrap('k', async () => 1)).toBe(1);
    });

    test('limite de entradas tira a usada há mais tempo', async () => {
        const cache = createSheetCache({ maxEntries: 2 });
        await cache.wrap('a', async () => 1);
        await cache.wrap('b', async () => 2);
        await cache.wrap('a', async () => 0); // acerto: 'a' vira a mais recente
        await cache.wrap('c', async () => 3); // sai 'b'
        expect(cache.size()).toBe(2);
        expect(await cache.wrap('a', async () => 'não')).toBe(1); // 'a' ficou
        const fn = jest.fn(async () => 'b2');
        expect(await cache.wrap('b', fn)).toBe('b2'); // 'b' tinha saído
        expect(fn).toHaveBeenCalledTimes(1);
    });
});

describe('GappUseCases — pastas', () => {
    const setup = (version = 'v1') => {
        const query = jest.fn(async sql => (/count\(\*\)::INTEGER AS total FROM f$/.test(sql.trim()) ? [{ total: 0 }] : [{}]));
        const readManifest = jest.fn(async () => (version ? { generated_at: version } : null));
        let manifestVersion = version;
        readManifest.mockImplementation(async () => (manifestVersion ? { generated_at: manifestVersion } : null));
        const uc = new GappUseCases({ query, readManifest, cache: createSheetCache() });
        return { uc, query, setVersion: v => { manifestVersion = v; } };
    };

    test('sem carga publicada: só version null, sem consultar o mart', async () => {
        const { uc, query } = setup(null);
        expect(await uc.getAssets(parseFilters({}))).toEqual({ version: null });
        expect(query).not.toHaveBeenCalled();
    });

    test('mesmo filtro e mesma versão: cache; versão nova: consulta de novo', async () => {
        const { uc, query, setVersion } = setup();
        await uc.getFines(parseFilters({ store: '1' }));
        const calls = query.mock.calls.length;
        await uc.getFines(parseFilters({ store: '1' }));
        expect(query.mock.calls.length).toBe(calls);
        setVersion('v2');
        const r = await uc.getFines(parseFilters({ store: '1' }));
        expect(query.mock.calls.length).toBe(calls * 2);
        expect(r.version).toBe('v2');
    });

    test('valor do filtro nunca entra no texto do SQL', async () => {
        const { uc, query } = setup();
        await uc.getExpenses(parseFilters({ store: '123456789', plate: 'ZZZ9Z99' }));
        for (const [sql, params] of query.mock.calls) {
            expect(sql).not.toContain('123456789');
            expect(sql).not.toContain('ZZZ9Z99');
            expect((sql.match(/\?/g) || []).length).toBe(params.length);
        }
    });

    test('pasta de combustível fixa o tipo 1 em todas as consultas', async () => {
        const { uc, query } = setup();
        await uc.getFuel(parseFilters({}));
        for (const [sql] of query.mock.calls) expect(sql).toContain('exp_type_id_fk = 1');
    });
});

describe('peças e serviços do lançamento', () => {
    const { gappExpenseItemsQuerySchema } = require('../../../schemas/bipp.schema');

    test('id do lançamento: só inteiro positivo', () => {
        expect(validateSchema({ expense: '694' }, gappExpenseItemsQuerySchema)).toHaveLength(0);
        for (const bad of ['0', '-1', '1.5', '1;drop', '', '12345678901']) {
            expect(validateSchema({ expense: bad }, gappExpenseItemsQuerySchema).length).toBeGreaterThan(0);
        }
    });

    test('id vai em parâmetro, só manutenção, e serviço soma valor × quantidade', async () => {
        const query = jest.fn(async sql => (/description_part/.test(sql) ? [] : [{ value: 100, discount: 5 }]));
        const uc = new GappUseCases({ query, readManifest: async () => ({ generated_at: 'v1' }), cache: createSheetCache() });
        const r = await uc.getExpenseItems(694);
        expect(r).toMatchObject({ expense_id: 694, expense_value: 100, discount: 5, rows: [] });
        for (const [sql, params] of query.mock.calls) {
            expect(sql).not.toContain('694');
            expect(params).toContain(694);
            expect((sql.match(/\?/g) || []).length).toBe(params.length);
        }
        const [itemsSql] = query.mock.calls[0];
        expect(itemsSql).toContain('exp_type_id_fk = 2');
        expect(itemsSql).toMatch(/CASE WHEN dm\.is_service = 1 THEN dm\."value" \* dm\.quantity ELSE dm\."value" END/);
    });
});

describe('tabela dinâmica', () => {
    const { resolveLevels, pivotSelect, MAX_ROWS } = require('../application/gapp/gapp-pivot');

    test('níveis na ordem pedida, só da lista branca', () => {
        expect(resolveLevels('expense', 'type,company,asset_type,asset').map(l => l.id))
            .toEqual(['type', 'company', 'asset_type', 'asset']);
    });

    test.each([
        ['expense', 'type,type'],
        ['expense', 'senha'],
        ['expense', ''],
        ['expense', 'a,b,c,d,e,f,g'],
        ['asset', 'driver'],
        ['qualquer', 'type'],
    ])('%s / %s → 400', (scope, dims) => {
        expect(() => resolveLevels(scope, dims)).toThrow(expect.objectContaining({ statusCode: 400 }));
    });

    test('SQL só com expressões da lista branca e limite de linhas', () => {
        const sql = pivotSelect('expense', resolveLevels('expense', 'type,asset'));
        expect(sql).toContain('CAST(exp_type_id_fk AS VARCHAR) AS k0');
        expect(sql).toContain('CAST(asset_label AS VARCHAR) AS l1');
        expect(sql).toContain(`LIMIT ${MAX_ROWS + 1}`);
    });

    test('lançamento vira nível com chave "id:tipo"', () => {
        const sql = pivotSelect('expense', resolveLevels('expense', 'department,expense'));
        expect(sql).toContain('AS k0');
        expect(sql).toMatch(/concat\(expen_id, ':', exp_type_id_fk\)/);
    });

    test('corta acima do limite e avisa', async () => {
        const rows = Array.from({ length: MAX_ROWS + 1 }, () => ({ value: 1 }));
        const uc = new GappUseCases({
            query: jest.fn(async () => rows),
            readManifest: async () => ({ generated_at: 'v1' }),
        });
        const r = await uc.getPivot(parseFilters({}), { scope: 'expense', dims: 'type' });
        expect(r.truncated).toBe(true);
        expect(r.rows).toHaveLength(MAX_ROWS);
        expect(r.available.map(d => d.id)).toContain('asset_type');
    });
});
