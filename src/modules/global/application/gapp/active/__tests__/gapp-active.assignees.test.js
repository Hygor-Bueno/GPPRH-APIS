const { GappActiveUseCases } = require('../gapp-active.use-cases');

const ASSIGNEES = [{ name: 'Ana', registration: '000123' }];
/** Todo ativo que não é veículo precisa de identificador no cadastro. */
const IDS = [{ identifier_type: 'PATRIMONIO', identifier_value: 'P1' }];

function makeDeps(termOverrides = {}) {
    const repository = { findById: jest.fn().mockResolvedValue(null), saveActive: jest.fn().mockResolvedValue({ id: 120 }) };
    const termUseCases = {
        prepareAssignees: jest.fn(list => list ?? []),
        addAssigneesToNewAsset: jest.fn().mockResolvedValue(undefined),
        ...termOverrides,
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ user_id: 10, work_group_fk: 5 }) };
    return { repository, termUseCases, useCases: new GappActiveUseCases({ repository, userRepository, insuranceRepository: {}, termUseCases }) };
}

describe('GappActiveUseCases — colaboradores vinculados sem termo no cadastro', () => {
    test('valida antes, grava o ativo sem a lista e depois os vínculos com o _user.id', async () => {
        const { useCases, repository, termUseCases } = makeDeps();
        const result = await useCases.save({ status_active: 1, is_vehicle: 0, identifiers: IDS, assignees: ASSIGNEES }, { id: 476 });
        expect(termUseCases.prepareAssignees).toHaveBeenCalledWith(ASSIGNEES);
        expect(repository.saveActive.mock.calls[0][0]).not.toHaveProperty('assignees');
        expect(termUseCases.addAssigneesToNewAsset).toHaveBeenCalledWith(120, ASSIGNEES, 476);
        expect(result).toEqual({ id: 120 });
    });

    test('lista inválida não cria o ativo', async () => {
        const { useCases, repository } = makeDeps({ prepareAssignees: jest.fn(() => { throw Object.assign(new Error('repetido'), { statusCode: 400 }); }) });
        await expect(useCases.save({ status_active: 1, is_vehicle: 0, identifiers: IDS, assignees: ASSIGNEES }, { id: 476 })).rejects.toMatchObject({ statusCode: 400 });
        expect(repository.saveActive).not.toHaveBeenCalled();
    });

    test('falha ao gravar os vínculos depois do ativo criado vira aviso', async () => {
        const { useCases } = makeDeps({ addAssigneesToNewAsset: jest.fn().mockRejectedValue(new Error('banco fora')) });
        const result = await useCases.save({ status_active: 1, is_vehicle: 0, identifiers: IDS, assignees: ASSIGNEES }, { id: 476 });
        expect(result.assignees_warning).toMatch(/Ativo #120 registrado.*banco fora/);
    });

    test('no PUT a lista é ignorada', async () => {
        const { useCases, repository, termUseCases } = makeDeps();
        repository.findById.mockResolvedValue({ active_id: 120, status_active: 1 });
        repository.findIsVehicleByActiveId = jest.fn().mockResolvedValue({ is_vehicle: 0 });
        await useCases.save({ active_id: 120, status_active: 1, assignees: ASSIGNEES }, { id: 476 });
        expect(termUseCases.addAssigneesToNewAsset).not.toHaveBeenCalled();
        expect(repository.saveActive.mock.calls[0][0]).not.toHaveProperty('assignees');
    });

    test('lote recusa colaboradores', async () => {
        const { useCases } = makeDeps();
        await expect(useCases.save({ status_active: 1, is_vehicle: 0, quantity: 3, assignees: ASSIGNEES }, { id: 476 }))
            .rejects.toMatchObject({ statusCode: 400 });
    });
});
