/**
 * @fileoverview Porta (contrato) de persistência da auditoria de ativos GAPP.
 *
 * Toda escrita depois da abertura passa por `runLocked`: a linha da auditoria
 * fica travada (`FOR UPDATE`) até o fim da função, o que serializa conferência,
 * finalização e cancelamento da mesma auditoria — inclusive entre as 2
 * instâncias da API no cluster.
 *
 * @module modules/global/application/gapp/active-audit/ports/active-audit-repository.port
 */

class ActiveAuditRepositoryPort {
    /**
     * Ativos do grupo filtrados por classe/tipo (`scope` = filtros de ativos).
     * Com `activeIds` → só esses; sem → todos, até `limit`. `excludeVehicles`
     * tira os veículos (abertura automática: veículo não é auditado).
     * `workGroupFk` nulo = qualquer grupo (conferência), só com `activeIds`.
     * @param {{ scope: object, workGroupFk: number|null, activeIds?: number[]|null, limit: number, excludeVehicles?: boolean }} params
     * @returns {Promise<object[]>} linhas de gapp_active com nomes de classe, tipo e setor
     */
    findActivesForAudit(params) { throw new Error('Not implemented'); }

    /**
     * Referências por id (só as informadas).
     * @param {{ unit_id_fk?: number, dep_id_fk?: number, id_active_class_fk?: number, active_type_id_fk?: number }} refs
     * @returns {Promise<{ unit: object|null, department: object|null, activeClass: object|null, activeType: object|null }>}
     */
    findRefs(refs) { throw new Error('Not implemented'); }

    /**
     * Cabeçalho + responsáveis, na mesma transação.
     * @param {{ audit: { audit_name: string, date_deadline: string|null, user_open_id_fk: number,
     *           id_active_class_fk?: number|null, initial_data: object, quantity_active: number },
     *           assignees?: number[] }} data - `assignees` = responsáveis (_user.id)
     * @returns {Promise<{ insertId: number }>}
     */
    createAudit(data) { throw new Error('Not implemented'); }

    /** Usuários ativos do grupo que podem ser responsáveis. @returns {Promise<Array<{ user_id, name, file_id }>>} */
    listAssignableUsers(workGroupFk) { throw new Error('Not implemented'); }

    /** Quais dos ids podem ser responsáveis (ativos e do grupo)? @returns {Promise<number[]>} */
    findAssignableUsers(userIds, workGroupFk) { throw new Error('Not implemented'); }

    /** Responsáveis das auditorias. @returns {Promise<Array<{ audit_id_fk, user_id, name, file_id }>>} */
    findAuditUsers(auditIds) { throw new Error('Not implemented'); }

    /** Nomes do `_user`. @param {number[]} userIds @returns {Promise<Array<{ user_id: number, name: string }>>} */
    findUserNames(userIds) { throw new Error('Not implemented'); }

    /**
     * @param {object} filters - filtros da tela + o escopo de quem pede:
     *   `work_group_fk` (grupo), `involved_user_id` (abriu ou é responsável) ou
     *   nenhum (SYSTEM_OWNER: todas)
     */
    list(filters) { throw new Error('Not implemented'); }

    /**
     * @param {number} auditId
     * @param {{ work_group_fk?: number, involved_user_id?: number }} [scope] - o mesmo escopo do `list`
     * @returns {Promise<object|null>} com `initial_data`/`final_data` já como objeto
     */
    findById(auditId, scope) { throw new Error('Not implemented'); }

    /** @param {number} auditId @returns {Promise<object[]>} */
    listItems(auditId) { throw new Error('Not implemented'); }

    /**
     * Registros de auditorias finalizadas (exceto `auditId`) com os mesmos identificadores.
     * @param {number} auditId
     * @param {Array<[string, string]>} pairs
     */
    findIdentifierHistory(auditId, pairs) { throw new Error('Not implemented'); }

    /**
     * Executa `fn(tx)` numa transação com a auditoria travada.
     * `tx.audit` = { audit_id, status_audit, initial_data, recount_data } ou `null` se não existir.
     * `findItemByIdentifier(type, value, ignoreActiveId)` procura em todas as
     * auditorias abertas e finalizadas e devolve `{ active_id_fk, audit_id_fk }`.
     * `tx` expõe: findItem, findActiveLocation, findRefs, findItemByIdentifier,
     * insertItem, updateItem, updateStatus, saveAssignees, listItems, findIdentifierHistory,
     * closeAudit, getFinalData (relê final_data) e deleteItems (limpa a temporária).
     * `startRecount({ recountData, activeIds })` grava as rodadas, volta de EM
     * VALIDAÇÃO para EM ANDAMENTO e apaga as conferências de `activeIds`
     * (`{ updated: 0 }` se o status já não era EM VALIDAÇÃO).
     * `applyCorrections({ transfers, discarded, states, workGroupFk })` altera o
     * cadastro (`used_in` dos transferidos cuja origem não mudou; `status_active = 0`
     * dos descartados; `asset_condition`/`lifecycle_status` encontrados, se o
     * cadastro ainda estiver como na abertura) e devolve
     * `{ moved, skipped, deactivated, updated_states, skipped_states }` (ids).
     *
     * @template T
     * @param {number} auditId
     * @param {(tx: object) => Promise<T>} fn
     * @returns {Promise<T>}
     */
    runLocked(auditId, fn) { throw new Error('Not implemented'); }
}

module.exports = { ActiveAuditRepositoryPort };
