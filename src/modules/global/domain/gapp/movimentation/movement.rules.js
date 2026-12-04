/**
 * @fileoverview Regras puras da movimentação de ativo GAPP (v2).
 *
 * - Interna: troca o ativo de local (unidade + setor = `gapp_active.used_in`) e
 *   grava ciclo de vida e condição. Nunca mexe em `units_id_fk` (loja que comprou).
 * - Externa: o ativo sai da empresa — `status_active = 0`, ciclo DISCARDED.
 * - Movimentação não se edita: cancela. O cancelamento desfaz o efeito no ativo
 *   só se ela ainda for a última e o ativo estiver como ela deixou.
 * - O motivo amarra o ciclo de vida (v2.1): `default_lifecycle` é o destino,
 *   fixo; `allowed_from` são as origens aceitas. Ativo com ciclo de vida não
 *   informado (NULL) passa em qualquer motivo.
 *
 * Códigos de ciclo de vida e condição: os mesmos da auditoria.
 *
 * @module modules/global/domain/gapp/movimentation/movement.rules
 */

const { AppError } = require('../../../../../errors/app.error');
const { LIFECYCLE_STATUSES, ASSET_CONDITIONS } = require('../active-audit/active-audit.rules');

const EXTERNAL_LIFECYCLE = 'DISCARDED';

/** Textos das mensagens de recusa — os mesmos rótulos da tela. */
const LIFECYCLE_LABEL = Object.freeze({
    IN_USE: 'Em uso', IN_STOCK: 'Em estoque', IN_MAINTENANCE: 'Em manutenção', DISCARDED: 'Descartado',
});
const label = code => LIFECYCLE_LABEL[code] ?? code;

/** `allowed_from` vem do MySQL como SET ('IN_USE,IN_STOCK'); aqui vira lista. */
function parseAllowedFrom(value) {
    if (Array.isArray(value)) return value;
    return String(value ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

/** Motivo como a API devolve: origens em lista, para o front filtrar. */
const toReasonView = reason => ({ ...reason, allowed_from: parseAllowedFrom(reason.allowed_from) });

function invalid(message) {
    return new AppError(message, 400, { code: 'GAPP_MOVEMENT_INVALID' });
}

const positiveInt = value => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
const text = (value, max) => {
    const trimmed = String(value ?? '').trim();
    return trimmed ? trimmed.slice(0, max) : null;
};

function assertCode(value, allowed, field) {
    if (!allowed.includes(value)) throw invalid(`O campo '${field}' deve ser um destes valores: ${allowed.join(', ')}.`);
}

/** Campos da externa: destinatário obrigatório, valor e NF opcionais. */
function externalFields(data) {
    const destiny = text(data.destiny, 100);
    if (!destiny) throw invalid("Informe o destinatário (campo 'destiny') da movimentação externa.");
    const saleValue = data.sale_value == null || data.sale_value === '' ? null : Number(data.sale_value);
    if (saleValue != null && (Number.isNaN(saleValue) || saleValue < 0)) throw invalid("'sale_value' deve ser um valor maior ou igual a zero.");
    return { destiny, sale_value: saleValue, number_nf: positiveInt(data.number_nf) };
}

/** Campos da interna: unidade e setor de destino obrigatórios. */
function internalFields(data) {
    const unit = positiveInt(data.unit_id_fk);
    const dep = positiveInt(data.dep_id_fk);
    if (!unit || !dep) throw invalid('Informe a unidade e o setor de destino da movimentação interna.');
    return { unit_id_fk: unit, dep_id_fk: dep };
}

/** Normaliza o corpo do POST. O ciclo de vida pode vir vazio (sai do motivo). */
function normalizeMovement(data = {}) {
    const activeId = positiveInt(data.active_id_fk);
    const reasonId = positiveInt(data.reason_id_fk);
    if (!activeId) throw invalid("Informe o ativo ('active_id_fk').");
    if (!reasonId) throw invalid("Informe o motivo ('reason_id_fk').");
    assertCode(data.asset_condition, ASSET_CONDITIONS, 'asset_condition');
    if (data.lifecycle_status) assertCode(data.lifecycle_status, LIFECYCLE_STATUSES, 'lifecycle_status');

    const internal = Number(data.internal) === 1 ? 1 : 0;
    return {
        active_id_fk: activeId,
        internal,
        reason_id_fk: reasonId,
        asset_condition: data.asset_condition,
        lifecycle_status: data.lifecycle_status || null,
        notes: text(data.notes, 500),
        ...(internal ? internalFields(data) : externalFields(data)),
    };
}

/**
 * Motivo existe, está ativo e é do mesmo tipo. O ciclo de vida de destino é o
 * do motivo: se o corpo trouxer outro, recusa (não corrige calado).
 */
function applyReason(movement, reason) {
    if (!reason || !reason.is_active) throw invalid('Motivo de movimentação inválido ou inativo.');
    const expected = movement.internal ? 'INTERNAL' : 'EXTERNAL';
    if (reason.applies_to !== expected) throw invalid(`O motivo "${reason.description}" não é de movimentação ${movement.internal ? 'interna' : 'externa'}.`);
    const target = reason.default_lifecycle;
    if (!target || (!movement.internal && target !== EXTERNAL_LIFECYCLE)) {
        throw invalid(`O motivo "${reason.description}" está sem ciclo de vida de destino válido. Ajuste o cadastro do motivo.`);
    }
    if (movement.lifecycle_status && movement.lifecycle_status !== target) {
        throw invalid(`O motivo "${reason.description}" leva o ativo para "${label(target)}"; o ciclo de vida não pode ser "${label(movement.lifecycle_status)}".`);
    }
    return { ...movement, lifecycle_status: target };
}

/**
 * O ativo precisa estar num ciclo de vida de origem aceito pelo motivo
 * (`allowed_from`). Não informado (NULL) passa: a movimentação passa a informar.
 * @throws {AppError} 409 GAPP_MOVEMENT_LIFECYCLE_MISMATCH
 */
function assertLifecycleOrigin(reason, asset) {
    const current = asset.lifecycle_status;
    if (current == null) return;
    const allowed = parseAllowedFrom(reason.allowed_from);
    if (allowed.includes(current)) return;
    const accepted = allowed.length ? allowed.map(label).join(', ') : 'nenhum (ajuste o cadastro do motivo)';
    throw new AppError(
        `O ativo está "${label(current)}" e o motivo "${reason.description}" só vale para ativos: ${accepted}.`,
        409, { code: 'GAPP_MOVEMENT_LIFECYCLE_MISMATCH' },
    );
}

/** Setor de destino existe, está ativo e pertence à unidade informada. */
function assertDestination(movement, department) {
    if (!movement.internal) return;
    if (!department || Number(department.status_dep) !== 1) throw invalid('Setor de destino inválido ou inativo.');
    if (Number(department.unit_id_fk) !== movement.unit_id_fk) throw invalid('O setor de destino não pertence à unidade informada.');
}

/** Só ativo habilitado se movimenta (venda/baixa vigente deixa o ativo desabilitado). */
function assertMovable(asset) {
    if (!asset) throw new AppError('Ativo não encontrado.', 404, { code: 'GAPP_ACTIVE_NOT_FOUND' });
    if (Number(asset.status_active) !== 1) {
        throw new AppError('O ativo está desabilitado (vendido, baixado ou inativo) e não pode ser movimentado.', 409, { code: 'GAPP_MOVEMENT_ASSET_INACTIVE' });
    }
}

/** Foto de onde o ativo estava e como estava — permite desfazer no cancelamento. */
function snapshotOrigin(asset, originUnitId) {
    return {
        origin_dep_id_fk: asset.used_in ?? null,
        origin_unit_id_fk: originUnitId ?? null,
        previous_lifecycle_status: asset.lifecycle_status ?? null,
        previous_asset_condition: asset.asset_condition ?? null,
        previous_status_active: Number(asset.status_active),
    };
}

/** O que a movimentação muda no ativo. */
function assetChanges(movement) {
    const common = { lifecycle_status: movement.lifecycle_status, asset_condition: movement.asset_condition };
    return movement.internal ? { ...common, used_in: movement.dep_id_fk } : { ...common, status_active: 0 };
}

module.exports = {
    EXTERNAL_LIFECYCLE, LIFECYCLE_LABEL,
    parseAllowedFrom, toReasonView,
    normalizeMovement, applyReason, assertLifecycleOrigin, assertDestination, assertMovable,
    snapshotOrigin, assetChanges,
    ...require('./movement-cancel.rules'),
};
