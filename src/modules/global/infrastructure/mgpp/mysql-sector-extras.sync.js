/**
 * @fileoverview Sincroniza subdivisões e encarregados de um setor do MGPP com
 * a lista enviada no POST/PUT de `/targets/percentages`. Roda na conexão (e
 * transação) de quem grava o setor.
 *
 * @module modules/global/infrastructure/mgpp/mysql-sector-extras.sync
 */

const { employeeKey } = require('../../domain/mgpp/sector-extras.rules');
const {
    sqlDeactivateSubdivisions, sqlUpsertSubdivisions, buildUpsertSubdivisions,
    sqlCurrentEmployees, sqlEndEmployees, sqlReopenEndedToday, sqlInsertEmployee,
} = require('../../repositories/mysql/mgpp-sector-extras.queries');

/** Ativas = as da lista; as demais ficam inativas. */
async function syncSubdivisions(conn, idPercentage, subdivisions, userId) {
    const codes = subdivisions.map(s => s.sub_code);
    const params = codes.length ? [userId, idPercentage, codes] : [userId, idPercentage];
    await conn.query(sqlDeactivateSubdivisions(codes.length > 0), params);
    if (codes.length) {
        await conn.query(sqlUpsertSubdivisions(), buildUpsertSubdivisions(idPercentage, subdivisions, userId));
    }
}

async function addEmployee(conn, idPercentage, employee, userId) {
    const key = [idPercentage, employee.employee_branch_code, employee.employee_mat];
    const [reopened] = await conn.query(sqlReopenEndedToday(), [userId, ...key]);
    if (reopened.affectedRows > 0) return;
    await conn.query(sqlInsertEmployee(), [...key, employee.employee_name, userId]);
}

/** Vigentes = os da lista: quem saiu é encerrado hoje, quem entrou começa hoje. */
async function syncEmployees(conn, idPercentage, employees, userId) {
    const [current] = await conn.query(sqlCurrentEmployees(true), [idPercentage]);
    const wanted = new Set(employees.map(employeeKey));
    const currentKeys = new Set(current.map(employeeKey));

    const toEnd = current.filter(c => !wanted.has(employeeKey(c))).map(c => c.id_employee);
    if (toEnd.length) await conn.query(sqlEndEmployees(), [userId, toEnd]);

    for (const employee of employees.filter(e => !currentKeys.has(employeeKey(e)))) {
        await addEmployee(conn, idPercentage, employee, userId);
    }
}

/** Chave ausente em `extras` = não mexe naquela lista. */
async function syncSectorExtras(conn, idPercentage, extras = {}, userId = null) {
    if (extras.subdivisions) await syncSubdivisions(conn, idPercentage, extras.subdivisions, userId);
    if (extras.employees) await syncEmployees(conn, idPercentage, extras.employees, userId);
}

module.exports = { syncSectorExtras };
