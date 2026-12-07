/**
 * @fileoverview Ativar/desativar ativo GAPP — motivo obrigatório na desativação.
 *
 * - Mudar `status_active` só pelo PUT do menu (`active_id` + `status_active`
 *   [+ `status_reason`]). A edição completa que tenta mudar a situação é
 *   recusada: o formulário não tem mais esse campo.
 * - Desativar (1 → 0) exige `status_reason` (texto livre, 5 a 255 caracteres
 *   sem os espaços das pontas). O motivo vai para o histórico pela variável de
 *   sessão `@gapp_reason`, lida pelo trigger `trg_gapp_active_history_au`
 *   (DDL: gapp-desativacao-motivo.sql, fora do repo).
 * - Ativar não pede motivo; um motivo enviado fora da desativação é ignorado.
 *
 * @module modules/global/domain/gapp/active-status.rules
 */

const { AppError } = require('../../../../errors/app.error');

const REASON_MIN = 5;
const REASON_MAX = 255;
const REASON_REQUIRED_CODE = 'GAPP_DEACTIVATION_REASON_REQUIRED';
const STATUS_MENU_ONLY_CODE = 'GAPP_ACTIVE_STATUS_MENU_ONLY';

/** PUT do ativar/desativar do menu. */
const STATUS_KEYS = new Set(['active_id', 'status_active', 'status_reason']);
const isStatusPayload = (data = {}) =>
    Object.keys(data).filter(key => data[key] !== undefined).every(key => STATUS_KEYS.has(key));

/**
 * O que o PUT faz com a situação do ativo.
 * @returns {'DEACTIVATE'|'ACTIVATE'|null} `null` = não muda (ou não dá para saber)
 */
function statusChange(current, data) {
    if (data?.status_active == null || current?.status_active == null) return null;
    const from = Number(current.status_active) === 1 ? 1 : 0;
    const to = Number(data.status_active) === 1 ? 1 : 0;
    if (from === to) return null;
    return to === 0 ? 'DEACTIVATE' : 'ACTIVATE';
}

/** Motivo limpo, ou o erro de validação. */
function reasonError(reason) {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length < REASON_MIN) return `Informe o motivo da desativação (pelo menos ${REASON_MIN} caracteres).`;
    if (text.length > REASON_MAX) return `O motivo da desativação vai até ${REASON_MAX} caracteres.`;
    return null;
}

/**
 * Confere a mudança de situação do PUT.
 * @param {object|null} current ativo como está no banco
 * @param {object} data corpo do PUT
 * @returns {string|null} motivo a gravar no histórico (só na desativação)
 * @throws {AppError} 400 STATUS_MENU_ONLY / REASON_REQUIRED
 */
function assertStatusChange(current, data) {
    const change = statusChange(current, data);
    if (!change) return null;
    if (!isStatusPayload(data)) {
        throw new AppError('A situação do ativo (ativo/inativo) só muda pelo menu "Ativar"/"Desativar".', 400, { code: STATUS_MENU_ONLY_CODE });
    }
    if (change === 'ACTIVATE') return null;
    const error = reasonError(data.status_reason);
    if (error) throw new AppError(error, 400, { code: REASON_REQUIRED_CODE });
    return data.status_reason.trim();
}

module.exports = {
    REASON_MIN, REASON_MAX, REASON_REQUIRED_CODE, STATUS_MENU_ONLY_CODE,
    isStatusPayload, statusChange, reasonError, assertStatusChange,
};
