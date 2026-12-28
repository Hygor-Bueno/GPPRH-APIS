'use strict';

/**
 * Contrato de schema do mart (D2): manifesto antigo serve (aviso uma vez só),
 * MAJOR igual serve, MAJOR diferente → 503 BIPP_SCHEMA_MISMATCH só naquele
 * dataset. Sem DuckDB nem mart real.
 */

const { checkSchema, EXPECTED_SCHEMA_MAJOR } = require('../domain/bipp-schema.rules');
const { createSchemaGuard } = require('../application/schema-guard');
const { createSheetCache } = require('../infrastructure/sheet-cache');
const { GappUseCases } = require('../application/gapp/gapp.use-cases');
const { AcppUseCases } = require('../application/acpp/acpp.use-cases');
const { parseFilters: parseGappFilters } = require('../application/gapp/gapp-filters');
const { parseFilters: parseAcppFilters } = require('../application/acpp/acpp-filters');

/** Manifesto no formato antigo (o que está no servidor antes do deploy do ETL). */
const legacy = { dataset: 'gapp', layer: 'mart', seconds: 0.8, tables: { fato_ativo: 1 }, generated_at: '2026-12-17T03:00:00+00:00' };
/** Manifesto novo do ETL (D2-B). */
const current = (schemaVersion, dataset = 'gapp') => ({
    ...legacy,
    dataset,
    version: '20261217T060000Z',
    schema_version: schemaVersion,
    data_ate: '2026-12-16',
    rows: { fato_ativo: 1 },
    columns: { fato_ativo: [{ name: 'active_id', type: 'BIGINT' }] },
});

const fakeLogger = () => ({ warn: jest.fn(), error: jest.fn() });

describe('checkSchema', () => {
    test('MAJOR esperado declarado num lugar só: gapp 1, acpp 1, cbpp 1', () => {
        expect(EXPECTED_SCHEMA_MAJOR).toEqual({ gapp: 1, acpp: 1, cbpp: 1 });
    });

    test.each([
        ['sem schema_version (antigo)', legacy, 'legacy'],
        ['schema_version null', { ...legacy, schema_version: null }, 'legacy'],
        ['1.0.0', current('1.0.0'), 'ok'],
        ['MINOR/PATCH novos: 1.4.2', current('1.4.2'), 'ok'],
        ['só MAJOR.MINOR: 1.0', current('1.0'), 'ok'],
        ['MAJOR 2', current('2.0.0'), 'mismatch'],
        ['MAJOR 0', current('0.9.0'), 'mismatch'],
        ['formato inválido', current('v1'), 'mismatch'],
        ['número em vez de texto', current(1), 'mismatch'],
    ])('%s → %s', (name, manifest, status) => {
        expect(checkSchema('gapp', manifest).status).toBe(status);
    });

    test('dataset sem MAJOR declarado e com schema_version → mismatch', () => {
        expect(checkSchema('novo', current('1.0.0', 'novo'))).toEqual({ status: 'mismatch', expected: null, received: '1.0.0' });
    });
});

describe('createSchemaGuard', () => {
    test('manifesto antigo: serve e avisa UMA vez por dataset', () => {
        const logger = fakeLogger();
        const assertSchema = createSchemaGuard({ logger });
        for (let i = 0; i < 5; i += 1) {
            expect(assertSchema('gapp', legacy)).toBe(legacy);
            expect(assertSchema('acpp', { ...legacy, dataset: 'acpp' })).toBeTruthy();
        }
        expect(logger.warn).toHaveBeenCalledTimes(2);
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('MAJOR igual: serve, sem log', () => {
        const logger = fakeLogger();
        const manifest = current('1.0.0');
        expect(createSchemaGuard({ logger })('gapp', manifest)).toBe(manifest);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('MAJOR diferente: 503 BIPP_SCHEMA_MISMATCH, erro no log uma vez só', () => {
        const logger = fakeLogger();
        const assertSchema = createSchemaGuard({ logger });
        for (let i = 0; i < 3; i += 1) {
            expect(() => assertSchema('gapp', current('2.0.0')))
                .toThrow(expect.objectContaining({ statusCode: 503, code: 'BIPP_SCHEMA_MISMATCH' }));
        }
        expect(logger.error).toHaveBeenCalledTimes(1);
        expect(logger.error.mock.calls[0][0]).toContain('2.0.0');
    });

    test('dataset não publicado: segue null (a rota responde version null)', () => {
        expect(createSchemaGuard({ logger: fakeLogger() })('gapp', null)).toBeNull();
    });
});

describe('guarda nas rotas de dado (casos de uso)', () => {
    /** Mesma ligação do `bipp-services.js`, com manifestos em memória. */
    const setup = (manifests) => {
        const assertSchema = createSchemaGuard({ logger: fakeLogger() });
        const readManifest = async dataset => assertSchema(dataset, manifests[dataset] ?? null);
        const query = jest.fn(async sql => (/count\(\*\)::INTEGER AS total FROM f$/.test(sql.trim()) ? [{ total: 0 }] : [{}]));
        const cache = createSheetCache();
        return {
            query,
            gapp: new GappUseCases({ query, readManifest, cache }),
            acpp: new AcppUseCases({ query, readManifest, cache }),
        };
    };

    test('manifesto antigo (servidor hoje): GAPP e ACPP servem normalmente', async () => {
        const { gapp, acpp, query } = setup({ gapp: legacy, acpp: { ...legacy, dataset: 'acpp' } });
        await expect(gapp.getAssets(parseGappFilters({}))).resolves.toMatchObject({ version: legacy.generated_at });
        await expect(acpp.getPivot(parseAcppFilters({}), 'cat1')).resolves.toMatchObject({ version: legacy.generated_at });
        expect(query).toHaveBeenCalled();
    });

    test('MAJOR igual: serve', async () => {
        const { gapp } = setup({ gapp: current('1.2.0') });
        await expect(gapp.getSummary()).resolves.toMatchObject({ version: legacy.generated_at });
    });

    test('MAJOR diferente no GAPP: 503 sem consultar o mart; ACPP segue servindo', async () => {
        const { gapp, acpp, query } = setup({ gapp: current('2.0.0'), acpp: current('1.0.0', 'acpp') });

        await expect(gapp.getSummary()).rejects.toMatchObject({ statusCode: 503, code: 'BIPP_SCHEMA_MISMATCH' });
        await expect(gapp.getAssets(parseGappFilters({}))).rejects.toMatchObject({ code: 'BIPP_SCHEMA_MISMATCH' });
        await expect(gapp.getFilters()).rejects.toMatchObject({ code: 'BIPP_SCHEMA_MISMATCH' });
        expect(query).not.toHaveBeenCalled();

        await expect(acpp.getFilters()).resolves.toMatchObject({ version: legacy.generated_at });
        expect(query).toHaveBeenCalled();
    });
});
