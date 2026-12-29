/**
 * @fileoverview Casos de uso — recontagem da auditoria de ativos (GAPP).
 *
 * Em validação, quem abriu pode pedir a recontagem quando há ativos não
 * encontrados: a rodada guarda a foto deles (`recount_data`), as conferências
 * "não encontrado" voltam a pendente e a auditoria volta a EM ANDAMENTO. Na
 * volta, só esses ativos se conferem; tratados todos, ela volta sozinha para
 * EM VALIDAÇÃO (`_advanceStatus` do use-case principal).
 *
 * @module modules/global/application/gapp/active-audit/gapp-active-audit-recount.use-cases
 */

'use strict';

const { AppError } = require('../../../../../errors/app.error');
const { AUDIT_STATUS, isNotFoundItem } = require('../../../domain/gapp/active-audit/active-audit.rules');
const { buildRecountRound, recountsOf } = require('../../../domain/gapp/active-audit/audit-recount.rules');
const { ACCESS_ERROR, isRequester, notRequesterMessage } = require('../../../domain/gapp/active-audit/audit-access.rules');

class GappActiveAuditRecountUseCases {
    /**
     * @param {Object} deps
     * @param {import('./gapp-active-audit.use-cases').GappActiveAuditUseCases} deps.auditUseCases
     * @param {import('./ports/active-audit-repository.port').ActiveAuditRepositoryPort} deps.repository
     * @param {() => Date} [deps.now]
     */
    constructor({ auditUseCases, repository, now = () => new Date() }) {
        this.auditUseCases = auditUseCases;
        this.repository = repository;
        this.now = now;
    }

    /**
     * @throws {AppError} 403 quem não abriu · 409 fora de validação ou sem não encontrados
     */
    async requestRecount(auditId, currentUser) {
        const gappUser = await this.auditUseCases._resolveGappUser(currentUser);
        const audit = await this.auditUseCases._getScopedAudit(auditId, gappUser);
        if (!isRequester(audit, currentUser.id)) {
            throw new AppError(notRequesterMessage('pedir a recontagem'), 403, { code: ACCESS_ERROR.NOT_REQUESTER });
        }
        const events = await this.repository.runLocked(audit.audit_id, tx => this._recount(tx, currentUser));
        await this.auditUseCases.events.publish(events);
        return this.auditUseCases.getAuditById(audit.audit_id, currentUser);
    }

    /** @private Na transação: nova rodada, não encontrados voltam a pendente, status volta a EM ANDAMENTO. */
    async _recount(tx, currentUser) {
        if (!tx.audit) throw new AppError('Auditoria não encontrada.', 404);
        this.auditUseCases._assertValidating(tx.audit.status_audit);
        const items = await tx.listItems();
        const activeIds = items.filter(isNotFoundItem).map(item => Number(item.active_id_fk));
        if (!activeIds.length) {
            throw new AppError('Não há ativos não encontrados para recontar.', 409, { code: 'GAPP_AUDIT_NOTHING_TO_RECOUNT' });
        }
        const round = buildRecountRound(tx.audit, items, { userId: currentUser.id, now: this.now() });
        const result = await tx.startRecount({ recountData: [...recountsOf(tx.audit), round], activeIds });
        if (!result.updated) throw new AppError('Status da auditoria não permite recontagem.', 409, { code: 'GAPP_AUDIT_NOT_VALIDATING' });
        return this.auditUseCases._statusEvents(tx, currentUser, AUDIT_STATUS.IN_PROGRESS);
    }
}

module.exports = { GappActiveAuditRecountUseCases };
