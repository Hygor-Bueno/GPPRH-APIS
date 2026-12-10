/**
 * @fileoverview Instância do caso de uso da migração TEMPORÁRIA das planilhas
 * de ocorrências. Reaproveita naturezas e o diretório do Protheus (com o cache
 * de filiais) do `ocpp-services`.
 *
 * @module modules/global/infrastructure/ocpp/migration/ocpp-migration-services
 */

const { OcppOccurrenceMigrationUseCases } = require('../../../application/ocpp/migration/ocpp-occurrence-migration.use-cases');
const { MysqlOccurrenceMigrationRepository } = require('./mysql-occurrence-migration.repository');
const { XlsxOccurrenceSheetReader } = require('./xlsx-occurrence-sheet.reader');
const { natureUseCases, lookupUseCases } = require('../ocpp-services');

const occurrenceMigrationUseCases = new OcppOccurrenceMigrationUseCases({
    migrations: new MysqlOccurrenceMigrationRepository(),
    reader: new XlsxOccurrenceSheetReader(),
    natures: natureUseCases,
    lookup: lookupUseCases,
});

module.exports = { occurrenceMigrationUseCases };
