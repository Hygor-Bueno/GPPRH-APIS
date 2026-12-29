/**
 * @fileoverview Consultas dos avisos da auditoria (`gapp_audit_notifications`).
 * DDL: `gapp-auditoria-notificacoes.sql` (fora do repo).
 *
 * @module modules/global/repositories/mysql/gapp-audit-notification.queries
 */

'use strict';

/** Vários avisos num INSERT só. Params: [[user_id, audit_id, action, by_user_id, payload], ...] */
function sqlInsertNotifications() {
    return 'INSERT INTO global.gapp_audit_notifications (user_id, audit_id, action, by_user_id, payload) VALUES ?';
}

const buildNotificationRows = notices => notices.map(notice => [
    notice.user_id, notice.audit_id, notice.action, notice.by_user_id ?? null, JSON.stringify(notice.payload ?? {}),
]);

/** Não lidas do usuário, mais novas primeiro. Params: [user_id, limit] */
function sqlListUnread() {
    return `
        SELECT id, user_id, audit_id, action, by_user_id, payload,
               DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s') AS created_at, read_at
        FROM global.gapp_audit_notifications
        WHERE user_id = ? AND read_at IS NULL
        ORDER BY id DESC
        LIMIT ?
    `;
}

/** Marca como lidas só as do próprio usuário (idempotente). Params: [user_id, ids] */
function sqlMarkRead() {
    return 'UPDATE global.gapp_audit_notifications SET read_at = NOW() WHERE user_id = ? AND id IN (?) AND read_at IS NULL';
}

/** Lidas antigas do usuário saem. Params: [user_id, dias] */
function sqlPurgeRead() {
    return 'DELETE FROM global.gapp_audit_notifications WHERE user_id = ? AND read_at < NOW() - INTERVAL ? DAY';
}

/** Responsáveis atuais, dentro da transação (antes de trocar a lista). Params: [audit_id] */
function sqlListAssigneeIds() {
    return 'SELECT user_id_fk AS user_id FROM global.gapp_active_audit_user WHERE audit_id_fk = ?';
}

module.exports = {
    sqlInsertNotifications,
    buildNotificationRows,
    sqlListUnread,
    sqlMarkRead,
    sqlPurgeRead,
    sqlListAssigneeIds,
};
