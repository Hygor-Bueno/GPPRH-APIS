'use strict';

/**
 * Fila de análises do ACPP: regras (estimativa, nome do arquivo, formato da
 * tela), casos de uso da API e o executor do worker — tudo com repositório
 * em memória, sem MySQL, Oracle nem Chromium.
 */

const path = require('path');

const {
    REPORT_STATUS, MESSAGES, estimateFromDurations, downloadFileName, storedFileName, toPublicJob,
} = require('../../../../domain/acpp/report/report-job.rules');
const { AcppReportUseCases } = require('../acpp-report.use-cases');
const { AcppReportRunner, friendlyMessage } = require('../acpp-report.runner');

jest.mock('../../../../domain/acpp/report/report-texts', () => ({ buildReportTexts: () => ({ texts: true }) }));
jest.mock('../../../../domain/acpp/report/report-pdf-content', () => ({ buildPdfContent: () => ({ title: 't', blocks: [] }) }));

const REQUEST = {
    stores: [1], storesLabel: 'Loja 1', p1: { start: '2026-10-01', end: '2026-10-10' }, p2: { start: '2026-11-01', end: '2026-11-10' },
    categoriesLabel: 'Bebidas', buyersLabel: '', suppliersLabel: '', productsLabel: '',
};

/** Repositório em memória com o mesmo contrato do MySQL. */
class MemoryRepo {
    constructor() {
        this.rows = [];
        this.seq = 0;
    }

    async create(job) {
        this.seq += 1;
        this.rows.push({
            id: this.seq, kind: job.kind, requested_by: job.requestedBy, requested_by_name: job.requestedByName,
            params: job.params, request: job.request, filters_label: job.filtersLabel,
            p1_start: job.p1.start, p1_end: job.p1.end, p2_start: job.p2.start, p2_end: job.p2.end,
            status: 'queued', message: job.message, cancel_requested: 0, created_at: '2026-12-08 10:00:00',
            started_at: null, finished_at: null, margin0: null, margin1: null, xlsx_file: null, pdf_file: null, warnings: [],
        });
        return this.seq;
    }

    async countActiveByUser(u) { return this.rows.filter(r => r.requested_by === u && ['queued', 'running'].includes(r.status)).length; }
    async list() { return [...this.rows].reverse(); }
    async queuedIds() { return this.rows.filter(r => r.status === 'queued').map(r => r.id); }
    async findById(id) { return this.rows.find(r => r.id === Number(id)) || null; }
    async recentDurations() { return [130, 250]; }

    async cancelQueued(id, message) {
        const r = await this.findById(id);
        if (!r || r.status !== 'queued') return false;
        Object.assign(r, { status: 'cancelled', message });
        return true;
    }

    async requestCancel(id, message) {
        const r = await this.findById(id);
        if (!r || !['queued', 'running'].includes(r.status)) return false;
        Object.assign(r, { cancel_requested: 1, message });
        return true;
    }

    async interruptRunning(message) {
        const list = this.rows.filter(r => r.status === 'running');
        list.forEach(r => Object.assign(r, { status: 'interrupted', message }));
        return list.length;
    }

    async nextQueued() { return this.rows.find(r => r.status === 'queued' && !r.cancel_requested) || null; }

    async claim(id, message) {
        const r = await this.findById(id);
        if (!r || r.status !== 'queued' || r.cancel_requested) return false;
        Object.assign(r, { status: 'running', message, started_at: '2026-12-08 10:01:00' });
        return true;
    }

    async setMessage(id, message) { const r = await this.findById(id); if (!r.cancel_requested) r.message = message; }
    async isCancelRequested(id) { return (await this.findById(id)).cancel_requested === 1; }

    async finishDone(id, data) {
        Object.assign(await this.findById(id), {
            status: 'done', message: data.message, margin0: data.margin0, margin1: data.margin1,
            xlsx_file: data.xlsxFile, pdf_file: data.pdfFile, warnings: data.warnings, finished_at: '2026-12-08 10:05:00',
        });
    }

    async finish(id, status, message, errorDetail = null) {
        Object.assign(await this.findById(id), { status, message, error_detail: errorDetail });
    }
}

const builderStub = (overrides = {}) => ({
    resolveRequest: jest.fn(async () => REQUEST),
    build: jest.fn(async (req, { onProgress }) => {
        onProgress('Consultando o banco do Consinco...');
        return { totals: { all: { margin0: 0.3445, margin1: 0.346 } }, warnings: ['aviso'] };
    }),
    ...overrides,
});

const CONFIG = { reportsDir: '/tmp/acpp', maxActivePerUser: 2, listLimit: 60, cancelCheckMs: 5 };
const USER = { id: 7, name: 'Ana', permissions: ['ACPP_USE'] };
const OTHER = { id: 8, name: 'Bia', permissions: ['ACPP_USE'] };
const MANAGER = { id: 9, name: 'Gestor', permissions: ['ACPP_MANAGE'] };

describe('report-job.rules', () => {
    it('estimativa precisa de duas análises e arredonda como o Python', () => {
        expect(estimateFromDurations([100])).toBeNull();
        expect(estimateFromDurations([130, 250])).toEqual({ min_minutes: 2, max_minutes: 5, label: '2 a 5 min' });
        expect(estimateFromDurations([20, 50]).label).toBe('1 min');
    });

    it('nome de download no formato da ferramenta Python, sem caracteres proibidos', () => {
        const name = downloadFileName({
            request: { storesLabel: 'Lojas 1, 2', categoriesLabel: 'Bebidas/Frios' },
            p1_start: '2026-10-01', p1_end: '2026-10-10', p2_start: '2026-11-01', p2_end: '2026-11-10',
            created_at: '2026-12-08 10:00:00',
        }, 'xlsx');
        expect(name).toBe('Analise_Lucratividade_Lojas_1_2_Bebidas-Frios_01-10-2026_a_10-10-2026_x_01-11-2026_a_10-11-2026_gerado_08-12-2026.xlsx');
        expect(storedFileName(12, 'pdf')).toBe('acpp-report-000012.pdf');
    });

    it('a tela só recebe arquivos quando a análise está pronta', () => {
        const base = { id: 1, status: 'running', request: {}, requested_by: 7, elapsed_seconds: 40, xlsx_file: 'a', pdf_file: 'b' };
        expect(toPublicJob(base, { canCancel: true })).toMatchObject({ files: null, elapsed_seconds: 40, can_cancel: true });
        expect(toPublicJob({ ...base, status: 'done' }, { canCancel: true }).can_cancel).toBe(false);
    });
});

describe('AcppReportUseCases', () => {
    const make = (repo = new MemoryRepo(), fileExists = () => true) => ({
        repo, uc: new AcppReportUseCases({ repository: repo, builder: builderStub(), config: CONFIG, fileExists }),
    });

    it('enfileira com rótulos e posição na fila', async () => {
        const { uc } = make();
        const a = await uc.createProfitabilityReport({ p1_start: '2026-10-01' }, USER);
        const b = await uc.createProfitabilityReport({ p1_start: '2026-10-01' }, OTHER);
        expect(a).toMatchObject({ status: 'queued', queue_position: 1, stores: 'Loja 1', filters: 'Bebidas', can_cancel: true });
        expect(b.queue_position).toBe(2);
    });

    it('recusa além do limite por pessoa (429)', async () => {
        const { uc } = make();
        await uc.createProfitabilityReport({}, USER);
        await uc.createProfitabilityReport({}, USER);
        await expect(uc.createProfitabilityReport({}, USER)).rejects.toMatchObject({ statusCode: 429 });
    });

    it('lista de todos, com estimativa; só quem pediu ou o gestor pode cancelar', async () => {
        const { uc } = make();
        await uc.createProfitabilityReport({}, USER);
        const forOther = await uc.listReports(OTHER);
        expect(forOther.estimate.label).toBe('2 a 5 min');
        expect(forOther.queue_length).toBe(1);
        expect(forOther.items[0]).toMatchObject({ requested_by: { id: 7, name: 'Ana' }, can_cancel: false });
        expect((await uc.listReports(MANAGER)).items[0].can_cancel).toBe(true);
    });

    it('cancelar: na fila cancela na hora; rodando pede ao worker; terminado é 409', async () => {
        const { uc, repo } = make();
        await uc.createProfitabilityReport({}, USER);
        await uc.createProfitabilityReport({}, USER);
        await expect(uc.cancelReport(1, OTHER)).rejects.toMatchObject({ statusCode: 403 });
        expect((await uc.cancelReport(1, USER)).status).toBe('cancelled');

        repo.rows[1].status = 'running';
        expect(await uc.cancelReport(2, MANAGER)).toMatchObject({ status: 'running', message: MESSAGES.cancelling });
        expect(repo.rows[1].cancel_requested).toBe(1);

        repo.rows[1].status = 'done';
        await expect(uc.cancelReport(2, USER)).rejects.toMatchObject({ statusCode: 409 });
        await expect(uc.cancelReport(99, USER)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('arquivo só de análise pronta, dentro da pasta, 410 se sumiu do disco', async () => {
        const { uc, repo } = make();
        await uc.createProfitabilityReport({}, USER);
        await expect(uc.getReportFile(1, 'xlsx')).rejects.toMatchObject({ statusCode: 404 });
        Object.assign(repo.rows[0], { status: 'done', xlsx_file: '../../etc/acpp-report-000001.xlsx', pdf_file: 'acpp-report-000001.pdf' });
        const file = await uc.getReportFile(1, 'xlsx');
        expect(file.filePath).toBe(path.join(CONFIG.reportsDir, 'acpp-report-000001.xlsx'));
        expect(file.fileName).toMatch(/^Analise_Lucratividade_Loja_1_Bebidas_.*\.xlsx$/);
        await expect(uc.getReportFile(1, 'csv')).rejects.toMatchObject({ statusCode: 404 });

        const gone = make(repo, () => false).uc;
        await expect(gone.getReportFile(1, 'pdf')).rejects.toMatchObject({ statusCode: 410 });
    });
});

describe('AcppReportRunner', () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const fakeFs = () => ({ mkdir: jest.fn(async () => {}), writeFile: jest.fn(async () => {}), rm: jest.fn(async () => {}) });

    async function queued(repo, n = 1) {
        for (let i = 0; i < n; i += 1) {
            await repo.create({
                kind: 'profitability', requestedBy: 7, requestedByName: 'Ana', params: {}, request: REQUEST,
                filtersLabel: '', p1: REQUEST.p1, p2: REQUEST.p2, message: MESSAGES.queued,
            });
        }
    }

    it('roda a fila em ordem e grava planilha, PDF e margens', async () => {
        const repo = new MemoryRepo();
        await queued(repo, 2);
        const fs = fakeFs();
        const writeXlsx = jest.fn(async () => {});
        const runner = new AcppReportRunner({
            repository: repo, builder: builderStub(), writeXlsx, renderPdf: async () => Buffer.from('%PDF'), config: CONFIG, logger, fs,
        });
        expect(await runner.runNext()).toEqual({ id: 1, status: 'done' });
        expect(repo.rows[0]).toMatchObject({
            status: 'done', margin0: 0.3445, margin1: 0.346, xlsx_file: 'acpp-report-000001.xlsx', pdf_file: 'acpp-report-000001.pdf', warnings: ['aviso'],
        });
        expect(writeXlsx).toHaveBeenCalledWith(path.join(CONFIG.reportsDir, 'acpp-report-000001.xlsx'), expect.any(Object), { texts: true });
        expect(fs.writeFile).toHaveBeenCalledWith(path.join(CONFIG.reportsDir, 'acpp-report-000001.pdf'), Buffer.from('%PDF'));
        expect(repo.rows[1].status).toBe('queued');
        expect((await runner.runNext()).id).toBe(2);
        expect(await runner.runNext()).toBeNull();
    });

    it('cancelamento durante a consulta aborta o signal e apaga os arquivos', async () => {
        const repo = new MemoryRepo();
        await queued(repo);
        const fs = fakeFs();
        let seenSignal = null;
        const builder = builderStub({
            build: jest.fn((req, { signal }) => new Promise((resolve, reject) => {
                seenSignal = signal;
                repo.rows[0].cancel_requested = 1; // a pessoa clicou em cancelar
                signal.addEventListener('abort', () => reject(new Error('ORA-01013')));
            })),
        });
        const runner = new AcppReportRunner({ repository: repo, builder, writeXlsx: jest.fn(), renderPdf: jest.fn(), config: CONFIG, logger, fs });
        expect(await runner.runNext()).toEqual({ id: 1, status: 'cancelled' });
        expect(seenSignal.aborted).toBe(true);
        expect(repo.rows[0]).toMatchObject({ status: 'cancelled', message: MESSAGES.cancelled });
        expect(fs.rm).toHaveBeenCalledTimes(2);
    });

    it('erro de negócio aparece para a pessoa; erro técnico vira mensagem genérica com detalhe', async () => {
        const repo = new MemoryRepo();
        await queued(repo, 2);
        const noSales = Object.assign(new Error('Nenhuma venda encontrada para os filtros escolhidos.'), { statusCode: 422 });
        const builder = builderStub({
            build: jest.fn()
                .mockRejectedValueOnce(noSales)
                .mockRejectedValueOnce(new Error('ORA-12170: TNS timeout')),
        });
        const runner = new AcppReportRunner({ repository: repo, builder, writeXlsx: jest.fn(), renderPdf: jest.fn(), config: CONFIG, logger, fs: fakeFs() });
        await runner.runNext();
        await runner.runNext();
        expect(repo.rows[0]).toMatchObject({ status: 'error', message: noSales.message });
        expect(repo.rows[1]).toMatchObject({ status: 'error', message: MESSAGES.failed });
        expect(repo.rows[1].error_detail).toContain('ORA-12170');
        expect(friendlyMessage({ statusCode: 500, message: 'x' })).toBe(MESSAGES.failed);
    });

    it('no boot, o que estava rodando vira interrompido', async () => {
        const repo = new MemoryRepo();
        await queued(repo, 2);
        repo.rows[0].status = 'running';
        const runner = new AcppReportRunner({ repository: repo, builder: builderStub(), writeXlsx: jest.fn(), renderPdf: jest.fn(), config: CONFIG, logger, fs: fakeFs() });
        expect(await runner.recoverInterrupted()).toBe(1);
        expect(repo.rows[0]).toMatchObject({ status: REPORT_STATUS.INTERRUPTED, message: MESSAGES.interrupted });
        expect(repo.rows[1].status).toBe('queued');
    });
});
