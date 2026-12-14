/**
 * @fileoverview Adapter Oracle — implementa `OracleReportRepositoryPort` (ACPP).
 *
 * Delega 1:1 para `repositories/oracle/acpp.oracle.queries.js`.
 *
 * @module modules/global/infrastructure/acpp/oracle-report.repository
 */

const { OracleReportRepositoryPort } = require('../../application/acpp/report/ports/oracle-report-repository.port');
const {
    findReportSales,
    findReportB2bClients,
    findReportVerbas,
} = require('../../repositories/oracle/acpp.oracle.queries');
const stockQueries = require('../../repositories/oracle/acpp-stock-report.oracle.queries');

class OracleReportRepository extends OracleReportRepositoryPort {
    async findReportSales(params, options) {
        return findReportSales(params, options);
    }

    async findReportB2bClients(params, options) {
        return findReportB2bClients(params, options);
    }

    async findReportVerbas(params, options) {
        return findReportVerbas(params, options);
    }

    // ─── Análise de Estoque ──────────────────────────────────────────────

    async findStockReportItems(scope, options) {
        return stockQueries.findStockReportItems(scope, options);
    }

    async findStockReportLots(scope, options) {
        return stockQueries.findStockReportLots(scope, options);
    }

    async findStockReportOtherLocations(scope, options) {
        return stockQueries.findStockReportOtherLocations(scope, options);
    }

    async findStockReportHistory(params, options) {
        return stockQueries.findStockReportHistory(params, options);
    }
}

module.exports = { OracleReportRepository };
