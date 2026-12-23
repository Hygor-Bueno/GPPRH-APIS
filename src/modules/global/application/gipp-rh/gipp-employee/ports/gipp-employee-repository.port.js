/**
 * @fileoverview Porta (contrato) de leitura — colaboradores cadastrados no GIPP
 * (`GIPP.dbo.gipp_rh_employees`).
 *
 * Mesmo formato de linha de `GET /gipp-rh/employees-paginated` (Protheus):
 * EmployeeID, EmployeeName, EmployeeAdmiss, EmployeeDemiss, CostCenterCode,
 * CostCenterDescription, BranchCode, BranchName, CompanyName, CompanyCNPJ.
 *
 * @module modules/global/application/gipp-rh/gipp-employee/ports/gipp-employee-repository.port
 */

class GippEmployeeRepositoryPort {
    /**
     * @param {{page: number, pageSize: number, name: string|null, costCenter: string|null,
     *          branch: string|null, cnpj: string|null, status: string|null, type: string|null}} filters
     *        já validados e normalizados pelo caso de uso
     * @returns {Promise<object[]>} linhas com CurrentPage, TotalPages e TotalRecords
     */
    findEmployeesPaginated(filters) { throw new Error('Not implemented'); }

    /**
     * @param {string} branchCode  filial (RA_FILIAL, 4 dígitos)
     * @param {string} employeeId  matrícula (RA_MAT)
     * @returns {Promise<object|null>}
     */
    findEmployeeByKey(branchCode, employeeId) { throw new Error('Not implemented'); }
}

module.exports = { GippEmployeeRepositoryPort };
