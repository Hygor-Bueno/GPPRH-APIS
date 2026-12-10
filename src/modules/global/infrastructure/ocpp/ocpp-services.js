/**
 * @fileoverview Instâncias únicas dos casos de uso do OCPP no processo da API.
 *
 * Fogem da convenção "cada controller instancia o seu" pelo mesmo motivo do
 * `cppp-services`: os casos de uso dependem uns dos outros (ocorrência valida
 * natureza; B.O. valida ocorrência; o detalhe da ocorrência lista os B.O.s) e
 * precisam compartilhar o diretório do Protheus — que guarda as filiais em cache.
 *
 * @module modules/global/infrastructure/ocpp/ocpp-services
 */

const { OcppNatureUseCases } = require('../../application/ocpp/nature/ocpp-nature.use-cases');
const { OcppLookupUseCases } = require('../../application/ocpp/lookup/ocpp-lookup.use-cases');
const { OcppOccurrenceUseCases } = require('../../application/ocpp/occurrence/ocpp-occurrence.use-cases');
const { OcppPoliceReportUseCases } = require('../../application/ocpp/police-report/ocpp-police-report.use-cases');

const { MysqlOcppNatureRepository } = require('./mysql-ocpp-nature.repository');
const { MysqlOcppOccurrenceRepository } = require('./mysql-ocpp-occurrence.repository');
const { MysqlOcppPoliceReportRepository } = require('./mysql-ocpp-police-report.repository');
const { SqlServerOcppProtheusDirectory } = require('./sqlserver-ocpp-protheus.directory');
const { OcppAttachmentStorage } = require('./ocpp-attachment.storage');

const attachments = new OcppAttachmentStorage();

const natureUseCases = new OcppNatureUseCases({ natures: new MysqlOcppNatureRepository() });
const lookupUseCases = new OcppLookupUseCases({ directory: new SqlServerOcppProtheusDirectory() });

const occurrenceUseCases = new OcppOccurrenceUseCases({
    occurrences: new MysqlOcppOccurrenceRepository(),
    natures: natureUseCases,
    lookup: lookupUseCases,
    attachments,
});

const policeReportUseCases = new OcppPoliceReportUseCases({
    reports: new MysqlOcppPoliceReportRepository(),
    occurrences: occurrenceUseCases,
    natures: natureUseCases,
    lookup: lookupUseCases,
    attachments,
});

// O detalhe da ocorrência traz os B.O.s vinculados (com nome do representante).
occurrenceUseCases.policeReports = policeReportUseCases;

// `lookupUseCases` também serve a migração temporária das planilhas (filiais em cache).
module.exports = { natureUseCases, lookupUseCases, occurrenceUseCases, policeReportUseCases };
