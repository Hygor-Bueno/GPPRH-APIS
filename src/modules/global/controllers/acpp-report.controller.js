'use strict';

/**
 * @fileoverview Controller ACPP — fila de análises de Lucratividade (Excel + PDF).
 *
 * A API só enfileira, lista, cancela e entrega os arquivos; quem gera é o
 * worker `acpp-report-worker` (`src/workers/acpp-report-worker.js`).
 *
 * @module modules/global/controllers/acpp-report.controller
 */

const { respond } = require('../../../utils/respond');
const { acppReportsConfig } = require('../../../config/acpp-reports');
const { AcppReportUseCases } = require('../application/acpp/report/acpp-report.use-cases');
const { ProfitabilityReportBuilder } = require('../application/acpp/report/profitability-report.builder');
const { StockReportBuilder } = require('../application/acpp/report/stock-report.builder');
const { AcppCatalogUseCases } = require('../application/acpp/catalog/acpp-catalog.use-cases');
const { MysqlReportJobRepository } = require('../infrastructure/acpp/mysql-report-job.repository');
const { OracleReportRepository } = require('../infrastructure/acpp/oracle-report.repository');
const { OracleCatalogRepository } = require('../infrastructure/acpp/oracle-catalog.repository');
const { AcppReportFileStorage } = require('../infrastructure/acpp/report/acpp-report-file.storage');

const profitabilityBuilder = new ProfitabilityReportBuilder({
    oracleRepository: new OracleReportRepository(),
    catalog: new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() }),
});

const useCases = new AcppReportUseCases({
    repository: new MysqlReportJobRepository(),
    // Só o `resolveRequest` (validar e nomear filtros) roda na API.
    builder: profitabilityBuilder,
    stockBuilder: new StockReportBuilder({ oracleRepository: new OracleReportRepository(), scopeResolver: profitabilityBuilder }),
    files: new AcppReportFileStorage(),
    config: acppReportsConfig,
});

const CONTENT_TYPES = {
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pdf: 'application/pdf',
};

/**
 * POST /acpp/reports
 * Body: stores, p1_start, p1_end, p2_start, p2_end, categories, buyers, products, suppliers.
 * 201 com a análise `queued` — a tela acompanha por `GET /acpp/reports`.
 */
async function createReport(req, res) {
    const b = req.body;
    const job = await useCases.createProfitabilityReport({
        stores: b.stores,
        p1_start: b.p1_start,
        p1_end: b.p1_end,
        p2_start: b.p2_start,
        p2_end: b.p2_end,
        categories: b.categories,
        buyers: b.buyers,
        products: b.products,
        suppliers: b.suppliers,
    }, req.user);
    return respond.created(res, job);
}

/** POST /acpp/reports/stock — Análise de Estoque (hoje, ou Data 1 x Data 2). */
async function createStockReport(req, res) {
    const b = req.body;
    const job = await useCases.createStockReport({
        mode: b.mode,
        d1: b.d1,
        d2: b.d2,
        stores: b.stores,
        categories: b.categories,
        buyers: b.buyers,
        products: b.products,
        suppliers: b.suppliers,
    }, req.user);
    return respond.created(res, job);
}

/** GET /acpp/reports — todas as análises (de todos), mais recentes primeiro. */
async function listReports(req, res) {
    return respond.ok(res, await useCases.listReports(req.user));
}

/** POST /acpp/reports/:id/cancel */
async function cancelReport(req, res) {
    return respond.ok(res, await useCases.cancelReport(Number(req.params.id), req.user));
}

/**
 * Entrega o arquivo. A planilha sempre baixa; o PDF abre no navegador, a não
 * ser que venha `?download=1`. `res.attachment` monta `filename` (ASCII) e
 * `filename*` (UTF-8) — o nome tem acento.
 */
function sendReportFile(type) {
    return async (req, res) => {
        const file = await useCases.getReportFile(Number(req.params.id), type);
        res.set('Cache-Control', 'private, no-store');
        res.attachment(file.fileName);
        if (type === 'pdf' && req.query.download !== '1') {
            res.set('Content-Disposition', String(res.get('Content-Disposition')).replace(/^attachment/, 'inline'));
        }
        return res.sendFile(file.filePath, { cacheControl: false, headers: { 'Content-Type': CONTENT_TYPES[type] } }, (err) => {
            if (!err || res.headersSent) return;
            console.error(`[acpp:report] falha ao servir ${file.filePath}:`, err.message);
            res.status(404).json({ error: true, message: 'Arquivo não encontrado.' });
        });
    };
}

module.exports = {
    createReport,
    createStockReport,
    listReports,
    cancelReport,
    downloadXlsx: sendReportFile('xlsx'),
    downloadPdf: sendReportFile('pdf'),
};
