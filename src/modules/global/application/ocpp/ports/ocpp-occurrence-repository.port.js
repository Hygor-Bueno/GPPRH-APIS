/**
 * @fileoverview Porta de `ocpp_occurrences` + `ocpp_occurrence_updates`.
 *
 * As duas tabelas ficam na mesma porta porque a troca de situação e do
 * indicativo de processo grava a ocorrência E a linha de histórico na mesma
 * transação.
 *
 * @module modules/global/application/ocpp/ports/ocpp-occurrence-repository.port
 */

/**
 * @typedef {object} OcppOccurrence
 * @property {number} id
 * @property {string} occurred_at      `AAAA-MM-DDTHH:mm:ss` local
 * @property {string} branch_code
 * @property {number} nature_id_fk
 * @property {string} nature_title
 * @property {string} title
 * @property {?string} description
 * @property {number} status           0 = em andamento, 1 = finalizada
 * @property {boolean} resulted_in_criminal_proceedings
 */

/**
 * @typedef {object} OcppOccurrenceUpdate
 * @property {number} id
 * @property {number} occurrence_id_fk
 * @property {string} action_date
 * @property {?string} description
 * @property {OcppUpdateMedia[]} media - na ordem de envio.
 */

/**
 * @typedef {object} OcppUpdateMedia
 * @property {number} id
 * @property {number} update_id_fk
 * @property {number} file_id_fk
 * @property {?string} file_name
 * @property {?string} file_type
 * @property {?number} file_size
 */

class OcppOccurrenceRepositoryPort {
    /**
     * @param {object} filters - já normalizados pelo caso de uso.
     * @param {{limit: number, offset: number}} page
     * @returns {Promise<{rows: OcppOccurrence[], total: number}>}
     */
    list(filters, page) { throw new Error('Not implemented'); }

    /** @returns {Promise<?OcppOccurrence>} */
    findById(id) { throw new Error('Not implemented'); }

    /** @returns {Promise<number>} id. */
    insert(occurrence, createdBy) { throw new Error('Not implemented'); }

    /** Grava só os campos de `changes` (`occurred_at`, `branch_code`, `nature_id_fk`, `title`, `description`). */
    update(id, changes, updatedBy) { throw new Error('Not implemented'); }

    /**
     * Troca a situação de `from` para `to` e grava a linha de histórico, na
     * mesma transação. Se a ocorrência já não estava em `from`, não grava nada.
     * @param {{id: number, from: number, to: number, description: string, actionDate: string}} change
     * @param {number} userId
     * @returns {Promise<boolean>} se trocou.
     */
    changeStatus(change, userId) { throw new Error('Not implemented'); }

    /** Mesmo contrato de `changeStatus`, para `resulted_in_criminal_proceedings`. */
    changeCriminalProceedings(change, userId) { throw new Error('Not implemented'); }

    /** @returns {Promise<OcppOccurrenceUpdate[]>} mais recente primeiro. */
    listUpdates(occurrenceId) { throw new Error('Not implemented'); }

    /** @returns {Promise<?OcppOccurrenceUpdate>} só se for da ocorrência. */
    findUpdate(occurrenceId, updateId) { throw new Error('Not implemented'); }

    /**
     * Grava a ação e as mídias (`fileIds`, na ordem) juntas.
     * @param {{occurrence_id_fk: number, action_date: string, description: ?string}} update
     * @param {number[]} fileIds
     * @returns {Promise<number>} id.
     */
    insertUpdate(update, fileIds, createdBy) { throw new Error('Not implemented'); }

    /**
     * Corrige numa transação: campos de `changes` (`action_date`, `description`),
     * remove os vínculos `media.removeMediaIds` e acrescenta `media.addFileIds` no fim.
     */
    updateUpdate(id, changes, media, updatedBy) { throw new Error('Not implemented'); }

    /** @returns {Promise<?OcppUpdateMedia>} só se for da ação. */
    findMedia(updateId, mediaId) { throw new Error('Not implemented'); }
}

module.exports = { OcppOccurrenceRepositoryPort };
