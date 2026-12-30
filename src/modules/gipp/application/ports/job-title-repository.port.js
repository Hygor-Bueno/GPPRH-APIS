/**
 * @fileoverview Porta (contrato) de consulta de cargo — GIPP.
 * @module modules/gipp/application/ports/job-title-repository.port
 */

class JobTitleRepositoryPort {
    /**
     * @param {Array<{company_code: ?string, branch_code: string, registration: string}>} employees
     * @returns {Promise<Map<string, string>>} chave `filial|matrícula` → cargo.
     *   Quem não foi encontrado fica fora do mapa.
     */
    findByEmployees(employees) { throw new Error('Not implemented'); }
}

module.exports = { JobTitleRepositoryPort };
