/**
 * @fileoverview Regras puras da validação e da recontagem da auditoria (GAPP).
 *
 * - Sem nenhum ativo pendente, a auditoria passa sozinha para EM VALIDAÇÃO
 *   (todo ativo tem conferência: conferido, transferido ou não encontrado).
 *   Em validação as conferências ficam travadas; quem abriu finaliza,
 *   cancela ou pede a recontagem.
 * - Recontagem (só com não encontrados): a rodada guarda a foto dos não
 *   encontrados em `recount_data`, eles voltam a pendente e a auditoria
 *   volta a EM ANDAMENTO. Nessa volta, só os ativos da rodada podem ser
 *   conferidos — conferidos e transferidos ficam como estão.
 *
 * @module modules/global/domain/gapp/active-audit/audit-recount.rules
 */

'use strict';

const { isNotFoundItem, toFinalItem } = require('./active-audit.rules');

/** Rodadas de recontagem já pedidas (mais antiga primeiro). */
const recountsOf = audit => (Array.isArray(audit?.recount_data) ? audit.recount_data : []);

/** Ativos da rodada em andamento (a última); vazio sem recontagem. */
const recountActiveIds = audit => (recountsOf(audit).at(-1)?.items ?? []).map(item => Number(item.active_id));

/** Algum ativo da abertura ainda sem conferência. */
function hasPendingAssets(initialData, items) {
    const registered = new Set(items.map(item => Number(item.active_id_fk)));
    return (initialData?.assets ?? []).some(asset => !registered.has(Number(asset.active_id)));
}

/**
 * Em recontagem, só os ativos da rodada podem ser conferidos de novo.
 * @returns {string|null} motivo da recusa
 */
function recountLockMessage(audit, activeId) {
    if (!recountsOf(audit).length || recountActiveIds(audit).includes(Number(activeId))) return null;
    return 'Em recontagem, só os ativos não encontrados podem ser conferidos. Conferidos e transferidos ficam como estão.';
}

/** Nova rodada: a foto dos não encontrados (como no final_data), quem pediu e quando. */
function buildRecountRound(audit, items, { userId, now }) {
    return {
        round: recountsOf(audit).length + 1,
        requested_by: userId,
        requested_at: now.toISOString(),
        items: items.filter(isNotFoundItem).map(toFinalItem),
    };
}

module.exports = { recountsOf, recountActiveIds, hasPendingAssets, recountLockMessage, buildRecountRound };
