/**
 * @fileoverview Portas do OCPP para o que está fora do MySQL: Protheus
 * (filiais e colaboradores) e armazenamento de anexos (`_files`).
 *
 * @module modules/global/application/ocpp/ports/ocpp-external.ports
 */

/**
 * @typedef {object} ProtheusBranch
 * @property {string} code         filial ('0202')
 * @property {string} description
 * @property {string} company_code
 * @property {string} company_name
 */

/**
 * @typedef {object} ProtheusEmployee
 * @property {string} branch_code
 * @property {string} branch_name
 * @property {string} registration  matrícula ('002351')
 * @property {string} name
 * @property {boolean} active       sem data de demissão
 */

class OcppProtheusDirectoryPort {
    /** @returns {Promise<ProtheusBranch[]>} */
    listBranches() { throw new Error('Not implemented'); }

    /**
     * @param {{branch_code: string, registration: string}[]} keys
     * @returns {Promise<Map<string, ProtheusEmployee>>} chave `branch_code|registration`.
     */
    findEmployees(keys) { throw new Error('Not implemented'); }

    /**
     * @param {{search: string, branch_code: ?string, limit: number}} filters
     * @returns {Promise<ProtheusEmployee[]>}
     */
    searchEmployees(filters) { throw new Error('Not implemented'); }
}

class OcppAttachmentStoragePort {
    /**
     * Confere o tipo pelos primeiros bytes, sem gravar — para recusar um lote
     * inteiro antes de o primeiro arquivo ir para o `_files`.
     * @param {object} file - item de `req.files` do multer.
     * @param {Array<'pdf'|'image'|'video'>} allowed
     * @throws {AppError} 400 tipo não aceito
     */
    check(file, allowed) { throw new Error('Not implemented'); }

    /**
     * Valida o tipo (`check`) e salva no `_files`.
     * @param {object} file - `req.file` do multer.
     * @param {number} userId
     * @param {Array<'pdf'|'image'|'video'>} allowed
     * @returns {Promise<{fileId: number, fileName: string}>}
     */
    save(file, userId, allowed) { throw new Error('Not implemented'); }

    /** @returns {Promise<{absolutePath: string, fileName: string, mimeType: string}>} */
    resolve(fileId) { throw new Error('Not implemented'); }
}

/** Chave de colaborador: a matrícula só é única dentro da filial. */
const employeeKey = (branchCode, registration) => `${branchCode}|${registration}`;

module.exports = { OcppProtheusDirectoryPort, OcppAttachmentStoragePort, employeeKey };
