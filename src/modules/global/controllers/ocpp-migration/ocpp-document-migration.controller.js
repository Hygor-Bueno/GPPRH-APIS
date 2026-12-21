/**
 * @fileoverview Controller da migração TEMPORÁRIA dos documentos
 * complementares dos B.O.s. O autor é SEMPRE `req.user`. Acesso: só `SYSTEM_OWNER`.
 *
 * @module modules/global/controllers/ocpp-migration/ocpp-document-migration.controller
 */

const { documentMigrationUseCases: useCases } = require('../../infrastructure/ocpp/migration/ocpp-migration-services');
const { respond } = require('../../../../utils/respond');
const { sendAttachment } = require('../ocpp-attachment.response');

/** O multer entrega o nome em latin1; nome com acento viraria "DepoimentÃ³". */
const fixName = (file) => ({ ...file, originalname: Buffer.from(file.originalname, 'latin1').toString('utf8') });

/** @route POST /ocpp/migration/documents/files  multipart: `files` (até 20 PDFs, "1234 - Descrição.pdf") */
async function upload(req, res) { return respond.ok(res, await useCases.upload((req.files ?? []).map(fixName), req.user)); }

/** @route GET /ocpp/migration/documents/summary */
async function summary(req, res) { return respond.ok(res, await useCases.summary()); }

/** @route GET /ocpp/migration/documents?status=&issue_code=&search=&page=&limit= */
async function list(req, res) { return respond.ok(res, await useCases.list(req.query)); }

/** @route GET /ocpp/migration/documents/:id */
async function get(req, res) { return respond.ok(res, await useCases.get(req.params.id)); }

/** @route GET /ocpp/migration/documents/:id/file  PDF (sem cache) */
async function file(req, res) { return sendAttachment(res, await useCases.file(req.params.id)); }

/** @route POST /ocpp/migration/documents/validate  body: `{ ids? }` */
async function validate(req, res) { return respond.ok(res, await useCases.validate(req.body ?? {})); }

/** @route POST /ocpp/migration/documents/migrate  body: `{ ids?, limit? }` */
async function migrate(req, res) { return respond.ok(res, await useCases.migrate(req.body ?? {}, req.user)); }

/** @route POST /ocpp/migration/documents/retry */
async function retry(req, res) { return respond.ok(res, await useCases.retry()); }

/** @route PATCH /ocpp/migration/documents/:id  body: `{ description?, legacy_code?, occurrence_id? }` */
async function patch(req, res) { return respond.ok(res, await useCases.patch(req.params.id, req.body ?? {})); }

/** @route PATCH /ocpp/migration/documents/:id/ignore */
async function ignore(req, res) { return respond.ok(res, await useCases.ignore(req.params.id)); }

/** @route PATCH /ocpp/migration/documents/:id/restore */
async function restore(req, res) { return respond.ok(res, await useCases.restore(req.params.id)); }

module.exports = { upload, summary, list, get, file, validate, migrate, retry, patch, ignore, restore };
