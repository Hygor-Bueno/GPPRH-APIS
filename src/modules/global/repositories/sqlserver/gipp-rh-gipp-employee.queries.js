/**
 * @fileoverview Consultas SQL puras — colaboradores cadastrados no GIPP
 * (`GIPP.dbo.gipp_rh_employees`: estagiários migrados do GIPP MySQL e, no
 * futuro, os demais funcionários).
 *
 * Devolve as MESMAS colunas de `GET /gipp-rh/employees-paginated` (SP
 * `pcr_get_employees_paginated`, Protheus), para o front tratar as duas listas
 * do mesmo jeito: EmployeeID, EmployeeName, EmployeeAdmiss, EmployeeDemiss,
 * CostCenterCode, CostCenterDescription, BranchCode, BranchName, CompanyName,
 * CompanyCNPJ (+ CurrentPage, TotalPages, TotalRecords na lista).
 *
 * Sem execução, sem I/O. Parâmetros sempre por `.input()`.
 *
 * @module modules/global/repositories/sqlserver/gipp-rh-gipp-employee.queries
 */

/** Empresas do Protheus com SRA/CTT próprias (mesma lista da gipp_rh_employees.RA_XEMP). */
const COMPANY_CODES = ['01', '02', '03', '06', '07', '08', '09'];

/** Centros de custo das 7 empresas, com a empresa de cada um. */
const CTT_UNION = COMPANY_CODES
    .map(code => `SELECT '${code}' AS emp,
                         RTRIM(CTT_FILIAL) COLLATE DATABASE_DEFAULT AS fil,
                         RTRIM(CTT_CUSTO)  COLLATE DATABASE_DEFAULT AS cc,
                         RTRIM(CTT_DESC01) COLLATE DATABASE_DEFAULT AS dsc
                    FROM TMPPRD12.dbo.CTT${code}0
                   WHERE D_E_L_E_T_ <> '*'`)
    .join('\n                  UNION ALL ');

/** CTE dos centros de custo — vai no início de toda consulta deste arquivo. */
const WITH_CTT = `
    WITH ctt AS (
                  ${CTT_UNION}
    )`;

/** Colunas no formato da lista do Protheus. */
const EMPLOYEE_COLUMNS = `
           e.RA_MAT      AS EmployeeID,
           e.RA_NOME     AS EmployeeName,
           e.RA_ADMISSA  AS EmployeeAdmiss,
           e.RA_DEMISSA  AS EmployeeDemiss,
           e.RA_CC       AS CostCenterCode,
           cc.dsc        AS CostCenterDescription,
           e.RA_FILIAL   AS BranchCode,
           co.BranchName,
           co.CompanyName,
           co.CompanyCNPJ`;

/**
 * Origem + junções. Centro de custo: o da filial do colaborador tem
 * preferência sobre o compartilhado (CTT_FILIAL em branco). Excluídos
 * (`D_E_L_E_T_ = '*'`) nunca aparecem.
 */
const EMPLOYEE_FROM = `
      FROM GIPP.dbo.gipp_rh_employees e
      OUTER APPLY (
            SELECT TOP 1 c.dsc
              FROM ctt c
             WHERE c.emp = e.RA_XEMP
               AND c.cc  = e.RA_CC
               AND (c.fil = '' OR c.fil = e.RA_FILIAL)
             ORDER BY CASE WHEN c.fil = e.RA_FILIAL THEN 0 ELSE 1 END
      ) cc
      OUTER APPLY (
            SELECT TOP 1 RTRIM(s.M0_FILIAL)  COLLATE DATABASE_DEFAULT AS BranchName,
                         RTRIM(s.M0_NOME) COLLATE DATABASE_DEFAULT AS CompanyName,
                         RTRIM(s.M0_CGC)     COLLATE DATABASE_DEFAULT AS CompanyCNPJ
              FROM TMPPRD12.dbo.SYS_COMPANY s
             WHERE RTRIM(s.M0_CODFIL) COLLATE DATABASE_DEFAULT = e.RA_FILIAL
               AND s.D_E_L_E_T_ <> '*'
      ) co
     WHERE e.D_E_L_E_T_ = ' ' AND RA_DEMISSA IS NULL`;

/**
 * Lista paginada com filtros opcionais (NULL = sem filtro):
 * `@EmployeeName` (parte do nome, maiúsculo e sem acento), `@CostCenterCode`,
 * `@BranchCode`, `@CompanyCNPJ` (só dígitos), `@Status` ('A' = sem demissão,
 * 'D' = desligado), `@EmployeeType` (ex.: 'ESTAGIARIO'),
 * `@PageNumber` / `@PageSize`. Cada linha traz CurrentPage, TotalPages e
 * TotalRecords, como a SP do Protheus.
 * @returns {string}
 */
function sqlGetGippEmployeesPaginated() {
    return `${WITH_CTT}
    SELECT ${EMPLOYEE_COLUMNS},
           @PageNumber                                               AS CurrentPage,
           COUNT(*) OVER ()                                          AS TotalRecords,
           CAST(CEILING(COUNT(*) OVER () * 1.0 / @PageSize) AS INT)  AS TotalPages
    ${EMPLOYEE_FROM}
       AND (@EmployeeName   IS NULL OR e.RA_NOME LIKE '%' + @EmployeeName + '%'
                                    OR e.RA_NOMECMP LIKE '%' + @EmployeeName + '%')
       AND (@CostCenterCode IS NULL OR e.RA_CC = @CostCenterCode)
       AND (@BranchCode     IS NULL OR e.RA_FILIAL = @BranchCode)
       AND (@CompanyCNPJ    IS NULL OR REPLACE(REPLACE(REPLACE(co.CompanyCNPJ, '.', ''), '/', ''), '-', '') = @CompanyCNPJ)
       AND (@Status         IS NULL OR (@Status = 'A' AND e.RA_DEMISSA IS NULL)
                                    OR (@Status = 'D' AND e.RA_DEMISSA IS NOT NULL))
       AND (@EmployeeType   IS NULL OR e.RA_XTIPO = @EmployeeType)
     ORDER BY e.RA_NOME, e.RA_FILIAL, e.RA_MAT
    OFFSET (@PageNumber - 1) * @PageSize ROWS FETCH NEXT @PageSize ROWS ONLY;`;
}

/**
 * Um colaborador pela chave filial + matrícula (`@BranchCode`, `@EmployeeID`).
 * @returns {string}
 */
function sqlGetGippEmployeeByKey() {
    return `${WITH_CTT}
    SELECT ${EMPLOYEE_COLUMNS}
    ${EMPLOYEE_FROM}
       AND e.RA_FILIAL = @BranchCode
       AND e.RA_MAT    = @EmployeeID;`;
}

module.exports = {
    COMPANY_CODES,
    sqlGetGippEmployeesPaginated,
    sqlGetGippEmployeeByKey,
};
