/**
 * @fileoverview Instâncias dos casos de uso das migrações TEMPORÁRIAS do OCPP
 * (planilhas de ocorrências e B.O.s do legado). Reaproveitam naturezas, o
 * diretório do Protheus (com o cache de filiais) e o armazenamento de anexos
 * do `ocpp-services`; o CPF do representante usa a busca por CPF do CPPP.
 *
 * @module modules/global/infrastructure/ocpp/migration/ocpp-migration-services
 */

const { OcppOccurrenceMigrationUseCases } = require('../../../application/ocpp/migration/ocpp-occurrence-migration.use-cases');
const { MysqlOccurrenceMigrationRepository } = require('./mysql-occurrence-migration.repository');
const { XlsxOccurrenceSheetReader } = require('./xlsx-occurrence-sheet.reader');
const { OcppPoliceReportMigrationUseCases } = require('../../../application/ocpp/migration/ocpp-police-report-migration.use-cases');
const { MysqlPoliceReportMigrationRepository } = require('./mysql-police-report-migration.repository');
const { SqlServerMigrationEmployeeDirectory } = require('./sqlserver-migration-employee.directory');
const { MysqlLegacyEmployeeDirectory } = require('./mysql-legacy-employee.directory');
const { SqlServerCpppEmployeeDirectory } = require('../../cppp/sqlserver-cppp-employee.directory');
const { OcppLinkMigrationUseCases } = require('../../../application/ocpp/migration/ocpp-link-migration.use-cases');
const { MysqlLinkMigrationRepository } = require('./mysql-link-migration.repository');
const { LINK_SHEET_LAYOUT } = require('../../../domain/ocpp/migration/link-migration.rules');
const { OcppDocumentMigrationUseCases } = require('../../../application/ocpp/migration/ocpp-document-migration.use-cases');
const { MysqlDocumentMigrationRepository } = require('./mysql-document-migration.repository');
const { OcppAttachmentStorage } = require('../ocpp-attachment.storage');
const { natureUseCases, lookupUseCases } = require('../ocpp-services');

const occurrenceMigrationUseCases = new OcppOccurrenceMigrationUseCases({
    migrations: new MysqlOccurrenceMigrationRepository(),
    reader: new XlsxOccurrenceSheetReader(),
    natures: natureUseCases,
    lookup: lookupUseCases,
});

const cpfDirectory = new SqlServerCpppEmployeeDirectory();
const employeeSearch = new SqlServerMigrationEmployeeDirectory();

const policeReportMigrationUseCases = new OcppPoliceReportMigrationUseCases({
    migrations: new MysqlPoliceReportMigrationRepository(),
    natures: natureUseCases,
    lookup: lookupUseCases,
    employees: { findByCpfs: (cpfs) => cpfDirectory.findByIdentifiers(cpfs), search: (filters) => employeeSearch.search(filters) },
    legacy: new MysqlLegacyEmployeeDirectory(),
    attachments: new OcppAttachmentStorage(),
});

/** Planilha de vínculos ocorrência × B.O.: mesmo leitor, com as colunas dela. */
const linkMigrationUseCases = new OcppLinkMigrationUseCases({
    migrations: new MysqlLinkMigrationRepository(),
    reader: new XlsxOccurrenceSheetReader(LINK_SHEET_LAYOUT),
    lookup: lookupUseCases,
});

/** Documentos complementares dos B.O.s ("1234 - Depoimento.pdf" → comentário com PDF na ocorrência). */
const documentMigrationUseCases = new OcppDocumentMigrationUseCases({
    migrations: new MysqlDocumentMigrationRepository(),
    attachments: new OcppAttachmentStorage(),
});

module.exports = {
    documentMigrationUseCases, occurrenceMigrationUseCases, policeReportMigrationUseCases, linkMigrationUseCases };
