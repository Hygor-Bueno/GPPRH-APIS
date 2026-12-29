/**
 * @fileoverview Regras puras da abertura da auditoria (GAPP): nome, prazo,
 * filtros de ativos (classe e tipo), ativos escolhidos e responsáveis.
 * O escopo por loja do Protheus saiu em 28/12/2026 (não era usado).
 *
 * @module modules/global/domain/gapp/active-audit/audit-opening.rules
 */

'use strict';

const { normalizeActiveIds } = require('./active-audit.rules');
const { normalizeAssignees } = require('./audit-access.rules');

const MAX_NAME_LENGTH = 150;
const FILTER_FIELDS = Object.freeze(['id_active_class_fk', 'active_type_id_fk']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const text = value => (value == null ? '' : String(value).trim());
const p2 = n => String(n).padStart(2, '0');

/** Date (mysql2 lê DATE na hora local) ou 'AAAA-MM-DD…' → 'AAAA-MM-DD'; `null` se vazio. */
function dateKey(value) {
    if (value == null || value === '') return null;
    if (value instanceof Date) return `${value.getFullYear()}-${p2(value.getMonth() + 1)}-${p2(value.getDate())}`;
    return String(value).slice(0, 10);
}

/** Data de calendário real (rejeita 2026-02-30). */
function isRealDate(value) {
    const match = DATE_RE.exec(value);
    if (!match) return false;
    const [y, m, d] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Prazo opcional: data real, não anterior a hoje. @returns {{ value?: string|null, error?: string }} */
function normalizeDeadline(value, now = new Date()) {
    const raw = text(value);
    if (!raw) return { value: null };
    if (!isRealDate(raw)) return { error: 'Prazo inválido. Use uma data no formato AAAA-MM-DD.' };
    if (raw < dateKey(now)) return { error: 'O prazo não pode ser anterior a hoje.' };
    return { value: raw };
}

/** Classe e tipo (ids opcionais). @returns {{ filters?: object, error?: string }} */
function normalizeFilters(data) {
    const filters = {};
    for (const field of FILTER_FIELDS) {
        const raw = data[field];
        if (raw === undefined || raw === null || raw === '') { filters[field] = null; continue; }
        const id = Number(raw);
        if (!Number.isInteger(id) || id <= 0) return { error: `O campo '${field}' deve ser um id válido.` };
        filters[field] = id;
    }
    return { filters };
}

/** `active_ids` vazio ou ausente = todos os ativos dos filtros. */
function normalizeOpeningIds(value) {
    const hasIds = Array.isArray(value) ? value.length > 0 : value != null;
    return hasIds ? normalizeActiveIds(value) : { ids: null };
}

/**
 * Corpo da abertura. `requesterId` (quem abre) sai da lista de responsáveis.
 * @returns {{ value?: { name, deadline, filters, active_ids, assignees }, error?: string }}
 */
function normalizeOpenAudit(data = {}, now = new Date(), requesterId = null) {
    const name = text(data.audit_name);
    if (!name) return { error: 'Informe o nome da auditoria.' };
    if (name.length > MAX_NAME_LENGTH) return { error: `O nome da auditoria deve ter no máximo ${MAX_NAME_LENGTH} caracteres.` };
    const steps = [normalizeDeadline(data.date_deadline, now), normalizeFilters(data),
        normalizeOpeningIds(data.active_ids), normalizeAssignees(data.user_assigned_ids, requesterId)];
    const failed = steps.find(step => step.error);
    if (failed) return { error: failed.error };
    const [deadline, filters, ids, assignees] = steps;
    return { value: { name, deadline: deadline.value, filters: filters.filters, active_ids: ids.ids, assignees: assignees.value } };
}

/** Prazo vencido: aberta, em andamento ou em validação (não encerrada) com prazo antes de hoje. */
const isOverdue = (audit, now = new Date()) =>
    [0, 1, 4].includes(Number(audit?.status_audit)) && audit?.date_deadline != null && dateKey(audit.date_deadline) < dateKey(now);

module.exports = {
    dateKey,
    normalizeDeadline,
    normalizeOpenAudit,
    isOverdue,
};
