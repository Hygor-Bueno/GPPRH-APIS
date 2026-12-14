'use strict';

/**
 * @fileoverview Controller ACPP — venda e lucratividade (critérios do relatório 16127).
 *
 * @module modules/global/controllers/acpp-profitability.controller
 */

const { respond } = require('../../../utils/respond');
const { AcppProfitabilityUseCases } = require('../application/acpp/profitability/acpp-profitability.use-cases');
const { sharedCatalog } = require('../infrastructure/acpp/acpp-catalog.shared');
const { OracleProfitabilityRepository } = require('../infrastructure/acpp/oracle-profitability.repository');

const useCases = new AcppProfitabilityUseCases({
    oracleRepository: new OracleProfitabilityRepository(),
    catalog: sharedCatalog(),
});

/**
 * GET /acpp/profitability
 * Query: start, end (obrigatórios) + stores, base_start, base_end, group_by,
 * products, categories, buyers, suppliers, channels, order_by, order, limit.
 * Listas de códigos vão separadas por vírgula (`stores=1,2,3`).
 */
async function getProfitability(req, res) {
    const q = req.query;
    // A tela cancelou (botão "Cancelar consulta") ou fechou: interrompe a
    // consulta no Oracle em vez de segurar uma das 2 conexões do ACPP até o
    // tempo máximo (minutos).
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    let data;
    try {
        data = await useCases.getProfitability(query(q), { signal: controller.signal });
    } catch (err) {
        if (controller.signal.aborted) return undefined; // ninguém esperando a resposta
        throw err;
    }
    return respond.ok(res, data);
}

function query(q) {
    return {
        stores:     q.stores,
        start:      q.start,
        end:        q.end,
        baseStart:  q.base_start,
        baseEnd:    q.base_end,
        groupBy:    q.group_by,
        products:   q.products,
        categories: q.categories,
        buyers:     q.buyers,
        suppliers:  q.suppliers,
        channels:   q.channels,
        orderBy:    q.order_by,
        order:      q.order,
        limit:      q.limit,
    };
}

module.exports = { getProfitability };
