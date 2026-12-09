/**
 * @fileoverview Controller dos boletins de ocorrência (OCPP).
 *
 * O autor é SEMPRE `req.user` — nunca um campo do corpo.
 *
 * @module modules/global/controllers/ocpp-police-report.controller
 */

const { policeReportUseCases } = require('../infrastructure/ocpp/ocpp-services');
const { respond } = require('../../../utils/respond');
const { sendAttachment } = require('./ocpp-attachment.response');

/**
 * @route GET /ocpp/police-reports?report_number=&branch_code=&representative_branch_code=&representative_mat=
 *        &representative_name=&date_start=&date_end=&occurrence_id=&linked=0|1&page=&limit=
 */
async function list(req, res) {
    return respond.ok(res, await policeReportUseCases.list(req.query));
}

/** @route GET /ocpp/police-reports/:id */
async function get(req, res) {
    return respond.ok(res, await policeReportUseCases.get(req.params.id));
}

/**
 * @route POST /ocpp/police-reports
 * multipart: `report_number`, `report_date`, `branch_code`, `representative_branch_code`,
 * `representative_mat`, `occurrence_id?`, `file` (PDF, obrigatório).
 */
async function create(req, res) {
    const result = await policeReportUseCases.create(req.body ?? {}, req.file ?? null, req.user);
    return respond.created(res, result);
}

/** @route PUT /ocpp/police-reports/:id  multipart: os mesmos dados, opcionais; `file` substitui o PDF. */
async function update(req, res) {
    const result = await policeReportUseCases.update(req.params.id, req.body ?? {}, req.file ?? null, req.user);
    return respond.ok(res, result);
}

/** @route PATCH /ocpp/police-reports/:id/occurrence  body: `{ occurrence_id: <id> | null }` */
async function setOccurrence(req, res) {
    const result = await policeReportUseCases.setOccurrence(req.params.id, req.body?.occurrence_id ?? null, req.user);
    return respond.ok(res, result);
}

/** @route GET /ocpp/police-reports/:id/file */
async function file(req, res) {
    return sendAttachment(res, await policeReportUseCases.file(req.params.id, req.user));
}

module.exports = { list, get, create, update, setOccurrence, file };
