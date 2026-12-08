'use strict';

/**
 * @fileoverview Controller ACPP — venda e lucratividade (critérios do relatório 16127).
 *
 * @module modules/global/controllers/acpp-profitability.controller
 */

const { respond } = require('../../../utils/respond');
const { AcppProfitabilityUseCases } = require('../application/acpp/profitability/acpp-profitability.use-cases');
const { AcppCatalogUseCases } = require('../application/acpp/catalog/acpp-catalog.use-cases');
const { OracleProfitabilityRepository } = require('../infrastructure/acpp/oracle-profitability.repository');
const { OracleCatalogRepository } = require('../infrastructure/acpp/oracle-catalog.repository');

const useCases = new AcppProfitabilityUseCases({
    oracleRepository: new OracleProfitabilityRepository(),
    catalog: new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() }),
});

/**
 * GET /acpp/profitability
 * Query: start, end (obrigatórios) + stores, base_start, base_end, group_by,
 * products, categories, buyers, suppliers, channels, order_by, order, limit.
 * Listas de códigos vão separadas por vírgula (`stores=1,2,3`).
 */
async function getProfitability(req, res) {
    const q = req.query;
    const data = await useCases.getProfitability({
        stores:     q.stores,
        start:      q.start,
        end:        q.end,
        baseStart:  q.base_start,
        baseEnd:    q.base_end,
        groupBy:    q.group_by,
        products:   q.products,
        categories: q.categories,
        buyers:     q.buyers,
        suppliers:  q.suppliers,
        channels:   q.channels,
        orderBy:    q.order_by,
        order:      q.order,
        limit:      q.limit,
    });
    return respond.ok(res, data);
}

module.exports = { getProfitability };
