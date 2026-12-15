/**
 * @fileoverview Adapter SQL Server — colaboradores ativos e demitidos para
 * escolher o representante na migração TEMPORÁRIA dos B.O.s.
 *
 * @module modules/global/infrastructure/ocpp/migration/sqlserver-migration-employee.directory
 */

const { poolPromise, sql } = require('../../../../../config/sqlserver');
const { AppError } = require('../../../../../errors/app.error');
const { SQL_SEARCH_MIGRATION_EMPLOYEES } = require('../../../repositories/sqlserver/ocpp-migration/ocpp-migration-employee.queries');

/** `AAAAMMDD`, Date ou branco → `AAAA-MM-DD` ou `null`. */
function toIsoDate(value) {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
    const digits = String(value ?? '').trim();
    return /^\d{8}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : null;
}

class SqlServerMigrationEmployeeDirectory {
    /**
     * @param {{ search: ?string, branch_code: ?string, situation: 'all'|'active'|'dismissed', page: number, limit: number }} filters
     * @returns {Promise<{ items: object[], total: number }>}
     */
    async search({ search, branch_code, situation, page, limit }) {
        try {
            const pool = await poolPromise;
            const { recordset } = await pool.request()
                .input('search', sql.VarChar(100), search ? `%${search}%` : null)
                .input('branch_code', sql.VarChar(10), branch_code || null)
                .input('situation', sql.VarChar(10), situation)
                .input('offset', sql.Int, (page - 1) * limit)
                .input('limit', sql.Int, limit)
                .query(SQL_SEARCH_MIGRATION_EMPLOYEES);
            return { items: recordset.map(shape), total: Number(recordset[0]?.total ?? 0) };
        } catch (error) {
            throw new AppError('Não foi possível buscar os colaboradores no Protheus.', 502, { code: 'OCPP_MIGRATION_EMPLOYEES', details: error.message });
        }
    }
}

function shape(row) {
    const dismissed = toIsoDate(row.dismissed);
    return {
        branch_code: row.branch_code,
        branch_name: row.branch_name,
        registration: row.registration,
        name: row.name || row.full_name,
        full_name: row.full_name,
        cost_center: row.cost_center,
        admitted: toIsoDate(row.admitted),
        dismissed,
        active: !dismissed,
    };
}

module.exports = { SqlServerMigrationEmployeeDirectory, toIsoDate };
