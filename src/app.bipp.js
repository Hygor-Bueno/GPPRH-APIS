/**
 * @fileoverview Backend do BIPP — BI Peg Pese (substituto do Qlik Sense).
 *
 * Monta só as rotas `/bipp`, pelo mesmo `createApp` dos outros backends: herda
 * cookie, CORS, rate limit e o tratamento de erro sem duplicar nada.
 *
 * Processo e container PRÓPRIOS (`api-bipp`), separados do backend interno: o
 * DuckDB ocupa memória e CPU do próprio processo, e um problema nele não
 * derruba o `api-gipp-enterprises`.
 *
 * @module app.bipp
 */

const { createApp } = require('./app.factory');
const bippRoutes = require('./modules/bipp/routes');
const ALLOWED_ORIGINS = require('./config/internal-origins');

module.exports = createApp({
  allowedOrigins: ALLOWED_ORIGINS,
  routes: [
    { prefix: '/bipp', router: bippRoutes }
  ]
});
