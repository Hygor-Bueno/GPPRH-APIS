/**
 * @fileoverview Regras puras das listas que acompanham o setor do MGPP no
 * POST/PUT de `/targets/percentages`: subdivisões e encarregados.
 *
 * A lista é a foto do que deve valer depois de salvar:
 * - chave ausente (`undefined`) = não mexe no que está gravado;
 * - lista vazia = tira todas (subdivisões inativas, vínculos encerrados).
 *
 * @module modules/global/domain/mgpp/sector-extras.rules
 */

const { AppError } = require('../../../../errors/app.error');

const MAX_ITEMS = 50;
const SUB_CODE_RE = /^[A-Za-z0-9_-]{1,10}$/;
const BRANCH_RE = /^\d{4}$/;
const MAT_RE = /^\d{6}$/;

function invalid(message) {
    return new AppError(message, 400, { code: 'MGPP_SECTOR_EXTRAS_INVALID' });
}

const text = value => String(value ?? '').trim();

/** Mantém o primeiro de cada chave: a mesma subdivisão/pessoa duas vezes conta uma. */
function uniqueBy(items, key) {
    const seen = new Set();
    return items.filter(item => !seen.has(key(item)) && seen.add(key(item)));
}

function assertList(list, field) {
    if (!Array.isArray(list)) throw invalid(`'${field}' deve ser uma lista.`);
    if (list.length > MAX_ITEMS) throw invalid(`'${field}' aceita no máximo ${MAX_ITEMS} itens.`);
}

function normalizeSubdivision(item) {
    const subdivision = { sub_code: text(item?.sub_code), sub_name: text(item?.sub_name) };
    if (!SUB_CODE_RE.test(subdivision.sub_code)) throw invalid(`Código de subdivisão inválido: '${subdivision.sub_code}'.`);
    if (!subdivision.sub_name || subdivision.sub_name.length > 60) throw invalid('Nome da subdivisão deve ter de 1 a 60 caracteres.');
    return subdivision;
}

/** Filial e matrícula ficam como TEXTO com zeros à esquerda ('0201', '002351'). */
function normalizeEmployee(item) {
    const employee = {
        employee_branch_code: text(item?.employee_branch_code),
        employee_mat: text(item?.employee_mat),
        employee_name: text(item?.employee_name).slice(0, 100) || null,
    };
    if (!BRANCH_RE.test(employee.employee_branch_code)) throw invalid(`Filial inválida: '${employee.employee_branch_code}'.`);
    if (!MAT_RE.test(employee.employee_mat)) throw invalid(`Matrícula inválida: '${employee.employee_mat}'.`);
    return employee;
}

const employeeKey = e => `${e.employee_branch_code}|${e.employee_mat}`;

/** @returns {{ subdivisions?: object[], employees?: object[] }} */
function normalizeSectorExtras(data = {}) {
    const extras = {};
    if (data.subdivisions !== undefined) {
        assertList(data.subdivisions, 'subdivisions');
        extras.subdivisions = uniqueBy(data.subdivisions.map(normalizeSubdivision), s => s.sub_code);
    }
    if (data.employees !== undefined) {
        assertList(data.employees, 'employees');
        extras.employees = uniqueBy(data.employees.map(normalizeEmployee), employeeKey);
    }
    return extras;
}

/** Todo setor precisa de pelo menos um encarregado (no POST e no PUT). */
function assertHasEmployees(extras) {
    if (!extras.employees?.length) {
        throw new AppError('Cada setor precisa de pelo menos um encarregado.', 400, { code: 'MGPP_EMPLOYEE_REQUIRED' });
    }
}

/** Quem está na lista nova e não está entre os vínculos vigentes. */
function newEmployees(wanted = [], current = []) {
    const currentKeys = new Set(current.map(employeeKey));
    return wanted.filter(e => !currentKeys.has(employeeKey(e)));
}

module.exports = { normalizeSectorExtras, assertHasEmployees, newEmployees, employeeKey, MAX_ITEMS };
