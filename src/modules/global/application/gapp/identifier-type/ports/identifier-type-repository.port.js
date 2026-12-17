/**
 * @fileoverview Porta (contrato) de persistência dos tipos de identificador.
 *
 * @module modules/global/application/gapp/identifier-type/ports/identifier-type-repository.port
 */

class IdentifierTypeRepositoryPort {
    /** @param {{ status: 0|1|null }} filters @returns {Promise<object[]>} */
    list(filters) { throw new Error('Not implemented'); }

    /** @returns {Promise<object|null>} */
    findByCode(code) { throw new Error('Not implemented'); }

    /** @param {{ type_code, description, status_type }} data */
    insert(data) { throw new Error('Not implemented'); }

    /** @param {{ description, status_type }} data */
    update(code, data) { throw new Error('Not implemented'); }
}

module.exports = { IdentifierTypeRepositoryPort };
