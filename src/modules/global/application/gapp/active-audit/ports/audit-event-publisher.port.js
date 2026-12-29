/**
 * @fileoverview Porta do tempo real da auditoria (WebSocket).
 *
 * É só o atalho: os avisos já estão gravados quando isto é chamado. Por isso
 * a implementação NUNCA lança — falha de WebSocket não desfaz nem atrasa a
 * ação; quem não recebeu em tempo real recebe o aviso no GET do sino, e a
 * tela se atualiza na próxima carga.
 *
 * @module modules/global/application/gapp/active-audit/ports/audit-event-publisher.port
 */

class AuditEventPublisherPort {
    /**
     * Aviso do sino (`gapp-audit:notification`) para um destinatário.
     * @param {number} userId
     * @param {object} payload - `audit-notification.rules.toEventPayload`
     * @returns {Promise<void>}
     */
    notify(userId, payload) { throw new Error('Not implemented'); }

    /**
     * Atualização da tela aberta (`gapp-audit:update`).
     * @param {number[]} userIds - nunca vazio (o eventBus faria broadcast)
     * @param {{ audit_id: number, kinds: string[], active_id: number|null, status_audit: number|null, by_user_id: number }} payload
     * @returns {Promise<void>}
     */
    update(userIds, payload) { throw new Error('Not implemented'); }
}

module.exports = { AuditEventPublisherPort };
