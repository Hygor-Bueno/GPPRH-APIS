/**
 * @fileoverview Adapter Oracle — implementa `OracleStockRepositoryPort` (ACPP).
 *
 * Delega 1:1 para `repositories/oracle/acpp.oracle.queries.js`.
 *
 * @module modules/global/infrastructure/acpp/oracle-stock.repository
 */

const { OracleStockRepositoryPort } = require('../../application/acpp/stock/ports/oracle-stock-repository.port');
const {
    findStockSnapshot,
} = require('../../repositories/oracle/acpp.oracle.queries');

class OracleStockRepository extends OracleStockRepositoryPort {
    async findStockSnapshot(params) {
        return findStockSnapshot(params);
    }
}

module.exports = { OracleStockRepository };
