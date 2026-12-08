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
}

module.exports = { OracleReportRepository };
