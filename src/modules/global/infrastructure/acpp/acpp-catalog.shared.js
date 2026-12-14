'use strict';

/**
 * @fileoverview Instância única dos cadastros do ACPP por processo.
 *
 * Os controllers do ACPP validam loja pelo catálogo; cada um criava o seu
 * `AcppCatalogUseCases`, e cada cópia carregava lojas e categorias do Oracle
 * por conta própria. Uma só instância = um cache só, e pedidos simultâneos de
 * telas diferentes viram uma consulta.
 *
 * @module modules/global/infrastructure/acpp/acpp-catalog.shared
 */

const { AcppCatalogUseCases } = require('../../application/acpp/catalog/acpp-catalog.use-cases');
const { OracleCatalogRepository } = require('./oracle-catalog.repository');

let _instance = null;

/** @returns {AcppCatalogUseCases} */
function sharedCatalog() {
    if (!_instance) _instance = new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() });
    return _instance;
}

module.exports = { sharedCatalog };
