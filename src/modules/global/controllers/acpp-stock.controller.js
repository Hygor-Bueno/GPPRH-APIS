'use strict';

/**
 * @fileoverview Controller ACPP — situação de estoque (classificação da
 * Análise de Estoque).
 *
 * @module modules/global/controllers/acpp-stock.controller
 */

const { respond } = require('../../../utils/respond');
const { AcppStockUseCases } = require('../application/acpp/stock/acpp-stock.use-cases');
const { AcppCatalogUseCases } = require('../application/acpp/catalog/acpp-catalog.use-cases');
const { OracleStockRepository } = require('../infrastructure/acpp/oracle-stock.repository');
const { OracleCatalogRepository } = require('../infrastructure/acpp/oracle-catalog.repository');

const useCases = new AcppStockUseCases({
    oracleRepository: new OracleStockRepository(),
    catalog: new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() }),
});

/**
 * GET /acpp/stock
 * Query: ao menos um de products | categories | buyers | suppliers
 * + stores, situation, limit.
 */
async function getStockSituation(req, res) {
    const q = req.query;
    const data = await useCases.getStockSituation({
        stores:     q.stores,
        products:   q.products,
        categories: q.categories,
        buyers:     q.buyers,
        suppliers:  q.suppliers,
        situation:  q.situation,
        limit:      q.limit,
    });
    return respond.ok(res, data);
}

module.exports = { getStockSituation };
