const { GippUseCases } = require('../application/gipp.use-cases');
const { SqlServerGippRepository } = require('../infrastructure/sqlserver-gipp.repository');
const { MysqlGippReplicationRepository } = require('../infrastructure/mysql-gipp-replication.repository');
const { ProtheusJobTitleRepository } = require('../infrastructure/protheus-job-title.repository');
const { respond } = require('../../../utils/respond');
const { BadRequestError } = require('../../../errors/bad-request.error');
const { AppError } = require('../../../errors/app.error');
const {
    DISCARDABLE_STATUSES,
    PAYROLL_DISCARDABLE_STATUSES,
} = require('../domain/work-schedule-status');
const { appendCloseAudit } = require('../infrastructure/csv-close-audit.logger');
const { toAuditActor } = require('../../../utils/audit-actor');

const useCases = new GippUseCases({
    repository: new SqlServerGippRepository(),
    replicationRepository: new MysqlGippReplicationRepository(),
    jobTitleRepository: new ProtheusJobTitleRepository(),
});

async function getStatus(req, res) {
    const data = await useCases.getStatus();
    return respond.ok(res, data);
}

// Aceita os nomes das colunas da view (branch_cod / cost_center) como alias dos
// params camelCase usados nas outras rotas, pra não obrigar o front a traduzir.
async function getPaymentRegistered(req, res) {
    const { branch, branch_cod, costCenter, cost_center } = req.query;

    const data = await useCases.getPaymentRegistered({
        branch: branch ?? branch_cod,
        costCenter: costCenter ?? cost_center,
    });

    return respond.ok(res, data);
}

// Aceitam os mesmos alias de `getPaymentRegistered` (branch_cod / cost_center),
// pra que o front possa trocar de fila sem reescrever a montagem da query.
async function getPendingApproval(req, res) {
    const { branch, branch_cod, costCenter, cost_center } = req.query;

    const data = await useCases.getPendingApproval({
        branch: branch ?? branch_cod,
        costCenter: costCenter ?? cost_center,
    });

    return respond.ok(res, data);
}

async function getApprovedPayments(req, res) {
    const { branch, branch_cod, costCenter, cost_center } = req.query;

    const data = await useCases.getApprovedPayments({
        branch: branch ?? branch_cod,
        costCenter: costCenter ?? cost_center,
    });

    return respond.ok(res, data);
}

/** Requisição de compra de folga. `branch` é a loja de quem lançou a folga. */
async function getRequisition(req, res) {
    const { branch, branch_cod } = req.query;
    const data = await useCases.getRequisition({ branch: branch ?? branch_cod });
    return respond.ok(res, data);
}

/** Permissões que autorizam consultar os lançamentos de outra pessoa. */
const CAN_VIEW_OTHER_LAUNCHERS = ['GIPP_MANAGE_TIMERECORD', 'GIPP_MANAGE_PAYMENT', 'SYSTEM_OWNER'];

/**
 * Jornadas lançadas pelo próprio usuário (status 1 e 2).
 *
 * O identificador sai do token, não do cliente: `id_global` gravado em
 * cf_time_records é o mesmo `req.user.id` que autenticou. Aceitar o id por
 * parâmetro deixaria um encarregado consultar os lançamentos de outro apenas
 * trocando o número — que é justamente o que esta rota existe para evitar.
 *
 * `?launched_by=` só é respeitado para quem tem permissão de gestão, para que
 * RH e supervisão consigam auditar sem precisar de outra rota.
 */
async function getPaymentByLauncher(req, res) {
    const { user, query } = req;
    const permissions = user?.permissions || [];

    const canOverride = CAN_VIEW_OTHER_LAUNCHERS.some(p => permissions.includes(p));
    const requested = query.launched_by ?? query.launchedBy;

    const launchedBy = (canOverride && requested) ? requested : user.id;

    const data = await useCases.getPaymentByLauncher(launchedBy, {
        branch: query.branch ?? query.branch_cod,
        costCenter: query.costCenter ?? query.cost_center,
    });

    return respond.ok(res, data);
}

async function getRecordTypes(req, res) {
    const data = await useCases.getRecordTypes();
    return respond.ok(res, data);
}

async function getTimeRecords(req, res) {
    const { codWorkSchedule } = req.query;

    // Se vier codWorkSchedule busca os detalhes daquela jornada específica
    // Caso contrário busca com filtros paginados
    const data = codWorkSchedule
        ? await useCases.getTimeRecordsByCodWork(codWorkSchedule)
        : await useCases.getTimeRecords(req.query);

    return respond.ok(res, data);
}

async function postTimeRecord(req, res) {
    const { user, body } = req;

    if (!body.employee_id || !body.id_record_type_fk || !body.branch_time_record) {
        throw new BadRequestError('Informe employee_id, id_record_type_fk e branch_time_record.');
    }

    const data = await useCases.insertTimeRecord(body, toAuditActor(user));
    return respond.created(res, data);
}

async function putTimeRecord(req, res) {
    const { user, body } = req;

    if (!body.times || !body.id_time_records) {
        throw new BadRequestError('Informe times e id_time_records para atualizar a marcação.');
    }

    const data = await useCases.updateTimeRecord(body, toAuditActor(user));
    return respond.ok(res, data);
}

/** Permissões que alcançam também a jornada já aprovada (status 3). */
const CAN_DISCARD_APPROVED = ['GIPP_CREATE_PAYMENT', 'GIPP_MANAGE_PAYMENT', 'SYSTEM_OWNER'];

async function discardTimeRecord(req, res) {
    const { body, user } = req;

    if (!body.cod_work_schedule) {
        throw new BadRequestError('Informe cod_work_schedule para desconsiderar a jornada.');
    }

    // Encarregado e gerente desconsideram o que ainda não foi aprovado (1 e 2).
    // O RH alcança também a jornada aprovada (3), que está na fila dele e ainda
    // não virou recibo — é a via de estorno antes da finalização.
    const permissions = user?.permissions || [];
    const allowedStatuses = CAN_DISCARD_APPROVED.some(p => permissions.includes(p))
        ? PAYROLL_DISCARDABLE_STATUSES
        : DISCARDABLE_STATUSES;

    await useCases.cancelWorkSchedule(body.cod_work_schedule, allowedStatuses, toAuditActor(user));
    return respond.message(res, 'Jornada desconsiderada com sucesso.');
}

/**
 * Aprovação do gerente — 2 → 3, em lote.
 *
 * Aceita `cod_work_schedules` e `codWorkSchedules`: o app manda snake_case e o
 * web manda camelCase, e não vale quebrar um dos dois por causa da grafia.
 */
async function approveTimeRecords(req, res) {
    const { body } = req;
    const codes = body.cod_work_schedules ?? body.codWorkSchedules;

    if (!Array.isArray(codes) || codes.length === 0) {
        throw new BadRequestError('Informe ao menos uma jornada em cod_work_schedules.');
    }

    const result = await useCases.approveWorkSchedules(codes, toAuditActor(req.user));

    return respond.ok(res, {
        message: `${result.approved.length} jornada(s) aprovada(s), ${result.skipped.length} ignorada(s).`,
        ...result,
    });
}

/**
 * `closeWorkSchedules` não lança: cada jornada que falha vira `status: 'failed'`
 * e é revertida para 3. Até 09/2026 o controller respondia sucesso mesmo assim,
 * e a jornada "sumia" e reaparecia na fila sem ninguém saber por quê.
 *
 * Se nenhuma jornada fechou, responde erro: não há nada a comemorar e a tela
 * precisa mostrar o motivo. Se só parte falhou, devolve as falhas para o
 * chamador pôr na mensagem.
 *
 * @returns {object[]} Resultados com `status: 'failed'`.
 * @throws {AppError} 422 CLOSE_FAILED quando todas falharam
 */
function assertClosingNotAllFailed(results = []) {
    const failed = results.filter(r => r.status === 'failed');
    if (failed.length && failed.length === results.length) {
        throw new AppError(
            `Nenhuma jornada foi finalizada. ${failed[0].reason} `
            + `A(s) jornada(s) voltaram para a fila de aprovados.`,
            422,
            { code: 'CLOSE_FAILED' },
        );
    }
    return failed;
}

async function postPayments(req, res) {
    const { user, body } = req;
    // O app envia `cod_work_schedules` e o web envia `codWorkSchedules`. Até
    // 08/2026 só a segunda era lida, então o processamento em lote pelo celular
    // respondia 400 sempre.
    const codWorkSchedules = body.cod_work_schedules ?? body.codWorkSchedules;

    if (!codWorkSchedules?.length) {
        throw new BadRequestError('Informe ao menos uma jornada em cod_work_schedules.');
    }

    const data = await useCases.processWorkSchedules(
        codWorkSchedules,
        user.registration,
        user.branch_code,
        toAuditActor(user)
    );

    // `processWorkSchedules` chama `closeWorkSchedules` internamente — o
    // resultado por jornada vem em `data.closing`.
    appendCloseAudit({
        results: data.closing,
        userId: user.registration,
        branchCode: user.branch_code,
    });

    // Colaborador sem cadastro ativo no MySQL deixa de bloquear o lote, mas o
    // recibo dele fica só no GIPP. Sem dizer isso na mensagem, a divergência
    // passaria como "sucesso" e ninguém mandaria corrigir o cadastro.
    const pulados = data.replication_skipped ?? [];
    if (pulados.length) {
        console.warn(
            `[gipp] payments: ${pulados.length} jornada(s) sem replicação no MySQL`,
            `(colaborador sem cadastro ativo) — CPFs: ${pulados.map(p => p.cpf).join(', ')}`
        );
    }

    const failed = assertClosingNotAllFailed(data.closing);

    const avisos = [];
    if (failed.length) {
        avisos.push(`${failed.length} jornada(s) NÃO foram finalizadas e voltaram para a fila: `
            + `${failed[0].reason}`);
    }
    if (pulados.length) {
        avisos.push(`${pulados.length} colaborador(es) sem cadastro ativo no MySQL — `
            + `o recibo foi gerado, mas não replicado. Regularize o cadastro.`);
    }

    const message = avisos.length
        ? `Marcações finalizadas parcialmente. ${avisos.join(' ')}`
        : 'Marcações finalizadas com sucesso.';

    return respond.ok(res, { message, data });
}

async function postPaymentsClose(req, res) {
    const { body, user } = req;
    const codWorkSchedules = body.cod_work_schedules ?? body.codWorkSchedules;

    if (!codWorkSchedules?.length) {
        throw new BadRequestError('Informe ao menos uma jornada em cod_work_schedules.');
    }

    const results = await useCases.closeWorkSchedules(
        codWorkSchedules,
        user.registration,
        user.branch_code,
        toAuditActor(user)
    );

    appendCloseAudit({
        results,
        userId: user.registration,
        branchCode: user.branch_code,
    });

    const failed = assertClosingNotAllFailed(results);

    const inserted = results.filter(r => r.status === 'inserted').length;
    const skipped  = results.filter(r => r.status === 'skipped').length;

    return respond.ok(res, {
        message: `Fechamento concluído: ${inserted} jornada(s) inserida(s), ${skipped} ignorada(s)`
            + (failed.length ? `, ${failed.length} com falha: ${failed[0].reason}` : '.'),
        results
    });
}

module.exports = {
    getStatus,
    getPaymentRegistered,
    getPendingApproval,
    getApprovedPayments,
    getPaymentByLauncher,
    getRequisition,
    getRecordTypes,
    getTimeRecords,
    postTimeRecord,
    putTimeRecord,
    discardTimeRecord,
    approveTimeRecords,
    postPayments,
    postPaymentsClose
};
