/**
 * @fileoverview Regras puras do cancelamento da movimentação GAPP.
 *
 * Cancelar nunca apaga: marca `canceled_at`/`cancel_reason`. Desfazer o efeito
 * no ativo só quando é seguro — a movimentação é a última efetivada do ativo e
 * ele continua exatamente como ela deixou. Senão cancela sem mexer no ativo e
 * diz por quê (mesma ideia das correções puladas da auditoria).
 *
 * @module modules/global/domain/gapp/movimentation/movement-cancel.rules
 */

const { AppError } = require('../../../../../errors/app.error');

function normalizeCancelReason(value) {
    const reason = String(value ?? '').trim();
    if (!reason) throw new AppError("Informe o motivo do cancelamento ('cancel_reason').", 400, { code: 'GAPP_MOVEMENT_INVALID' });
    return reason.slice(0, 255);
}

function assertCancelable(movement) {
    if (!movement) throw new AppError('Movimentação não encontrada.', 404, { code: 'GAPP_MOVEMENT_NOT_FOUND' });
    if (movement.canceled_at || Number(movement.status_mov) !== 1) {
        throw new AppError('Esta movimentação já está cancelada.', 409, { code: 'GAPP_MOVEMENT_ALREADY_CANCELED' });
    }
}

const same = (a, b) => (a ?? null) === (b ?? null);

/** O ativo ainda está como a movimentação deixou? */
function assetStillAsLeft(movement, asset) {
    const stateKept = same(asset.lifecycle_status, movement.lifecycle_status) && same(asset.asset_condition, movement.asset_condition);
    if (Number(movement.internal) === 1) return stateKept && Number(asset.used_in) === Number(movement.dep_id_fk);
    return stateKept && Number(asset.status_active) === 0;
}

/**
 * Decide se o cancelamento desfaz o efeito no ativo.
 * @returns {{ undo: boolean, reason?: string }}
 */
function cancelPlan(movement, asset, latestMovementId) {
    if (movement.reason_id_fk == null) return { undo: false, reason: 'Movimentação anterior à versão 2: não guarda o estado anterior do ativo.' };
    if (Number(latestMovementId) !== Number(movement.mov_id)) return { undo: false, reason: 'Há uma movimentação mais recente deste ativo.' };
    if (!asset || !assetStillAsLeft(movement, asset)) return { undo: false, reason: 'O ativo foi alterado depois desta movimentação.' };
    return { undo: true };
}

/** Volta o ativo ao estado guardado na movimentação. */
function undoChanges(movement) {
    const back = {
        lifecycle_status: movement.previous_lifecycle_status ?? null,
        asset_condition: movement.previous_asset_condition ?? null,
    };
    if (Number(movement.internal) === 1) return { ...back, used_in: movement.origin_dep_id_fk ?? null };
    return { ...back, status_active: movement.previous_status_active ?? 1 };
}

module.exports = { normalizeCancelReason, assertCancelable, cancelPlan, undoChanges };
