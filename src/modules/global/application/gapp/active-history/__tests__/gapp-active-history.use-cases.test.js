const { GappActiveHistoryUseCases } = require('../gapp-active-history.use-cases');

const user = { id: 7 };
const row = id => ({ history_id: id, event_type: 'ASSET_UPDATED', changes: '{"used_in":{"from":1,"to":2}}' });

function build(rows) {
    const repository = {
        activeInGroup: jest.fn().mockResolvedValue(true),
        listByActive: jest.fn().mockResolvedValue(rows),
        findNames: jest.fn().mockResolvedValue({ units: {}, departments: {}, reasons: {}, classes: {} }),
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ work_group_fk: 3 }) };
    return { repository, useCases: new GappActiveHistoryUseCases({ repository, userRepository }) };
}

describe('GappActiveHistoryUseCases.list — em partes', () => {
    it('busca um a mais que o limit e avisa que há mais', async () => {
        const { repository, useCases } = build([row(9), row(8), row(7)]);
        const result = await useCases.list(1, { limit: 2 }, user);
        expect(repository.listByActive).toHaveBeenCalledWith(1, 3, null);
        expect(result.events.map(e => e.history_id)).toEqual([9, 8]);
        expect(result.has_more).toBe(true);
        expect(result.events[0].changes.used_in.to).toBe(2);
    });

    it('repassa o cursor before e encerra quando não há mais', async () => {
        const { repository, useCases } = build([row(3)]);
        const result = await useCases.list(1, { limit: 2, before: '5' }, user);
        expect(repository.listByActive).toHaveBeenCalledWith(1, 3, 5);
        expect(result.has_more).toBe(false);
    });

    it('ignora before inválido', async () => {
        const { repository, useCases } = build([]);
        await useCases.list(1, { before: 'abc' }, user);
        expect(repository.listByActive).toHaveBeenCalledWith(1, 201, null);
    });

    it('404 para ativo de outro grupo', async () => {
        const { repository, useCases } = build([]);
        repository.activeInGroup.mockResolvedValue(false);
        await expect(useCases.list(1, {}, user)).rejects.toMatchObject({ statusCode: 404 });
    });
});
