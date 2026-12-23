/**
 * @fileoverview Adapter SQL Server — implementa `GippEmployeeRepositoryPort`
 * sobre `GIPP.dbo.gipp_rh_employees` (pool `config/sqlserver`, que alcança o
 * TMPPRD12 para empresa/filial e centro de custo).
 *
 * @module modules/global/infrastructure/gipp-rh/sqlserver-gipp-employee.repository
 */

const { poolPromise, sql } = require('../../../../config/sqlserver');
const { AppError } = require('../../../../errors/app.error');
const { GippEmployeeRepositoryPort } = require('../../application/gipp-rh/gipp-employee/ports/gipp-employee-repository.port');
const {
    sqlGetGippEmployeesPaginated,
    sqlGetGippEmployeeByKey,
} = require('../../repositories/sqlserver/gipp-rh-gipp-employee.queries');

class SqlServerGippEmployeeRepository extends GippEmployeeRepositoryPort {
    /** @private */
    async _run(fn, fallbackMessage) {
        try {
            return await fn();
        } catch (error) {
            if (error instanceof AppError) throw error;
            throw new AppError(error.message || fallbackMessage, 500, {
                code: error.code || 'SQLSERVER_ERROR',
                details: error,
            });
        }
    }

    async findEmployeesPaginated(filters) {
        return this._run(async () => {
            const pool = await poolPromise;
            const result = await pool.request()
                .input('PageNumber', sql.Int, filters.page)
                .input('PageSize', sql.Int, filters.pageSize)
                .input('EmployeeName', sql.VarChar(100), filters.name)
                .input('CostCenterCode', sql.VarChar(9), filters.costCenter)
                .input('BranchCode', sql.VarChar(4), filters.branch)
                .input('CompanyCNPJ', sql.VarChar(14), filters.cnpj)
                .input('Status', sql.Char(1), filters.status)
                .input('EmployeeType', sql.VarChar(15), filters.type)
                .query(sqlGetGippEmployeesPaginated());
            return result.recordset;
        }, 'Erro ao buscar colaboradores do GIPP');
    }

    async findEmployeeByKey(branchCode, employeeId) {
        return this._run(async () => {
            const pool = await poolPromise;
            const result = await pool.request()
                .input('BranchCode', sql.VarChar(4), branchCode)
                .input('EmployeeID', sql.VarChar(6), employeeId)
                .query(sqlGetGippEmployeeByKey());
            return result.recordset?.[0] || null;
        }, 'Erro ao buscar colaborador do GIPP');
    }
}

module.exports = { SqlServerGippEmployeeRepository };
