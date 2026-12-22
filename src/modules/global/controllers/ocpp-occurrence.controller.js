/**
 * @fileoverview Controller das ocorrências e do histórico de atualizações (OCPP).
 *
 * O autor é SEMPRE `req.user` — nunca um campo do corpo.
 *
 * @module modules/global/controllers/ocpp-occurrence.controller
 */

const { occurrenceUseCases } = require('../infrastructure/ocpp/ocpp-services');
const { respond } = require('../../../utils/respond');
const { sendAttachment } = require('./ocpp-attachment.response');

/** @route GET /ocpp/occurrences?date_start=&date_end=&branch_code=&nature_id=&status=&resulted_in_criminal_proceedings=&search=&page=&limit= */
async function list(req, res) {
    return respond.ok(res, await occurrenceUseCases.list(req.query));
}

/** @route GET /ocpp/occurrences/:id — com B.O.s vinculados e histórico. */
async function get(req, res) {
    return respond.ok(res, await occurrenceUseCases.get(req.params.id));
}

/** @route POST /ocpp/occurrences  body: `{ occurred_at, branch_code, nature_id, title, description? }` */
async function create(req, res) {
    return respond.created(res, await occurrenceUseCases.create(req.body ?? {}, req.user));
}

/** @route PUT /ocpp/occurrences/:id  body: os mesmos campos, todos opcionais. */
async function update(req, res) {
    return respond.ok(res, await occurrenceUseCases.update(req.params.id, req.body ?? {}, req.user));
}

/** @route PATCH /ocpp/occurrences/:id/status  body: `{ status: 0 | 1, reason? }` — reabrir exige `reason`. */
async function setStatus(req, res) {
    const { status, reason } = req.body ?? {};
    return respond.ok(res, await occurrenceUseCases.setStatus(req.params.id, { status, reason }, req.user));
}

/** @route PATCH /ocpp/occurrences/:id/criminal-proceedings  body: `{ value: 0 | 1 }` */
async function setCriminalProceedings(req, res) {
    return respond.ok(res, await occurrenceUseCases.setCriminalProceedings(req.params.id, req.body.value, req.user));
}

/** @route GET /ocpp/occurrences/:id/updates */
async function listUpdates(req, res) {
    return respond.ok(res, await occurrenceUseCases.listUpdates(req.params.id));
}

/** @route POST /ocpp/occurrences/:id/updates  multipart: `action_date`, `description?`, `files?` (até 10) */
async function createUpdate(req, res) {
    const result = await occurrenceUseCases.createUpdate(req.params.id, req.body ?? {}, req.files ?? [], req.user);
    return respond.created(res, result);
}

/** @route PUT /ocpp/occurrences/:id/updates/:updateId  multipart: `action_date?`, `description?`, `files?`, `remove_media_ids?` */
async function updateUpdate(req, res) {
    const result = await occurrenceUseCases.updateUpdate(
        req.params.id, req.params.updateId, req.body ?? {}, req.files ?? [], req.user,
    );
    return respond.ok(res, result);
}

/** @route GET /ocpp/occurrences/:id/updates/:updateId/media/:mediaId/file */
async function updateMediaFile(req, res) {
    const { id, updateId, mediaId } = req.params;
    return sendAttachment(res, await occurrenceUseCases.updateMediaFile(id, updateId, mediaId));
}

module.exports = {
    list, get, create, update, setStatus, setCriminalProceedings,
    listUpdates, createUpdate, updateUpdate, updateMediaFile,
};
