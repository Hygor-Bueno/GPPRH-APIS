/**
 * @fileoverview Adapter SQL Server — filiais e colaboradores do Protheus para o OCPP.
 *
 * Sem cópia em tabela do módulo (regra da casa: ler o Protheus ao vivo).
 * As filiais mudam raramente e aparecem em toda listagem, por isso ficam em
 * cache por processo durante `BRANCH_CACHE_MS`.
 *
 * @module modules/global/infrastructure/ocpp/sqlserver-ocpp-protheus.directory
 */

const { poolPromise: protheusPool } = require('../../../../config/protheus');
const { poolPromise: gippPool, sql } = require('../../../../config/sqlserver');
const { AppError } = require('../../../../errors/app.error');
const { OcppErrorCode } = require('../../domain/ocpp/ocpp.enums');
const { OcppProtheusDirectoryPort, employeeKey } = require('../../application/ocpp/ports/ocpp-external.ports');
const {
    SQL_LIST_BRANCHES, sqlFindEmployeesByKey, SQL_SEARCH_EMPLOYEES,
} = require('../../repositories/sqlserver/ocpp-protheus.queries');

const BRANCH_CACHE_MS = 10 * 60 * 1000;
/** 2 parâmetros por par: bem abaixo do teto de 2.100 do SQL Server. */
const CHUNK = 500;

/** `EmployeeDemiss` vem como `AAAAMMDD`, Date ou em branco: em branco = ativo. */
function isActive(dismissed) {
    if (dismissed === null || dismissed === undefined) return true;
    if (dismissed instanceof Date) return false;
    return String(dismissed).trim() === '';
}

function shapeEmployee(row) {
    return {
        branch_code: row.branch_code,
        branch_name: row.branch_name,
        registration: row.registration,
        name: row.name || row.full_name,
        full_name: row.full_name,
        active: isActive(row.dismissed),
    };
}

function protheusError(error) {
    if (error instanceof AppError) return error;
    return new AppError('Não foi possível consultar o Protheus. Tente novamente.', 500, {
        code: OcppErrorCode.ProtheusError,
        details: error,
    });
}

class SqlServerOcppProtheusDirectory extends OcppProtheusDirectoryPort {
    constructor() {
        super();
        this._branches = null;
        this._branchesAt = 0;
    }

    async listBranches() {
        if (this._branches && Date.now() - this._branchesAt < BRANCH_CACHE_MS) return this._branches;
        try {
            const pool = await protheusPool;
            const { recordset } = await pool.request().query(SQL_LIST_BRANCHES);
            this._branches = recordset;
            this._branchesAt = Date.now();
            return recordset;
        } catch (error) {
            throw protheusError(error);
        }
    }

    async findEmployees(keys) {
        const unique = [...new Map(keys.map(k => [employeeKey(k.branch_code, k.registration), k])).values()];
        const result = new Map();
        if (!unique.length) return result;
        try {
            const pool = await gippPool;
            for (let i = 0; i < unique.length; i += CHUNK) {
                const chunk = unique.slice(i, i + CHUNK);
                const request = pool.request();
                chunk.forEach((k, index) => {
                    request.input(`b${index}`, sql.VarChar(10), k.branch_code);
                    request.input(`m${index}`, sql.VarChar(10), k.registration);
                });
                const { recordset } = await request.query(sqlFindEmployeesByKey(chunk.length));
                for (const row of recordset) {
                    const employee = shapeEmployee(row);
                    const key = employeeKey(employee.branch_code, employee.registration);
                    // Readmissão pode repetir o par: o contrato ativo prevalece.
                    if (!result.has(key) || (employee.active && !result.get(key).active)) result.set(key, employee);
                }
            }
            return result;
        } catch (error) {
            throw protheusError(error);
        }
    }

    async searchEmployees({ search, branch_code = null, limit = 30 }) {
        try {
            const pool = await gippPool;
            const { recordset } = await pool.request()
                .input('search', sql.VarChar(100), `%${search}%`)
                .input('branch_code', sql.VarChar(10), branch_code)
                .input('limit', sql.Int, limit)
                .query(SQL_SEARCH_EMPLOYEES);
            return recordset.map(shapeEmployee);
        } catch (error) {
            throw protheusError(error);
        }
    }
}

module.exports = { SqlServerOcppProtheusDirectory };
