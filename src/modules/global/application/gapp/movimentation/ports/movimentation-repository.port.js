/**
 * Porta da movimentação de ativo GAPP (v2). `work_group_fk` vem sempre do
 * usuário autenticado.
 */
class MovimentationRepositoryPort {
    /** @param {object} filters @param {number} workGroupFk @returns {Promise<object[]>} */
    list(filters, workGroupFk) { throw new Error('Not implemented'); }

    /** @param {number} movId @param {number} workGroupFk @returns {Promise<?object>} */
    findById(movId, workGroupFk) { throw new Error('Not implemented'); }

    /** Motivos ativos. @returns {Promise<object[]>} */
    listReasons() { throw new Error('Not implemented'); }

    /** @param {number} reasonId @returns {Promise<?object>} */
    findReason(reasonId) { throw new Error('Not implemented'); }

    /** @param {number} depId @returns {Promise<?{ dep_id, status_dep, unit_id_fk }>} */
    findDepartment(depId) { throw new Error('Not implemented'); }

    /**
     * Roda `work(tx)` numa transação, com a conexão carimbada para o histórico.
     * `tx`: lockAsset(activeId, workGroupFk), lockMovement(movId, workGroupFk),
     * findDepartment(depId), latestMovementId(activeId), insertMovement(row) → id,
     * cancelMovement(movId, canceledBy, reason), updateAsset(activeId, changes, movId).
     * @template T @param {(tx: object) => Promise<T>} work @returns {Promise<T>}
     */
    runInTransaction(work) { throw new Error('Not implemented'); }
}

module.exports = { MovimentationRepositoryPort };
