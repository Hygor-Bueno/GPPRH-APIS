/**
 * @fileoverview Porta de `ocpp_natures`.
 *
 * @module modules/global/application/ocpp/ports/ocpp-nature-repository.port
 */

/**
 * @typedef {object} OcppNature
 * @property {number} id
 * @property {string} title
 * @property {string} description
 * @property {boolean} generates_bo       natureza gera B.O. (informativo, não obriga)
 * @property {boolean} insurance_covered  seguro cobre
 * @property {boolean} active
 */

class OcppNatureRepositoryPort {
    /**
     * @param {{active: ?number, search: ?string}} filters
     * @returns {Promise<OcppNature[]>} ativas primeiro, por título.
     */
    list(filters) { throw new Error('Not implemented'); }

    /** @param {number} id @returns {Promise<?OcppNature>} inclusive inativa. */
    findById(id) { throw new Error('Not implemented'); }

    /**
     * Título repetido → 409 `OCPP_NATURE_TITLE_TAKEN`.
     * @param {{title: string, description: string, generates_bo: number, insurance_covered: number}} nature
     * @param {number} createdBy
     * @returns {Promise<number>} id.
     */
    insert(nature, createdBy) { throw new Error('Not implemented'); }

    /**
     * Grava só os campos de `changes` (`title`, `description`, `generates_bo`,
     * `insurance_covered`, `active`). Título repetido → 409.
     * @param {number} id @param {object} changes @param {number} updatedBy
     */
    update(id, changes, updatedBy) { throw new Error('Not implemented'); }
}

module.exports = { OcppNatureRepositoryPort };
