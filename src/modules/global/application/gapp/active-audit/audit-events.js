/**
 * @fileoverview Avisos e atualizações da auditoria, em duas etapas:
 *
 * 1. `record(tx, ...)` DENTRO da transação: grava os avisos (mudança de
 *    status) e devolve o "resultado" — avisos com `id` e a atualização da tela.
 * 2. `publish(resultado)` DEPOIS do commit: manda pelo WebSocket. Nunca lança.
 *
 * Regras de quem recebe o quê: `audit-notification.rules`.
 *
 * @module modules/global/application/gapp/active-audit/audit-events
 */

'use strict';

const { buildStatusNotices, buildUpdate, toEventPayload } = require('../../../domain/gapp/active-audit/audit-notification.rules');

const EMPTY = Object.freeze({ notices: [], update: null });

class AuditEvents {
    /** @param {{ publisher?: import('./ports/audit-event-publisher.port').AuditEventPublisherPort }} [deps] */
    constructor({ publisher = null } = {}) {
        this.publisher = publisher;
    }

    /**
     * @param {object} tx - transação do repositório (`tx.audit` = linha travada)
     * @param {{ actor: object, transitions?: Array<{from: number, to: number}>, kinds?: string[],
     *           activeId?: number, extraNotices?: object[], extraUserIds?: number[] }} change
     */
    async record(tx, { actor, transitions = [], kinds = [], activeId = null, extraNotices = [], extraUserIds = [] }) {
        const notices = [...extraNotices, ...buildStatusNotices({ audit: tx.audit, transitions, actor })];
        const saved = await tx.insertNotifications(notices);
        const statusAudit = transitions.length ? transitions.at(-1).to : Number(tx.audit.status_audit);
        const update = buildUpdate({ audit: tx.audit, kinds, actor, activeId, statusAudit, extraUserIds });
        return { notices: saved, update };
    }

    /** Depois do commit. Sem publisher (testes) ou sem nada a mandar, não faz nada. */
    async publish(result = EMPTY) {
        if (!this.publisher || !result) return;
        const sends = (result.notices ?? []).map(notice => this.publisher.notify(notice.user_id, toEventPayload(notice.id, notice)));
        if (result.update) sends.push(this.publisher.update(result.update.to, result.update.payload));
        await Promise.all(sends);
    }
}

module.exports = { AuditEvents, EMPTY_EVENTS: EMPTY };
