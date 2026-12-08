/**
 * @fileoverview Porta (contrato) de leitura no Oracle/Consinco — ACPP: Cadastros (lojas, produtos, categorias, compradores, fornecedores).
 *
 * @module modules/global/application/acpp/catalog/ports/oracle-catalog-repository.port
 */

class OracleCatalogRepositoryPort {
    /** @returns {Promise<object[]>} NROEMPRESA, NOMEREDUZIDO */
    findActiveStores() { throw new Error('Not implemented'); }

    /** @param {{usePlu:boolean, plu:number, code:string, codeTypes:string[], useDescription:boolean, pattern:string}} params @returns {Promise<object[]>} */
    searchProducts(params) { throw new Error('Not implemented'); }

    /** @param {number[]} baseCategories @param {number} division @returns {Promise<object[]>} */
    findCategoryTree(baseCategories, division) { throw new Error('Not implemented'); }

    /** @param {number} division @returns {Promise<object[]>} */
    findBuyers(division) { throw new Error('Not implemented'); }

    /** @param {{pattern:string, code:number|null, limit:number}} params @returns {Promise<object[]>} */
    searchSuppliers(params) { throw new Error('Not implemented'); }
}

module.exports = { OracleCatalogRepositoryPort };
