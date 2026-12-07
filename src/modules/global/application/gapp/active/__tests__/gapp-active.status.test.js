/**
 * Desativar pelo menu exige motivo, que segue no payload (`status_reason`)
 * para o repositório carimbar o histórico; a edição completa não muda a situação.
 */
const { GappActiveUseCases } = require('../gapp-active.use-cases');

function build(current = { active_id: 100, status_active: 1 }) {
    const repository = {
        findIsVehicleByActiveId: jest.fn().mockResolvedValue({ is_vehicle: 1 }),
        findById: jest.fn().mockResolvedValue(current),
        saveActive: jest.fn().mockResolvedValue({ id: 100 }),
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ user_id: 10, work_group_fk: 5 }) };
    return { repository, useCases: new GappActiveUseCases({ repository, userRepository, insuranceRepository: {} }) };
}

describe('GappActiveUseCases.save — ativar/desativar', () => {
    it('desativar sem motivo é recusado antes de gravar', async () => {
        const { repository, useCases } = build();
        await expect(useCases.save({ active_id: 100, status_active: 0 }, { id: 1 }))
            .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_DEACTIVATION_REASON_REQUIRED' });
        expect(repository.saveActive).not.toHaveBeenCalled();
    });

    it('desativar com motivo leva o texto limpo ao repositório', async () => {
        const { repository, useCases } = build();
        await useCases.save({ active_id: 100, status_active: 0, status_reason: '  Vendido  ' }, { id: 1 });
        expect(repository.saveActive.mock.calls[0][0]).toMatchObject({ active_id: 100, status_active: 0, status_reason: 'Vendido' });
    });

    it('ativar não leva motivo (mesmo se vier)', async () => {
        const { repository, useCases } = build({ active_id: 100, status_active: 0 });
        await useCases.save({ active_id: 100, status_active: 1, status_reason: 'qualquer coisa' }, { id: 1 });
        expect(repository.saveActive.mock.calls[0][0]).not.toHaveProperty('status_reason');
    });

    it('edição completa que muda a situação é recusada', async () => {
        const { repository, useCases } = build();
        await expect(useCases.save({ active_id: 100, status_active: 0, brand: 'X', status_reason: 'Vendido' }, { id: 1 }))
            .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_ACTIVE_STATUS_MENU_ONLY' });
        expect(repository.saveActive).not.toHaveBeenCalled();
    });

    it('edição completa sem mudar a situação não leva motivo', async () => {
        const { repository, useCases } = build();
        await useCases.save({ active_id: 100, status_active: 1, brand: 'X', status_reason: 'sobrou' }, { id: 1 });
        expect(repository.saveActive.mock.calls[0][0]).not.toHaveProperty('status_reason');
    });
});
