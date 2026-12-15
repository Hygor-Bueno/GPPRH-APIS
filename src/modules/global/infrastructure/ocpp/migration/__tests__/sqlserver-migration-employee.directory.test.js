jest.mock('../../../../../../config/sqlserver', () => ({ poolPromise: Promise.resolve(null), sql: {} }));
const { toIsoDate } = require('../sqlserver-migration-employee.directory');
const { SQL_SEARCH_MIGRATION_EMPLOYEES } = require('../../../../repositories/sqlserver/ocpp-migration/ocpp-migration-employee.queries');

describe('colaboradores da migração (ativos e demitidos)', () => {
    it('data do Protheus: AAAAMMDD, Date ou branco', () => {
        expect(toIsoDate('20230115')).toBe('2023-01-15');
        expect(toIsoDate(new Date(Date.UTC(2023, 0, 15)))).toBe('2023-01-15');
        expect(toIsoDate('        ')).toBeNull();
        expect(toIsoDate(null)).toBeNull();
    });

    it('usa a view unificada (nunca SRA0x0 nem a procedure só de ativos) e filtra pela situação', () => {
        expect(SQL_SEARCH_MIGRATION_EMPLOYEES).toContain('view_employee_with_company_info');
        expect(SQL_SEARCH_MIGRATION_EMPLOYEES).not.toMatch(/SRA0\d0|pcr_get_employees_paginated/);
        expect(SQL_SEARCH_MIGRATION_EMPLOYEES).toMatch(/@situation = 'dismissed' AND NOT/);
    });
});
