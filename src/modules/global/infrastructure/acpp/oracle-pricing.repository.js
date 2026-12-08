/**
 * @fileoverview Adapter Oracle — implementa `OraclePricingRepositoryPort` (ACPP).
 *
 * Delega 1:1 para `repositories/oracle/acpp.oracle.queries.js`.
 *
 * @module modules/global/infrastructure/acpp/oracle-pricing.repository
 */

const { OraclePricingRepositoryPort } = require('../../application/acpp/pricing/ports/oracle-pricing-repository.port');
const {
    findPriceSimulation,
    findCompetitorPrices,
    findProductName,
    findProductPackages,
} = require('../../repositories/oracle/acpp.oracle.queries');

class OraclePricingRepository extends OraclePricingRepositoryPort {
    async findPriceSimulation(plu, store, pack) {
        return findPriceSimulation(plu, store, pack);
    }

    async findCompetitorPrices(plu, store) {
        return findCompetitorPrices(plu, store);
    }

    async findProductName(plu) {
        return findProductName(plu);
    }

    async findProductPackages(plu) {
        return findProductPackages(plu);
    }
}

module.exports = { OraclePricingRepository };
