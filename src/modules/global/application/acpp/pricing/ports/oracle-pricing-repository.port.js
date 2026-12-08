/**
 * @fileoverview Porta (contrato) de leitura no Oracle/Consinco — ACPP: Simulação de preço e preços de concorrentes.
 *
 * @module modules/global/application/acpp/pricing/ports/oracle-pricing-repository.port
 */

class OraclePricingRepositoryPort {
    /** @param {number} plu @param {number} store @param {number} pack @returns {Promise<object[]>} */
    findPriceSimulation(plu, store, pack) { throw new Error('Not implemented'); }

    /** @param {number} plu @param {number} store @returns {Promise<object[]>} */
    findCompetitorPrices(plu, store) { throw new Error('Not implemented'); }

    /** @param {number} plu @returns {Promise<string|null>} */
    findProductName(plu) { throw new Error('Not implemented'); }

    /** @param {number} plu @returns {Promise<object[]>} QTDEMBALAGEM, EMBALAGEM */
    findProductPackages(plu) { throw new Error('Not implemented'); }
}

module.exports = { OraclePricingRepositoryPort };
