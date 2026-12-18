/**
 * @fileoverview Controller da migração TEMPORÁRIA dos B.O.s do legado.
 * O autor é SEMPRE `req.user`. Acesso: só `SYSTEM_OWNER` (no roteador).
 *
 * @module modules/global/controllers/ocpp-migration/ocpp-police-report-migration.controller
 */

const { policeReportMigrationUseCases: useCases } = require('../../infrastructure/ocpp/migration/ocpp-migration-services');
const { respond } = require('../../../../utils/respond');
const { sendAttachment } = require('../ocpp-attachment.response');

/** O multer entrega o nome em latin1; "ocorrência" viraria "ocorrÃªncia". */
const fixName = (file) => ({ ...file, originalname: Buffer.from(file.originalname, 'latin1').toString('utf8') });

/** @route POST /ocpp/migration/police-reports/load */
async function loadLegacy(req, res) { return respond.ok(res, await useCases.loadLegacy(req.user)); }

/** @route POST /ocpp/migration/police-reports/files  multipart: `files` (PDFs, código antes do hífen) */
async function uploadFiles(req, res) { return respond.ok(res, await useCases.uploadFiles((req.files ?? []).map(fixName), req.user)); }

/** @route POST /ocpp/migration/police-reports/:id/file  multipart: `file` (PDF desta linha) */
async function attachFile(req, res) { return respond.ok(res, await useCases.attachFile(req.params.id, req.file && fixName(req.file), req.user)); }

/** @route GET /ocpp/migration/police-reports/:id/file  PDF anexado (sem cache) */
async function file(req, res) { return sendAttachment(res, await useCases.file(req.params.id)); }

/** @route GET /ocpp/migration/police-reports/employees?search=&branch_code=&situation=all|active|dismissed&page=&limit= */
async function searchEmployees(req, res) { return respond.ok(res, await useCases.searchEmployees(req.query)); }

/** @route GET /ocpp/migration/police-reports/legacy-employees?search=&page=&limit=  cadastro do GIPP antigo (sem CPF) */
async function searchLegacyEmployees(req, res) { return respond.ok(res, await useCases.searchLegacyEmployees(req.query)); }

/** @route GET /ocpp/migration/police-reports/managers */
async function listManagers(req, res) { return respond.ok(res, await useCases.listManagers()); }

/** @route POST /ocpp/migration/police-reports/managers  body: `{ entries: [{ name, branch_code?, registration? }] }` */
async function addManagers(req, res) { return respond.ok(res, await useCases.addManagers(req.body?.entries, req.user)); }

/** @route DELETE /ocpp/migration/police-reports/managers?name= */
async function deleteManager(req, res) { return respond.ok(res, await useCases.deleteManager(req.query)); }

/** @route GET /ocpp/migration/police-reports/summary */
async function summary(req, res) { return respond.ok(res, await useCases.summary()); }

/** @route GET /ocpp/migration/police-reports?status&issue_code&search&page&limit */
async function list(req, res) { return respond.ok(res, await useCases.list(req.query)); }

/** @route GET /ocpp/migration/police-reports/:id */
async function get(req, res) { return respond.ok(res, await useCases.get(req.params.id)); }

/** @route POST /ocpp/migration/police-reports/validate  body: `{ ids? }` */
async function validate(req, res) { return respond.ok(res, await useCases.validate(req.body ?? {})); }

/** @route POST /ocpp/migration/police-reports/migrate  body: `{ ids?, limit? }` */
async function migrate(req, res) { return respond.ok(res, await useCases.migrate(req.body ?? {}, req.user)); }

/** @route POST /ocpp/migration/police-reports/retry */
async function retry(req, res) { return respond.ok(res, await useCases.retry()); }

/** @route PATCH /ocpp/migration/police-reports/:id  body: `{ number?, date?, branch_code?, nature_id? }` */
async function patch(req, res) { return respond.ok(res, await useCases.patch(req.params.id, req.body ?? {})); }

/** @route PUT /ocpp/migration/police-reports/:id/representative  body: `{ branch_code, registration }` | `{ legacy_code }` | `{ not_found: true }` */
async function setRepresentative(req, res) { return respond.ok(res, await useCases.setRepresentative(req.params.id, req.body ?? {})); }

/** @route PATCH /ocpp/migration/police-reports/:id/ignore */
async function ignore(req, res) { return respond.ok(res, await useCases.ignore(req.params.id)); }

/** @route PATCH /ocpp/migration/police-reports/:id/restore */
async function restore(req, res) { return respond.ok(res, await useCases.restore(req.params.id)); }

/** @route GET /ocpp/migration/police-reports/unmapped/:kind  (`victim` | `nature`) */
async function unmapped(req, res) { return respond.ok(res, await useCases.unmapped(req.params.kind)); }

/** @route GET /ocpp/migration/police-reports/keyword-preview?kind&keyword */
async function previewKeyword(req, res) { return respond.ok(res, await useCases.previewKeyword(req.query)); }

/** @route GET /ocpp/migration/police-reports/maps */
async function listMaps(req, res) { return respond.ok(res, await useCases.listMaps()); }

/** @route PUT /ocpp/migration/police-reports/maps  body: `{ kind: victim|nature|nature_keyword, source_key, target }` */
async function setMap(req, res) { return respond.ok(res, await useCases.setMap(req.body ?? {}, req.user)); }

/** @route DELETE /ocpp/migration/police-reports/maps?kind&source_key */
async function deleteMap(req, res) { return respond.ok(res, await useCases.deleteMap(req.query)); }

module.exports = {
    loadLegacy, uploadFiles, attachFile, file, searchEmployees, searchLegacyEmployees, listManagers, addManagers, deleteManager, summary, previewKeyword, list, get, validate, migrate, retry, patch, setRepresentative, ignore, restore, unmapped, listMaps, setMap, deleteMap,
};
