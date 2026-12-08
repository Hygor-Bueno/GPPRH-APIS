/**
 * @fileoverview Porta (contrato) de leitura no Oracle/Consinco — ACPP: Foto do estoque (local LOJA).
 *
 * @module modules/global/application/acpp/stock/ports/oracle-stock-repository.port
 */

class OracleStockRepositoryPort {
    /** @param {object} params - ver `buildStockQuery` @returns {Promise<object[]>} */
    findStockSnapshot(params) { throw new Error('Not implemented'); }
}

module.exports = { OracleStockRepositoryPort };
