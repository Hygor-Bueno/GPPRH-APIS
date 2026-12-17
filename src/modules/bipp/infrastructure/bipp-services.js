'use strict';

/**
 * @fileoverview Instâncias compartilhadas do BIPP, uma por processo:
 * - o repositório de catálogo (o cache de apps vive nele), usado pela guarda
 *   das rotas, pelo menu e pela administração — a escrita da administração
 *   invalida o mesmo cache que a guarda lê;
 * - o cache das pastas (chave com a versão da carga) e os casos de uso do GAPP;
 * - as cargas do ETL (tela "Cargas").
 *
 * As rotas de dado (GAPP, ACPP) leem o manifesto pela guarda de schema (D2):
 * MAJOR diferente do esperado → 503 `BIPP_SCHEMA_MISMATCH` só naquele dataset.
 * O menu (catálogo) lê o manifesto direto: o app continua aparecendo.
 *
 * @module modules/bipp/infrastructure/bipp-services
 */

const { MysqlBippCatalogRepository } = require('./mysql-bipp-catalog.repository');
const { MysqlBippLoadsRepository } = require('./mysql-bipp-loads.repository');
const { query, readManifest } = require('./duckdb-mart.client');
const { createSheetCache } = require('./sheet-cache');
const { createSchemaGuard } = require('../application/schema-guard');
const { BippCatalogUseCases } = require('../application/catalog/bipp-catalog.use-cases');
const { GappUseCases } = require('../application/gapp/gapp.use-cases');
const { AcppUseCases } = require('../application/acpp/acpp.use-cases');
const { BippLoadsUseCases } = require('../application/loads/bipp-loads.use-cases');

const catalog = new MysqlBippCatalogRepository();
const catalogUseCases = new BippCatalogUseCases({ catalog, readManifest });

const assertSchema = createSchemaGuard();
/** Manifesto conferido contra o MAJOR esperado (lança 503 se não combina). */
const readCheckedManifest = async dataset => assertSchema(dataset, await readManifest(dataset));

const sheetCache = createSheetCache();
const gappUseCases = new GappUseCases({ query, readManifest: readCheckedManifest, cache: sheetCache });
const acppUseCases = new AcppUseCases({ query, readManifest: readCheckedManifest, cache: sheetCache });

const loadsUseCases = new BippLoadsUseCases({ loads: new MysqlBippLoadsRepository() });

module.exports = { catalog, catalogUseCases, sheetCache, gappUseCases, acppUseCases, loadsUseCases };
