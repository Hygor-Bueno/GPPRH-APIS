/**
 * @fileoverview Casos de uso — consulta dos colaboradores cadastrados no GIPP
 * (`gipp_rh_employees`: estagiários migrados do GIPP MySQL e, no futuro, os
 * demais funcionários).
 *
 * Só leitura. A resposta segue o formato de `GET /gipp-rh/employees-paginated`
 * (Protheus) para o front reaproveitar a mesma tela/tabela.
 *
 * @module modules/global/application/gipp-rh/gipp-employee/gipp-employee.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

/** Filial do Protheus: 4 dígitos, com zeros à esquerda (nunca número). */
const BRANCH_PATTERN = /^\d{4}$/;
/** Matrícula: até 6 caracteres (Protheus numérica; GIPP "E00001"). */
const EMPLOYEE_ID_PATTERN = /^[A-Z0-9]{1,6}$/;
/** Situação: A = sem demissão, D = desligado. */
const STATUS_VALUES = new Set(['A', 'D']);

/** Texto livre → como a tabela grava (MAIÚSCULO, sem acento, espaços simples). */
function normalizeText(value) {
    if (value === undefined || value === null) return null;
    const text = String(value)
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .trim();
    return text || null;
}

/** Só dígitos; vazio → null. */
function digitsOnly(value) {
    if (value === undefined || value === null) return null;
    const digits = String(value).replace(/\D/g, '');
    return digits || null;
}

function positiveInt(value, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
}

class GippEmployeeUseCases {
    /** @param {{repository: import('./ports/gipp-employee-repository.port').GippEmployeeRepositoryPort}} deps */
    constructor({ repository }) {
        this.repository = repository;
    }

    /**
     * Lista paginada. Mesmos filtros de `/gipp-rh/employees-paginated`
     * (`page`, `pageSize`, `name`, `costCenter`, `branch`, `cnpj`, `status`)
     * mais `type` (ex.: `ESTAGIARIO`).
     */
    async getEmployeesPaginated(query = {}) {
        const branch = digitsOnly(query.branch);
        if (branch && !BRANCH_PATTERN.test(branch)) {
            throw new AppError('Filial inválida: informe os 4 dígitos (ex.: 0101).', 400);
        }

        const status = normalizeText(query.status);
        if (status && !STATUS_VALUES.has(status)) {
            throw new AppError("Status inválido: use 'A' (ativos) ou 'D' (desligados).", 400);
        }

        const filters = {
            page: positiveInt(query.page, 1),
            pageSize: Math.min(positiveInt(query.pageSize, DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE),
            name: normalizeText(query.name),
            costCenter: normalizeText(query.costCenter),
            branch,
            cnpj: digitsOnly(query.cnpj),
            status,
            type: normalizeText(query.type),
        };

        return this.repository.findEmployeesPaginated(filters);
    }

    /** Um colaborador pela chave filial + matrícula. 404 quando não existe ou foi excluído. */
    async getEmployeeByKey(branchCode, employeeId) {
        const branch = String(branchCode ?? '').trim();
        const registration = String(employeeId ?? '').trim().toUpperCase();

        if (!BRANCH_PATTERN.test(branch)) {
            throw new AppError('Filial inválida: informe os 4 dígitos (ex.: 0101).', 400);
        }
        if (!EMPLOYEE_ID_PATTERN.test(registration)) {
            throw new AppError('Matrícula inválida.', 400);
        }

        const employee = await this.repository.findEmployeeByKey(branch, registration);
        if (!employee) {
            throw new AppError('Colaborador não encontrado.', 404, { code: 'GIPP_EMPLOYEE_NOT_FOUND' });
        }
        return employee;
    }
}

module.exports = {
    GippEmployeeUseCases,
    normalizeText,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
};
