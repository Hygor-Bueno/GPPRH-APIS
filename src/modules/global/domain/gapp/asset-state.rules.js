/**
 * @fileoverview Ciclo de vida e condição do ativo informados no cadastro.
 *
 * A procedure `sp_gapp_save_active_v3` não conhece essas colunas: o
 * repositório grava à parte, logo depois dela. Só entra o que veio no corpo —
 * campo ausente não mexe no valor atual (o liga/desliga do menu manda só
 * `status_active`). Vazio limpa (NULL = não informado).
 *
 * Códigos: os mesmos da auditoria e da movimentação.
 *
 * @module modules/global/domain/gapp/asset-state.rules
 */

const { AppError } = require('../../../../errors/app.error');
const { LIFECYCLE_STATUSES, ASSET_CONDITIONS } = require('./active-audit/active-audit.rules');

const STATE_FIELDS = Object.freeze({
    lifecycle_status: LIFECYCLE_STATUSES,
    asset_condition: ASSET_CONDITIONS,
});

/**
 * @param {object} data corpo do POST/PUT do ativo
 * @returns {{ lifecycle_status?: string|null, asset_condition?: string|null }} só os campos enviados
 * @throws {AppError} 400 com código fora da lista
 */
function pickAssetState(data = {}) {
    const state = {};
    for (const [field, allowed] of Object.entries(STATE_FIELDS)) {
        if (!(field in data)) continue;
        const value = data[field] === '' || data[field] == null ? null : String(data[field]);
        if (value !== null && !allowed.includes(value)) {
            throw new AppError(`O campo '${field}' deve ser um destes valores: ${allowed.join(', ')}.`, 400, { code: 'GAPP_ACTIVE_STATE_INVALID' });
        }
        state[field] = value;
    }
    return state;
}

module.exports = { STATE_FIELDS, pickAssetState };
