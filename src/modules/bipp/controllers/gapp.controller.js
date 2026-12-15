'use strict';

/**
 * @fileoverview Controller BIPP — app GAPP (gestão de ativos). Uma rota por
 * pasta do app no Qlik; os filtros vêm na query string (ver
 * `application/gapp/gapp-filters.js`).
 *
 * @module modules/bipp/controllers/gapp.controller
 */

const { respond } = require('../../../utils/respond');
const { gappUseCases } = require('../infrastructure/bipp-services');
const { parseFilters } = require('../application/gapp/gapp-filters');

/** GET /bipp/gapp/summary — KPIs gerais, sem filtro. */
async function getSummary(req, res) {
    return respond.ok(res, await gappUseCases.getSummary());
}

/** GET /bipp/gapp/filters — opções dos filtros da tela. */
async function getFilters(req, res) {
    return respond.ok(res, await gappUseCases.getFilters());
}

const sheet = method => async (req, res) => respond.ok(res, await gappUseCases[method](parseFilters(req.query)));

module.exports = {
    getSummary,
    getFilters,
    getAssets: sheet('getAssets'),
    getExpenses: sheet('getExpenses'),
    getFuel: sheet('getFuel'),
    getMaintenance: sheet('getMaintenance'),
    getFines: sheet('getFines'),
};
