/**
 * @fileoverview Porta de `ocpp_police_reports`.
 *
 * @module modules/global/application/ocpp/ports/ocpp-police-report-repository.port
 */

/**
 * @typedef {object} OcppPoliceReport
 * @property {number} id
 * @property {?number} occurrence_id_fk     NULL = B.O. avulso
 * @property {?string} occurrence_title
 * @property {string} report_number
 * @property {string} report_date            `AAAA-MM-DDTHH:mm:ss` local
 * @property {string} branch_code            filial onde ocorreu
 * @property {string} representative_branch_code
 * @property {string} representative_mat     matrícula (única só dentro da filial)
 * @property {number} file_id_fk             PDF em `_files`
 */

class OcppPoliceReportRepositoryPort {
    /**
     * @param {object} filters - já normalizados pelo caso de uso.
     * @param {{limit: number, offset: number}} page
     * @returns {Promise<{rows: OcppPoliceReport[], total: number}>}
     */
    list(filters, page) { throw new Error('Not implemented'); }

    /** @returns {Promise<?OcppPoliceReport>} */
    findById(id) { throw new Error('Not implemented'); }

    /** @returns {Promise<OcppPoliceReport[]>} os B.O.s da ocorrência. */
    listByOccurrence(occurrenceId) { throw new Error('Not implemented'); }

    /** Quantos OUTROS B.O.s têm o mesmo número. @returns {Promise<number>} */
    countSameNumber(reportNumber, excludeId) { throw new Error('Not implemented'); }

    /** @returns {Promise<number>} id. */
    insert(report, createdBy) { throw new Error('Not implemented'); }

    /**
     * Grava só os campos de `changes` (`report_number`, `report_date`,
     * `branch_code`, `representative_branch_code`, `representative_mat`,
     * `file_id_fk`, `occurrence_id_fk`).
     */
    update(id, changes, updatedBy) { throw new Error('Not implemented'); }
}

module.exports = { OcppPoliceReportRepositoryPort };
