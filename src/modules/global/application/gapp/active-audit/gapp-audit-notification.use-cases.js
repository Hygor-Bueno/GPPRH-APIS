/**
 * @fileoverview Casos de uso — sino da auditoria (GAPP).
 *
 * Ler e confirmar, como o REPP: o GET devolve as não lidas e não mexe em
 * nada; o PATCH marca (idempotente, id de outra pessoa é ignorado). Consumir
 * no GET perderia o aviso num reload antes de ler.
 *
 * @module modules/global/application/gapp/active-audit/gapp-audit-notification.use-cases
 */

'use strict';

const { AppError } = require('../../../../../errors/app.error');
const {
    shapeNotification, normalizeNotificationIds, MAX_READ_IDS, READ_RETENTION_DAYS,
} = require('../../../domain/gapp/active-audit/audit-notification.rules');

class GappAuditNotificationUseCases {
    /** @param {{ repository: import('../../../infrastructure/gapp/mysql-audit-notification.repository').MysqlAuditNotificationRepository }} deps */
    constructor({ repository }) {
        this.repository = repository;
    }

    async listUnread(currentUser) {
        const rows = await this.repository.listUnread(Number(currentUser.id));
        return rows.map(shapeNotification);
    }

    async markRead(data, currentUser) {
        const ids = normalizeNotificationIds(data?.ids);
        if (!ids) throw new AppError(`Informe 'ids': lista de 1 a ${MAX_READ_IDS} ids de aviso.`, 400);
        const updated = await this.repository.markRead(Number(currentUser.id), ids, READ_RETENTION_DAYS);
        return { updated };
    }
}

module.exports = { GappAuditNotificationUseCases };
