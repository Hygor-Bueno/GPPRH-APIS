/**
 * @fileoverview Adapter MySQL — implementa `MovimentationRepositoryPort` (v2).
 *
 * Registrar e cancelar rodam em `runInTransaction`: a conexão é carimbada com
 * o autor (`infra/mysql/gapp-audit-context`), para os triggers gravarem o
 * histórico do ativo com quem fez e com a movimentação de referência.
 *
 * @module modules/global/infrastructure/gapp/mysql-gapp-movimentation.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const { MovimentationRepositoryPort } = require('../../application/gapp/movimentation/ports/movimentation-repository.port');
const { GAPP_CHANGE_SOURCE, stampConnection, clearConnection } = require('../../../../infra/mysql/gapp-audit-context');
const {
    sqlListMovements, sqlGetMovement, sqlListReasons, sqlGetReason, sqlGetDepartment,
    sqlLockAsset, sqlLockMovement, sqlLatestMovementId,
    sqlInsertMovement, buildInsertMovement, sqlCancelMovement, buildUpdateAsset,
} = require('../../repositories/mysql/gapp-movimentation.queries');

function toAppError(error) {
    if (error instanceof AppError) return error;
    const status = error?.sqlState === '45000' ? 400 : 500;
    return new AppError(error?.sqlMessage || error?.message || 'Erro ao acessar o banco de dados.', status, {
        code: 'GAPP_MOVEMENT_MYSQL_ERROR',
        details: error,
    });
}

/** Operações dentro da transação, todas na mesma conexão. */
function transactionApi(conn) {
    const first = async (sql, params) => (await conn.query(sql, params))[0][0] ?? null;
    return {
        lockAsset: (activeId, workGroupFk) => first(sqlLockAsset(), [activeId, workGroupFk]),
        lockMovement: (movId, workGroupFk) => first(sqlLockMovement(), [movId, workGroupFk]),
        findDepartment: depId => (depId ? first(sqlGetDepartment(), [depId]) : null),
        latestMovementId: async activeId => (await first(sqlLatestMovementId(), [activeId]))?.mov_id ?? null,
        async insertMovement(row) {
            const [result] = await conn.query(sqlInsertMovement(), buildInsertMovement(row));
            return result.insertId;
        },
        cancelMovement: (movId, canceledBy, reason) => conn.query(sqlCancelMovement(), [canceledBy, reason, movId]),
        /** O histórico do ativo aponta para a movimentação que causou a mudança. */
        async updateAsset(activeId, changes, movId) {
            await stampConnection(conn, { source: GAPP_CHANGE_SOURCE.MOVEMENT, refId: movId });
            const { sql, params } = buildUpdateAsset(activeId, changes);
            await conn.query(sql, params);
        },
    };
}

class MysqlMovimentationRepository extends MovimentationRepositoryPort {
    /** @private */
    async _query(sql, params = []) {
        try {
            const [rows] = await poolGlobal.query(sql, params);
            return rows;
        } catch (error) {
            throw toAppError(error);
        }
    }

    async list(filters, workGroupFk) {
        const { sql, params } = sqlListMovements(filters, workGroupFk);
        return this._query(sql, params);
    }

    async findById(movId, workGroupFk) {
        return (await this._query(sqlGetMovement(), [movId, workGroupFk]))[0] ?? null;
    }

    async listReasons() {
        return this._query(sqlListReasons());
    }

    async findReason(reasonId) {
        return (await this._query(sqlGetReason(), [reasonId]))[0] ?? null;
    }

    async findDepartment(depId) {
        return (await this._query(sqlGetDepartment(), [depId]))[0] ?? null;
    }

    async runInTransaction(work) {
        const conn = await poolGlobal.getConnection();
        try {
            await stampConnection(conn, { source: GAPP_CHANGE_SOURCE.MOVEMENT });
            await conn.beginTransaction();
            const result = await work(transactionApi(conn));
            await conn.commit();
            return result;
        } catch (error) {
            try { await conn.rollback(); } catch { /* conexão perdida */ }
            throw toAppError(error);
        } finally {
            await clearConnection(conn);
            conn.release();
        }
    }
}

module.exports = { MysqlMovimentationRepository };
