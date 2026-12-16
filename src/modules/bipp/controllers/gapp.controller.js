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

/**
 * GET /bipp/gapp/pivot — tabela dinâmica. `scope` (expense|asset) e `dims`
 * (níveis por vírgula, na ordem) + os filtros das pastas.
 */
async function getPivot(req, res) {
    const { scope = 'expense', dims } = req.query;
    return respond.ok(res, await gappUseCases.getPivot(parseFilters(req.query), { scope, dims }));
}

/** GET /bipp/gapp/expense-items?expense=ID — peças e serviços de um lançamento. */
async function getExpenseItems(req, res) {
    return respond.ok(res, await gappUseCases.getExpenseItems(Number(req.query.expense)));
}

module.exports = {
    getPivot,
    getExpenseItems,
    getSummary,
    getFilters,
    getAssets: sheet('getAssets'),
    getExpenses: sheet('getExpenses'),
    getFuel: sheet('getFuel'),
    getMaintenance: sheet('getMaintenance'),
    getFines: sheet('getFines'),
};
