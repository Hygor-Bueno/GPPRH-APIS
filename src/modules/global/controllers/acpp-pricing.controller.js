'use strict';

/**
 * @fileoverview Controller ACPP — preço, margem e concorrência (fórmulas do
 * Simulador de Preços).
 *
 * @module modules/global/controllers/acpp-pricing.controller
 */

const { respond } = require('../../../utils/respond');
const { AcppPricingUseCases } = require('../application/acpp/pricing/acpp-pricing.use-cases');
const { sharedCatalog } = require('../infrastructure/acpp/acpp-catalog.shared');
const { OraclePricingRepository } = require('../infrastructure/acpp/oracle-pricing.repository');

const useCases = new AcppPricingUseCases({
    oracleRepository: new OraclePricingRepository(),
    catalog: sharedCatalog(),
});

/**
 * GET /acpp/products/:plu/price
 * Query: store (obrigatório) + pack, price, target_margin.
 * Com `price` e `target_margin` juntos devolve também o cálculo reverso.
 */
async function simulatePrice(req, res) {
    const { store, pack, price, target_margin } = req.query;
    const data = await useCases.simulatePrice({
        plu: req.params.plu, store, pack, price, targetMargin: target_margin,
    });
    return respond.ok(res, data);
}

/**
 * GET /acpp/products/:plu/competitors
 * Query: store (obrigatório) + pack.
 */
async function competitorPrices(req, res) {
    const { store, pack } = req.query;
    return respond.ok(res, await useCases.competitorPrices({ plu: req.params.plu, store, pack }));
}

/** GET /acpp/products/:plu/packages */
async function productPackages(req, res) {
    return respond.ok(res, await useCases.packages({ plu: req.params.plu }));
}

module.exports = { simulatePrice, competitorPrices, productPackages };
