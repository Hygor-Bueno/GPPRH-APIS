const { GappExpensesUseCases } = require('../gapp-expenses.use-cases');

// Casos de validação do lançamento (manutenção, combustível, multa, exclusão e escopo).
const GAPP_USER = { user_id: 10, work_group_fk: 5 };
const CURRENT_USER = { id: 1 };
const BASE = { active_id_fk: 1, date: '2026-12-14', hour: '10:00', description: 'x' };

function makeDeps(overrides = {}) {
    const repository = {
        findActiveWorkGroup: jest.fn().mockResolvedValue({ work_group_fk: 5 }),
        findExpenseType: jest.fn().mockResolvedValue({ exp_type_id_fk: 2 }),
        createExpenseWithDetail: jest.fn().mockResolvedValue({ expen_id: 100 }),
        updateExpenseWithDetail: jest.fn().mockResolvedValue({ expen_id: 100 }),
        findTankCapacity: jest.fn().mockResolvedValue({ tank_capacity: null }),
        findLastKm: jest.fn().mockResolvedValue(null),
        findNextKm: jest.fn().mockResolvedValue(null),
        ...overrides,
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue(GAPP_USER) };
    return { repository, useCases: new GappExpensesUseCases({ repository, userRepository }) };
}

const maintenance = (total, detail) => ({ ...BASE, exp_type_id_fk: 2, total_value: total, maintenance: detail });
const fuel = (detail, extra = {}) => ({ ...BASE, exp_type_id_fk: 1, total_value: 100, fuel: { fuel_type_id_fk: 1, ...detail }, ...extra });
const savedDetail = repository => repository.createExpenseWithDetail.mock.calls[0][2];

describe('manutenção', () => {
    test('soma em centavos e itens recalculados pela lista (0,1 + 2 × 0,1 = 0,30)', async () => {
        const { useCases, repository } = makeDeps();
        await useCases.create(maintenance('0.3', { service_value: '0.1', value_parts: 999, list_parts: { list: [{ value: '0.1', quantity: '2' }] } }), CURRENT_USER);
        expect(savedDetail(repository)).toMatchObject({ service_value: 0.1, value_parts: 0.2 });
    });

    test('soma divergente → 400 dizendo quanto falta', async () => {
        const { useCases, repository } = makeDeps();
        await expect(useCases.create(maintenance(500, { service_value: 300 }), CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('Faltam') });
        expect(repository.createExpenseWithDetail).not.toHaveBeenCalled();
    });

    test('sem garantia: o prazo vira null em vez de recusar', async () => {
        const { useCases, repository } = makeDeps();
        await useCases.create(maintenance(100, { service_value: 100, warranty: 0, validity: '2027-01-01', date_next: '' }), CURRENT_USER);
        expect(savedDetail(repository)).toMatchObject({ warranty: 0, validity: null, date_next: null });
    });

    test('com garantia e sem prazo → 400 (também com "1" em texto)', async () => {
        const { useCases } = makeDeps();
        await expect(useCases.create(maintenance(100, { service_value: 100, warranty: '1', validity: '' }), CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, message: 'Informe o prazo da garantia.' });
    });
});

describe('combustível', () => {
    test('veículo sem capacidade do tanque cadastrada não bloqueia', async () => {
        const { useCases, repository } = makeDeps();
        await useCases.create(fuel({ km_day: 1000, liter_qtd: 40 }), CURRENT_USER);
        expect(repository.createExpenseWithDetail).toHaveBeenCalled();
    });

    test('litros acima da capacidade → 400', async () => {
        const { useCases } = makeDeps({ findTankCapacity: jest.fn().mockResolvedValue({ tank_capacity: 30 }) });
        await expect(useCases.create(fuel({ km_day: 1000, liter_qtd: 40 }), CURRENT_USER)).rejects.toMatchObject({ statusCode: 400 });
    });

    test('no update, compara com o abastecimento anterior e o seguinte (sem contar a própria despesa)', async () => {
        const { useCases, repository } = makeDeps({
            findExpenseType: jest.fn().mockResolvedValue({ exp_type_id_fk: 1 }),
            findLastKm: jest.fn().mockResolvedValue({ km_day: 900 }),
            findNextKm: jest.fn().mockResolvedValue({ km_day: 1100 }),
        });
        await useCases.update(50, fuel({ km_day: 1000, liter_qtd: 10 }), CURRENT_USER);
        expect(repository.findLastKm).toHaveBeenCalledWith(1, 50);
        expect(repository.findNextKm).toHaveBeenCalledWith(1, 50);
        await expect(useCases.update(50, fuel({ km_day: 1200, liter_qtd: 10 }), CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('seguinte') });
    });

    test('campo obrigatório do detalhe agora é cobrado (antes `require` não valia)', async () => {
        const { useCases } = makeDeps();
        await expect(useCases.create(fuel({ km_day: 1000, liter_qtd: 10, fuel_type_id_fk: null }), CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('fuel_type_id_fk') });
    });
});

describe('regras gerais', () => {
    test('desconto maior que o total → 400 (antes saía sem status)', async () => {
        const { useCases } = makeDeps();
        await expect(useCases.create({ ...BASE, exp_type_id_fk: 6, total_value: '10', discount: '20' }, CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400 });
    });

    test('multa sem AIT → 400', async () => {
        const { useCases } = makeDeps();
        const fine = { infraction: 'x', gravity: 'LEVE', points: 3, article_ctb: '1' };
        await expect(useCases.create({ ...BASE, exp_type_id_fk: 4, total_value: 100, fine }, CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('ait') });
    });

    test('update só encontra despesa do grupo do usuário', async () => {
        const { useCases, repository } = makeDeps({ findExpenseType: jest.fn().mockResolvedValue(null) });
        await expect(useCases.update(7, maintenance(100, { service_value: 100 }), CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
        expect(repository.findExpenseType).toHaveBeenCalledWith(7, 5);
    });

    test('exclusão lógica não revalida nem regrava o detalhe', async () => {
        const { useCases, repository } = makeDeps();
        await useCases.update(7, { ...maintenance(500, { service_value: 1 }), status_expen: 0 }, CURRENT_USER);
        expect(repository.updateExpenseWithDetail).toHaveBeenCalledWith(7, expect.objectContaining({ status_expen: 0 }), 2, null, 1);
    });
});
