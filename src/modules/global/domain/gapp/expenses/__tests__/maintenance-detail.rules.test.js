const { normalizeMaintenanceDetail, maintenanceError, toCents } = require('../maintenance-detail.rules');

describe('maintenance-detail.rules', () => {
    test('toCents arredonda o ponto flutuante', () => {
        expect(toCents(0.1 + 0.2)).toBe(30);
        expect(toCents('12.345')).toBe(1235);
        expect(toCents('')).toBe(0);
    });

    test('itens recalculados pela lista; sem lista, usa value_parts', () => {
        expect(normalizeMaintenanceDetail({ list_parts: { list: [{ value: '10.5', quantity: 3 }] } }).value_parts).toBe(31.5);
        expect(normalizeMaintenanceDetail({ value_parts: '20' }).value_parts).toBe(20);
    });

    test('garantia 0/1, prazo só com garantia e vazios como null', () => {
        expect(normalizeMaintenanceDetail({ warranty: '0', validity: '2027-01-01' })).toMatchObject({ warranty: 0, validity: null });
        expect(normalizeMaintenanceDetail({ warranty: '1', validity: '2027-01-01' })).toMatchObject({ warranty: 1, validity: '2027-01-01' });
        expect(normalizeMaintenanceDetail({ date_next: '', km_day: '' })).toMatchObject({ date_next: null, km_day: null });
    });

    test('mensagens: falta, sobra, garantia sem prazo e soma certa', () => {
        const detail = normalizeMaintenanceDetail({ service_value: 100, value_parts: 50 });
        expect(maintenanceError(150, detail)).toBeNull();
        expect(maintenanceError(200, detail)).toMatch(/^Faltam/);
        expect(maintenanceError(120, detail)).toMatch(/passam/);
        expect(maintenanceError(150, { ...detail, warranty: 1, validity: null })).toBe('Informe o prazo da garantia.');
    });
});
