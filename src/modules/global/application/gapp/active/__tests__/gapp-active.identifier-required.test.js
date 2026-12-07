/**
 * @fileoverview Identificador obrigatório (exceto veículo) no cadastro e na
 * edição do ativo; o ativar/desativar do menu continua livre.
 */

const { GappActiveUseCases } = require('../gapp-active.use-cases');

const USER = { id: 1 };
const ID = [{ identifier_type: 'SERIAL', identifier_value: 'S1' }];

function makeDeps({ count = 0, current = { active_id: 120, status_active: 1 }, isVehicle = 0 } = {}) {
    const repository = {
        saveActive: jest.fn().mockResolvedValue({ id: 120 }),
        findById: jest.fn().mockResolvedValue(current),
        findIsVehicleByActiveId: jest.fn().mockResolvedValue({ is_vehicle: isVehicle }),
    };
    const identifierUseCases = {
        prepareForNewAsset: jest.fn(async list => list ?? []),
        addToNewAsset: jest.fn(),
        countForActive: jest.fn().mockResolvedValue(count),
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ user_id: 10, work_group_fk: 5 }) };
    return { repository, identifierUseCases, useCases: new GappActiveUseCases({ repository, userRepository, insuranceRepository: {}, identifierUseCases }) };
}

describe('identificador obrigatório no ativo', () => {
    test('cadastro sem identificador → 400; veículo passa', async () => {
        const { useCases, repository } = makeDeps({ current: null });
        await expect(useCases.save({ status_active: 1, is_vehicle: 0 }, USER)).rejects.toMatchObject({ statusCode: 400, code: 'GAPP_ACTIVE_IDENTIFIER_REQUIRED' });
        await expect(useCases.save({ status_active: 1, is_vehicle: 0, identifiers: [] }, USER)).rejects.toMatchObject({ statusCode: 400 });
        expect(repository.saveActive).not.toHaveBeenCalled();
        await useCases.save({ status_active: 1, is_vehicle: 1 }, USER);
        await useCases.save({ status_active: 1, is_vehicle: 0, identifiers: ID }, USER);
        expect(repository.saveActive).toHaveBeenCalledTimes(2);
    });

    test('edição completa de ativo sem identificador → 409; com um, grava', async () => {
        const { useCases, repository } = makeDeps({ count: 0 });
        await expect(useCases.save({ active_id: 120, brand: 'Dell', status_active: 1, is_vehicle: 0 }, USER))
            .rejects.toMatchObject({ statusCode: 409, code: 'GAPP_ACTIVE_IDENTIFIER_REQUIRED' });
        expect(repository.saveActive).not.toHaveBeenCalled();

        const ok = makeDeps({ count: 1 });
        await ok.useCases.save({ active_id: 120, brand: 'Dell', status_active: 1, is_vehicle: 0 }, USER);
        expect(ok.repository.saveActive).toHaveBeenCalled();
    });

    test('ativar/desativar do menu não confere identificador', async () => {
        const { useCases, repository, identifierUseCases } = makeDeps({ count: 0 });
        await useCases.save({ active_id: 120, status_active: 0, status_reason: 'Vendido ao funcionário' }, USER);
        expect(identifierUseCases.countForActive).not.toHaveBeenCalled();
        expect(repository.saveActive).toHaveBeenCalled();
    });

    test('veículo sem identificador edita normalmente (tipo lido do cadastro)', async () => {
        const { useCases, repository, identifierUseCases } = makeDeps({ count: 0, isVehicle: 1 });
        await useCases.save({ active_id: 120, brand: 'Fiat', status_active: 1 }, USER);
        expect(identifierUseCases.countForActive).not.toHaveBeenCalled();
        expect(repository.saveActive).toHaveBeenCalled();
    });
});
