/**
 * @fileoverview Casos de uso — cadastro dos tipos de identificador do ativo
 * (aba "Tipos de identificador" das Configurações do GAPP). Regras em
 * `identifier-type.rules`. Não há exclusão: tipo sai de uso desativado.
 *
 * @module modules/global/application/gapp/identifier-type/gapp-identifier-type.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const {
    TYPE_EXISTS_CODE, TYPE_EXISTS_MESSAGE, normalizeTypeCode, normalizeTypeFields, assertSystemChange,
} = require('../../../domain/gapp/active-identifier/identifier-type.rules');

const STATUS_FILTER = Object.freeze({ 0: 0, 1: 1 });

class GappIdentifierTypeUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/identifier-type-repository.port').IdentifierTypeRepositoryPort} deps.repository
     */
    constructor({ repository }) {
        this.repository = repository;
    }

    /** `?status=0|1`; sem filtro traz todos. */
    async list(query = {}) {
        return this.repository.list({ status: STATUS_FILTER[query.status] ?? null });
    }

    async create(data = {}) {
        const code = normalizeTypeCode(data.type_code);
        if (code.error) throw new AppError(code.error, 400);
        const fields = normalizeTypeFields(data);
        if (fields.error) throw new AppError(fields.error, 400);
        if (await this.repository.findByCode(code.value)) throw new AppError(TYPE_EXISTS_MESSAGE, 409, { code: TYPE_EXISTS_CODE });

        await this.repository.insert({ type_code: code.value, ...fields.value });
        return this.repository.findByCode(code.value);
    }

    /** Descrição e status; o código não muda. */
    async update(code, data = {}) {
        const current = await this.repository.findByCode(String(code ?? '').trim().toUpperCase());
        if (!current) throw new AppError('Tipo de identificador não encontrado.', 404);
        const fields = normalizeTypeFields(data, current);
        if (fields.error) throw new AppError(fields.error, 400);
        assertSystemChange(current, fields.value);

        await this.repository.update(current.type_code, fields.value);
        return this.repository.findByCode(current.type_code);
    }
}

module.exports = { GappIdentifierTypeUseCases };
