'use strict';

/**
 * @fileoverview Casos de uso da fila de análises do ACPP, do lado da API:
 * enfileirar, listar, cancelar e entregar os arquivos. Quem executa é o
 * worker (`acpp-report.runner`) — a API nunca roda a análise.
 *
 * Todos com ACPP_USE veem todas as análises, com o nome de quem pediu
 * (decisão de 2026-12-08). Cancelar: quem pediu, ou ACPP_MANAGE.
 *
 * @module modules/global/application/acpp/report/acpp-report.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { ACPP_MANAGE } = require('../../../domain/acpp/acpp-access.rules');
const {
    REPORT_STATUS, REPORT_KIND, REPORT_FILE_TYPES, MESSAGES, estimateFromDurations, downloadFileName, toPublicJob,
} = require('../../../domain/acpp/report/report-job.rules');

const MASTER = 'SYSTEM_OWNER';
const DURATION_SAMPLE = 15;

const notFound = () => new AppError('Análise não encontrada.', 404, { code: 'ACPP_REPORT_NOT_FOUND' });

class AcppReportUseCases {
    /**
     * @param {{
     *   repository: import('./ports/report-job-repository.port').ReportJobRepositoryPort,
     *   builder: { resolveRequest: (q: object) => Promise<object> },
     *   stockBuilder?: { resolveRequest: (q: object) => Promise<object> },
     *   files: import('./ports/report-file-storage.port').ReportFileStoragePort,
     *   config: { maxActivePerUser: number, listLimit: number },
     * }} deps
     */
    constructor({ repository, builder, stockBuilder = null, files, config }) {
        this.repository = repository;
        this.builder = builder;
        this.stockBuilder = stockBuilder;
        this.files = files;
        this.config = config;
    }

    _canManage(user) {
        const perms = user?.permissions || [];
        return perms.includes(MASTER) || perms.includes(ACPP_MANAGE);
    }

    _canCancel(row, user) {
        return this._canManage(user) || Number(row.requested_by) === Number(user?.id);
    }

    /**
     * Valida o pedido (mesmas regras do formulário do Python) e enfileira.
     * @param {object} input - stores, p1_start, p1_end, p2_start, p2_end, categories, buyers, products, suppliers
     * @param {{id:number, name?:string, username?:string}} user
     */
    async createProfitabilityReport(input, user) {
        await this._checkActive(user);
        const params = {
            stores: input.stores, p1Start: input.p1_start, p1End: input.p1_end, p2Start: input.p2_start, p2End: input.p2_end,
            categories: input.categories, buyers: input.buyers, products: input.products, suppliers: input.suppliers,
        };
        const request = await this.builder.resolveRequest(params);
        return this._enqueue(REPORT_KIND.PROFITABILITY, { params, request, p1: request.p1, p2: request.p2 }, user);
    }

    /**
     * Análise de Estoque: `mode` `today` (só a foto de hoje) ou `compare`
     * (Data 1 x Data 2, Data 2 até hoje). Mesmos filtros da Lucratividade.
     * @param {object} input - mode, d1, d2, stores, categories, buyers, products, suppliers
     * @param {{id:number, name?:string, username?:string}} user
     */
    async createStockReport(input, user) {
        if (!this.stockBuilder) throw new Error('stockBuilder não configurado');
        await this._checkActive(user);
        const params = {
            mode: input.mode, d1: input.d1, d2: input.d2, stores: input.stores,
            categories: input.categories, buyers: input.buyers, products: input.products, suppliers: input.suppliers,
        };
        const request = await this.stockBuilder.resolveRequest(params);
        const day = d => ({ start: d, end: d });
        return this._enqueue(REPORT_KIND.STOCK, { params, request, p1: request.d1 ? day(request.d1) : null, p2: day(request.d2) }, user);
    }

    async _checkActive(user) {
        const active = await this.repository.countActiveByUser(user.id);
        if (active >= this.config.maxActivePerUser) {
            throw new AppError(
                `Você já tem ${active} análise(s) na fila ou rodando. Espere uma terminar (ou cancele) para pedir outra.`,
                429, { code: 'ACPP_REPORT_TOO_MANY' },
            );
        }
    }

    async _enqueue(kind, { params, request, p1, p2 }, user) {
        const filtersLabel = [request.categoriesLabel, request.buyersLabel, request.suppliersLabel, request.productsLabel]
            .filter(Boolean).join(' · ');
        const id = await this.repository.create({
            kind,
            requestedBy: user.id,
            requestedByName: String(user.name || user.username || `Usuário ${user.id}`).slice(0, 150),
            params,
            request,
            filtersLabel: filtersLabel.slice(0, 500),
            p1,
            p2,
            message: MESSAGES.queued,
        });
        const row = await this.repository.findById(id);
        const queued = await this.repository.queuedIds();
        return toPublicJob(row, { position: queued.indexOf(id) + 1 || null, canCancel: true });
    }

    /**
     * Lista "Análises geradas": mais recentes primeiro, com posição na fila e
     * a estimativa de duração (últimas 15 concluídas).
     */
    async listReports(user) {
        const [rows, queued, durations, stockDurations] = await Promise.all([
            this.repository.list(this.config.listLimit),
            this.repository.queuedIds(),
            this.repository.recentDurations(REPORT_KIND.PROFITABILITY, DURATION_SAMPLE),
            this.repository.recentDurations(REPORT_KIND.STOCK, DURATION_SAMPLE),
        ]);
        return {
            /** Lucratividade (mantido por compatibilidade); por tipo em `estimates`. */
            estimate: estimateFromDurations(durations),
            estimates: {
                [REPORT_KIND.PROFITABILITY]: estimateFromDurations(durations),
                [REPORT_KIND.STOCK]: estimateFromDurations(stockDurations),
            },
            queue_length: queued.length,
            items: rows.map(r => toPublicJob(r, {
                position: queued.indexOf(Number(r.id)) + 1 || null,
                canCancel: this._canCancel(r, user),
            })),
        };
    }

    /** Na fila: cancela na hora. Rodando: pede ao worker, que para na próxima conferência. */
    async cancelReport(id, user) {
        const row = await this.repository.findById(id);
        if (!row) throw notFound();
        if (!this._canCancel(row, user)) {
            throw new AppError('Só quem pediu a análise pode cancelá-la.', 403, { code: 'ACPP_REPORT_FORBIDDEN' });
        }
        let ok = false;
        if (row.status === REPORT_STATUS.QUEUED) ok = await this.repository.cancelQueued(id, MESSAGES.cancelled);
        if (!ok && [REPORT_STATUS.QUEUED, REPORT_STATUS.RUNNING].includes(row.status)) {
            ok = await this.repository.requestCancel(id, MESSAGES.cancelling);
        }
        if (!ok) {
            throw new AppError('Esta análise já terminou e não pode mais ser cancelada.', 409, { code: 'ACPP_REPORT_NOT_ACTIVE' });
        }
        return toPublicJob(await this.repository.findById(id), { canCancel: true });
    }

    /**
     * Caminho e nome de download de um arquivo pronto.
     * @param {number} id
     * @param {'xlsx'|'pdf'} type
     */
    async getReportFile(id, type) {
        if (!REPORT_FILE_TYPES.includes(type)) throw notFound();
        const row = await this.repository.findById(id);
        if (!row || row.status !== REPORT_STATUS.DONE) throw notFound();
        // Sem `_files.id`: análise de antes de 2026-12-09 ainda não migrada
        // (`scripts/acpp-migrate-report-files.js`). Com id e sem arquivo: o
        // registro de `_files` foi desativado ou o arquivo saiu do disco.
        const fileId = row[`${type}_file_id`];
        const filePath = fileId ? await this.files.resolve(Number(fileId)) : null;
        if (!filePath) {
            throw new AppError('O arquivo desta análise não está mais no servidor. Gere a análise de novo.', 410, { code: 'ACPP_REPORT_FILE_GONE' });
        }
        return { filePath, fileName: downloadFileName(row, type) };
    }
}

module.exports = { AcppReportUseCases };
