'use strict';

/**
 * Fila de análises do ACPP: regras (estimativa, nome do arquivo, formato da
 * tela), casos de uso da API e o executor do worker — tudo com repositório
 * e `_files` em memória, sem MySQL, Oracle, Chromium nem disco.
 */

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
            started_at: null, finished_at: null, margin0: null, margin1: null, xlsx_file: null, pdf_file: null, xlsx_file_id: null, pdf_file_id: null, warnings: [],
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
            xlsx_file_id: data.xlsxFileId, pdf_file_id: data.pdfFileId, warnings: data.warnings, finished_at: '2026-12-08 10:05:00',
        });
    }

    async finish(id, status, message, errorDetail = null) {
        Object.assign(await this.findById(id), { status, message, error_detail: errorDetail });
    }
}

/** `_files` em memória, com o contrato do `AcppReportFileStorage`. */
class MemoryFiles {
    constructor() {
        this.saved = [];
        this.gone = new Set();   // ids cujo arquivo "saiu do disco"
        this.reject = null;      // erro que o FileService devolveria
    }

    async save(file, userId) {
        if (this.reject) throw this.reject;
        this.saved.push({ ...file, userId });
        return { fileId: 100 + this.saved.length };
    }

    async resolve(fileId) {
        return this.gone.has(fileId) ? null : `/app/storage/uploads/ACPP/f${fileId}`;
    }
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const builderStub = (overrides = {}) => ({
    resolveRequest: jest.fn(async () => REQUEST),
    build: jest.fn(async (req, { onProgress }) => {
        onProgress('Consultando o banco do Consinco...');
        return { totals: { all: { margin0: 0.3445, margin1: 0.346 } }, warnings: ['aviso'] };
    }),
    ...overrides,
});

const CONFIG = { maxActivePerUser: 2, listLimit: 60, cancelCheckMs: 5 };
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
        const base = { id: 1, status: 'running', request: {}, requested_by: 7, elapsed_seconds: 40, xlsx_file_id: 11, pdf_file_id: 12 };
        expect(toPublicJob(base, { canCancel: true })).toMatchObject({ files: null, elapsed_seconds: 40, can_cancel: true });
        const done = toPublicJob({ ...base, status: 'done' }, { canCancel: true });
        expect(done.can_cancel).toBe(false);
        expect(done.files).toMatchObject({ xlsx: expect.stringMatching(/\.xlsx$/), pdf: expect.stringMatching(/\.pdf$/) });
        // pronta de antes do FileService, ainda sem migrar: só o nome antigo
        const legacy = { ...base, status: 'done', xlsx_file_id: null, pdf_file_id: null, xlsx_file: 'a', pdf_file: 'b' };
        expect(toPublicJob(legacy).files).toBeNull();
    });
});

describe('AcppReportUseCases', () => {
    const make = (repo = new MemoryRepo(), files = new MemoryFiles()) => ({
        repo, files, uc: new AcppReportUseCases({ repository: repo, builder: builderStub(), files, config: CONFIG }),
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

    it('arquivo só de análise pronta, achado pelo _files.id; 410 sem id ou sem arquivo', async () => {
        const { uc, repo, files } = make();
        await uc.createProfitabilityReport({}, USER);
        await expect(uc.getReportFile(1, 'xlsx')).rejects.toMatchObject({ statusCode: 404 });

        // A análise #1 de 2026-12-08: pronta, com o nome antigo e sem _files.
        Object.assign(repo.rows[0], { status: 'done', xlsx_file: 'acpp-report-000001.xlsx', pdf_file: 'acpp-report-000001.pdf' });
        await expect(uc.getReportFile(1, 'pdf')).rejects.toMatchObject({ statusCode: 410, code: 'ACPP_REPORT_FILE_GONE' });

        Object.assign(repo.rows[0], { xlsx_file_id: 11, pdf_file_id: 12 });
        const file = await uc.getReportFile(1, 'xlsx');
        expect(file.filePath).toBe('/app/storage/uploads/ACPP/f11');
        expect(file.fileName).toMatch(/^Analise_Lucratividade_Loja_1_Bebidas_.*\.xlsx$/);
        expect((await uc.getReportFile(1, 'pdf')).filePath).toBe('/app/storage/uploads/ACPP/f12');
        await expect(uc.getReportFile(1, 'csv')).rejects.toMatchObject({ statusCode: 404 });

        files.gone.add(12);
        await expect(uc.getReportFile(1, 'pdf')).rejects.toMatchObject({ statusCode: 410, code: 'ACPP_REPORT_FILE_GONE' });
    });
});

describe('AcppReportRunner', () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const make = (repo, overrides = {}) => {
        const files = overrides.files || new MemoryFiles();
        const deps = {
            repository: repo, builder: builderStub(), files, config: CONFIG, logger,
            renderXlsx: jest.fn(async () => Buffer.from('PK')),
            renderPdf: jest.fn(async () => Buffer.from('%PDF')),
            ...overrides,
        };
        return { runner: new AcppReportRunner(deps), deps, files };
    };

    async function queued(repo, n = 1) {
        for (let i = 0; i < n; i += 1) {
            await repo.create({
                kind: 'profitability', requestedBy: 7, requestedByName: 'Ana', params: {}, request: REQUEST,
                filtersLabel: '', p1: REQUEST.p1, p2: REQUEST.p2, message: MESSAGES.queued,
            });
        }
    }

    it('roda a fila em ordem e grava planilha e PDF pelo _files, em nome de quem pediu', async () => {
        const repo = new MemoryRepo();
        await queued(repo, 2);
        const { runner, deps, files } = make(repo);
        expect(await runner.runNext()).toEqual({ id: 1, status: 'done' });
        expect(repo.rows[0]).toMatchObject({
            status: 'done', margin0: 0.3445, margin1: 0.346, xlsx_file_id: 101, pdf_file_id: 102, warnings: ['aviso'],
        });
        expect(deps.renderXlsx).toHaveBeenCalledWith(expect.any(Object), { texts: true });
        expect(files.saved).toEqual([
            { buffer: Buffer.from('PK'), fileName: 'acpp-report-000001.xlsx', mimeType: XLSX_MIME, userId: 7 },
            { buffer: Buffer.from('%PDF'), fileName: 'acpp-report-000001.pdf', mimeType: 'application/pdf', userId: 7 },
        ]);
        expect(repo.rows[1].status).toBe('queued');
        expect((await runner.runNext()).id).toBe(2);
        expect(await runner.runNext()).toBeNull();
    });

    it('cancelamento durante a consulta aborta o signal e não grava nada', async () => {
        const repo = new MemoryRepo();
        await queued(repo);
        let seenSignal = null;
        const builder = builderStub({
            build: jest.fn((req, { signal }) => new Promise((resolve, reject) => {
                seenSignal = signal;
                repo.rows[0].cancel_requested = 1; // a pessoa clicou em cancelar
                signal.addEventListener('abort', () => reject(new Error('ORA-01013')));
            })),
        });
        const { runner, files } = make(repo, { builder });
        expect(await runner.runNext()).toEqual({ id: 1, status: 'cancelled' });
        expect(seenSignal.aborted).toBe(true);
        expect(repo.rows[0]).toMatchObject({ status: 'cancelled', message: MESSAGES.cancelled });
        expect(files.saved).toHaveLength(0);
    });

    it('cancelamento enquanto o PDF é gerado: nada vai para o _files', async () => {
        const repo = new MemoryRepo();
        await queued(repo);
        const renderPdf = jest.fn(async () => {
            repo.rows[0].cancel_requested = 1;
            return Buffer.from('%PDF');
        });
        const { runner, files } = make(repo, { renderPdf });
        expect(await runner.runNext()).toEqual({ id: 1, status: 'cancelled' });
        expect(files.saved).toHaveLength(0);
        expect(repo.rows[0].pdf_file_id).toBeNull();
    });

    it('recusa do FileService (4xx) aparece para a pessoa com contexto; falha de I/O vira genérica', async () => {
        const repo = new MemoryRepo();
        await queued(repo, 2);
        const files = new MemoryFiles();
        files.reject = Object.assign(new Error('Arquivo excede o tamanho máximo permitido de 50 MB.'), { statusCode: 400 });
        const { runner } = make(repo, { files });
        expect(await runner.runNext()).toEqual({ id: 1, status: 'error' });
        expect(repo.rows[0]).toMatchObject({
            status: 'error',
            message: 'Não foi possível guardar a planilha da análise: Arquivo excede o tamanho máximo permitido de 50 MB.',
            xlsx_file_id: null,
        });

        files.reject = Object.assign(new Error('EACCES: permission denied'), { statusCode: 500 });
        await runner.runNext();
        expect(repo.rows[1]).toMatchObject({ status: 'error', message: MESSAGES.failed });
        expect(repo.rows[1].error_detail).toContain('EACCES');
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
        const { runner } = make(repo, { builder });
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
        const { runner } = make(repo);
        expect(await runner.recoverInterrupted()).toBe(1);
        expect(repo.rows[0]).toMatchObject({ status: REPORT_STATUS.INTERRUPTED, message: MESSAGES.interrupted });
        expect(repo.rows[1].status).toBe('queued');
    });
});
