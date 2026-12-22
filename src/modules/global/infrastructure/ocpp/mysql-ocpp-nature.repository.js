/**
 * @fileoverview Adapter MySQL de `ocpp_natures`.
 *
 * @module modules/global/infrastructure/ocpp/mysql-ocpp-nature.repository
 */

const { OcppNatureRepositoryPort } = require('../../application/ocpp/ports/ocpp-nature-repository.port');
const { query, execute, isDuplicate } = require('./ocpp-mysql.helper');
const { AppError } = require('../../../../errors/app.error');
const { OcppErrorCode } = require('../../domain/ocpp/ocpp.enums');
const Q = require('../../repositories/mysql/ocpp-nature.queries');

/** TINYINT chega como número; a resposta sai booleana. */
function shape(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        title: row.title,
        description: row.description,
        generates_bo: Boolean(row.generates_bo),
        insurance_covered: Boolean(row.insurance_covered),
        active: Boolean(row.active),
        created_by: row.created_by === null ? null : Number(row.created_by),
        created_by_name: row.created_by_name ?? null,
        updated_by: row.updated_by === null ? null : Number(row.updated_by),
        updated_by_name: row.updated_by_name ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

/** `uq_ocpp_natures_title` → 409 legível. */
async function guardTitleTaken(run) {
    try {
        return await run();
    } catch (error) {
        if (isDuplicate(error)) {
            throw new AppError('Já existe uma natureza com esse título.', 409, { code: OcppErrorCode.NatureTitleTaken });
        }
        throw error;
    }
}

/** Mudança do caso de uso → colunas. Lista fechada: nada do corpo vira coluna. */
const UPDATABLE = ['title', 'description', 'generates_bo', 'insurance_covered', 'active'];

class MysqlOcppNatureRepository extends OcppNatureRepositoryPort {
    async list({ active = null, search = null } = {}) {
        const like = search ? `%${search}%` : null;
        const rows = await query(Q.SQL_LIST_NATURES, [active, active, like, like]);
        return rows.map(shape);
    }

    async findById(id) {
        const rows = await query(Q.SQL_GET_NATURE, [id]);
        return shape(rows[0]);
    }

    async insert(nature, createdBy) {
        const result = await guardTitleTaken(() => execute(Q.SQL_INSERT_NATURE, [
            nature.title, nature.description, nature.generates_bo, nature.insurance_covered, createdBy,
        ]));
        return Number(result.insertId);
    }

    async update(id, changes, updatedBy) {
        const columns = { updated_by: updatedBy };
        for (const key of UPDATABLE) if (key in changes) columns[key] = changes[key];
        await guardTitleTaken(() => execute(Q.SQL_UPDATE_NATURE, [columns, id]));
    }
}

module.exports = { MysqlOcppNatureRepository };
