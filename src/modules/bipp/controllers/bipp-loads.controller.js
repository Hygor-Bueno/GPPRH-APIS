'use strict';

/**
 * @fileoverview Controller BIPP — tela "Cargas" (BIPP_MANAGE): situação das
 * cargas do ETL, execuções e log do dia, configuração e "rodar agora".
 *
 * @module modules/bipp/controllers/bipp-loads.controller
 */

const { respond } = require('../../../utils/respond');
const { loadsUseCases } = require('../infrastructure/bipp-services');

/** GET /bipp/admin/loads */
async function overview(req, res) {
    return respond.ok(res, await loadsUseCases.overview());
}

/** GET /bipp/admin/loads/runs?date=YYYY-MM-DD&load=acpp — execuções do dia (padrão hoje). */
async function listRuns(req, res) {
    return respond.ok(res, await loadsUseCases.listRuns({ date: req.query.date, load: req.query.load }));
}

/** GET /bipp/admin/loads/runs/:id/log */
async function getRunLog(req, res) {
    return respond.ok(res, await loadsUseCases.getRunLog(Number(req.params.id)));
}

/** PATCH /bipp/admin/loads/:code — body: enabled?, run_at?, refresh_days? */
async function updateLoad(req, res) {
    return respond.ok(res, await loadsUseCases.updateLoad(req.params.code, req.body, req.user?.id));
}

/** POST /bipp/admin/loads/:code/run — entra na fila do agendador. */
async function requestRun(req, res) {
    return respond.created(res, await loadsUseCases.requestRun(req.params.code, req.user?.id));
}

/** POST /bipp/admin/loads/runs/:id/cancel — só pedido que ainda não começou. */
async function cancelRun(req, res) {
    return respond.ok(res, await loadsUseCases.cancelRun(Number(req.params.id), req.user?.id));
}

module.exports = { overview, listRuns, getRunLog, updateLoad, requestRun, cancelRun };
