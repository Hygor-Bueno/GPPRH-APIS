const { GappActiveAuditUseCases } = require('../application/gapp/active-audit/gapp-active-audit.use-cases');
const { MysqlActiveAuditRepository } = require('../infrastructure/gapp/mysql-active-audit.repository');
const { MysqlGappUserRepository } = require('../infrastructure/gapp/mysql-gapp-user.repository');
const { GappActiveAuditIdentifyUseCases } = require('../application/gapp/active-audit/gapp-active-audit-identify.use-cases');
const { MysqlActiveIdentifierRepository } = require('../infrastructure/gapp/mysql-active-identifier.repository');
const { MysqlIdentifierTypeRepository } = require('../infrastructure/gapp/mysql-identifier-type.repository');
const { GappActiveAuditAssignmentUseCases } = require('../application/gapp/active-audit/gapp-active-audit-assignment.use-cases');
const { AuditEvents } = require('../application/gapp/active-audit/audit-events');
const { HttpAuditEventPublisher } = require('../infrastructure/gapp/http-audit-event.publisher');
const { GappAuditNotificationUseCases } = require('../application/gapp/active-audit/gapp-audit-notification.use-cases');
const { MysqlAuditNotificationRepository } = require('../infrastructure/gapp/mysql-audit-notification.repository');
const { GappActiveAuditRecountUseCases } = require('../application/gapp/active-audit/gapp-active-audit-recount.use-cases');
const { GappActiveAuditReportUseCases } = require('../application/gapp/active-audit/gapp-active-audit-report.use-cases');
const { PuppeteerTaskDossierRenderer } = require('../infrastructure/gtpp/puppeteer-task-dossier.renderer');
const { respond } = require('../../../utils/respond');

const useCases = new GappActiveAuditUseCases({
    repository: new MysqlActiveAuditRepository(),
    userRepository: new MysqlGappUserRepository(),
    typeRepository: new MysqlIdentifierTypeRepository(),
    // Avisos (sino) e atualização da tela aberta, pelo WebSocket, depois do commit
    events: new AuditEvents({ publisher: new HttpAuditEventPublisher() }),
});

const notificationUseCases = new GappAuditNotificationUseCases({ repository: new MysqlAuditNotificationRepository() });

const identifyUseCases = new GappActiveAuditIdentifyUseCases({
    repository: new MysqlActiveAuditRepository(),
    identifierRepository: new MysqlActiveIdentifierRepository(),
    userRepository: new MysqlGappUserRepository(),
    typeRepository: new MysqlIdentifierTypeRepository(),
});

const recountUseCases = new GappActiveAuditRecountUseCases({
    auditUseCases: useCases,
    repository: new MysqlActiveAuditRepository(),
});

const assignmentUseCases = new GappActiveAuditAssignmentUseCases({
    auditUseCases: useCases,
    repository: new MysqlActiveAuditRepository(),
    userRepository: new MysqlGappUserRepository(),
});

// Mesmo renderizador do dossiê do GTPP, com fila e mensagens próprias.
const reportUseCases = new GappActiveAuditReportUseCases({
    auditUseCases: useCases,
    repository: new MysqlActiveAuditRepository(),
    renderer: new PuppeteerTaskDossierRenderer({
        errors: {
            busy: { message: 'Há muitos relatórios sendo gerados agora. Tente novamente em instantes.', code: 'GAPP_AUDIT_REPORT_BUSY' },
            failed: { message: 'Não foi possível gerar o relatório da auditoria.', code: 'GAPP_AUDIT_REPORT_FAILED' },
        },
    }),
});

/** GET /gapp/active-audit/:id/report — relatório da auditoria em PDF (download para imprimir). */
async function downloadAuditReport(req, res) {
    const { buffer, fileName } = await reportUseCases.generateReport(req.params.id, req.user);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    return res.send(buffer);
}

/** GET /gapp/active-audit/:id/actives/:activeId — cadastro atual de um ativo previsto (formulário da conferência). */
async function getAuditAsset(req, res) {
    const result = await identifyUseCases.getAsset(req.params.id, req.params.activeId, req.user);
    return respond.ok(res, result);
}

/**
 * GET /gapp/active-audit/:id/identify?identifier_value[&identifier_type]
 * Ativo do identificador e se ele faz parte da auditoria: { in_audit, asset, identifier },
 * ou { candidates } quando o número está em mais de um ativo (de qualquer grupo).
 */
async function identifyAsset(req, res) {
    const result = await identifyUseCases.identify(req.params.id, req.query, req.user);
    return respond.ok(res, result);
}

/**
 * GET /gapp/active-audit
 * Query: ?audit_id&audit_name&status_audit&active_id&date_start&date_end&page&limit (todos opcionais)
 */
async function listAudits(req, res) {
    const result = await useCases.listAudits(req.query, req.user);
    return respond.ok(res, result);
}

/** GET /gapp/active-audit/:id — cabeçalho, initial_data, final_data e conferências. */
async function getAuditById(req, res) {
    const result = await useCases.getAuditById(req.params.id, req.user);
    return respond.ok(res, result);
}

/** GET /gapp/active-audit/:id/review — resumo para revisão antes da finalização. */
async function getReview(req, res) {
    const result = await useCases.getReview(req.params.id, req.user);
    return respond.ok(res, result);
}

/**
 * POST /gapp/active-audit
 * Body: { audit_name, date_deadline?, id_active_class_fk?, active_type_id_fk?, active_ids?, user_assigned_ids? }
 */
async function openAudit(req, res) {
    const result = await useCases.openAudit(req.body ?? {}, req.user);
    return respond.created(res, result);
}

/**
 * POST /gapp/active-audit/:id/items
 * Body: { active_id_fk, identifier_type, identifier_value?, asset_condition, lifecycle_status,
 *         additional_items?, observations?, is_transfer?, transfer_reason?, transfer_dep_id_fk? }
 */
async function registerItem(req, res) {
    const result = await useCases.registerItem(req.params.id, req.body ?? {}, req.user);
    return respond.created(res, result);
}

/** PUT /gapp/active-audit/:id/items/:activeId — campos não enviados mantêm o valor atual. */
async function updateItem(req, res) {
    const result = await useCases.updateItem(req.params.id, req.params.activeId, req.body ?? {}, req.user);
    return respond.ok(res, result);
}

/**
 * PATCH /gapp/active-audit/:id/finish — sem corpo.
 * Consolida, confere e limpa a temporária; corrige o cadastro dos ativos com o que foi encontrado.
 */
async function finishAudit(req, res) {
    const result = await useCases.finishAudit(req.params.id, req.body ?? {}, req.user);
    return respond.ok(res, result);
}

/** PATCH /gapp/active-audit/:id/cancel — Body: { reason? } */
async function cancelAudit(req, res) {
    const result = await useCases.cancelAudit(req.params.id, req.body ?? {}, req.user);
    return respond.ok(res, result);
}

/** PATCH /gapp/active-audit/:id/recount — não encontrados voltam a pendente (só em validação, só quem abriu). */
async function requestRecount(req, res) {
    const result = await recountUseCases.requestRecount(req.params.id, req.user);
    return respond.ok(res, result);
}

/** GET /gapp/active-audit/notifications — avisos não lidos do usuário (não marca nada). */
async function listNotifications(req, res) {
    const result = await notificationUseCases.listUnread(req.user);
    return respond.ok(res, result);
}

/** PATCH /gapp/active-audit/notifications/read — Body: { ids: number[] } (idempotente). */
async function markNotificationsRead(req, res) {
    const result = await notificationUseCases.markRead(req.body ?? {}, req.user);
    return respond.ok(res, result);
}

/** GET /gapp/active-audit/assignable-users[?audit_id] — quem pode ser responsável (grupo de quem pede ou da auditoria). */
async function listAssignableUsers(req, res) {
    const result = await assignmentUseCases.listAssignableUsers(req.user, req.query ?? {});
    return respond.ok(res, result);
}

/** PUT /gapp/active-audit/:id/assignees — Body: { user_assigned_ids: number[] } ([] tira todos). Só quem abriu. */
async function setAssignees(req, res) {
    const result = await assignmentUseCases.setAssignees(req.params.id, req.body ?? {}, req.user);
    return respond.ok(res, result);
}

module.exports = {
    listAudits, getAuditById, getReview, openAudit,
    registerItem, updateItem, finishAudit, cancelAudit, requestRecount,
    identifyAsset, getAuditAsset, downloadAuditReport,
    listAssignableUsers, setAssignees, listNotifications, markNotificationsRead,
};
