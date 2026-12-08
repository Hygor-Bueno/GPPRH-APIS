/**
 * @fileoverview Adapter Oracle — implementa `OracleProfitabilityRepositoryPort` (ACPP).
 *
 * Delega 1:1 para `repositories/oracle/acpp.oracle.queries.js`.
 *
 * @module modules/global/infrastructure/acpp/oracle-profitability.repository
 */

const { OracleProfitabilityRepositoryPort } = require('../../application/acpp/profitability/ports/oracle-profitability-repository.port');
const {
    sumProfitability,
} = require('../../repositories/oracle/acpp.oracle.queries');

class OracleProfitabilityRepository extends OracleProfitabilityRepositoryPort {
    async sumProfitability(params) {
        return sumProfitability(params);
    }
}

module.exports = { OracleProfitabilityRepository };
