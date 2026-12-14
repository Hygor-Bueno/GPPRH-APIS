const { MaintenanceProcessUseCases, normalizeFilters } = require('../maintenance-process.use-case');

const makeUseCases = (repository = {}) => new MaintenanceProcessUseCases({
    repository: {
        listMaintenanceProcess: jest.fn().mockResolvedValue([]),
        listMaintenanceProcessById: jest.fn().mockResolvedValue({ maint_process_id: 7, process_logs: [], holders: [] }),
        ...repository,
    },
});

describe('normalizeFilters', () => {
    test('mantém só os filtros conhecidos, sem espaços e sem vazios', () => {
        expect(normalizeFilters({ license_plates: ' abc1 ', imei: '', serial_number: 'SN', work_group_fk: 9 }))
            .toEqual({ license_plates: 'abc1', serial_number: 'SN' });
    });
    test('datas AAAA-MM-DD e status 0/1', () => {
        expect(normalizeFilters({ date_start: '2026-12-01', date_end: '2026-12-10', status_process: '1' }))
            .toEqual({ date_start: '2026-12-01', date_end: '2026-12-10', status_process: 1 });
    });
    test('data ou status inválidos → 400', () => {
        expect(() => normalizeFilters({ date_start: '01/12/2026' })).toThrow(expect.objectContaining({ statusCode: 400 }));
        expect(() => normalizeFilters({ status_process: '3' })).toThrow(expect.objectContaining({ statusCode: 400 }));
    });
});

describe('cancelamento', () => {
    test('em andamento → 2 (cancelado)', async () => {
        const useCases = makeUseCases({ cancelMaintenanceProcess: jest.fn().mockResolvedValue({ updated: 1 }) });
        expect(await useCases.cancelMaintenanceProcess('7')).toEqual({ maint_process_id: 7, status_process: 2 });
        expect(useCases.repository.cancelMaintenanceProcess).toHaveBeenCalledWith(7);
    });
    test('finalizado ou já cancelado → 409; inexistente → 404', async () => {
        const closed = makeUseCases({ cancelMaintenanceProcess: jest.fn().mockResolvedValue({ updated: 0 }) });
        await expect(closed.cancelMaintenanceProcess(7)).rejects.toMatchObject({ statusCode: 409 });
        const missing = makeUseCases({
            cancelMaintenanceProcess: jest.fn().mockResolvedValue({ updated: 0 }),
            listMaintenanceProcessById: jest.fn().mockResolvedValue(null),
        });
        await expect(missing.cancelMaintenanceProcess(7)).rejects.toMatchObject({ statusCode: 404 });
    });
    test('filtro aceita 0, 1 e 2; -1 deixou de existir', () => {
        expect(normalizeFilters({ status_process: '2' })).toEqual({ status_process: 2 });
        expect(() => normalizeFilters({ status_process: '-1' })).toThrow(expect.objectContaining({ statusCode: 400 }));
    });
});

describe('MaintenanceProcessUseCases', () => {
    test('lista com os filtros normalizados', async () => {
        const useCases = makeUseCases();
        await useCases.listMaintenanceProcess({ imei: ' 3567 ' });
        expect(useCases.repository.listMaintenanceProcess).toHaveBeenCalledWith({ imei: '3567' });
    });
    test('detalhe pelo id pedido', async () => {
        const useCases = makeUseCases();
        expect(await useCases.listMaintenanceProcessById('7')).toMatchObject({ maint_process_id: 7, holders: [] });
        expect(useCases.repository.listMaintenanceProcessById).toHaveBeenCalledWith(7);
    });
    test('processo inexistente → 404', async () => {
        const useCases = makeUseCases({ listMaintenanceProcessById: jest.fn().mockResolvedValue(null) });
        await expect(useCases.listMaintenanceProcessById(999)).rejects.toMatchObject({ statusCode: 404 });
    });
});
