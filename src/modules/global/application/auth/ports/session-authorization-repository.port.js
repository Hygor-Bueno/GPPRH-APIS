/**
 * @fileoverview Porta (contrato) de persistência MySQL — autorização da sessão.
 *
 * As listas vêm do banco `global` por linhas, nunca por `GROUP_CONCAT` (que
 * corta em 1.024 bytes sem erro). Ver `session-authorization.queries.js`.
 *
 * @module modules/global/application/auth/ports/session-authorization-repository.port
 */

/**
 * @typedef {object} SessionLists
 * @property {string[]} roles           - Nomes dos papéis, sem repetição.
 * @property {string[]} permissions     - Códigos de permissão exatamente como em `_permissions.code`, sem repetição.
 * @property {number[]} application_ids - Ids de `_application_access`, sem repetição.
 */

class SessionAuthorizationRepositoryPort {
    /**
     * Papéis, permissões e aplicações do usuário, completos.
     * Lista vazia é resposta válida; erro do banco lança.
     * @param {number} userId
     * @returns {Promise<SessionLists>}
     */
    findSessionLists(userId) { throw new Error('Not implemented'); }

    /**
     * `ad_status` do usuário, ou `null` se o usuário não existir.
     * @param {number} userId
     * @returns {Promise<string|null>}
     */
    findStatus(userId) { throw new Error('Not implemented'); }
}

module.exports = { SessionAuthorizationRepositoryPort };
