/**
 * @fileoverview SQL de leitura do Protheus para o OCPP: filiais e colaboradores.
 *
 * O OCPP guarda só a referência (filial e matrícula, texto com zeros à
 * esquerda); nome e demais dados são lidos aqui, ao vivo.
 *
 * - Filiais: `TMPPRD12.dbo.SYS_COMPANY`, pool `config/protheus` (o mesmo da REPP).
 * - Colaboradores: `view_employee_with_company_info` no banco GIPP, pool
 *   `config/sqlserver`. Nunca consultar uma SRA0x0 direto: cada empresa tem a
 *   sua tabela e a view junta as sete (ver `protheus-multiempresa.guard.test.js`).
 *   A matrícula só identifica o colaborador junto com a filial.
 *
 * Campos do Protheus vêm com padding à direita; a comparação `=` do SQL Server
 * ignora espaço à direita, então o parâmetro casa sem RTRIM na coluna.
 *
 * @module modules/global/repositories/sqlserver/ocpp-protheus.queries
 */

const SQL_LIST_BRANCHES = `
    SELECT LTRIM(RTRIM(M0_CODFIL)) AS code,
           LTRIM(RTRIM(M0_FILIAL)) AS description,
           LTRIM(RTRIM(M0_CODIGO)) AS company_code,
           LTRIM(RTRIM(M0_NOME))   AS company_name,
           LTRIM(RTRIM(M0_CGC))    AS cnpj
      FROM TMPPRD12.dbo.SYS_COMPANY
     WHERE D_E_L_E_T_ <> '*'
     ORDER BY M0_CODFIL`;

const EMPLOYEE_COLUMNS = `
    RTRIM(BranchCode)       AS branch_code,
    RTRIM(BranchName)       AS branch_name,
    RTRIM(EmployeeID)       AS registration,
    RTRIM(EmployeeName)     AS name,
    RTRIM(EmployeeFullName) AS full_name,
    EmployeeDemiss          AS dismissed`;

/**
 * Colaboradores por par filial + matrícula: `(@b0, @m0), (@b1, @m1)...`.
 * @param {number} count - quantos pares.
 */
function sqlFindEmployeesByKey(count) {
    const pairs = Array.from({ length: count }, (_, i) => `(BranchCode = @b${i} AND EmployeeID = @m${i})`).join(' OR ');
    return `
        SELECT ${EMPLOYEE_COLUMNS}
          FROM view_employee_with_company_info
         WHERE ${pairs}`;
}

/**
 * Busca por nome ou matrícula, opcionalmente numa filial.
 * Parâmetros: `@search` (já com `%`), `@branch_code` (ou NULL), `@limit`.
 */
const SQL_SEARCH_EMPLOYEES = `
    SELECT TOP (@limit) ${EMPLOYEE_COLUMNS}
      FROM view_employee_with_company_info
     WHERE (EmployeeName LIKE @search OR EmployeeFullName LIKE @search OR EmployeeID LIKE @search)
       AND (@branch_code IS NULL OR BranchCode = @branch_code)
     ORDER BY EmployeeName`;

module.exports = { SQL_LIST_BRANCHES, sqlFindEmployeesByKey, SQL_SEARCH_EMPLOYEES };
