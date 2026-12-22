/**
 * @fileoverview Adapter MySQL — implementa `SessionAuthorizationRepositoryPort`.
 *
 * As três consultas da carga rodam na MESMA conexão, uma depois da outra, e a
 * conexão volta ao pool no `finally` em qualquer caso. Erro do driver
 * propaga intacto (com `.code`): quem chama registra a causa no log (RN08) e
 * decide a resposta (503 no login, 401 na renovação e no uso do token).
 *
 * @module modules/global/infrastructure/auth/mysql-session-authorization.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { SessionAuthorizationRepositoryPort } = require('../../application/auth/ports/session-authorization-repository.port');
const {
    SQL_FIND_USER_PERMISSION_CODES,
    SQL_FIND_USER_ROLE_NAMES,
    SQL_FIND_USER_APPLICATION_IDS,
    SQL_FIND_USER_STATUS,
} = require('../../repositories/mysql/session-authorization.queries');

class MysqlSessionAuthorizationRepository extends SessionAuthorizationRepositoryPort {
    async findSessionLists(userId) {
        const conn = await poolGlobal.getConnection();
        try {
            const [permissionRows] = await conn.execute(SQL_FIND_USER_PERMISSION_CODES, [userId]);
            const [roleRows] = await conn.execute(SQL_FIND_USER_ROLE_NAMES, [userId]);
            const [applicationRows] = await conn.execute(SQL_FIND_USER_APPLICATION_IDS, [userId]);
            return {
                roles: roleRows.map(row => row.name),
                permissions: permissionRows.map(row => row.code),
                application_ids: applicationRows.map(row => Number(row.application_id)),
            };
        } finally {
            conn.release();
        }
    }

    async findStatus(userId) {
        const conn = await poolGlobal.getConnection();
        try {
            const [rows] = await conn.execute(SQL_FIND_USER_STATUS, [userId]);
            return rows.length > 0 ? rows[0].ad_status : null;
        } finally {
            conn.release();
        }
    }
}

module.exports = { MysqlSessionAuthorizationRepository };
