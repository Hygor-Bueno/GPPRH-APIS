/**
 * @fileoverview Instância única da autorização da sessão por processo.
 *
 * O cache de listas por token só funciona se o login (`auth.controller`) e a
 * autenticação de cada requisição (`auth-session.service`, usado pelo
 * `auth.middleware`, pelo `optional-auth` e pelo WebSocket) dividirem a mesma
 * instância. Mesmo padrão de `acpp-catalog.shared.js`.
 *
 * @module modules/global/infrastructure/auth/session-authorization.shared
 */

const { SessionAuthorizationUseCases } = require('../../application/auth/session-authorization.use-cases');
const { MysqlSessionAuthorizationRepository } = require('./mysql-session-authorization.repository');

let _instance = null;

/** @returns {SessionAuthorizationUseCases} */
function sharedSessionAuthorization() {
    if (!_instance) {
        _instance = new SessionAuthorizationUseCases({ repository: new MysqlSessionAuthorizationRepository() });
    }
    return _instance;
}

module.exports = { sharedSessionAuthorization };
