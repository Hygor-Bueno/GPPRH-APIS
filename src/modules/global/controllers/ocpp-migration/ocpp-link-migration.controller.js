/**
 * @fileoverview Controller da migração TEMPORÁRIA dos vínculos ocorrência ×
 * B.O. (planilha). O autor é SEMPRE `req.user`. Acesso: só `SYSTEM_OWNER`.
 *
 * @module modules/global/controllers/ocpp-migration/ocpp-link-migration.controller
 */

const { linkMigrationUseCases: useCases } = require('../../infrastructure/ocpp/migration/ocpp-migration-services');
const { respond } = require('../../../../utils/respond');

/** O multer entrega o nome em latin1; nome com acento viraria "OcorrÃªncias". */
const fixName = (file) => ({ ...file, originalname: Buffer.from(file.originalname, 'latin1').toString('utf8') });

/** @route POST /ocpp/migration/links/import  multipart: `files` (até 20 .xlsx), `all_sheets=true` para ler todas as abas */
async function importFiles(req, res) {
    const allSheets = req.body?.all_sheets === 'true';
    return respond.ok(res, await useCases.import((req.files ?? []).map(fixName), req.user, { allSheets }));
}

/** @route GET /ocpp/migration/links/summary */
async function summary(req, res) { return respond.ok(res, await useCases.summary()); }

/** @route GET /ocpp/migration/links?status&issue_code&file_name&search&page&limit */
async function list(req, res) { return respond.ok(res, await useCases.list(req.query)); }

/** @route GET /ocpp/migration/links/:id  (com `occurrence_options` e `report_options`) */
async function get(req, res) { return respond.ok(res, await useCases.get(req.params.id)); }

/** @route POST /ocpp/migration/links/validate  body: `{ ids? }` */
async function validate(req, res) { return respond.ok(res, await useCases.validate(req.body ?? {})); }

/** @route POST /ocpp/migration/links/migrate  body: `{ ids?, limit? }` (padrão 5, teto 100) */
async function migrate(req, res) { return respond.ok(res, await useCases.migrate(req.body ?? {}, req.user)); }

/** @route POST /ocpp/migration/links/retry */
async function retry(req, res) { return respond.ok(res, await useCases.retry()); }

/** @route GET /ocpp/migration/links/search/occurrences|reports?date=&search=  busca para escolher na revisão */
async function search(req, res, kind) { return respond.ok(res, await useCases.search(kind, req.query)); }

/** @route PATCH /ocpp/migration/links/:id  body: `{ occurrence_id?, police_report_id?, report_number?, date?, as_update? }` */
async function patch(req, res) { return respond.ok(res, await useCases.patch(req.params.id, req.body ?? {})); }

/** @route PATCH /ocpp/migration/links/:id/ignore */
async function ignore(req, res) { return respond.ok(res, await useCases.ignore(req.params.id)); }

/** @route PATCH /ocpp/migration/links/:id/restore */
async function restore(req, res) { return respond.ok(res, await useCases.restore(req.params.id)); }

module.exports = { importFiles, summary, list, get, validate, migrate, retry, search, patch, ignore, restore };
