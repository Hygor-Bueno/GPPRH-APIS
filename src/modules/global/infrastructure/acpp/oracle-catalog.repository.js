/**
 * @fileoverview Adapter Oracle — implementa `OracleCatalogRepositoryPort` (ACPP).
 *
 * Delega 1:1 para `repositories/oracle/acpp.oracle.queries.js`.
 *
 * @module modules/global/infrastructure/acpp/oracle-catalog.repository
 */

const { OracleCatalogRepositoryPort } = require('../../application/acpp/catalog/ports/oracle-catalog-repository.port');
const {
    findActiveStores,
    searchProducts,
    findCategoryTree,
    findBuyers,
    searchSuppliers,
} = require('../../repositories/oracle/acpp.oracle.queries');

class OracleCatalogRepository extends OracleCatalogRepositoryPort {
    async findActiveStores() {
        return findActiveStores();
    }

    async searchProducts(params) {
        return searchProducts(params);
    }

    async findCategoryTree(baseCategories, division) {
        return findCategoryTree(baseCategories, division);
    }

    async findBuyers(division) {
        return findBuyers(division);
    }

    async searchSuppliers(params) {
        return searchSuppliers(params);
    }
}

module.exports = { OracleCatalogRepository };
