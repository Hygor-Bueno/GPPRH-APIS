const { GappActiveUseCases } = require('../gapp-active.use-cases');
const { AppError } = require('../../../../../../errors/app.error');
const { batchError, MAX_BATCH } = require('../../../../domain/gapp/active-batch.rules');

const GAPP_USER = { user_id: 10, work_group_fk: 5 };
const CURRENT_USER = { id: 1 };
const BODY = { brand: 'Dell', status_active: 1, id_active_class_fk: 3 };
/** Um identificador por ativo (exigido para quem não é veículo). */
const ids = n => Array.from({ length: n }, (_, i) => ({ identifier_type: 'PATRIMONIO', identifier_value: `P${i + 1}` }));

function makeUseCases(saveActive = jest.fn(async () => ({ id: ++makeUseCases.next }))) {
    const repository = { saveActive, findById: jest.fn().mockResolvedValue(null) };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue(GAPP_USER) };
    const identifierUseCases = {
        prepareForNewAsset: jest.fn(async list => (list ?? []).map(item => ({ type: item.identifier_type, value: item.identifier_value, isPrimary: false }))),
        addToNewAsset: jest.fn().mockResolvedValue(undefined),
    };
    return { repository, identifierUseCases, useCases: new GappActiveUseCases({ repository, userRepository, insuranceRepository: {}, identifierUseCases }) };
}
makeUseCases.next = 100;

describe('batchError', () => {
    test('sem quantity ou 1 = cadastro normal', () => {
        expect(batchError(BODY)).toBeNull();
        expect(batchError({ ...BODY, quantity: 1, is_vehicle: 1 })).toBeNull();
    });
    test('quantidade fora de 1..MAX ou não inteira', () => {
        expect(batchError({ quantity: 0 })).toMatch('1 a');
        expect(batchError({ quantity: MAX_BATCH + 1 })).toMatch(String(MAX_BATCH));
        expect(batchError({ quantity: 2.5 })).toBeTruthy();
    });
    test('lote só para ativo novo e sem tipo (identificadores são conferidos à parte)', () => {
        expect(batchError({ quantity: 3, active_id: 9 })).toMatch('ativo novo');
        expect(batchError({ quantity: 3, is_vehicle: 1 })).toMatch('sem tipo');
        expect(batchError({ quantity: 3, smartphone: { imei: '1' } })).toMatch('sem tipo');
        expect(batchError({ quantity: 3, insurance: {} })).toBeNull(); // objeto vazio = sem seguro
        expect(batchError({ quantity: 3, identifiers: [{ identifier_type: 'SERIAL' }] })).toBeNull();
        expect(batchError({ quantity: 3, identifiers: [] })).toBeNull();
    });
});

describe('save em lote', () => {
    test('grava N ativos iguais, um por vez, sem quantity nem identifiers no payload', async () => {
        const { useCases, repository } = makeUseCases();
        const result = await useCases.save({ ...BODY, quantity: 3, identifiers: ids(3) }, CURRENT_USER);
        expect(repository.saveActive).toHaveBeenCalledTimes(3);
        const payload = repository.saveActive.mock.calls[0][0];
        expect(payload).toMatchObject({ brand: 'Dell', user_id_fk: 10, work_group_fk: 5 });
        expect(payload).not.toHaveProperty('quantity');
        expect(payload).not.toHaveProperty('identifiers');
        expect(result.ids).toHaveLength(3);
        expect(result.id).toBe(result.ids[0]);
        expect(result.batch_warning).toBeUndefined();
    });

    test('para no meio: devolve os gravados com batch_warning (não lança)', async () => {
        const saveActive = jest.fn()
            .mockResolvedValueOnce({ id: 1 }).mockResolvedValueOnce({ id: 2 })
            .mockRejectedValueOnce(new AppError('falhou', 500));
        const { useCases } = makeUseCases(saveActive);
        const result = await useCases.save({ ...BODY, quantity: 5, identifiers: ids(5) }, CURRENT_USER);
        expect(saveActive).toHaveBeenCalledTimes(3);
        expect(result).toMatchObject({ id: 1, ids: [1, 2] });
        expect(result.batch_warning).toMatch('2 de 5');
        expect(result.batch_warning).toMatch('Identificadores não usados: P3, P4, P5.');
    });

    test('falha no primeiro: erro normal, nada gravado', async () => {
        const saveActive = jest.fn().mockRejectedValue(new AppError('classe inválida', 400));
        const { useCases } = makeUseCases(saveActive);
        await expect(useCases.save({ ...BODY, quantity: 4, identifiers: ids(4) }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400 });
        expect(saveActive).toHaveBeenCalledTimes(1);
    });

    test('lote inválido → 400 antes de gravar', async () => {
        const { useCases, repository } = makeUseCases();
        await expect(useCases.save({ ...BODY, quantity: 2, is_vehicle: 1 }, CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_ACTIVE_BATCH_INVALID' });
        expect(repository.saveActive).not.toHaveBeenCalled();
    });

    test('quantity 1 segue o cadastro normal (com identificadores)', async () => {
        const { useCases, repository } = makeUseCases();
        const result = await useCases.save({ ...BODY, quantity: 1, identifiers: ids(1) }, CURRENT_USER);
        expect(repository.saveActive).toHaveBeenCalledTimes(1);
        expect(repository.saveActive.mock.calls[0][0]).not.toHaveProperty('quantity');
        expect(result).not.toHaveProperty('ids');
    });

    test('identificadores: um por ativo, o ativo i recebe o identificador i', async () => {
        const saveActive = jest.fn().mockResolvedValueOnce({ id: 11 }).mockResolvedValueOnce({ id: 12 });
        const { useCases, identifierUseCases } = makeUseCases(saveActive);
        await useCases.save({ ...BODY, quantity: 2, identifiers: ids(2) }, CURRENT_USER);
        expect(identifierUseCases.prepareForNewAsset).toHaveBeenCalledWith(ids(2));
        expect(identifierUseCases.addToNewAsset).toHaveBeenNthCalledWith(1, 11, [expect.objectContaining({ value: 'P1' })]);
        expect(identifierUseCases.addToNewAsset).toHaveBeenNthCalledWith(2, 12, [expect.objectContaining({ value: 'P2' })]);
    });

    test('quantidade de identificadores diferente da de ativos → 400 antes de gravar', async () => {
        const { useCases, repository } = makeUseCases();
        for (const list of [[], ids(2), ids(4)]) {
            await expect(useCases.save({ ...BODY, quantity: 3, identifiers: list }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_ACTIVE_IDENTIFIER_REQUIRED' });
        }
        expect(repository.saveActive).not.toHaveBeenCalled();
    });

    test('identificador já usado (validação da lista) → nada gravado', async () => {
        const { useCases, repository, identifierUseCases } = makeUseCases();
        identifierUseCases.prepareForNewAsset.mockRejectedValue(new AppError('em uso', 409));
        await expect(useCases.save({ ...BODY, quantity: 2, identifiers: ids(2) }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409 });
        expect(repository.saveActive).not.toHaveBeenCalled();
    });

    test('falha ao gravar o identificador de um ativo não para o lote: vira aviso', async () => {
        const saveActive = jest.fn().mockResolvedValueOnce({ id: 21 }).mockResolvedValueOnce({ id: 22 });
        const { useCases, identifierUseCases } = makeUseCases(saveActive);
        identifierUseCases.addToNewAsset.mockRejectedValueOnce(new Error('falhou'));
        const result = await useCases.save({ ...BODY, quantity: 2, identifiers: ids(2) }, CURRENT_USER);
        expect(result.ids).toEqual([21, 22]);
        expect(result.identifiers_warning).toMatch('#21');
    });
});
