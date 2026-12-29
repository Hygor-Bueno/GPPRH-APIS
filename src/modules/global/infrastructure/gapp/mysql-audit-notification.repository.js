/**
 * @fileoverview Repositório MySQL dos avisos da auditoria (GAPP).
 *
 * `insertNotifications(conn, notices)` é usado DENTRO da transação da ação
 * (repositório da auditoria): não existe ação concluída sem o aviso gravado.
 * A classe atende o sino (listar não lidas e marcar como lidas).
 *
 * @module modules/global/infrastructure/gapp/mysql-audit-notification.repository
 */

'use strict';

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const {
    sqlInsertNotifications, buildNotificationRows, sqlListUnread, sqlMarkRead, sqlPurgeRead,
} = require('../../repositories/mysql/gapp-audit-notification.queries');

/**
 * Grava os avisos na conexão da transação e devolve cada um com o `id` da
 * linha (o INSERT múltiplo do InnoDB gera ids consecutivos a partir do primeiro).
 */
async function insertNotifications(conn, notices) {
    if (!notices.length) return [];
    const [result] = await conn.query(sqlInsertNotifications(), [buildNotificationRows(notices)]);
    return notices.map((notice, index) => ({ ...notice, id: Number(result.insertId) + index }));
}

class MysqlAuditNotificationRepository {
    async listUnread(userId, limit = 200) {
        return this._query(sqlListUnread(), [userId, limit]);
    }

    /** @returns {Promise<number>} quantas passaram a lidas */
    async markRead(userId, ids, retentionDays) {
        const result = await this._query(sqlMarkRead(), [userId, ids]);
        await this._query(sqlPurgeRead(), [userId, retentionDays]);
        return result.affectedRows;
    }

    /** @private */
    async _query(sql, params) {
        try {
            const [rows] = await poolGlobal.query(sql, params);
            return rows;
        } catch (error) {
            throw new AppError('Erro ao acessar os avisos da auditoria.', 500, { code: 'GAPP_AUDIT_NOTIFICATION_MYSQL_ERROR', details: error.message });
        }
    }
}

module.exports = { MysqlAuditNotificationRepository, insertNotifications };
