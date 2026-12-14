/**
 * @fileoverview Worker da fila de análises do ACPP (Lucratividade em Excel + PDF).
 *
 * A tela só enfileira (`POST /acpp/reports` grava em `acpp_reports`); quem
 * consulta o Consinco e gera os arquivos é este processo, UMA análise por vez,
 * na ordem dos pedidos (`application/acpp/report/acpp-report.runner`). A cada
 * `ACPP_REPORT_POLL_SECONDS` (padrão 5s) olha a fila.
 *
 * ─── Por que processo próprio ────────────────────────────────────────────────
 * Uma análise leva minutos de Oracle e um Chromium para o PDF. Na API (cluster
 * de 2) prenderia um processo que atende tela e rodaria a fila duas vezes.
 * App PM2 com `instances: 1` no container interno (`ecosystem.docker.config.js`).
 *
 * ─── A trava ─────────────────────────────────────────────────────────────────
 * `GET_LOCK('acpp_report_worker')` numa conexão dedicada, segurada enquanto o
 * processo viver. Só quem tem a trava marca as "rodando" órfãs como
 * interrompidas — senão um segundo worker (subido à mão) interromperia a
 * análise que o primeiro está fazendo.
 *
 * A trava é da SESSÃO do MySQL, e numa queda de rede a sessão antiga continua
 * viva no servidor (o FIN do Node não chega) segurando a trava por ~2h11, até
 * o keepalive TCP do servidor derrubá-la — foi o que parou a fila de 23:04 a
 * 01:17 em 08/12/2026. Por isso o worker guarda o `CONNECTION_ID()` de cada
 * sessão sua que segurou a trava: se ao reabrir o `GET_LOCK` falha e
 * `IS_USED_LOCK` aponta exatamente esse id, a sessão é órfã nossa e leva um
 * `KILL` pela conexão nova (só se o MySQL não reiniciou desde então — o id
 * poderia ser de outra conexão). Id que este processo não guardou nunca é
 * morto: outro worker de verdade continua esperando a vez. Keepalive curto no
 * mysql2 foi avaliado e não resolve (só acelera o lado do Node). Detalhes em
 * `infrastructure/acpp/report/acpp-report-worker.lock.js` e docs/acpp.md.
 *
 * Uso: `node src/workers/acpp-report-worker.js`
 *
 * @module workers/acpp-report-worker
 */

'use strict';

require('dotenv').config();

const { poolGlobal } = require('../config/mysql');
const { acppReportsConfig } = require('../config/acpp-reports');
const { AcppReportRunner } = require('../modules/global/application/acpp/report/acpp-report.runner');
const { ProfitabilityReportBuilder } = require('../modules/global/application/acpp/report/profitability-report.builder');
const { StockReportBuilder } = require('../modules/global/application/acpp/report/stock-report.builder');
const { REPORT_KIND } = require('../modules/global/domain/acpp/report/report-job.rules');
const { buildStockPdfContent } = require('../modules/global/domain/acpp/report/stock-pdf-content');
const { renderStockXlsx } = require('../modules/global/infrastructure/acpp/report/stock-excel');
const { AcppCatalogUseCases } = require('../modules/global/application/acpp/catalog/acpp-catalog.use-cases');
const { MysqlReportJobRepository } = require('../modules/global/infrastructure/acpp/mysql-report-job.repository');
const { OracleReportRepository } = require('../modules/global/infrastructure/acpp/oracle-report.repository');
const { OracleCatalogRepository } = require('../modules/global/infrastructure/acpp/oracle-catalog.repository');
const { renderProfitabilityXlsx } = require('../modules/global/infrastructure/acpp/report/profitability-excel');
const { renderProfitabilityPdf } = require('../modules/global/infrastructure/acpp/report/profitability-pdf');
const { AcppReportFileStorage } = require('../modules/global/infrastructure/acpp/report/acpp-report-file.storage');
const { PuppeteerTaskDossierRenderer } = require('../modules/global/infrastructure/gtpp/puppeteer-task-dossier.renderer');
const { closeAcppPool } = require('../modules/global/repositories/oracle/acpp.oracle.connection');
const { AcppReportWorkerLock } = require('../modules/global/infrastructure/acpp/report/acpp-report-worker.lock');

const LOCK_NAME = 'acpp_report_worker';
const TAG = '[acpp:report]';

const pdfRenderer = new PuppeteerTaskDossierRenderer({
    errors: {
        busy: { message: 'O gerador de PDF está ocupado.', code: 'ACPP_REPORT_PDF_BUSY' },
        failed: { message: 'Não foi possível gerar o PDF da análise.', code: 'ACPP_REPORT_PDF_FAILED' },
    },
});

const oracleReportRepository = new OracleReportRepository();
const profitabilityBuilder = new ProfitabilityReportBuilder({
    oracleRepository: oracleReportRepository,
    catalog: new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() }),
    queryTimeoutMs: acppReportsConfig.queryTimeoutMs,
});

const runner = new AcppReportRunner({
    repository: new MysqlReportJobRepository(),
    builder: profitabilityBuilder,
    renderXlsx: renderProfitabilityXlsx,
    renderPdf: content => renderProfitabilityPdf(pdfRenderer, content),
    kinds: {
        [REPORT_KIND.STOCK]: {
            builder: new StockReportBuilder({
                oracleRepository: oracleReportRepository,
                scopeResolver: profitabilityBuilder,
                queryTimeoutMs: acppReportsConfig.queryTimeoutMs,
            }),
            renderXlsx: ctx => renderStockXlsx(ctx),
            pdfContent: ctx => buildStockPdfContent(ctx),
            result: ctx => ({ summary: ctx.totals }),
        },
    },
    files: new AcppReportFileStorage(),
    config: acppReportsConfig,
});

let shuttingDown = false;
let timer = null;
/** Trava da fila (`GET_LOCK` numa conexão dedicada; ver o cabeçalho). */
const workerLock = new AcppReportWorkerLock({ pool: poolGlobal, name: LOCK_NAME, tag: TAG });
/** Recuperar as órfãs fica pendente até dar certo, mesmo se falhar logo depois de obter a trava. */
let recoveryPending = false;

/** Garante a trava; sempre que a (re)obtém, recupera as órfãs. */
async function ensureLock() {
    const { held, acquired } = await workerLock.ensure();
    if (!held) return false;
    if (acquired) recoveryPending = true;
    if (recoveryPending) {
        await runner.recoverInterrupted();
        recoveryPending = false;
    }
    return true;
}

/** Um ciclo: esvazia a fila, uma análise de cada vez. */
async function runOnce() {
    if (!(await ensureLock())) return;
    while (!shuttingDown) {
        const result = await runner.runNext();
        if (!result) return;
    }
}

/** `setTimeout` encadeado: um ciclo lento nunca se sobrepõe ao próximo. */
function scheduleNext() {
    if (shuttingDown) return;
    timer = setTimeout(async () => {
        try {
            await runOnce();
        } catch (error) {
            // Nunca derruba o worker: MySQL/Oracle fora do ar se resolve sozinho.
            console.error(`${TAG} ciclo falhou:`, error.message);
        } finally {
            scheduleNext();
        }
    }, acppReportsConfig.pollMs);
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${TAG} ${signal} recebido, encerrando.`);
    if (timer) clearTimeout(timer);
    // A análise em andamento fica "rodando"; o próximo boot a marca como
    // interrompida (o PM2 não espera minutos de Oracle).
    workerLock.release();
    await closeAcppPool().catch(() => {});
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

console.log(`${TAG} worker iniciado — fila a cada ${acppReportsConfig.pollMs / 1000}s, arquivos pelo FileService (storage/uploads/ACPP).`);

runOnce()
    .catch((error) => console.error(`${TAG} primeiro ciclo falhou:`, error.message))
    .finally(scheduleNext);

module.exports = { runOnce, LOCK_NAME };
