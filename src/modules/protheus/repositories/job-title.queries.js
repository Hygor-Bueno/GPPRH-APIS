/**
 * @fileoverview Função (cargo) do colaborador no Protheus: `SRA.RA_CODFUNC` →
 * `SRJ.RJ_DESC`, na tabela da empresa dele (`SRA020` → `SRJ020`).
 *
 * O nome da tabela entra no SQL (o Protheus tem uma tabela por empresa), então
 * ele NUNCA vem de fora direto: só vale se estiver na lista fixa
 * `COMPANY_TABLES`. Matrícula e filial vão como parâmetro e como texto — têm
 * zeros à esquerda (`'002351'`, `'0202'`).
 *
 * A SRJ pode ser compartilhada (filial em branco) ou por filial: o `TOP 1`
 * prefere a linha da filial do colaborador.
 *
 * @module modules/protheus/repositories/job-title.queries
 */

const { COMPANY_TABLES } = require('./cost-center.queries');

/**
 * @param {string} employeesTable `_user.table_protheus` (ex.: `SRA020`)
 * @returns {{sql: string}|null} `null` = tabela fora da lista (não consulta)
 */
function sqlJobTitle(employeesTable) {
    const entry = COMPANY_TABLES.find((c) => c.employees === String(employeesTable ?? '').trim().toUpperCase());
    if (!entry) return null;
    const functions = `SRJ${entry.company}0`;
    return {
        sql: `
            SELECT TOP 1
                LTRIM(RTRIM(RA.RA_CODFUNC)) AS function_code,
                LTRIM(RTRIM(RJ.RJ_DESC))    AS function_name
            FROM TMPPRD12.dbo.${entry.employees} RA
            OUTER APPLY (
                SELECT TOP 1 RJ_DESC
                FROM TMPPRD12.dbo.${functions}
                WHERE RJ_FUNCAO = RA.RA_CODFUNC
                  AND D_E_L_E_T_ <> '*'
                ORDER BY CASE WHEN RJ_FILIAL = RA.RA_FILIAL THEN 0 ELSE 1 END, RJ_FILIAL
            ) RJ
            WHERE RA.D_E_L_E_T_ <> '*'
              AND RA.RA_MAT = @registration
              AND (@branch_code IS NULL OR RA.RA_FILIAL = @branch_code)
            ORDER BY CASE WHEN RA.RA_DEMISSA = '' THEN 0 ELSE 1 END;`,
    };
}

module.exports = { sqlJobTitle };
