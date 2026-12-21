'use strict';

/**
 * Pivô paginado do ACPP (D17–D23): nível materializado com o total no mesmo
 * GROUP BY, páginas sem buraco nem repetição, ordenação e filtro de rótulo em
 * lista branca (sem SQL), 409 de versão, 422 do teto e modo antigo com
 * `total`. Sem DuckDB: a "consulta" devolve linhas no formato de `levelSelect`.
 */

const { validateSchema } = require('../../../middlewares/validate.middleware');
const { acppPivotQuerySchema, acppPivotExportQuerySchema } = require('../../../schemas/bipp.schema');
const { parseFilters } = require('../application/acpp/acpp-filters');
const {
    resolveLevels, levelSelect, parsePivotOptions, buildLevel, collationKey, MAX_ROWS, NO_LABEL,
} = require('../application/acpp/acpp-pivot');
const { AcppUseCases } = require('../application/acpp/acpp.use-cases');
const { createSheetCache } = require('../infrastructure/sheet-cache');

const MEASURES = ['qty', 'sales', 'net_cost', 'taxes', 'profit', 'promo_sales', 'expense'];
const NAMES = ['VINHO TINTO', 'Água Mineral', 'SUCO DE UVA', 'vinho branco', 'AGUARDENTE'];
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/**
 * Linhas como o DuckDB devolveria para `levelSelect` de 1 nível: o total
 * primeiro (`is_total` 1) e o detalhe. Tem empates de venda, margem nula
 * (venda < R$ 1), rótulo nulo e acentos.
 */
function fakeLevelRows(n) {
    const detail = [];
    for (let i = 1; i <= n; i += 1) {
        const sales = i % 10 === 0 ? 0.5 : ((i * 37) % 500) + (i % 3 === 0 ? 0.25 : 0);
        detail.push({
            k0: String(i),
            l0: i % 50 === 0 ? null : `${i} - ${NAMES[i % NAMES.length]}`,
            qty: i % 4 === 0 ? i + 0.5 : i,
            sales,
            net_cost: sales * 0.6,
            taxes: sales * 0.1,
            profit: i % 7 === 0 ? -sales * 0.2 : sales * 0.3,
            promo_sales: i % 5 === 0 ? sales : 0,
            expense: 1,
            is_total: 0,
        });
    }
    const total = { k0: null, l0: null, is_total: 1 };
    for (const m of MEASURES) total[m] = detail.reduce((s, r) => s + r[m], 0);
    return [total, ...detail];
}

function setup({ n = 1234, version = 'v1', maxRows = 100000, cacheRows = 1_000_000 } = {}) {
    let manifest = { generated_at: version, data_ate: '2026-12-15' };
    const query = jest.fn(async () => fakeLevelRows(n));
    const pivotCache = createSheetCache({ maxEntries: 100, maxWeight: cacheRows, weigh: l => l.rows.length + 1 });
    const uc = new AcppUseCases({
        query, readManifest: async () => manifest, pivotCache, pivotMaxRows: maxRows,
    });
    return { uc, query, pivotCache, publish: (v) => { manifest = { generated_at: v, data_ate: '2026-12-16' }; } };
}

const f = parseFilters({});
const paged = extra => parsePivotOptions({ page: '1', page_size: '200', ...extra });

/** Percorre todas as páginas; confere que todas vêm da mesma versão. */
async function allPages(uc, dims, extra = {}) {
    const first = await uc.getPivot(f, dims, paged(extra));
    const rows = [...first.rows];
    let last = first;
    for (let page = 2; last.has_more; page += 1) {
        last = await uc.getPivot(f, dims, paged({ ...extra, page: String(page), version: first.version }));
        expect(last.version).toBe(first.version);
        rows.push(...last.rows);
    }
    return { first, rows };
}

const sum = (rows, m) => rows.reduce((s, r) => s + r[m], 0);

describe('pivô paginado — total e páginas', () => {
    test('total = soma de todas as páginas, e o nível é consultado UMA vez', async () => {
        const { uc, query } = setup({ n: 1234 });
        const { first, rows } = await allPages(uc, 'product');
        expect(first.pages).toBe(7);
        expect(first.level_rows).toBe(1234);
        expect(first.row_count).toBe(1234);
        expect(rows).toHaveLength(1234);
        for (const m of MEASURES) expect(sum(rows, m)).toBeCloseTo(first.total[m], 6);
        expect(first.total.margin_pct).toBe(Number(((first.total.profit / first.total.sales) * 100).toFixed(2)));
        expect(query).toHaveBeenCalledTimes(1);
    });

    test.each([
        [{}],
        [{ sort: 'label' }],
        [{ sort: 'label', dir: 'desc' }],
        [{ sort: 'key' }],
        [{ sort: 'margin', dir: 'asc' }],
        [{ sort: 'margin', dir: 'desc' }],
        [{ sort: 'qty', dir: 'asc' }],
        [{ q: 'vinho' }],
        [{ q: 'agua', sort: 'profit' }],
    ])('%j: páginas sem linha repetida nem faltando', async (extra) => {
        const { uc } = setup({ n: 1234 });
        const { first, rows } = await allPages(uc, 'product', extra);
        const keys = rows.map(r => r.k0);
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys).toHaveLength(first.row_count);
    });

    test('página além da última: lista vazia, sem erro', async () => {
        const { uc } = setup({ n: 10 });
        const out = await uc.getPivot(f, 'product', paged({ page: '9' }));
        expect(out).toMatchObject({ rows: [], has_more: false, pages: 1, row_count: 10 });
    });

    test('page_size padrão 50, teto 200', async () => {
        const { uc } = setup({ n: 500 });
        expect((await uc.getPivot(f, 'product', parsePivotOptions({ page: '1' }))).rows).toHaveLength(50);
        expect((await uc.getPivot(f, 'product', parsePivotOptions({ page: '1', page_size: '999' }))).rows).toHaveLength(200);
    });

    test('cada linha traz margem, % do nível; a resposta traz max_sales', async () => {
        const { uc } = setup({ n: 30 });
        const out = await uc.getPivot(f, 'product', paged());
        const row = out.rows.find(r => r.k0 === '1');
        expect(row.margin_pct).toBe(30);
        expect(row.share_pct).toBe(Number(((row.sales / out.total.sales) * 100).toFixed(2)));
        expect(out.max_sales).toBe(Math.max(...out.rows.map(r => r.sales)));
        expect(out.rows.find(r => r.k0 === '10').margin_pct).toBeNull(); // venda < R$ 1
        expect(row).not.toHaveProperty('is_total');
    });
});

describe('pivô paginado — ordenação (lista branca)', () => {
    test('padrão: venda decrescente; empate desempata pela chave', async () => {
        const { uc } = setup({ n: 600 });
        const { first, rows } = await allPages(uc, 'product');
        expect(first.sort).toEqual({ by: 'sales', dir: 'desc' });
        for (let i = 1; i < rows.length; i += 1) {
            expect(rows[i - 1].sales).toBeGreaterThanOrEqual(rows[i].sales);
            if (rows[i - 1].sales === rows[i].sales) expect(rows[i - 1].k0 < rows[i].k0).toBe(true);
        }
    });

    test('margem: nulos sempre no fim, nas duas direções', async () => {
        const { uc } = setup({ n: 300 });
        for (const dir of ['asc', 'desc']) {
            const { rows } = await allPages(uc, 'product', { sort: 'margin', dir });
            const firstNull = rows.findIndex(r => r.margin_pct === null);
            expect(firstNull).toBeGreaterThan(0);
            expect(rows.slice(firstNull).every(r => r.margin_pct === null)).toBe(true);
            const values = rows.slice(0, firstNull).map(r => r.margin_pct);
            const sorted = [...values].sort((a, b) => (dir === 'asc' ? a - b : b - a));
            expect(values).toEqual(sorted);
        }
    });

    test('rótulo: collator pt-BR, numérico ("9 - X" antes de "10 - X"), sem maiúscula nem acento', async () => {
        const { uc } = setup({ n: 120 });
        const { first, rows } = await allPages(uc, 'product', { sort: 'label' });
        expect(first.sort).toEqual({ by: 'label', dir: 'asc' });
        const labels = rows.map(r => r.l0 ?? NO_LABEL);
        for (let i = 1; i < labels.length; i += 1) {
            expect(collator.compare(labels[i - 1], labels[i])).toBeLessThanOrEqual(0);
        }
        expect(labels.indexOf('9 - AGUARDENTE')).toBeLessThan(labels.indexOf('11 - Água Mineral'));
    });

    test('a chave de ordenação dá a mesma ordem do Intl.Collator pt-BR (base, numeric)', () => {
        const words = ['ÁGUA', 'agua', 'Água Mineral', 'AÇÚCAR', 'acucar', 'CAFÉ', 'PÃO', 'arroz tipo 1', 'LEITE 1L',
            'LEITE 10L', 'LEITE 2L', 'Nº 1', 'No 2', 'D. BENTA', 'D.BENTA', 'COCA-COLA', 'COCA COLA', 'COCACOLA', 'M&M',
            'ZÉ', 'ZEBRA', 'BISC. 200G', 'BISC 200G', 'SUCO/UVA', 'SUCO UVA', 'ÓLEO', 'ovo', 'Ovo', 'OVOS', '007', '7'];
        const labels = [];
        for (let i = 0; i < 3000; i += 1) {
            const w = words[i % words.length];
            const v = words[(i * 7) % words.length];
            labels.push([`${(i * 7919) % 9999} - ${w} ${v}`, `DEP ${i % 13} > ${w} > ${v}`,
                `${String(1 + (i % 28)).padStart(2, '0')}/${String(1 + (i % 12)).padStart(2, '0')}/20${10 + (i % 16)}`,
                `${w}${i % 3 ? ' ' : ''}${i % 100}`][i % 4]);
        }
        const keys = labels.map(collationKey);
        const order = labels.map((_, i) => i)
            .sort((a, b) => (keys[a] !== keys[b] ? (keys[a] < keys[b] ? -1 : 1) : collator.compare(labels[a], labels[b])));
        for (let i = 1; i < order.length; i += 1) {
            expect(collator.compare(labels[order[i - 1]], labels[order[i]])).toBeLessThanOrEqual(0);
        }
    });

    test('chave: ordem numérica do código', async () => {
        const { uc } = setup({ n: 25 });
        const out = await uc.getPivot(f, 'product', paged({ sort: 'key' }));
        expect(out.rows.map(r => r.k0)).toEqual(Array.from({ length: 25 }, (_, i) => String(i + 1)));
    });

    test('último nível de tempo: ordem padrão cronológica (key asc), vinda da API', async () => {
        const { uc } = setup({ n: 12 });
        const out = await uc.getPivot(f, 'month', paged());
        expect(out.sort).toEqual({ by: 'key', dir: 'asc' });
        expect(out.rows[0].k0).toBe('1');
    });

    test('share é apelido de sales (mesma ordem)', async () => {
        const { uc } = setup({ n: 200 });
        const a = await uc.getPivot(f, 'product', paged({ sort: 'share' }));
        const b = await uc.getPivot(f, 'product', paged({ sort: 'sales' }));
        expect(a.rows.map(r => r.k0)).toEqual(b.rows.map(r => r.k0));
        expect(a.sort).toEqual({ by: 'share', dir: 'desc' });
    });
});

describe('pivô paginado — filtro de rótulo (D20)', () => {
    test('"contém", sem acento e sem maiúscula; total do nível inteiro, filtered das linhas que casam', async () => {
        const { uc } = setup({ n: 400 });
        const { first, rows } = await allPages(uc, 'product', { q: '  AGUA ' });
        const expected = fakeLevelRows(400).slice(1)
            .filter(r => r.l0 && r.l0.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().includes('agua'));
        expect(first.q).toBe('AGUA');
        expect(rows.map(r => r.k0).sort()).toEqual(expected.map(r => r.k0).sort());
        expect(rows.some(r => r.l0.includes('Água'))).toBe(true);
        expect(rows.some(r => r.l0.includes('AGUARDENTE'))).toBe(true);
        expect(first.row_count).toBe(expected.length);
        expect(first.level_rows).toBe(400);
        expect(first.filtered.row_count).toBe(expected.length);
        for (const m of MEASURES) expect(first.filtered.total[m]).toBeCloseTo(sum(expected, m), 6);
        expect(first.total.sales).toBeCloseTo(sum(fakeLevelRows(400).slice(1), 'sales'), 6);
    });

    test('sem q: filtered null', async () => {
        const { uc } = setup({ n: 10 });
        expect((await uc.getPivot(f, 'product', paged())).filtered).toBeNull();
    });

    test('rótulo vazio é procurado como a tela mostra ("Não informado")', async () => {
        const { uc } = setup({ n: 200 });
        const out = await uc.getPivot(f, 'product', paged({ q: 'nao informado' }));
        expect(out.rows.map(r => r.k0).sort()).toEqual(['100', '150', '200', '50']);
        expect(out.row_count).toBe(4);
    });

    test('q nunca chega ao SQL', async () => {
        const { uc, query } = setup({ n: 10 });
        await uc.getPivot(f, 'product', paged({ q: "x' OR 1=1 --" }));
        const [sql, params] = query.mock.calls[0];
        expect(sql).not.toContain('OR 1=1');
        expect(params).not.toContain("x' OR 1=1 --");
    });
});

describe('pivô — versão (409) e teto (422)', () => {
    test('versão antiga ainda no cache: serve o retrato antigo; fora do cache: 409 BIPP_VERSION_CHANGED', async () => {
        const { uc, query, pivotCache, publish } = setup({ n: 450, version: 'v1' });
        const p1 = await uc.getPivot(f, 'product', paged());
        expect(p1.version).toBe('v1');

        publish('v2');
        const p2 = await uc.getPivot(f, 'product', paged({ page: '2', version: 'v1' }));
        expect(p2.version).toBe('v1');
        expect(query).toHaveBeenCalledTimes(1); // o retrato antigo, sem consulta

        pivotCache.clear();
        await expect(uc.getPivot(f, 'product', paged({ page: '3', version: 'v1' })))
            .rejects.toMatchObject({ statusCode: 409, code: 'BIPP_VERSION_CHANGED' });

        const fresh = await uc.getPivot(f, 'product', paged());
        expect(fresh.version).toBe('v2');
        expect(query).toHaveBeenCalledTimes(2);
        // version = atual, fora do cache: refaz (não é 409)
        pivotCache.clear();
        expect((await uc.getPivot(f, 'product', paged({ version: 'v2' }))).version).toBe('v2');
    });

    test('nível acima do teto → 422 BIPP_PIVOT_TOO_LARGE, nos dois modos; no teto, serve', async () => {
        const big = setup({ n: 101, maxRows: 100 });
        await expect(big.uc.getPivot(f, 'product', paged()))
            .rejects.toMatchObject({ statusCode: 422, code: 'BIPP_PIVOT_TOO_LARGE' });
        await expect(big.uc.getPivot(f, 'product', {}))
            .rejects.toMatchObject({ statusCode: 422, code: 'BIPP_PIVOT_TOO_LARGE' });
        const exact = setup({ n: 100, maxRows: 100 });
        expect((await exact.uc.getPivot(f, 'product', paged())).level_rows).toBe(100);
    });

    test('teto padrão 50 mil (P3) e texto do 422 em "mil"', async () => {
        const dflt = new AcppUseCases({ query: jest.fn(), readManifest: async () => null });
        expect(dflt.pivotMaxRows).toBe(50_000);
        const big = setup({ n: 11, maxRows: 10 });
        await expect(big.uc.getPivot(f, 'product', paged())).rejects.toThrow(/mais de 10 linhas/);
        const odd = setup({ n: 1235, maxRows: 1234 });
        await expect(odd.uc.getPivot(f, 'product', paged())).rejects.toThrow(/mais de 1\.234 linhas/);
        const k = setup({ n: 2001, maxRows: 2000 });
        await expect(k.uc.getPivot(f, 'product', paged())).rejects.toThrow('Este nível tem mais de 2 mil linhas.');
    });

    test('422 não fica no cache (a próxima tentativa consulta de novo)', async () => {
        const { uc, query } = setup({ n: 11, maxRows: 10 });
        await expect(uc.getPivot(f, 'product', paged())).rejects.toMatchObject({ code: 'BIPP_PIVOT_TOO_LARGE' });
        await expect(uc.getPivot(f, 'product', paged())).rejects.toMatchObject({ code: 'BIPP_PIVOT_TOO_LARGE' });
        expect(query).toHaveBeenCalledTimes(2);
    });

    test('SQL do nível (P1): GROUPING SETS pelas colunas CRUAS, chave/rótulo depois, LIMIT teto + 2', () => {
        const sql = levelSelect(resolveLevels('cat1,product'), 50000);
        const [outer, inner] = sql.split(/FROM \(/);
        // agrupamento cru, sem CAST/concat, colunas repetidas entre níveis uma vez só
        expect(inner).toContain('GROUP BY GROUPING SETS ((cat1_id, cat1_name, product_id, product_name), ())');
        expect(inner).toContain('grouping(cat1_id)::INTEGER AS is_total');
        expect(inner).not.toMatch(/CAST|concat/);
        // chave e rótulo montados fora, sobre o que já foi agrupado
        expect(outer).toContain('CAST(cat1_id AS VARCHAR) AS k0, CAST(cat1_name AS VARCHAR) AS l0');
        expect(outer).toContain("CAST(product_id AS VARCHAR) AS k1, CAST(concat(product_id, ' - ', product_name) AS VARCHAR) AS l1");
        expect(sql).toContain('GROUP BY ALL');
        // teto no SQL (P5), nunca só em JS
        expect(sql).toMatch(/ORDER BY is_total DESC, sales DESC\s+LIMIT 50002$/);
    });

    test('SQL do nível: mês e categoria sem coluna crua repetida', () => {
        const sql = levelSelect(resolveLevels('cat2,cat3,month'), 10);
        expect(sql).toContain("GROUP BY GROUPING SETS ((cat2_id, cat1_name, cat2_name, cat3_id, cat3_name, date_trunc('month', sale_date)), ())");
        expect(sql).toContain("date_trunc('month', sale_date) AS sale_month");
        expect(sql).toContain("CAST(strftime(sale_month, '%Y-%m') AS VARCHAR) AS k2, CAST(strftime(sale_month, '%m/%Y') AS VARCHAR) AS l2");
        expect(sql).toContain('LIMIT 12');
    });

    test('mart sem carga: version null', async () => {
        const uc = new AcppUseCases({ query: jest.fn(), readManifest: async () => null });
        expect(await uc.getPivot(f, 'product', paged())).toEqual({ version: null });
    });

    test('nível sem linhas: total zerado, sem páginas', () => {
        const level = buildLevel([{ k0: null, l0: null, qty: 0, sales: 0, net_cost: 0, taxes: 0, profit: 0,
            promo_sales: 0, expense: 0, is_total: 1 }], resolveLevels('product'), { maxRows: 10 });
        expect(level.rows).toEqual([]);
        expect(level.total).toMatchObject({ sales: 0, margin_pct: null });
        expect(level.maxSales).toBe(0);
    });
});

describe('modo antigo (sem page, D23)', () => {
    test('a resposta de antes + total e level_rows', async () => {
        const { uc } = setup({ n: 30 });
        const out = await uc.getPivot(f, 'product', parsePivotOptions({}));
        expect(Object.keys(out)).toEqual(expect.arrayContaining(['version', 'levels', 'available', 'truncated', 'rows', 'total', 'level_rows']));
        expect(out).not.toHaveProperty('page');
        expect(out.truncated).toBe(false);
        expect(out.rows).toHaveLength(30);
        expect(out.level_rows).toBe(30);
        for (const m of MEASURES) expect(sum(out.rows, m)).toBeCloseTo(out.total[m], 6);
        // mesma ordem de antes: venda decrescente
        for (let i = 1; i < out.rows.length; i += 1) expect(out.rows[i - 1].sales).toBeGreaterThanOrEqual(out.rows[i].sales);
    });

    test('acima de 20 mil: corta a lista (truncated) mas o total é o do nível inteiro', async () => {
        const { uc } = setup({ n: MAX_ROWS + 5 });
        const out = await uc.getPivot(f, 'product', {});
        expect(out.truncated).toBe(true);
        expect(out.rows).toHaveLength(MAX_ROWS);
        expect(out.level_rows).toBe(MAX_ROWS + 5);
        expect(out.total.sales).toBeCloseTo(sum(fakeLevelRows(MAX_ROWS + 5).slice(1), 'sales'), 4);
    });

    test('modo antigo e paginado usam o mesmo nível em cache (uma consulta)', async () => {
        const { uc, query } = setup({ n: 50 });
        await uc.getPivot(f, 'product', {});
        await uc.getPivot(f, 'product', paged({ sort: 'label' }));
        expect(query).toHaveBeenCalledTimes(1);
    });

    test('modo antigo não entra no cache das pastas (P2): é montado do nível a cada pedido', async () => {
        const sheetCache = createSheetCache();
        const wrap = jest.spyOn(sheetCache, 'wrap');
        const manifest = { generated_at: '2026-12-17T16:59:31.336142+00:00' };
        const query = jest.fn(async () => fakeLevelRows(40));
        const uc = new AcppUseCases({
            query, readManifest: async () => manifest, cache: sheetCache, pivotCache: createSheetCache(),
        });
        const a = await uc.getPivot(f, 'product', {});
        const b = await uc.getPivot(f, 'product', {});
        expect(wrap).not.toHaveBeenCalled();
        expect(sheetCache.size()).toBe(0);
        expect(a).not.toBe(b); // resposta nova, não guardada
        expect(a.rows).toEqual(b.rows);
        expect(query).toHaveBeenCalledTimes(1); // o nível vem do cache dos níveis
    });
});

describe('validação dos parâmetros (lista branca)', () => {
    const base = { dims: 'product' };

    test('aceita o contrato', () => {
        expect(validateSchema({
            ...base, page: '3', page_size: '200', sort: 'margin', dir: 'asc', q: 'Água mineral',
            version: '2026-12-17T16:59:31.336142+00:00',
        }, acppPivotQuerySchema)).toHaveLength(0);
        expect(validateSchema({ ...base, version: '2026-12-16T20:39:54Z' }, acppPivotQuerySchema)).toHaveLength(0);
        expect(validateSchema({ ...base, version: '2026-12-17T16:59:31.336142 00:00' }, acppPivotQuerySchema)).toHaveLength(0);
    });

    test.each([
        ['sort', 'sales; DROP TABLE x'],
        ['sort', 'product_name'],
        ['sort', 'expense'],
        ['dir', 'up'],
        ['page', '0'],
        ['page', '-1'],
        ['page', '1e3'],
        ['page_size', '0'],
        ['page_size', '1000'],
        ['q', 'a\u0000b'],
        ['q', 'linha\nnova'],
        ['q', 'x'.repeat(61)],
        ['version', "v1' OR 1=1"],
        ['version', '2026-12-17'],
    ])('recusa %s=%j', (field, value) => {
        expect(validateSchema({ ...base, [field]: value }, acppPivotQuerySchema).length).toBeGreaterThan(0);
    });

    test('q repetido na URL (vira lista) é recusado', () => {
        expect(validateSchema({ ...base, q: ['a', 'b'] }, acppPivotQuerySchema).length).toBeGreaterThan(0);
    });

    test('dir sem sort → 400', () => {
        expect(() => parsePivotOptions({ dir: 'asc' })).toThrow(/só vale junto com 'sort'/);
    });

    test('version com espaço no lugar do + volta a ter +', () => {
        expect(parsePivotOptions({ version: '2026-12-17T16:59:31.336142 00:00' }).version)
            .toBe('2026-12-17T16:59:31.336142+00:00');
    });

    test('exportação: format obrigatório (csv|xlsx), total_label curto e sem controle, sem page', () => {
        expect(validateSchema({ ...base, format: 'csv' }, acppPivotExportQuerySchema)).toHaveLength(0);
        expect(validateSchema({ ...base, format: 'xlsx', total_label: 'Total de ADEGA' }, acppPivotExportQuerySchema)).toHaveLength(0);
        expect(validateSchema({ ...base }, acppPivotExportQuerySchema).length).toBeGreaterThan(0);
        expect(validateSchema({ ...base, format: 'pdf' }, acppPivotExportQuerySchema).length).toBeGreaterThan(0);
        expect(validateSchema({ ...base, format: 'csv', total_label: 'x'.repeat(121) }, acppPivotExportQuerySchema).length).toBeGreaterThan(0);
        expect(validateSchema({ ...base, format: 'csv', total_label: 'a\rb' }, acppPivotExportQuerySchema).length).toBeGreaterThan(0);
        expect(acppPivotExportQuerySchema).not.toHaveProperty('page');
    });
});

describe('cache dos níveis limitado por LINHAS', () => {
    test('sai o nível usado há mais tempo até caber; o recém-chegado fica', async () => {
        const cache = createSheetCache({ maxEntries: 100, maxWeight: 10, weigh: v => v.length });
        await cache.wrap('a', async () => [1, 2, 3, 4]);
        await cache.wrap('b', async () => [1, 2, 3, 4]);
        expect(cache.weight()).toBe(8);
        await cache.wrap('a', async () => 'não'); // acerto: 'a' vira a mais recente
        await cache.wrap('c', async () => [1, 2, 3, 4, 5]); // 13 > 10: sai 'b'
        expect(cache.peek('b')).toBeUndefined();
        expect(cache.peek('a')).toBeDefined();
        expect(cache.peek('c')).toBeDefined();
        expect(cache.weight()).toBe(9);
    });

    test('valor que sozinho passa do limite é devolvido, mas não guardado', async () => {
        const cache = createSheetCache({ maxWeight: 3, weigh: v => v.length });
        expect(await cache.wrap('x', async () => [1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
        expect(cache.size()).toBe(0);
        expect(cache.weight()).toBe(0);
    });

    test('peek não calcula nada', () => {
        const cache = createSheetCache();
        expect(cache.peek('nada')).toBeUndefined();
        expect(cache.size()).toBe(0);
    });
});

describe('cache das pastas — só a versão vigente (P2 + A4)', () => {
    const V1 = '2026-12-17T16:59:31.336142+00:00';
    const V2 = '2026-12-18T03:10:02.5+00:00';
    /** Manifesto "servido agora", trocável pelo teste. */
    function served(version) {
        const state = { version };
        const current = jest.fn(async () => state.version);
        return { state, current, opts: v => ({ scope: 'acpp', version: v, current }) };
    }

    test('versão nova confirmada pelo manifesto tira na hora as entradas antigas DO scope; outro scope fica', async () => {
        const cache = createSheetCache();
        const m = served(V1);
        await cache.wrap(`acpp:summary:${V1}:a`, async () => 1, m.opts(V1));
        await cache.wrap(`acpp:filters:${V1}:`, async () => 2, m.opts(V1));
        await cache.wrap(`gapp:items:7:${V1}:x`, async () => 3, { scope: 'gapp', version: V1, current: async () => V1 });
        expect(cache.size()).toBe(3);
        expect(m.current).not.toHaveBeenCalled(); // versão vigente: não relê o manifesto
        m.state.version = V2;
        await cache.wrap(`acpp:summary:${V2}:a`, async () => 4, m.opts(V2));
        expect(m.current).toHaveBeenCalledTimes(1);
        expect(cache.peek(`acpp:summary:${V1}:a`)).toBeUndefined();
        expect(cache.peek(`acpp:filters:${V1}:`)).toBeUndefined();
        expect(cache.peek(`gapp:items:7:${V1}:x`)).toBeDefined();
        expect(cache.size()).toBe(2);
    });

    test('pedido atrasado (versão que não é a servida) é atendido, mas não entra no cache', async () => {
        const cache = createSheetCache();
        const m = served(V2);
        await cache.wrap('acpp:s:new', async () => 'novo', m.opts(V2));
        const fn = jest.fn(async () => 'velho');
        expect(await cache.wrap('acpp:s:old', fn, m.opts(V1))).toBe('velho');
        expect(await cache.wrap('acpp:s:old', fn, m.opts(V1))).toBe('velho');
        expect(fn).toHaveBeenCalledTimes(2);
        expect(cache.peek('acpp:s:old')).toBeUndefined();
        expect(cache.peek('acpp:s:new')).toBeDefined(); // a vigente não é derrubada pelo atrasado
    });

    test('A4: volta do _prev (versão MAIS ANTIGA servida) volta a cachear e a deduplicar', async () => {
        const cache = createSheetCache();
        const m = served(V2);
        await cache.wrap('acpp:s:V2', async () => 'v2', m.opts(V2));
        m.state.version = V1; // o mart voltou para a carga anterior
        const fn = jest.fn(async () => 'v1');
        const [a, b] = await Promise.all([
            cache.wrap('acpp:s:V1', fn, m.opts(V1)),
            cache.wrap('acpp:s:V1', fn, m.opts(V1)),
        ]);
        expect([a, b]).toEqual(['v1', 'v1']);
        expect(await cache.wrap('acpp:s:V1', fn, m.opts(V1))).toBe('v1');
        expect(fn).toHaveBeenCalledTimes(1); // 3 pedidos, 1 consulta (antes do A4: 3)
        expect(cache.peek('acpp:s:V1')).toBeDefined();
        expect(cache.peek('acpp:s:V2')).toBeUndefined(); // a versão retirada saiu

        // pedido atrasado da versão retirada continua fora do cache
        const late = jest.fn(async () => 'v2 atrasado');
        expect(await cache.wrap('acpp:s:V2', late, m.opts(V2))).toBe('v2 atrasado');
        expect(cache.peek('acpp:s:V2')).toBeUndefined();
        expect(cache.peek('acpp:s:V1')).toBeDefined();
    });

    test('falha ao reler o manifesto: atende sem cache e não troca a vigente', async () => {
        const cache = createSheetCache();
        await cache.wrap('acpp:s:V1', async () => 'v1', { scope: 'acpp', version: V1, current: async () => V1 });
        const broken = { scope: 'acpp', version: V2, current: async () => { throw new Error('manifesto ilegível'); } };
        expect(await cache.wrap('acpp:s:V2', async () => 'v2', broken)).toBe('v2');
        expect(cache.peek('acpp:s:V2')).toBeUndefined();
        expect(cache.peek('acpp:s:V1')).toBeDefined();
    });

    test('quem já esperava por uma entrada descartada recebe a resposta', async () => {
        const cache = createSheetCache();
        const m = served(V1);
        let finish;
        const slow = cache.wrap('acpp:s:v1', () => new Promise((r) => { finish = r; }), m.opts(V1));
        await Promise.resolve();
        m.state.version = V2;
        await cache.wrap('acpp:s:v2', async () => 'v2', m.opts(V2));
        finish('v1');
        expect(await slow).toBe('v1');
        expect(cache.peek('acpp:s:v1')).toBeUndefined();
        expect(cache.size()).toBe(1);
    });

    test('sem scope, version ou current, nada muda', async () => {
        const cache = createSheetCache();
        await cache.wrap('k1', async () => 1);
        await cache.wrap('k2', async () => 2, { scope: 'acpp', version: V1 });
        await cache.wrap('k3', async () => 3, { scope: 'acpp', version: V2 });
        await cache.wrap('k4', async () => 4, { version: V2, current: async () => V2 });
        expect(cache.size()).toBe(4);
    });

    test('ACPP (filtros/resumo) e GAPP (pastas) passam versão e manifesto atual: carga nova e volta esvaziam as outras', async () => {
        const { GappUseCases } = require('../application/gapp/gapp.use-cases');
        const gappFilters = require('../application/gapp/gapp-filters');
        const cache = createSheetCache();
        let acppManifest = { generated_at: V1 };
        let gappManifest = { generated_at: V1 };
        const acpp = new AcppUseCases({ query: jest.fn(), readManifest: async () => acppManifest, cache, pivotCache: createSheetCache() });
        const gapp = new GappUseCases({ query: jest.fn(), readManifest: async () => gappManifest, cache });
        const gf = gappFilters.parseFilters({});
        await acpp.cached('summary', 'a', async () => ({ n: 1 }));
        await acpp.cached('summary', 'b', async () => ({ n: 2 }));
        await gapp.sheet('assets', gf, async () => ({ n: 3 }));
        expect(cache.size()).toBe(3);

        acppManifest = { generated_at: V2 };
        expect(await acpp.cached('summary', 'a', async () => ({ n: 4 }))).toEqual({ version: V2, n: 4 });
        expect(cache.size()).toBe(2); // as duas do ACPP v1 saíram; a do GAPP ficou

        gappManifest = { generated_at: V2 };
        await gapp.sheet('assets', gf, async () => ({ n: 5 }));
        expect(cache.size()).toBe(2);
        expect(cache.peek(`gapp:assets:${V1}:${gappFilters.cacheKey(gf)}`)).toBeUndefined();

        // volta do ACPP para V1 (A4): cacheia de novo já no primeiro pedido
        acppManifest = { generated_at: V1 };
        const build = jest.fn(async () => ({ n: 6 }));
        await acpp.cached('summary', 'a', build);
        await acpp.cached('summary', 'a', build);
        expect(build).toHaveBeenCalledTimes(1);
        expect(cache.peek(`acpp:summary:${V2}:a`)).toBeUndefined();
    });
});
