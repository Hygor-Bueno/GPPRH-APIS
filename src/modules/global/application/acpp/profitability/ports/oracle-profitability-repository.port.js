/**
 * @fileoverview Porta (contrato) de leitura no Oracle/Consinco — ACPP: Venda e lucratividade somadas (DW e base produção).
 *
 * @module modules/global/application/acpp/profitability/ports/oracle-profitability-repository.port
 */

class OracleProfitabilityRepositoryPort {
    /**
     * @param {object} params - ver `buildProfitabilityQuery`
     * @param {{signal?: AbortSignal}} [options] - abortar interrompe a consulta no banco
     * @returns {Promise<object[]>}
     */
    sumProfitability(params, options) { throw new Error('Not implemented'); }
}

module.exports = { OracleProfitabilityRepositoryPort };
