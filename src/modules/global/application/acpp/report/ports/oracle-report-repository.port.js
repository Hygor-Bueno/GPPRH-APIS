/**
 * @fileoverview Porta (contrato) de leitura no Oracle/Consinco — ACPP: dados do
 * relatório de Lucratividade (worker). Todas aceitam `options` com `timeoutMs`
 * e `signal` (cancelamento).
 *
 * @module modules/global/application/acpp/report/ports/oracle-report-repository.port
 */

class OracleReportRepositoryPort {
    /** Venda por folha (ver `buildReportSalesQuery`). @returns {Promise<object[]>} */
    findReportSales(params, options) { throw new Error('Not implemented'); }

    /** Clientes B2B por período e N1 (ver `buildReportB2bQuery`). @returns {Promise<object[]>} */
    findReportB2bClients(params, options) { throw new Error('Not implemented'); }

    /** Verba sell out por período e produto (ver `buildReportVerbasQuery`). @returns {Promise<object[]>} */
    findReportVerbas(params, options) { throw new Error('Not implemented'); }
}

module.exports = { OracleReportRepositoryPort };
