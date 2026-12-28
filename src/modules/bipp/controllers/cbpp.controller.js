'use strict';

/**
 * @fileoverview Controller BIPP: app CBPP (apuração da CBS, lida do mart).
 * Filtros na query string (ver `application/cbpp/cbpp-filters.js`).
 *
 * @module modules/bipp/controllers/cbpp.controller
 */

const { respond } = require('../../../utils/respond');
const { cbppUseCases } = require('../infrastructure/bipp-services');
const { parseFilters } = require('../application/cbpp/cbpp-filters');

/** GET /bipp/cbpp/filters: lojas, fornecedores e intervalo de datas. */
async function getFilters(req, res) {
    return respond.ok(res, await cbppUseCases.getFilters());
}

/** GET /bipp/cbpp/summary: números do topo, apontamentos e alíquotas erradas. */
async function getSummary(req, res) {
    return respond.ok(res, await cbppUseCases.getSummary(parseFilters(req.query)));
}

/** GET /bipp/cbpp/issues: detalhe de um apontamento, por página. */
async function getIssues(req, res) {
    return respond.ok(res, await cbppUseCases.getIssues(parseFilters(req.query), req.query));
}

module.exports = { getFilters, getSummary, getIssues };
