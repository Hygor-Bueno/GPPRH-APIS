const { GappIdentifierTypeUseCases } = require('../gapp-identifier-type.use-cases');

const SERIAL = { type_code: 'SERIAL', description: 'Número de série', is_system: 1, status_type: 1 };
const IMEI = { type_code: 'IMEI', description: 'IMEI', is_system: 0, status_type: 1 };

function makeDeps({ rows = { SERIAL, IMEI } } = {}) {
    const repo = {
        list: jest.fn().mockResolvedValue([SERIAL]),
        findByCode: jest.fn(async code => rows[code] ?? null),
        insert: jest.fn().mockResolvedValue(undefined),
        update: jest.fn().mockResolvedValue(undefined),
    };
    return { repo, useCases: new GappIdentifierTypeUseCases({ repository: repo }) };
}

describe('GappIdentifierTypeUseCases', () => {
    test('list: status 0/1 filtra, outro valor traz todos', async () => {
        const { useCases, repo } = makeDeps();
        await useCases.list({ status: '1' });
        await useCases.list({ status: 'x' });
        expect(repo.list).toHaveBeenNthCalledWith(1, { status: 1 });
        expect(repo.list).toHaveBeenNthCalledWith(2, { status: null });
    });

    describe('create', () => {
        test('grava o código em maiúsculas e devolve o tipo', async () => {
            const { useCases, repo } = makeDeps({ rows: {} });
            await useCases.create({ type_code: ' chip_sim ', description: ' Chip ', is_system: 1 }); // is_system só pelo banco
            expect(repo.insert).toHaveBeenCalledWith({ type_code: 'CHIP_SIM', description: 'Chip', status_type: 1 });
            expect(repo.findByCode).toHaveBeenLastCalledWith('CHIP_SIM');
        });

        test('código inválido, reservado ou sem descrição → 400; repetido → 409', async () => {
            const { useCases, repo } = makeDeps();
            await expect(useCases.create({ type_code: 'nº série', description: 'x' })).rejects.toMatchObject({ statusCode: 400 });
            await expect(useCases.create({ type_code: 'SEM_IDENTIFICACAO', description: 'x' })).rejects.toMatchObject({ statusCode: 400 });
            await expect(useCases.create({ type_code: 'NOVO', description: '  ' })).rejects.toMatchObject({ statusCode: 400 });
            await expect(useCases.create({ type_code: 'imei', description: 'x' })).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_IDENTIFIER_TYPE_EXISTS' });
            expect(repo.insert).not.toHaveBeenCalled();
        });
    });

    describe('update', () => {
        test('PUT parcial mantém o que não veio', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.update('imei', { status_type: 0 });
            expect(repo.update).toHaveBeenCalledWith('IMEI', { description: 'IMEI', status_type: 0 });
        });

        test('inexistente → 404', async () => {
            const { useCases } = makeDeps();
            await expect(useCases.update('XPTO', {})).rejects.toMatchObject({ statusCode: 404 });
        });

        test('tipo do sistema: muda a descrição, mas não desativa (409)', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.update('SERIAL', { description: 'Nº de série' });
            expect(repo.update).toHaveBeenCalledWith('SERIAL', { description: 'Nº de série', status_type: 1 });
            await expect(useCases.update('SERIAL', { status_type: 0 })).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_IDENTIFIER_TYPE_SYSTEM' });
            await useCases.update('IMEI', { is_system: 1 }); // ignorado: o PUT não grava is_system
            expect(repo.update).toHaveBeenLastCalledWith('IMEI', { description: 'IMEI', status_type: 1 });
            expect(repo.update).toHaveBeenCalledTimes(2);
        });
    });
});
