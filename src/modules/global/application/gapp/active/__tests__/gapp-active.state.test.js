const { GappActiveUseCases } = require('../gapp-active.use-cases');

const GAPP_USER = { user_id: 10, work_group_fk: 5 };

function build() {
    const repository = {
        findIsVehicleByActiveId: jest.fn().mockResolvedValue({ is_vehicle: 0 }),
        findById: jest.fn().mockResolvedValue({ active_id: 100, status_active: 1 }),
        saveActive: jest.fn().mockResolvedValue({ id: 100 }),
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue(GAPP_USER) };
    return { repository, useCases: new GappActiveUseCases({ repository, userRepository, insuranceRepository: {} }) };
}

describe('GappActiveUseCases.save — ciclo de vida e condição', () => {
    it('manda os campos em asset_state, fora do corpo da procedure', async () => {
        const { repository, useCases } = build();
        await useCases.save({ active_id: 100, status_active: 1, lifecycle_status: 'IN_STOCK', asset_condition: 'GOOD' }, { id: 1 });
        const payload = repository.saveActive.mock.calls[0][0];
        expect(payload.asset_state).toEqual({ lifecycle_status: 'IN_STOCK', asset_condition: 'GOOD' });
        expect(payload).not.toHaveProperty('lifecycle_status');
        expect(payload).not.toHaveProperty('asset_condition');
    });

    it('sem os campos (liga/desliga do menu) não mexe no estado', async () => {
        const { repository, useCases } = build();
        await useCases.save({ active_id: 100, status_active: 0, status_reason: 'Equipamento quebrado' }, { id: 1 });
        expect(repository.saveActive.mock.calls[0][0].asset_state).toEqual({});
    });

    it('recusa código inválido antes de gravar', async () => {
        const { repository, useCases } = build();
        await expect(useCases.save({ active_id: 100, status_active: 1, lifecycle_status: 'SOLD' }, { id: 1 }))
            .rejects.toMatchObject({ statusCode: 400 });
        expect(repository.saveActive).not.toHaveBeenCalled();
    });
});
