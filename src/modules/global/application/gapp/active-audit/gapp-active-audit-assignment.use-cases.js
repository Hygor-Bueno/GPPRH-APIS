/**
 * @fileoverview Casos de uso — responsáveis pela execução da auditoria (GAPP).
 *
 * Mesma ideia do vínculo de usuários às tarefas do GTPP: quem abriu escolhe
 * (na abertura ou depois, enquanto não encerrada) usuários ativos do
 * mesmo grupo de trabalho, que passam a poder conferir. Mudar a lista é só
 * de quem abriu; ela é gravada inteira (quem saiu sai, quem entrou entra).
 *
 * @module modules/global/application/gapp/active-audit/gapp-active-audit-assignment.use-cases
 */

'use strict';

const { AppError } = require('../../../../../errors/app.error');
const {
    ACCESS_ERROR, assigneeIds, canManage, notRequesterMessage, normalizeAssignees,
} = require('../../../domain/gapp/active-audit/audit-access.rules');
const { UPDATE_KIND, buildAssignedNotices } = require('../../../domain/gapp/active-audit/audit-notification.rules');

class GappActiveAuditAssignmentUseCases {
    /**
     * @param {Object} deps
     * @param {import('./gapp-active-audit.use-cases').GappActiveAuditUseCases} deps.auditUseCases
     * @param {import('./ports/active-audit-repository.port').ActiveAuditRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     */
    constructor({ auditUseCases, repository, userRepository }) {
        this.auditUseCases = auditUseCases;
        this.repository = repository;
        this.userRepository = userRepository;
    }

    /** @private Usuário do GAPP (grupo de trabalho), ou 404. */
    async _gappUser(currentUser) {
        const gappUser = await this.userRepository.findAuthByAccessCode(currentUser?.id);
        if (!gappUser) throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        return gappUser;
    }

    /**
     * Quem pode ser responsável: usuários ativos do grupo de trabalho, menos
     * quem pede e quem abriu — eles já conferem; escolher-se não muda nada.
     * - Na abertura (sem `audit_id`): o grupo de quem abre.
     * - Numa auditoria (`audit_id`): o grupo DELA — o SYSTEM_OWNER pode trocar
     *   os responsáveis de uma auditoria de outro grupo.
     * @param {{ audit_id?: number|string }} [query]
     */
    async listAssignableUsers(currentUser, query = {}) {
        const audit = query.audit_id ? await this.auditUseCases._getScopedAudit(query.audit_id, currentUser) : null;
        const workGroupFk = audit ? audit.work_group_fk : (await this._gappUser(currentUser)).work_group_fk;
        const excluded = [Number(currentUser.id), Number(audit?.user_open_id_fk)];
        const users = await this.repository.listAssignableUsers(workGroupFk);
        return users.filter(user => !excluded.includes(Number(user.user_id)));
    }

    /**
     * Grava a lista de responsáveis (vazia tira todos). Quem abriu é ignorado
     * na lista: já confere por ser o solicitante.
     * @param {{ user_assigned_ids?: number[] }} data
     * @throws {AppError} 403 quem não abriu (SYSTEM_OWNER pode) · 409 encerrada · 400 lista inválida ou usuário fora do grupo
     */
    async setAssignees(auditId, data, currentUser) {
        const audit = await this.auditUseCases._getScopedAudit(auditId, currentUser);
        if (!canManage(audit, currentUser)) {
            throw new AppError(notRequesterMessage('mudar os responsáveis'), 403, { code: ACCESS_ERROR.NOT_REQUESTER });
        }
        const { value, error } = normalizeAssignees(data?.user_assigned_ids ?? [], audit.user_open_id_fk);
        if (error) throw new AppError(error, 400);
        // Só quem ENTRA precisa ser elegível (grupo da auditoria): quem já estava
        // fica mesmo que tenha saído do grupo ou sido inativado — senão a lista
        // nunca mais grava, nem para tirar essa pessoa.
        const current = assigneeIds(audit);
        await this.auditUseCases.assertAssignable(value.filter(id => !current.includes(id)), audit.work_group_fk);
        const events = await this.repository.runLocked(audit.audit_id, async tx => {
            if (!tx.audit) throw new AppError('Auditoria não encontrada.', 404);
            this.auditUseCases._assertActive(tx.audit.status_audit);
            return this._replaceAssignees(tx, value, currentUser);
        });
        await this.auditUseCases.events.publish(events);
        return this.auditUseCases.getAuditById(audit.audit_id, currentUser);
    }

    /**
     * @private Na transação: troca a lista, avisa quem ENTROU e atualiza a tela
     * de todos — inclusive de quem saiu (a tela dele precisa saber que perdeu o acesso).
     */
    async _replaceAssignees(tx, userIds, actor) {
        const before = await tx.findAssigneeIds();
        await tx.saveAssignees(userIds);
        const added = userIds.filter(id => !before.includes(id));
        const removed = before.filter(id => !userIds.includes(id));
        const extraNotices = buildAssignedNotices({ auditId: Number(tx.audit.audit_id), auditName: tx.audit.audit_name, userIds: added, actor });
        const kinds = added.length || removed.length ? [UPDATE_KIND.ASSIGNEES] : [];
        return this.auditUseCases.events.record(tx, { actor, kinds, extraNotices, extraUserIds: [...userIds, ...removed] });
    }
}

module.exports = { GappActiveAuditAssignmentUseCases };
