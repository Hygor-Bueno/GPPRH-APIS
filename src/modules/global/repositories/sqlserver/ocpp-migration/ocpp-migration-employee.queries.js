/**
 * @fileoverview Busca de colaboradores para a migração TEMPORÁRIA dos B.O.s:
 * ativos E demitidos (B.O. antigo tem representante que já saiu).
 *
 * Mesma view do resto do OCPP (`view_employee_with_company_info`, banco GIPP,
 * pool `config/sqlserver`) — nunca uma SRA0x0 direto. Não usa a procedure
 * `pcr_get_employees_paginated` (a do componente `Employees`), que só traz
 * ativos.
 *
 * `EmployeeDemiss` vem `AAAAMMDD`, Date ou em branco: em branco = ativo.
 *
 * Parâmetros: `@search` (já com `%`, ou NULL), `@branch_code` (ou NULL),
 * `@situation` ('all' | 'active' | 'dismissed'), `@offset`, `@limit`.
 *
 * @module modules/global/repositories/sqlserver/ocpp-migration/ocpp-migration-employee.queries
 */

const IS_ACTIVE = `(EmployeeDemiss IS NULL OR LTRIM(RTRIM(CONVERT(VARCHAR(20), EmployeeDemiss))) = '')`;

const SQL_SEARCH_MIGRATION_EMPLOYEES = `
    SELECT RTRIM(BranchCode)            AS branch_code,
           RTRIM(BranchName)            AS branch_name,
           RTRIM(EmployeeID)            AS registration,
           RTRIM(EmployeeName)          AS name,
           RTRIM(EmployeeFullName)      AS full_name,
           RTRIM(CostCenterDescription) AS cost_center,
           EmployeeAdmiss               AS admitted,
           EmployeeDemiss               AS dismissed,
           COUNT(*) OVER ()             AS total
      FROM view_employee_with_company_info
     WHERE (@search IS NULL OR EmployeeName LIKE @search OR EmployeeFullName LIKE @search OR EmployeeID LIKE @search)
       AND (@branch_code IS NULL OR BranchCode = @branch_code)
       AND (@situation = 'all'
            OR (@situation = 'active' AND ${IS_ACTIVE})
            OR (@situation = 'dismissed' AND NOT ${IS_ACTIVE}))
     ORDER BY EmployeeName, BranchCode, EmployeeID
    OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`;

module.exports = { SQL_SEARCH_MIGRATION_EMPLOYEES };
