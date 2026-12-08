/**
 * @fileoverview Porta (contrato) de leitura no Oracle/Consinco — ACPP: Venda e lucratividade somadas (DW e base produção).
 *
 * @module modules/global/application/acpp/profitability/ports/oracle-profitability-repository.port
 */

class OracleProfitabilityRepositoryPort {
    /** @param {object} params - ver `buildProfitabilityQuery` @returns {Promise<object[]>} */
    sumProfitability(params) { throw new Error('Not implemented'); }
}

module.exports = { OracleProfitabilityRepositoryPort };
