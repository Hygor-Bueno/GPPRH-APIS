/**
 * @fileoverview Avisos e atualizações em tempo real da auditoria (GAPP).
 *
 * Duas coisas diferentes:
 *
 * | O quê | Quando | Para quem | Como |
 * |---|---|---|---|
 * | aviso `assigned` | usuário passa a ser responsável | quem entrou | gravado + `gapp-audit:notification` |
 * | aviso `status` | o status muda (inclusive sozinho, ao tratar o último ativo) | quem abriu e os responsáveis | gravado + `gapp-audit:notification` |
 * | atualização | conferência gravada, status, responsáveis | os mesmos + quem saiu | só `gapp-audit:update` (tela aberta) |
 *
 * Conferir um ativo NÃO gera aviso — seria barulho; só atualiza a tela de
 * quem está com ela aberta. Quem agiu nunca recebe o próprio aviso (a
 * atualização vai para todos: o front ignora a que ele mesmo causou).
 *
 * Todo aviso é gravado (`gapp_audit_notifications`) na mesma transação da
 * ação, como no REPP: quem estava offline o encontra no sino depois. O evento
 * leva o `id` da linha, para o front não duplicar.
 *
 * @module modules/global/domain/gapp/active-audit/audit-notification.rules
 */

'use strict';

const { assigneeIds } = require('./audit-access.rules');

const NOTIFICATION_ACTION = Object.freeze({ ASSIGNED: 'assigned', STATUS: 'status' });
const UPDATE_KIND = Object.freeze({ ITEM: 'item', STATUS: 'status', ASSIGNEES: 'assignees' });

/** Campos do snapshot gravado em `payload`, na ordem do contrato. */
const PAYLOAD_FIELDS = Object.freeze(['audit_name', 'from_status', 'to_status', 'by_name', 'recount_round']);

const MAX_READ_IDS = 500;
/** Lidas há mais que isto são apagadas (na próxima marcação de lidas do usuário). */
const READ_RETENTION_DAYS = 30;

const unique = ids => [...new Set(ids.filter(id => id != null).map(Number))];

/** Quem acompanha a auditoria: quem abriu e os responsáveis. */
const audienceOf = audit => unique([audit?.user_open_id_fk, ...assigneeIds(audit)]);

const actorName = actor => (typeof actor?.name === 'string' && actor.name.trim()) || null;

/** Avisos a quem ENTROU como responsável (quem agiu fica de fora). */
function buildAssignedNotices({ auditId, auditName, userIds, actor }) {
    return unique(userIds).filter(id => id !== Number(actor.id)).map(userId => ({
        user_id: userId,
        audit_id: auditId ?? null,
        action: NOTIFICATION_ACTION.ASSIGNED,
        by_user_id: Number(actor.id),
        payload: { audit_name: auditName, by_name: actorName(actor) },
    }));
}

/**
 * Um aviso por pessoa da auditoria para a mudança de status. Várias
 * transições na mesma ação (abriu → em andamento → em validação, numa
 * auditoria de um ativo) viram um aviso só: de onde saiu, onde parou.
 */
function buildStatusNotices({ audit, transitions, actor }) {
    if (!transitions.length) return [];
    const payload = {
        audit_name: audit.audit_name ?? null,
        from_status: transitions[0].from,
        to_status: transitions.at(-1).to,
        by_name: actorName(actor),
        recount_round: Array.isArray(audit.recount_data) ? audit.recount_data.length : 0,
    };
    return audienceOf(audit).filter(id => id !== Number(actor.id)).map(userId => ({
        user_id: userId,
        audit_id: Number(audit.audit_id),
        action: NOTIFICATION_ACTION.STATUS,
        by_user_id: Number(actor.id),
        payload: { ...payload },
    }));
}

/** Atualização da tela aberta: para quem acompanha (e quem acabou de sair). */
function buildUpdate({ audit, kinds, actor, activeId = null, statusAudit = null, extraUserIds = [] }) {
    if (!kinds.length) return null;
    return {
        to: unique([...audienceOf(audit), ...extraUserIds]),
        payload: {
            audit_id: Number(audit.audit_id),
            kinds: [...new Set(kinds)],
            active_id: activeId == null ? null : Number(activeId),
            status_audit: statusAudit,
            by_user_id: Number(actor.id),
        },
    };
}

/** Só os campos conhecidos do snapshot; ausente vira `null`. */
function pickPayload(payload) {
    let source = payload;
    if (typeof source === 'string') {
        try { source = JSON.parse(source); } catch { source = {}; }
    }
    source = source && typeof source === 'object' ? source : {};
    return Object.fromEntries(PAYLOAD_FIELDS.map(field => [field, source[field] ?? null]));
}

/** O que vai no `gapp-audit:notification`, a partir do aviso gravado. */
const toEventPayload = (id, notice) => ({
    id: Number(id), action: notice.action, audit_id: Number(notice.audit_id), ...pickPayload(notice.payload), by_user_id: notice.by_user_id,
});

/** Linha gravada → resposta do GET (mesmo formato do evento + datas). */
const shapeNotification = row => ({ ...toEventPayload(row.id, row), created_at: row.created_at, read_at: row.read_at });

/** `ids` do PATCH de lidas: lista não vazia de ids positivos; `null` se inválida. */
function normalizeNotificationIds(value) {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_READ_IDS) return null;
    const ids = value.map(Number);
    return ids.every(id => Number.isInteger(id) && id > 0) ? [...new Set(ids)] : null;
}

module.exports = {
    NOTIFICATION_ACTION,
    UPDATE_KIND,
    MAX_READ_IDS,
    READ_RETENTION_DAYS,
    audienceOf,
    buildAssignedNotices,
    buildStatusNotices,
    buildUpdate,
    toEventPayload,
    shapeNotification,
    normalizeNotificationIds,
};
