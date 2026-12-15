'use strict';

/**
 * @fileoverview Controller BIPP — catálogo: menu de apps e administração de
 * espaços e apps.
 *
 * @module modules/bipp/controllers/bipp-catalog.controller
 */

const { respond } = require('../../../utils/respond');
const { catalogUseCases } = require('../infrastructure/bipp-services');

/** GET /bipp/apps — apps que a pessoa logada pode abrir. */
async function listApps(req, res) {
    return respond.ok(res, await catalogUseCases.listVisibleApps(req.user?.permissions || []));
}

/** GET /bipp/admin/spaces */
async function listSpaces(req, res) {
    return respond.ok(res, await catalogUseCases.listSpaces());
}

/** POST /bipp/admin/spaces — body: code, name, description? */
async function createSpace(req, res) {
    return respond.created(res, await catalogUseCases.createSpace(req.body));
}

/** PATCH /bipp/admin/spaces/:id — body: name?, description?, status? */
async function updateSpace(req, res) {
    return respond.ok(res, await catalogUseCases.updateSpace(Number(req.params.id), req.body));
}

/** PATCH /bipp/admin/apps/:code — body: name?, description?, status?, space_id? (0 = sem espaço) */
async function updateApp(req, res) {
    return respond.ok(res, await catalogUseCases.updateApp(req.params.code, req.body));
}

module.exports = { listApps, listSpaces, createSpace, updateSpace, updateApp };
