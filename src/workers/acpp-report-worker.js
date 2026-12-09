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
const { AcppCatalogUseCases } = require('../modules/global/application/acpp/catalog/acpp-catalog.use-cases');
const { MysqlReportJobRepository } = require('../modules/global/infrastructure/acpp/mysql-report-job.repository');
const { OracleReportRepository } = require('../modules/global/infrastructure/acpp/oracle-report.repository');
const { OracleCatalogRepository } = require('../modules/global/infrastructure/acpp/oracle-catalog.repository');
const { renderProfitabilityXlsx } = require('../modules/global/infrastructure/acpp/report/profitability-excel');
const { renderProfitabilityPdf } = require('../modules/global/infrastructure/acpp/report/profitability-pdf');
const { AcppReportFileStorage } = require('../modules/global/infrastructure/acpp/report/acpp-report-file.storage');
const { PuppeteerTaskDossierRenderer } = require('../modules/global/infrastructure/gtpp/puppeteer-task-dossier.renderer');
const { closeAcppPool } = require('../modules/global/repositories/oracle/acpp.oracle.connection');

const LOCK_NAME = 'acpp_report_worker';
const TAG = '[acpp:report]';

const pdfRenderer = new PuppeteerTaskDossierRenderer({
    errors: {
        busy: { message: 'O gerador de PDF está ocupado.', code: 'ACPP_REPORT_PDF_BUSY' },
        failed: { message: 'Não foi possível gerar o PDF da análise.', code: 'ACPP_REPORT_PDF_FAILED' },
    },
});

const runner = new AcppReportRunner({
    repository: new MysqlReportJobRepository(),
    builder: new ProfitabilityReportBuilder({
        oracleRepository: new OracleReportRepository(),
        catalog: new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() }),
        queryTimeoutMs: acppReportsConfig.queryTimeoutMs,
    }),
    renderXlsx: renderProfitabilityXlsx,
    renderPdf: content => renderProfitabilityPdf(pdfRenderer, content),
    files: new AcppReportFileStorage(),
    config: acppReportsConfig,
});

let shuttingDown = false;
let timer = null;
/** Conexão que segura o `GET_LOCK` (a trava do MySQL pertence à sessão). */
let lockConn = null;

/** Garante a trava; na primeira vez que a obtém, recupera as órfãs. */
async function ensureLock() {
    if (lockConn) {
        try {
            const [[row]] = await lockConn.query('SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS mine', [LOCK_NAME]);
            if (Number(row.mine) === 1) return true;
        } catch (error) {
            console.warn(`${TAG} conexão da trava caiu (${error.message}); reabrindo.`);
        }
        try { lockConn.destroy(); } catch { /* já perdida */ }
        lockConn = null;
    }

    const conn = await poolGlobal.getConnection();
    const [[lock]] = await conn.query('SELECT GET_LOCK(?, 0) AS ok', [LOCK_NAME]);
    if (Number(lock.ok) !== 1) {
        conn.release();
        console.warn(`${TAG} outro worker está com a fila; aguardando.`);
        return false;
    }
    lockConn = conn;
    await runner.recoverInterrupted();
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
    try { lockConn?.destroy(); } catch { /* ignora */ }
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
