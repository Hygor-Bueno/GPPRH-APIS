'use strict';

/**
 * @fileoverview Controller ACPP — cadastros (lojas, produtos, categorias,
 * compradores, fornecedores). Buscas que devolvem os CÓDIGOS usados nas
 * consultas de lucratividade, preço e estoque.
 *
 * @module modules/global/controllers/acpp-catalog.controller
 */

const { respond } = require('../../../utils/respond');
const { AcppCatalogUseCases } = require('../application/acpp/catalog/acpp-catalog.use-cases');
const { OracleCatalogRepository } = require('../infrastructure/acpp/oracle-catalog.repository');

const useCases = new AcppCatalogUseCases({
    oracleRepository: new OracleCatalogRepository(),
});

/** GET /acpp/stores */
async function listStores(req, res) {
    return respond.ok(res, await useCases.listStores());
}

/** GET /acpp/products?q=&mode=&limit= */
async function searchProducts(req, res) {
    const { q, limit, mode } = req.query;
    return respond.ok(res, await useCases.searchProducts({ q, limit, mode }));
}

/** GET /acpp/categories?q=&limit= */
async function searchCategories(req, res) {
    const { q, limit } = req.query;
    return respond.ok(res, await useCases.searchCategories({ q, limit }));
}

/** GET /acpp/categories/tree */
async function categoryTree(req, res) {
    return respond.ok(res, await useCases.categoryTree());
}

/** GET /acpp/buyers?q= */
async function listBuyers(req, res) {
    return respond.ok(res, await useCases.listBuyers({ q: req.query.q }));
}

/** GET /acpp/suppliers?q=&limit= */
async function searchSuppliers(req, res) {
    const { q, limit } = req.query;
    return respond.ok(res, await useCases.searchSuppliers({ q, limit }));
}

module.exports = { listStores, searchProducts, searchCategories, categoryTree, listBuyers, searchSuppliers };
