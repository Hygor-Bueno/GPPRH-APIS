/**
 * @fileoverview Adapter — implementa `AuditEventPublisherPort` via HTTP.
 *
 * Mesmo caminho do REPP e do GTPP: o `connectionManager` vive no processo do
 * WebSocket (container `ws-gipp-enterprises`), então a API entrega por
 * `POST WS_EMIT_URL` sempre com destinatário (`toUserId`/`toUserIds`) — sem
 * ele o eventBus faria broadcast. Nunca lança: o aviso já foi gravado.
 *
 * @module modules/global/infrastructure/gapp/http-audit-event.publisher
 */

const axios = require('axios');
const { AuditEventPublisherPort } = require('../../application/gapp/active-audit/ports/audit-event-publisher.port');
const { WS_EMIT_URL } = require('../gtpp/http-gtpp-event.publisher');

const NOTIFICATION_EVENT = 'gapp-audit:notification';
const UPDATE_EVENT = 'gapp-audit:update';

async function emit(event, payload, options) {
    try {
        await axios.post(WS_EMIT_URL, { event, payload, options }, { timeout: 3000 });
    } catch (error) {
        console.error(`[${event}] Failed to call WS emit-event (audit=${payload?.audit_id}):`, error.message);
    }
}

class HttpAuditEventPublisher extends AuditEventPublisherPort {
    notify(userId, payload) {
        return emit(NOTIFICATION_EVENT, payload, { toUserId: userId });
    }

    update(userIds, payload) {
        if (!userIds.length) return Promise.resolve();
        return emit(UPDATE_EVENT, payload, { toUserIds: userIds });
    }
}

module.exports = { HttpAuditEventPublisher, NOTIFICATION_EVENT, UPDATE_EVENT };
