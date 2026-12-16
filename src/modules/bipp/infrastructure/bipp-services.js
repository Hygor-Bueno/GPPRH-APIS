'use strict';

/**
 * @fileoverview Instâncias compartilhadas do BIPP, uma por processo:
 * - o repositório de catálogo (o cache de apps vive nele), usado pela guarda
 *   das rotas, pelo menu e pela administração — a escrita da administração
 *   invalida o mesmo cache que a guarda lê;
 * - o cache das pastas (chave com a versão da carga) e os casos de uso do GAPP.
 *
 * @module modules/bipp/infrastructure/bipp-services
 */

const { MysqlBippCatalogRepository } = require('./mysql-bipp-catalog.repository');
const { query, readManifest } = require('./duckdb-mart.client');
const { createSheetCache } = require('./sheet-cache');
const { BippCatalogUseCases } = require('../application/catalog/bipp-catalog.use-cases');
const { GappUseCases } = require('../application/gapp/gapp.use-cases');
const { AcppUseCases } = require('../application/acpp/acpp.use-cases');

const catalog = new MysqlBippCatalogRepository();
const catalogUseCases = new BippCatalogUseCases({ catalog, readManifest });

const sheetCache = createSheetCache();
const gappUseCases = new GappUseCases({ query, readManifest, cache: sheetCache });
const acppUseCases = new AcppUseCases({ query, readManifest, cache: sheetCache });

module.exports = { catalog, catalogUseCases, sheetCache, gappUseCases, acppUseCases };
