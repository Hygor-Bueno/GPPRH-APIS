/**
 * Acesso por espaço e catálogo do BIPP com repositório em memória — nunca o banco real.
 */

const { canSeeApp, spacePermission } = require('../domain/bipp-access.rules');
const { requireApp } = require('../middlewares/require-app.middleware');
const { BippCatalogUseCases } = require('../application/catalog/bipp-catalog.use-cases');

const SPACE_ATIVOS = { id: 1, code: 'ATIVOS', name: 'Gestão de Ativos', permission_code: 'BIPP_SPACE_ATIVOS', status: 'active' };
const GAPP = { code: 'gapp', name: 'GAPP', dataset: 'gapp', status: 'active', space: SPACE_ATIVOS };
const SEM_ESPACO = { code: 'solto', name: 'Solto', dataset: 'solto', status: 'active', space: null };

describe('canSeeApp', () => {
    test.each([
        ['SYSTEM_OWNER vê tudo', ['SYSTEM_OWNER'], GAPP, true],
        ['BIPP_MANAGE vê tudo', ['BIPP_MANAGE'], { ...GAPP, status: 'inactive' }, true],
        ['BIPP_USE vê app ativo', ['BIPP_USE'], GAPP, true],
        ['BIPP_USE vê app sem espaço', ['BIPP_USE'], SEM_ESPACO, true],
        ['BIPP_USE não vê app inativo', ['BIPP_USE'], { ...GAPP, status: 'inactive' }, false],
        ['permissão do espaço vê o app', ['BIPP_SPACE_ATIVOS'], GAPP, true],
        ['espaço inativo esconde o app', ['BIPP_SPACE_ATIVOS'], { ...GAPP, space: { ...SPACE_ATIVOS, status: 'inactive' } }, false],
        ['permissão de OUTRO espaço não vê', ['BIPP_SPACE_COMERCIAL'], GAPP, false],
        ['permissão de espaço não vê app sem espaço', ['BIPP_SPACE_ATIVOS'], SEM_ESPACO, false],
        ['sem permissão nenhuma', [], GAPP, false],
    ])('%s', (_, perms, app, expected) => {
        expect(canSeeApp(perms, app)).toBe(expected);
    });

    test('permissão do espaço segue o prefixo', () => {
        expect(spacePermission('ATIVOS')).toBe('BIPP_SPACE_ATIVOS');
    });
});

describe('requireApp', () => {
    const run = async (perms, app) => {
        const catalog = { findApp: jest.fn(async () => app) };
        const req = { user: { permissions: perms } };
        const res = { status: jest.fn(function () { return this; }), json: jest.fn() };
        const next = jest.fn();
        await requireApp('gapp', catalog)(req, res, next);
        return { req, res, next };
    };

    test('com acesso: segue e deixa o app em req.bippApp', async () => {
        const { req, next, res } = await run(['BIPP_SPACE_ATIVOS'], GAPP);
        expect(next).toHaveBeenCalledWith();
        expect(res.status).not.toHaveBeenCalled();
        expect(req.bippApp).toBe(GAPP);
    });

    test('app ativo sem acesso: 403', async () => {
        const { res, next } = await run(['BIPP_SPACE_COMERCIAL'], GAPP);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
    });

    test('app inativo para quem não administra: 404 (não revela que existe)', async () => {
        const { res } = await run(['BIPP_USE'], { ...GAPP, status: 'inactive' });
        expect(res.status).toHaveBeenCalledWith(404);
    });

    test('app inexistente: 404', async () => {
        const { res } = await run(['SYSTEM_OWNER'], null);
        expect(res.status).toHaveBeenCalledWith(404);
    });
});

describe('BippCatalogUseCases', () => {
    const setup = (apps = [GAPP, SEM_ESPACO]) => {
        const catalog = {
            listApps: jest.fn(async () => apps),
            findApp: jest.fn(async code => apps.find(a => a.code === code) || null),
            findSpace: jest.fn(async id => (id === 1 ? SPACE_ATIVOS : null)),
            createSpace: jest.fn(async () => 7),
            updateApp: jest.fn(async () => true),
            updateSpace: jest.fn(async () => true),
        };
        const readManifest = jest.fn(async ds => (ds === 'gapp' ? { generated_at: '2026-12-15T06:00:00+00:00' } : null));
        return { catalog, readManifest, uc: new BippCatalogUseCases({ catalog, readManifest }) };
    };

    test('menu mostra só os apps do espaço da pessoa, com a versão do mart', async () => {
        const { uc } = setup();
        const apps = await uc.listVisibleApps(['BIPP_SPACE_ATIVOS']);
        expect(apps).toEqual([{
            code: 'gapp', name: 'GAPP', description: undefined, status: 'active',
            space: { code: 'ATIVOS', name: 'Gestão de Ativos' }, version: '2026-12-15T06:00:00+00:00',
        }]);
    });

    test('menu vazio para quem não tem espaço', async () => {
        const { uc } = setup();
        expect(await uc.listVisibleApps([])).toEqual([]);
    });

    test('criar espaço normaliza o código e cria a permissão BIPP_SPACE_', async () => {
        const { uc, catalog } = setup();
        const r = await uc.createSpace({ code: ' comercial ', name: 'Comercial' });
        expect(r).toEqual({ id: 7, code: 'COMERCIAL', permission_code: 'BIPP_SPACE_COMERCIAL' });
        expect(catalog.createSpace).toHaveBeenCalledWith(expect.objectContaining({
            code: 'COMERCIAL', permissionCode: 'BIPP_SPACE_COMERCIAL',
        }));
    });

    test('código de espaço inválido: 400 sem tocar no banco', async () => {
        const { uc, catalog } = setup();
        await expect(uc.createSpace({ code: 'com espaço!', name: 'X' })).rejects.toMatchObject({ statusCode: 400 });
        expect(catalog.createSpace).not.toHaveBeenCalled();
    });

    test('space_id 0 tira o app do espaço', async () => {
        const { uc, catalog } = setup();
        await uc.updateApp('gapp', { space_id: 0 });
        expect(catalog.updateApp).toHaveBeenCalledWith('gapp', expect.objectContaining({ spaceId: null }));
    });

    test('mover para espaço inexistente: 404', async () => {
        const { uc, catalog } = setup();
        await expect(uc.updateApp('gapp', { space_id: 99 })).rejects.toMatchObject({ statusCode: 404 });
        expect(catalog.updateApp).not.toHaveBeenCalled();
    });

    test('space_id omitido não mexe no espaço', async () => {
        const { uc, catalog } = setup();
        await uc.updateApp('gapp', { name: 'GAPP novo' });
        expect(catalog.updateApp).toHaveBeenCalledWith('gapp', expect.objectContaining({ spaceId: undefined, name: 'GAPP novo' }));
    });
});
