'use strict';

/**
 * @fileoverview Executor da fila de análises do ACPP — roda SÓ no worker
 * `acpp-report-worker` (PM2, `instances: 1`), uma análise por vez, na ordem
 * em que foram pedidas. Porte do `_worker` do `app.py` da ferramenta Python.
 *
 * Um ciclo: pega a próxima da fila → consulta o Consinco → monta os textos →
 * gera a planilha e o PDF em memória → grava os dois pelo `FileService`
 * (`_files`, módulo ACPP) → marca como pronta com os `_files.id`. Durante a
 * análise, confere a cada `cancelCheckMs` se alguém pediu para cancelar; se
 * pediu, aborta a consulta em andamento (o `signal` chega no `oracledb`).
 *
 * Nada vai para o disco antes da última conferência de cancelamento: depois
 * dela os arquivos são gravados e a análise fecha como pronta em seguida. Não
 * há "apagar o que já foi gravado" — o `FileService` deduplica por hash e não
 * se dá soft-delete em `_files` que pode ser de outro registro.
 *
 * @module modules/global/application/acpp/report/acpp-report.runner
 */

const { AppError } = require('../../../../../errors/app.error');
const { buildReportTexts } = require('../../../domain/acpp/report/report-texts');
const { buildPdfContent } = require('../../../domain/acpp/report/report-pdf-content');
const { REPORT_STATUS, REPORT_KIND, MESSAGES, storedFileName } = require('../../../domain/acpp/report/report-job.rules');

const MIME = {
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pdf: 'application/pdf',
};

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

/**
 * O que muda de um tipo de análise para outro (coluna `kind` da fila).
 * @typedef {{
 *   builder: { build: (request: object, opts: object) => Promise<object> },
 *   prepare?: (ctx: object) => object,
 *   renderXlsx: (ctx: object, prepared: object) => Promise<Buffer>,
 *   pdfContent: (ctx: object, prepared: object) => object,
 *   result: (ctx: object) => { margin0?: number|null, margin1?: number|null, summary?: object|null },
 * }} ReportKindHandler
 */

class AcppReportRunner {
    /**
     * @param {{
     *   repository: import('./ports/report-job-repository.port').ReportJobRepositoryPort,
     *   builder: { build: (request: object, opts: object) => Promise<object> },
     *   renderXlsx: (ctx: object, texts: object) => Promise<Buffer>,
     *   renderPdf: (content: object) => Promise<Buffer>,
     *   kinds?: Record<string, ReportKindHandler>,
     *   files: import('./ports/report-file-storage.port').ReportFileStoragePort,
     *   config: { cancelCheckMs: number },
     *   logger?: Pick<Console, 'log'|'warn'|'error'>,
     * }} deps - `builder`/`renderXlsx` são os da Lucratividade; outros tipos vêm em `kinds`.
     */
    constructor({ repository, builder, renderXlsx, renderPdf, kinds = {}, files, config, logger = console }) {
        this.repository = repository;
        this.builder = builder;
        this.renderXlsx = renderXlsx;
        this.renderPdf = renderPdf;
        this.files = files;
        this.config = config;
        this.logger = logger;
        /** @type {Record<string, ReportKindHandler>} */
        this.kinds = {
            [REPORT_KIND.PROFITABILITY]: {
                builder,
                prepare: buildReportTexts,
                renderXlsx: (ctx, texts) => this.renderXlsx(ctx, texts),
                pdfContent: buildPdfContent,
                result: ctx => ({ margin0: ctx.totals.all.margin0, margin1: ctx.totals.all.margin1 }),
            },
            ...kinds,
        };
    }

    /**
     * Grava um arquivo pronto no `_files`. Recusa do `FileService` (tamanho,
     * varredura) é 4xx: vai para a tela com contexto, não como mensagem solta.
     */
    async _store(id, ext, buffer, userId) {
        try {
            return (await this.files.save({ buffer, fileName: storedFileName(id, ext), mimeType: MIME[ext] }, userId)).fileId;
        } catch (err) {
            const status = Number(err?.statusCode || err?.status);
            if (status >= 400 && status < 500) {
                throw new AppError(
                    `Não foi possível guardar ${ext === 'pdf' ? 'o PDF' : 'a planilha'} da análise: ${err.message}`,
                    422, { code: 'ACPP_REPORT_FILE_REJECTED', details: err.message },
                );
            }
            throw err;
        }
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
            const kind = this.kinds[job.kind || REPORT_KIND.PROFITABILITY];
            if (!kind) throw new Error(`Tipo de análise desconhecido: ${job.kind}`);
            this.logger.log(`[acpp:report] #${id} (${job.kind}) iniciada (${job.requested_by_name}).`);
            const ctx = await kind.builder.build(job.request, { onProgress: progress, signal: controller.signal });
            await checkpoint();
            const prepared = kind.prepare ? kind.prepare(ctx) : null;

            await progress(MESSAGES.excel);
            const xlsx = await kind.renderXlsx(ctx, prepared);
            await checkpoint();

            await progress(MESSAGES.pdf);
            const pdf = await this.renderPdf(kind.pdfContent(ctx, prepared));
            // Última conferência: daqui em diante a análise só termina como pronta.
            await checkpoint();

            const userId = Number(job.requested_by);
            const xlsxFileId = await this._store(id, 'xlsx', xlsx, userId);
            const pdfFileId = await this._store(id, 'pdf', pdf, userId);

            const result = kind.result(ctx);
            await this.repository.finishDone(id, {
                message: MESSAGES.done,
                margin0: result.margin0 ?? null,
                margin1: result.margin1 ?? null,
                summary: result.summary ?? null,
                xlsxFileId,
                pdfFileId,
                warnings: ctx.warnings || [],
            });
            this.logger.log(`[acpp:report] #${id} pronta em ${Math.round((Date.now() - started) / 1000)}s.`);
            return { id, status: REPORT_STATUS.DONE };
        } catch (err) {
            const cancelled = err instanceof ReportCancelledError
                || controller.signal.aborted
                || await this.repository.isCancelRequested(id).catch(() => false);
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
}

module.exports = { AcppReportRunner, ReportCancelledError, friendlyMessage };
