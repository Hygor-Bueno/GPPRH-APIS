/**
 * @fileoverview Controller da migração TEMPORÁRIA das planilhas de ocorrências.
 * O autor é SEMPRE `req.user`. Acesso: só `SYSTEM_OWNER` (na rota).
 *
 * @module modules/global/controllers/ocpp-migration/ocpp-occurrence-migration.controller
 */

const { occurrenceMigrationUseCases } = require('../../infrastructure/ocpp/migration/ocpp-migration-services');
const { respond } = require('../../../../utils/respond');

/** O multer entrega o nome em latin1; nome com acento viraria "OcorrÃªncias". */
const fixName = (file) => ({ ...file, originalname: Buffer.from(file.originalname, 'latin1').toString('utf8') });

/** @route POST /ocpp/migration/occurrences/import  multipart: `files` (até 20 .xlsx), `all_sheets=true` para ler todas as abas */
async function importFiles(req, res) {
    const allSheets = req.body?.all_sheets === 'true';
    return respond.ok(res, await occurrenceMigrationUseCases.import((req.files ?? []).map(fixName), req.user, { allSheets }));
}

/** @route GET /ocpp/migration/occurrences/summary */
async function summary(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.summary());
}

/** @route GET /ocpp/migration/occurrences?status&issue_code&file_name&search&page&limit */
async function list(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.list(req.query));
}

/** @route GET /ocpp/migration/occurrences/:id */
async function get(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.get(req.params.id));
}

/** @route POST /ocpp/migration/occurrences/validate  body: `{ ids? }` */
async function validate(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.validate(req.body ?? {}));
}

/** @route POST /ocpp/migration/occurrences/migrate  body: `{ ids?, limit? }` (padrão 5, teto 100) */
async function migrate(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.migrate(req.body ?? {}, req.user));
}

/** @route POST /ocpp/migration/occurrences/retry */
async function retry(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.retry());
}

/** @route GET /ocpp/migration/occurrences/date-fixes  ocorrências migradas cujo ano o cabeçalho da planilha corrige */
async function dateFixes(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.dateFixes());
}

/** @route POST /ocpp/migration/occurrences/date-fixes  body: `{ ids? }` — aplica (só as `ok`) */
async function applyDateFixes(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.applyDateFixes(req.body ?? {}, req.user));
}

/** @route PATCH /ocpp/migration/occurrences/:id  body: `{ date?, title?, branch_code?, nature_id?, allow_duplicate? }` */
async function patch(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.patch(req.params.id, req.body ?? {}));
}

/** @route PATCH /ocpp/migration/occurrences/:id/ignore */
async function ignore(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.ignore(req.params.id));
}

/** @route PATCH /ocpp/migration/occurrences/:id/restore */
async function restore(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.restore(req.params.id));
}

/** @route GET /ocpp/migration/occurrences/unmapped/:kind  (`branch` | `nature`) */
async function unmapped(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.unmapped(req.params.kind));
}

/** @route GET /ocpp/migration/occurrences/maps */
async function listMaps(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.listMaps());
}

/** @route GET /ocpp/migration/occurrences/keyword-preview?kind=nature_keyword&keyword=&target= */
async function previewKeyword(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.previewKeyword(req.query));
}

/** @route PUT /ocpp/migration/occurrences/maps  body: `{ kind, source_key, target }` */
async function setMap(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.setMap(req.body ?? {}, req.user));
}

/** @route DELETE /ocpp/migration/occurrences/maps?kind&source_key */
async function deleteMap(req, res) {
    return respond.ok(res, await occurrenceMigrationUseCases.deleteMap(req.query));
}

module.exports = { importFiles, summary, list, get, validate, migrate, retry, dateFixes, applyDateFixes, patch, ignore, restore, unmapped, listMaps, setMap, deleteMap, previewKeyword };
