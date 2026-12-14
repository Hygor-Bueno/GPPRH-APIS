/**
 * Casos de uso do ACPP com repositórios em memória — nunca o banco real.
 */

const { AcppCatalogUseCases } = require('../catalog/acpp-catalog.use-cases');
const { AcppProfitabilityUseCases } = require('../profitability/acpp-profitability.use-cases');
const { AcppPricingUseCases } = require('../pricing/acpp-pricing.use-cases');
const { AcppStockUseCases } = require('../stock/acpp-stock.use-cases');

const STORES = [{ code: 1, name: 'MATRIZ' }, { code: 2, name: 'LOJA 2' }];
const catalog = { validStores: jest.fn(async () => STORES) };
const clock = () => ({ date: '2026-12-08', time: '14:05' });

const row = (per, key, sales, profit) => ({
    PER: per, GKEY: key, GNAME: null, QTY: 1, SALES: sales, NET_COST: 0, TAXES: 0, PROFIT: profit,
    PROMO_SALES: 0, EXPENSE: 0, DOCS: 1,
});

describe('AcppProfitabilityUseCases', () => {
    const setup = (dw = [], today = []) => {
        const repo = {
            sumProfitability: jest.fn(async p => (p.source === 'dw' ? dw : today)),
        };
        return { repo, uc: new AcppProfitabilityUseCases({ oracleRepository: repo, catalog, clock }) };
    };

    test('período até ontem: só o DW, com os critérios do relatório', async () => {
        const { repo, uc } = setup([row('P', null, 1000, 346)]);
        const r = await uc.getProfitability({ start: '2026-11-01', end: '2026-11-10', stores: '1' });
        expect(repo.sumProfitability).toHaveBeenCalledTimes(1);
        const p = repo.sumProfitability.mock.calls[0][0];
        expect(p).toMatchObject({ stores: [1], source: 'dw', segments: [1, 6, 7], groupBy: 'total' });
        expect(p.cgos).toEqual([111, 307, 518, 522, 528, 529, 531, 532]);
        expect(r.stores).toBe('MATRIZ');
        expect(r.totals.period.margin_pct).toBe(34.6);
        expect(r.period).toBe('01/11/2026 a 10/11/2026');
    });

    test('período com hoje: soma DW + base produção e marca parcial', async () => {
        const { repo, uc } = setup([row('P', null, 100, 10)], [row('P', null, 50, 5)]);
        const r = await uc.getProfitability({ start: '2026-12-01', end: '2026-12-08' });
        expect(repo.sumProfitability).toHaveBeenCalledTimes(2);
        expect(repo.sumProfitability.mock.calls[1][0]).toMatchObject({ source: 'today', today: '2026-12-08' });
        expect(r.totals.period.sales).toBe(150);
        expect(r.period).toMatch(/hoje parcial, até 14:05/);
        expect(r.stores).toBe('Todas as lojas');
    });

    test('validações com mensagem de correção', async () => {
        const { uc } = setup();
        const q = { start: '2026-11-01', end: '2026-11-10' };
        await expect(uc.getProfitability({ ...q, groupBy: 'cor' })).rejects.toThrow(/group_by inválido/);
        await expect(uc.getProfitability({ ...q, baseStart: '2026-10-01' })).rejects.toThrow(/base_start e base_end/);
        await expect(uc.getProfitability({ ...q, baseStart: '2026-11-05', baseEnd: '2026-11-20' })).rejects.toThrow();
        await expect(uc.getProfitability({ ...q, baseStart: '2026-10-05', baseEnd: '2026-11-02' })).rejects.toThrow(/sobrepõem/);
        await expect(uc.getProfitability({ ...q, groupBy: 'product', orderBy: 'profit_change' })).rejects.toThrow(/período base/);
        await expect(uc.getProfitability({ ...q, stores: '9' })).rejects.toThrow(/Lojas válidas/);
    });

    test('canal restringe os CGOs', async () => {
        const { repo, uc } = setup();
        await uc.getProfitability({ start: '2026-11-01', end: '2026-11-10', channels: 'ifood' });
        expect(repo.sumProfitability.mock.calls[0][0].cgos).toEqual([531]);
    });

    test('sem limit: todos os grupos, sem "others" — passa de 100', async () => {
        const many = Array.from({ length: 150 }, (_, i) => row('P', String(i + 1), 150 - i, 1));
        const { uc } = setup(many);
        const r = await uc.getProfitability({ start: '2026-11-01', end: '2026-11-10', groupBy: 'product' });
        expect(r.groups).toHaveLength(150);
        expect(r.total_groups).toBe(150);
        expect(r.others).toBeUndefined();
        const sum = r.groups.reduce((s, g) => s + g.sales, 0);
        expect(sum).toBe(r.totals.period.sales);
    });

    test('limit=0 também é todos; limit positivo corta e soma o resto, sem teto de 100', async () => {
        const many = Array.from({ length: 150 }, (_, i) => row('P', String(i + 1), 10, 1));
        const { uc } = setup(many);
        const q = { start: '2026-11-01', end: '2026-11-10', groupBy: 'product' };
        expect((await uc.getProfitability({ ...q, limit: '0' })).groups).toHaveLength(150);
        const top = await uc.getProfitability({ ...q, limit: '120' });
        expect(top.groups).toHaveLength(120);
        expect(top.others).toMatchObject({ groups: 30, sales: 300 });
    });

    test('repassa o sinal de cancelamento para as duas consultas (DW e hoje)', async () => {
        const { repo, uc } = setup();
        const signal = new AbortController().signal;
        await uc.getProfitability({ start: '2026-12-01', end: '2026-12-08' }, { signal });
        expect(repo.sumProfitability.mock.calls.map(c => c[1])).toEqual([{ signal }, { signal }]);
    });
});

describe('AcppPricingUseCases', () => {
    const SIM = { NOMEREDUZIDO: 'MATRIZ', CUSTO_NF: 10, PER_ICMS: 18, PRECO_NORMAL: 20 };
    const setup = (rows = [SIM]) => {
        const repo = {
            findPriceSimulation: jest.fn(async () => rows),
            findProductName: jest.fn(async () => 'ARROZ 5KG'),
            findCompetitorPrices: jest.fn(async () => []),
        };
        return { repo, uc: new AcppPricingUseCases({ oracleRepository: repo, catalog }) };
    };

    test('simula com embalagem padrão 1 e devolve margem no preço informado', async () => {
        const { repo, uc } = setup();
        const r = await uc.simulatePrice({ plu: '123', store: '1', price: '25' });
        expect(repo.findPriceSimulation).toHaveBeenCalledWith(123, 1, 1);
        expect(r.description).toBe('ARROZ 5KG');
        expect(r.at_given_price.price).toBe(25);
        expect(r.reverse_calculation).toBeUndefined();
    });

    test('produto sem custo na loja é 404', async () => {
        const { uc } = setup([]);
        await expect(uc.simulatePrice({ plu: 1, store: 1 })).rejects.toMatchObject({ statusCode: 404, code: 'ACPP_NOT_FOUND' });
    });

    test('loja fora da análise e parâmetros inválidos são 400', async () => {
        const { uc } = setup();
        await expect(uc.simulatePrice({ plu: 1, store: 6 })).rejects.toMatchObject({ statusCode: 400 });
        await expect(uc.simulatePrice({ plu: 1, store: 1, targetMargin: 150 })).rejects.toThrow(/target_margin/);
        await expect(uc.simulatePrice({ plu: 1, store: 1, pack: 0 })).rejects.toThrow(/pack/);
    });

    test('concorrentes usam a mesma validação e o custo da simulação', async () => {
        const { repo, uc } = setup();
        const r = await uc.competitorPrices({ plu: 5, store: 2 });
        expect(repo.findCompetitorPrices).toHaveBeenCalledWith(5, 2);
        expect(r.our_regular_price).toBe(20);
    });
});

describe('AcppStockUseCases', () => {
    test('sem filtro de item: até 3 lojas; a rede inteira exige filtro', async () => {
        const repo = { findStockSnapshot: jest.fn(async () => []) };
        const uc = new AcppStockUseCases({ oracleRepository: repo, catalog, clock });
        await uc.getStockSituation({ stores: '1' });
        expect(repo.findStockSnapshot.mock.calls[0][0]).toMatchObject({ stores: [1], categories: null, buyers: null });
        await expect(uc.getStockSituation({})).resolves.toBeDefined(); // o catálogo do teste tem 2 lojas
        const many = { validStores: async () => [1, 2, 3, 4].map(code => ({ code, name: `L${code}` })) };
        const ucMany = new AcppStockUseCases({ oracleRepository: repo, catalog: many, clock });
        await expect(ucMany.getStockSituation({})).rejects.toThrow(/até 3 lojas/);
        await expect(ucMany.getStockSituation({ stores: '1,2,3' })).resolves.toBeDefined();
        await expect(ucMany.getStockSituation({ categories: '10' })).resolves.toBeDefined();
        await expect(uc.getStockSituation({ buyers: '1', situation: 'xpto' })).rejects.toThrow(/situation inválida/);
    });

    test('passa filtros e data de hoje (São Paulo)', async () => {
        const repo = { findStockSnapshot: jest.fn(async () => []) };
        const uc = new AcppStockUseCases({ oracleRepository: repo, catalog, clock });
        const r = await uc.getStockSituation({ buyers: '4,5' });
        expect(repo.findStockSnapshot.mock.calls[0][0]).toMatchObject({ stores: [1, 2], buyers: [4, 5], division: 1 });
        expect(r.date).toBe('08/12/2026');
    });
});

describe('AcppCatalogUseCases', () => {
    const repo = () => ({
        findActiveStores: jest.fn(async () => [
            { NROEMPRESA: 1, NOMEREDUZIDO: 'MATRIZ' }, { NROEMPRESA: 6, NOMEREDUZIDO: 'CD' },
        ]),
        searchProducts: jest.fn(async () => []),
        findCategoryTree: jest.fn(async () => []),
        findBuyers: jest.fn(async () => []),
        searchSuppliers: jest.fn(async () => []),
    });

    test('lojas em cache pelo TTL e sem as excluídas', async () => {
        let t = 0;
        const r = repo();
        const uc = new AcppCatalogUseCases({ oracleRepository: r, cacheTtlMs: 1000, now: () => t });
        expect((await uc.listStores()).stores).toEqual([{ code: 1, name: 'MATRIZ' }]);
        await uc.validStores();
        expect(r.findActiveStores).toHaveBeenCalledTimes(1);
        t = 1000;
        await uc.validStores();
        expect(r.findActiveStores).toHaveBeenCalledTimes(2);
    });

    test('busca de produto: número procura PLU e códigos; texto procura descrição', async () => {
        const r = repo();
        const uc = new AcppCatalogUseCases({ oracleRepository: r });
        await uc.searchProducts({ q: '7891234567890' });
        expect(r.searchProducts.mock.calls[0][0]).toMatchObject({ usePlu: false, codeTypes: ['E', 'D', 'B'], useDescription: false });
        await uc.searchProducts({ q: '123' });
        expect(r.searchProducts.mock.calls[1][0]).toMatchObject({ usePlu: true, plu: 123 });
        await uc.searchProducts({ q: 'coca 2l' });
        expect(r.searchProducts.mock.calls[2][0]).toMatchObject({ useDescription: true, pattern: '%COCA%2L%', codeTypes: [] });
        await expect(uc.searchProducts({ q: 'a' })).rejects.toThrow(/2 caracteres/);
    });

    test('pedidos simultâneos fazem uma consulta só', async () => {
        const r = repo();
        let release;
        r.findActiveStores.mockImplementation(() => new Promise((ok) => {
            release = () => ok([{ NROEMPRESA: 1, NOMEREDUZIDO: 'MATRIZ' }]);
        }));
        const uc = new AcppCatalogUseCases({ oracleRepository: r });
        const pending = [uc.listStores(), uc.validStores(), uc.listStores()];
        release();
        const [a, b, c] = await Promise.all(pending);
        expect(r.findActiveStores).toHaveBeenCalledTimes(1);
        expect(a.stores).toEqual(b);
        expect(c.stores).toEqual(b);
    });

    test('vencido: responde na hora com o que tem e, se a atualização falhar, continua com ele', async () => {
        let t = 0;
        const r = repo();
        const uc = new AcppCatalogUseCases({ oracleRepository: r, cacheTtlMs: 1000, now: () => t });
        await uc.validStores();
        t = 2000;
        r.findActiveStores.mockRejectedValueOnce(new Error('NJS-040'));
        await expect(uc.validStores()).resolves.toEqual([{ code: 1, name: 'MATRIZ' }]);
        await new Promise((ok) => setImmediate(ok)); // deixa a atualização por trás falhar
        await expect(uc.validStores()).resolves.toEqual([{ code: 1, name: 'MATRIZ' }]);
        expect(r.findActiveStores).toHaveBeenCalledTimes(3);
    });

    test('primeira carga que falha não fica em cache: a próxima tenta de novo', async () => {
        const r = repo();
        r.findActiveStores.mockRejectedValueOnce(new Error('NJS-040'));
        const uc = new AcppCatalogUseCases({ oracleRepository: r });
        await expect(uc.validStores()).rejects.toThrow('NJS-040');
        await expect(uc.validStores()).resolves.toEqual([{ code: 1, name: 'MATRIZ' }]);
    });

    test('compradores em cache; a busca filtra em memória', async () => {
        const r = repo();
        r.findBuyers.mockResolvedValue([
            { SEQCOMPRADOR: 1, COMPRADOR: 'ANA SOUZA', STATUS: 'A', FAMILIAS: 3 },
            { SEQCOMPRADOR: 2, COMPRADOR: 'BRUNO LIMA', STATUS: 'A', FAMILIAS: 1 },
        ]);
        const uc = new AcppCatalogUseCases({ oracleRepository: r });
        expect((await uc.listBuyers()).total).toBe(2);
        expect((await uc.listBuyers({ q: 'bruno' })).buyers.map(b => b.code)).toEqual([2]);
        expect(r.findBuyers).toHaveBeenCalledTimes(1);
    });
});
