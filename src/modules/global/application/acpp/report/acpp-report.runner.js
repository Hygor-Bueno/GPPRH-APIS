'use strict';

/**
 * @fileoverview Executor da fila de análises do ACPP — roda SÓ no worker
 * `acpp-report-worker` (PM2, `instances: 1`), uma análise por vez, na ordem
 * em que foram pedidas. Porte do `_worker` do `app.py` da ferramenta Python.
 *
 * Um ciclo: pega a próxima da fila → consulta o Consinco → monta os textos →
 * grava a planilha e o PDF → marca como pronta. Durante a análise, confere a
 * cada `cancelCheckMs` se alguém pediu para cancelar; se pediu, aborta a
 * consulta em andamento (o `signal` chega no `oracledb`) e apaga o que já
 * tinha sido gravado.
 *
 * @module modules/global/application/acpp/report/acpp-report.runner
 */

const path = require('path');
const fsp = require('fs/promises');

const { buildReportTexts } = require('../../../domain/acpp/report/report-texts');
const { buildPdfContent } = require('../../../domain/acpp/report/report-pdf-content');
const { REPORT_STATUS, MESSAGES, storedFileName } = require('../../../domain/acpp/report/report-job.rules');

/** Erro de cancelamento: não é falha, não vai para `error_detail`. */
class ReportCancelledError extends Error {
    constructor() {
        super('cancelled');
        this.name = 'ReportCancelledError';
    }
}

/** Mensagem que a tela mostra: erro de negócio (4xx) passa; o resto vira a genérica. */
function friendlyMessage(err) {
    const status = Number(err?.statusCode || err?.status);
    if (status >= 400 && status < 500 && err.message) return String(err.message).slice(0, 500);
    return MESSAGES.failed;
}

class AcppReportRunner {
    /**
     * @param {{
     *   repository: import('./ports/report-job-repository.port').ReportJobRepositoryPort,
     *   builder: { build: (request: object, opts: object) => Promise<object> },
     *   writeXlsx: (filePath: string, ctx: object, texts: object) => Promise<void>,
     *   renderPdf: (content: object) => Promise<Buffer>,
     *   config: { reportsDir: string, cancelCheckMs: number },
     *   logger?: Pick<Console, 'log'|'warn'|'error'>,
     *   fs?: { mkdir: Function, writeFile: Function, rm: Function },
     * }} deps
     */
    constructor({ repository, builder, writeXlsx, renderPdf, config, logger = console, fs = fsp }) {
        this.repository = repository;
        this.builder = builder;
        this.writeXlsx = writeXlsx;
        this.renderPdf = renderPdf;
        this.config = config;
        this.logger = logger;
        this.fs = fs;
    }

    /**
     * Ao subir o worker: o que estava "rodando" morreu com o processo
     * anterior (deploy, reinício do container) — vira "interrompido".
     * @returns {Promise<number>} quantas foram marcadas
     */
    async recoverInterrupted() {
        const count = await this.repository.interruptRunning(MESSAGES.interrupted);
        if (count) this.logger.warn(`[acpp:report] ${count} análise(s) marcada(s) como interrompida(s).`);
        return count;
    }

    /**
     * Processa a próxima análise da fila, se houver.
     * @returns {Promise<{id:number, status:string}|null>} null = fila vazia
     */
    async runNext() {
        const job = await this.repository.nextQueued();
        if (!job) return null;
        // Outro cancelou entre o SELECT e o UPDATE: o claim não pega e seguimos.
        if (!(await this.repository.claim(job.id, MESSAGES.start))) return { id: Number(job.id), status: 'skipped' };
        return this._run(job);
    }

    async _run(job) {
        const id = Number(job.id);
        const started = Date.now();
        const controller = new AbortController();
        const files = { xlsx: storedFileName(id, 'xlsx'), pdf: storedFileName(id, 'pdf') };
        const paths = { xlsx: path.join(this.config.reportsDir, files.xlsx), pdf: path.join(this.config.reportsDir, files.pdf) };

        let watcherBusy = false;
        const watcher = setInterval(async () => {
            if (watcherBusy || controller.signal.aborted) return;
            watcherBusy = true;
            try {
                if (await this.repository.isCancelRequested(id)) controller.abort(new ReportCancelledError());
            } catch (err) {
                this.logger.warn(`[acpp:report] #${id} não consegui conferir o cancelamento: ${err.message}`);
            } finally {
                watcherBusy = false;
            }
        }, this.config.cancelCheckMs);

        const checkpoint = async () => {
            if (controller.signal.aborted || await this.repository.isCancelRequested(id)) throw new ReportCancelledError();
        };
        const progress = message => this.repository.setMessage(id, message)
            .catch(err => this.logger.warn(`[acpp:report] #${id} mensagem não gravada: ${err.message}`));

        try {
            this.logger.log(`[acpp:report] #${id} iniciada (${job.requested_by_name}).`);
            const ctx = await this.builder.build(job.request, { onProgress: progress, signal: controller.signal });
            await checkpoint();
            const texts = buildReportTexts(ctx);

            await this.fs.mkdir(this.config.reportsDir, { recursive: true });
            await progress(MESSAGES.excel);
            await this.writeXlsx(paths.xlsx, ctx, texts);
            await checkpoint();

            await progress(MESSAGES.pdf);
            const pdf = await this.renderPdf(buildPdfContent(ctx, texts));
            await checkpoint();
            await this.fs.writeFile(paths.pdf, pdf);

            await this.repository.finishDone(id, {
                message: MESSAGES.done,
                margin0: ctx.totals.all.margin0,
                margin1: ctx.totals.all.margin1,
                xlsxFile: files.xlsx,
                pdfFile: files.pdf,
                warnings: ctx.warnings || [],
            });
            this.logger.log(`[acpp:report] #${id} pronta em ${Math.round((Date.now() - started) / 1000)}s.`);
            return { id, status: REPORT_STATUS.DONE };
        } catch (err) {
            const cancelled = err instanceof ReportCancelledError
                || controller.signal.aborted
                || await this.repository.isCancelRequested(id).catch(() => false);
            await this._removeFiles(paths);
            if (cancelled) {
                await this.repository.finish(id, REPORT_STATUS.CANCELLED, MESSAGES.cancelled);
                this.logger.log(`[acpp:report] #${id} cancelada.`);
                return { id, status: REPORT_STATUS.CANCELLED };
            }
            const detail = String(err?.stack || err?.message || err).slice(0, 4000);
            await this.repository.finish(id, REPORT_STATUS.ERROR, friendlyMessage(err), detail);
            this.logger.error(`[acpp:report] #${id} falhou: ${err?.message}`);
            return { id, status: REPORT_STATUS.ERROR };
        } finally {
            clearInterval(watcher);
        }
    }

    async _removeFiles(paths) {
        await Promise.all(Object.values(paths).map(p => this.fs.rm(p, { force: true }).catch(() => {})));
    }
}

module.exports = { AcppReportRunner, ReportCancelledError, friendlyMessage };
