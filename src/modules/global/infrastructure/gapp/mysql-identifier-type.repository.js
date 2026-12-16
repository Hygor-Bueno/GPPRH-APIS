/**
 * @fileoverview Adapter MySQL — implementa `IdentifierTypeRepositoryPort`.
 *
 * `ER_DUP_ENTRY` (código repetido) vira 409, a mesma regra do use-case
 * garantida no banco contra cadastro simultâneo.
 *
 * @module modules/global/infrastructure/gapp/mysql-identifier-type.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const { IdentifierTypeRepositoryPort } = require('../../application/gapp/identifier-type/ports/identifier-type-repository.port');
const {
    sqlListTypes, sqlGetType, sqlInsertType, sqlUpdateType,
} = require('../../repositories/mysql/gapp-identifier-type.queries');
const { TYPE_EXISTS_CODE, TYPE_EXISTS_MESSAGE } = require('../../domain/gapp/active-identifier/identifier-type.rules');

function toAppError(error) {
    if (error instanceof AppError) return error;
    if (error?.code === 'ER_DUP_ENTRY') return new AppError(TYPE_EXISTS_MESSAGE, 409, { code: TYPE_EXISTS_CODE });
    return new AppError(error?.message || 'Erro ao acessar o banco de dados.', 500, {
        code: 'GAPP_IDENTIFIER_TYPE_MYSQL_ERROR',
        details: error,
    });
}

class MysqlIdentifierTypeRepository extends IdentifierTypeRepositoryPort {
    /** @private */
    async _query(sql, params = []) {
        try {
            return await poolGlobal.query(sql, params);
        } catch (error) {
            throw toAppError(error);
        }
    }

    async list({ status = null } = {}) {
        const [rows] = await this._query(sqlListTypes(), [status, status]);
        return rows;
    }

    async findByCode(code) {
        const [rows] = await this._query(sqlGetType(), [code]);
        return rows[0] ?? null;
    }

    async insert({ type_code, description, status_type }) {
        await this._query(sqlInsertType(), [type_code, description, status_type]);
    }

    async update(code, { description, status_type }) {
        await this._query(sqlUpdateType(), [description, status_type, code]);
    }
}

module.exports = { MysqlIdentifierTypeRepository };
