/**
 * @fileoverview Controller — colaboradores cadastrados no GIPP
 * (`gipp_rh_employees`). Só leitura; mesmo formato de
 * `GET /gipp-rh/employees-paginated` (Protheus).
 *
 * @module modules/global/controllers/gipp-rh-gipp-employee.controller
 */

const { GippEmployeeUseCases } = require('../application/gipp-rh/gipp-employee/gipp-employee.use-cases');
const { SqlServerGippEmployeeRepository } = require('../infrastructure/gipp-rh/sqlserver-gipp-employee.repository');
const { respond } = require('../../../utils/respond');

const useCases = new GippEmployeeUseCases({ repository: new SqlServerGippEmployeeRepository() });

/**
 * Lista paginada.
 * Query: `page`, `pageSize`, `name`, `costCenter`, `branch`, `cnpj`,
 * `status` ('A' ativos | 'D' desligados), `type` (ex.: 'ESTAGIARIO').
 * @route GET /gipp-rh/gipp-employees-paginated
 */
async function getGippEmployeesPaginated(req, res) {
    const data = await useCases.getEmployeesPaginated(req.query);
    return respond.ok(res, data);
}

/**
 * Um colaborador pela chave filial + matrícula.
 * @route GET /gipp-rh/gipp-employees/:branchCode/:employeeId
 */
async function getGippEmployee(req, res) {
    const data = await useCases.getEmployeeByKey(req.params.branchCode, req.params.employeeId);
    return respond.ok(res, data);
}

module.exports = {
    getGippEmployeesPaginated,
    getGippEmployee,
};
