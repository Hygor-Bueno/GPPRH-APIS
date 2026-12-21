'use strict';

/**
 * @fileoverview Controller BIPP — app ACPP (lucratividade do Consinco, lida do
 * mart). Filtros na query string (ver `application/acpp/acpp-filters.js`).
 *
 * @module modules/bipp/controllers/acpp.controller
 */

const { respond } = require('../../../utils/respond');
const { AppError } = require('../../../errors/app.error');
const { acppUseCases, exportSlots, pivotConfig } = require('../infrastructure/bipp-services');
const { currentSignal } = require('../infrastructure/request-signal');
const { writeCsv, writeXlsx, CSV_MIME, XLSX_MIME } = require('../infrastructure/pivot-export.writer');
const { parseFilters } = require('../application/acpp/acpp-filters');
const { parsePivotOptions } = require('../application/acpp/acpp-pivot');
const { buildExportTable } = require('../application/acpp/acpp-pivot-export');

/**
 * GET /bipp/acpp/filters — opções dos filtros e o intervalo de datas do mart,
 * mais `export_enabled` (F8): se a exportação do pivô está ligada
 * (`BIPP_ACPP_EXPORT_ENABLED`, só muda com restart). A trava de verdade
 * continua sendo o 404 da rota; o campo só evita o front sondar a rota.
 * Fora do cache das pastas (objeto novo a cada resposta).
 */
async function getFilters(req, res) {
    const data = await acppUseCases.getFilters();
    return respond.ok(res, { ...data, export_enabled: pivotConfig.exportEnabled === true });
}

/** GET /bipp/acpp/summary — KPIs do recorte; `base_from`/`base_to` comparam. */
async function getSummary(req, res) {
    const { base_from: from, base_to: to } = req.query;
    const base = from && to ? { from, to } : null;
    return respond.ok(res, await acppUseCases.getSummary(parseFilters(req.query), base));
}

/**
 * GET /bipp/acpp/pivot — tabela dinâmica (`dims` na ordem). Com `page`, modo
 * paginado (D17); sem `page`, o modo antigo + `total` (D23).
 */
async function getPivot(req, res) {
    return respond.ok(res, await acppUseCases.getPivot(parseFilters(req.query), req.query.dims, parsePivotOptions(req.query)));
}

/**
 * GET /bipp/acpp/pivot/export — todas as linhas do recorte, na ordem e com o
 * filtro de rótulo da tela, em CSV ou XLSX, escritas em fluxo (D19).
 *
 * Ordem: nível (porta do DuckDB: 503/504/409/422 como a tela) → vaga de
 * exportação (503 `BIPP_BUSY`) → arquivo. Uma linha de log por exportação,
 * sem valores: usuário (id), app, formato, linhas, tempo e situação.
 */
async function exportPivot(req, res) {
    const started = Date.now();
    const format = req.query.format;
    const signal = currentSignal();

    const found = await acppUseCases.getPivotView(parseFilters(req.query), req.query.dims, parsePivotOptions(req.query));
    if (!found) throw new AppError('O ACPP ainda não tem carga publicada.', 404, { code: 'BIPP_NO_DATA' });

    // Montada ANTES de pegar a vaga (A5): se lançar, nenhuma vaga fica presa.
    const table = buildExportTable(found, { totalLabel: req.query.total_label, query: req.query });
    const release = await exportSlots.acquire(signal);
    let status = 'ok';
    try {
        res.status(200);
        res.setHeader('Content-Type', format === 'csv' ? CSV_MIME : XLSX_MIME);
        res.setHeader('Content-Disposition', `attachment; filename="${table.fileName(format)}"`);
        res.setHeader('Cache-Control', 'no-store');
        if (format === 'csv') {
            await writeCsv(res, { columns: table.columns, rows: table.rows(), signal });
        } else {
            await writeXlsx(res, {
                columns: table.columns, rows: table.rows(), widths: table.widths(),
                totalRow: table.totalRow, about: table.about, signal,
            });
        }
    } catch (error) {
        if (signal?.aborted) {
            // Cliente fechou a aba ou cancelou o download: cancelamento normal, sem log de erro.
            status = 'cancelada';
            res.destroy();
            return;
        }
        status = 'erro';
        if (!res.headersSent) throw error;
        console.error('[bipp] exportação do ACPP falhou no meio do envio:', error.message);
        res.destroy();
    } finally {
        release();
        console.log(`[bipp] exportação ${JSON.stringify({
            app: 'acpp', user: req.user?.id ?? null, format, rows: table.rowCount, ms: Date.now() - started, status,
        })}`);
    }
}

module.exports = { getFilters, getSummary, getPivot, exportPivot };
