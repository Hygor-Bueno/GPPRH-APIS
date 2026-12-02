/**
 * @fileoverview SQL da sincronização das subdivisões e dos encarregados de um
 * setor do MGPP, feita na mesma transação do POST/PUT de `/targets/percentages`.
 * Nada é apagado: subdivisão sai com `is_active = 0`, vínculo sai com `valid_to`.
 * DDL: mgpp-subdivisao-encarregados.sql (fora do repo).
 *
 * @module modules/global/repositories/mysql/mgpp-sector-extras.queries
 */

// ─── Subdivisões ───────────────────────────────────────────────────

/** Desativa as ativas fora da lista. Params: [userId, idPercentage, codes]. */
function sqlDeactivateSubdivisions(hasCodes) {
    return `UPDATE global.mg_percentage_subdivision
               SET is_active = 0, id_user_fk = ?
             WHERE id_percentage_fk = ? AND is_active = 1
               ${hasCodes ? 'AND sub_code NOT IN (?)' : ''}`;
}

/** Cria as novas e reativa as que já existiam. Params: [[[id, code, name, 1, userId], ...]]. */
function sqlUpsertSubdivisions() {
    return `INSERT INTO global.mg_percentage_subdivision (id_percentage_fk, sub_code, sub_name, is_active, id_user_fk)
            VALUES ?
            ON DUPLICATE KEY UPDATE is_active = 1, sub_name = VALUES(sub_name), id_user_fk = VALUES(id_user_fk)`;
}

function buildUpsertSubdivisions(idPercentage, subdivisions, userId) {
    return [subdivisions.map(s => [idPercentage, s.sub_code, s.sub_name, 1, userId])];
}

// ─── Encarregados ──────────────────────────────────────────────────

/** Vínculos vigentes do setor. Params: [idPercentage]. */
function sqlCurrentEmployees(forUpdate = false) {
    return `SELECT id_employee, employee_branch_code, employee_mat
              FROM global.mg_percentage_employee
             WHERE id_percentage_fk = ? AND valid_to IS NULL
             ${forUpdate ? 'FOR UPDATE' : ''}`;
}

/**
 * Onde essas pessoas já são encarregadas vigentes, fora do setor `excludeId`
 * (0 no cadastro) — em qualquer loja. Params: [excludeId, [[branch, mat], ...]].
 */
function sqlFindAssignments() {
    return `SELECT e.employee_branch_code, e.employee_mat, e.employee_name,
                   p.id_percentage, p.branch_code, p.costcenter_code
              FROM global.mg_percentage_employee e
              JOIN global.mg_percentage p ON p.id_percentage = e.id_percentage_fk
             WHERE e.valid_to IS NULL AND p.id_percentage <> ?
               AND (e.employee_branch_code, e.employee_mat) IN (?)`;
}

/** Encerra hoje. Params: [userId, ids]. */
function sqlEndEmployees() {
    return `UPDATE global.mg_percentage_employee
               SET valid_to = CURDATE(), id_user_fk = ?
             WHERE id_employee IN (?)`;
}

/**
 * Tirado e devolvido no mesmo dia: reabre o vínculo encerrado hoje em vez de
 * criar outro, senão a pessoa apareceria duas vezes no mês para o B.I.
 * Params: [userId, idPercentage, branch, mat].
 */
function sqlReopenEndedToday() {
    return `UPDATE global.mg_percentage_employee
               SET valid_to = NULL, id_user_fk = ?
             WHERE id_percentage_fk = ? AND employee_branch_code = ? AND employee_mat = ?
               AND valid_to = CURDATE()
             LIMIT 1`;
}

/** Params: [idPercentage, branch, mat, name, userId]. */
function sqlInsertEmployee() {
    return `INSERT INTO global.mg_percentage_employee (
                id_percentage_fk, employee_branch_code, employee_mat, employee_name, valid_from, id_user_fk
            ) VALUES (?, ?, ?, ?, CURDATE(), ?)`;
}

module.exports = {
    sqlDeactivateSubdivisions, sqlUpsertSubdivisions, buildUpsertSubdivisions,
    sqlCurrentEmployees, sqlFindAssignments, sqlEndEmployees, sqlReopenEndedToday, sqlInsertEmployee,
};
