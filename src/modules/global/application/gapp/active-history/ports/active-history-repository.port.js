class ActiveHistoryRepositoryPort {
    /** @param {number} activeId @param {number} workGroupFk @returns {Promise<boolean>} */
    activeInGroup(activeId, workGroupFk) { throw new Error('Not implemented'); }

    /**
     * Eventos do mais novo para o mais antigo; com `before`, só os de
     * `history_id` menor. @returns {Promise<object[]>}
     */
    listByActive(activeId, limit, before) { throw new Error('Not implemented'); }

    /**
     * Nomes por grupo. @param {{ units: number[], departments: number[], reasons: number[], classes: number[] }} ids
     * @returns {Promise<{ units: object, departments: object, reasons: object, classes: object }>} id → nome
     */
    findNames(ids) { throw new Error('Not implemented'); }
}

module.exports = { ActiveHistoryRepositoryPort };
