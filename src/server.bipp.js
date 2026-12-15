/**
 * @fileoverview Entrypoint do BIPP (BI Peg Pese).
 *
 * Processo ÚNICO, sem cluster do PM2: cada processo teria o seu próprio DuckDB
 * (memória em dobro) e o volume de acesso de BI não pede mais de um. Se o
 * processo morrer, o `restart: unless-stopped` do compose sobe de novo.
 *
 * O DuckDB é inicializado ANTES de abrir a porta: se a trava ou as views
 * falharem, o processo sai com erro e o problema aparece no
 * `docker compose logs api-bipp` — em vez de um serviço de pé que só erra.
 *
 * @module server.bipp
 */

require('dotenv').config({
  path: require('path').join(__dirname, '../.env')
});

const app = require('./app.bipp');
const { getInstance, MART_DIR } = require('./modules/bipp/infrastructure/duckdb-mart.client');

const PORT = process.env.PORT_BIPP || 4012;

getInstance()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`[bipp] BIPP rodando na porta ${PORT} (mart em ${MART_DIR})`);
    });
  })
  .catch((err) => {
    console.error('[bipp] Falha ao inicializar o DuckDB:', err.message || err);
    process.exit(1);
  });
