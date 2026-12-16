'use strict';

/**
 * @fileoverview Controller BIPP — app ACPP (lucratividade do Consinco, lida do
 * mart). Filtros na query string (ver `application/acpp/acpp-filters.js`).
 *
 * @module modules/bipp/controllers/acpp.controller
 */

const { respond } = require('../../../utils/respond');
const { acppUseCases } = require('../infrastructure/bipp-services');
const { parseFilters } = require('../application/acpp/acpp-filters');

/** GET /bipp/acpp/filters — opções dos filtros e o intervalo de datas do mart. */
async function getFilters(req, res) {
    return respond.ok(res, await acppUseCases.getFilters());
}

/** GET /bipp/acpp/summary — KPIs do recorte; `base_from`/`base_to` comparam. */
async function getSummary(req, res) {
    const { base_from: from, base_to: to } = req.query;
    const base = from && to ? { from, to } : null;
    return respond.ok(res, await acppUseCases.getSummary(parseFilters(req.query), base));
}

/** GET /bipp/acpp/pivot — tabela dinâmica (`dims` na ordem). */
async function getPivot(req, res) {
    return respond.ok(res, await acppUseCases.getPivot(parseFilters(req.query), req.query.dims));
}

module.exports = { getFilters, getSummary, getPivot };
