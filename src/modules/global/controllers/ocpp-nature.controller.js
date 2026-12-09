/**
 * @fileoverview Controller das naturezas de ocorrência (OCPP).
 *
 * O autor é SEMPRE `req.user` — nunca um campo do corpo.
 *
 * @module modules/global/controllers/ocpp-nature.controller
 */

const { natureUseCases } = require('../infrastructure/ocpp/ocpp-services');
const { respond } = require('../../../utils/respond');

/** @route GET /ocpp/natures?active=0|1&search= */
async function list(req, res) {
    return respond.ok(res, await natureUseCases.list(req.query));
}

/** @route GET /ocpp/natures/:id */
async function get(req, res) {
    return respond.ok(res, await natureUseCases.get(req.params.id));
}

/** @route POST /ocpp/natures  body: `{ title, description, generates_bo?, insurance_covered? }` */
async function create(req, res) {
    return respond.created(res, await natureUseCases.create(req.body ?? {}, req.user));
}

/** @route PUT /ocpp/natures/:id  body: os mesmos campos, todos opcionais. */
async function update(req, res) {
    return respond.ok(res, await natureUseCases.update(req.params.id, req.body ?? {}, req.user));
}

/** @route PATCH /ocpp/natures/:id/active  body: `{ active: 0 | 1 }` */
async function setActive(req, res) {
    return respond.ok(res, await natureUseCases.setActive(req.params.id, req.body.active, req.user));
}

module.exports = { list, get, create, update, setActive };
