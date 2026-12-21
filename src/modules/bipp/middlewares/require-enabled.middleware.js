'use strict';

/**
 * @fileoverview Rota atrás de uma chave de configuração (ex.:
 * `BIPP_ACPP_EXPORT_ENABLED`). Desligada, a rota se comporta como INEXISTENTE:
 * `next('router')` sai do roteador do BIPP e cai no 404 padrão do
 * `app.factory` ("Rota ... não encontrada."), antes da autenticação — não
 * revela que a rota existe nem gasta consulta.
 *
 * @module modules/bipp/middlewares/require-enabled.middleware
 */

/**
 * @param {() => boolean} isEnabled - lida a cada pedido (o valor vem da configuração da subida)
 */
function requireEnabled(isEnabled) {
    return (req, res, next) => (isEnabled() ? next() : next('router'));
}

module.exports = { requireEnabled };
