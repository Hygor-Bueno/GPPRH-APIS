/**
 * @fileoverview Casos de uso — Auditoria de Ativos / Inventário (GAPP).
 *
 * - Usuários (`user_open_id_fk`, `user_register_id_fk`, `user_finish_id_fk`)
 *   são sempre o `_user.id` do usuário autenticado (`req.user.id`) — nunca do
 *   body. O `gapp_user` só serve para achar o grupo de trabalho.
 * - Grupo: só ativos do `work_group_fk` do usuário; escrever numa auditoria
 *   também exige que ela seja do grupo.
 * - Ver (lista, detalhe, revisão, relatório): só as auditorias que o usuário
 *   abriu ou em que é responsável; SYSTEM_OWNER vê todas (`viewScope`).
 * - Acesso (audit-access.rules): quem abriu finaliza, cancela e muda os
 *   responsáveis (vários, `gapp_active_audit_user`); quem abriu e os
 *   responsáveis conferem; o grupo todo vê.
 * - Abertura: nome, prazo opcional e filtros de classe/tipo. Com
 *   `active_ids` só os escolhidos (da classe/tipo); sem, todos os ativos do
 *   grupo na classe/tipo. (O escopo por loja do Protheus saiu em 28/12/2026.)
 * - O cadastro original (`gapp_active`) só é alterado na finalização, e
 *   sempre (desde 29/12/2026 não há mais escolha): `used_in` dos transferidos,
 *   `status_active = 0` dos descartados, condição e ciclo de vida encontrados.
 *   A origem da transferência é lida dele.
 * - Validação: sem ativo pendente, a auditoria passa sozinha para EM
 *   VALIDAÇÃO (conferências travadas); só então quem abriu finaliza. A
 *   recontagem (outro use-case) volta os não encontrados a pendente.
 * - Avisos e tempo real (`audit-events`): mudança de status e entrada como
 *   responsável geram aviso gravado na transação; conferência, status e
 *   responsáveis atualizam a tela de quem a tem aberta. Publicado só depois do commit.
 * - Depois da abertura, toda escrita roda em `repository.runLocked`
 *   (transação + `FOR UPDATE` na auditoria).
 * - Finalização/cancelamento: grava `final_data`, relê e confere contra a
 *   tabela temporária e só então a limpa — tudo na mesma transação. Depois
 *   disso as conferências são servidas a partir do `final_data`.
 *
 * @module modules/global/application/gapp/active-audit/gapp-active-audit.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { assertNoVehicleChosen } = require('../../../domain/gapp/active-identifier/identifier-required.rules');
const { assertUsableType } = require('../../../domain/gapp/active-identifier/identifier-type.rules');
const {
    AUDIT_STATUS, AUDIT_STATUS_LABEL, MAX_ACTIVES_PER_AUDIT, IDENTIFIER_TYPE,
    lockedStatusMessage, closedStatusMessage, validateAuditScope, validateTransferDestination,
    isSameDepartment, toSnapshotAsset,
    normalizeRegistration, findDuplicateIdentifiers,
    buildReview, buildCorrections, buildFinalData, buildCanceledData, verifyFinalData, itemsFromFinalData,
} = require('../../../domain/gapp/active-audit/active-audit.rules');
const { normalizeOpenAudit, isOverdue, dateKey } = require('../../../domain/gapp/active-audit/audit-opening.rules');
const {
    recountsOf, recountActiveIds, hasPendingAssets, recountLockMessage,
} = require('../../../domain/gapp/active-audit/audit-recount.rules');
const { UPDATE_KIND, buildAssignedNotices, buildUpdate } = require('../../../domain/gapp/active-audit/audit-notification.rules');
const { AuditEvents } = require('./audit-events');
const {
    ACCESS_ERROR, assigneeIds, canManage, canRegisterAs, isSystemOwner, viewScope, writeScope, notRequesterMessage, NOT_ASSIGNED_MESSAGE,
} = require('../../../domain/gapp/active-audit/audit-access.rules');

/** Pares (tipo, valor) dos itens com identificador — para buscar conflitos no histórico. */
const identifierPairs = items => items
    .filter(item => item.identifier_value != null && String(item.identifier_value).trim() !== '')
    .map(item => [item.identifier_type, String(item.identifier_value).trim()]);

/** Campos que a edição pode trocar; o que não vier mantém o valor atual (inclusive a transferência). */
const EDITABLE_ITEM_FIELDS = [
    'identifier_type', 'identifier_value', 'asset_condition', 'lifecycle_status', 'additional_items', 'observations',
    'is_transfer', 'transfer_reason', 'transfer_dep_id_fk', 'is_not_found',
];
const mergeItem = (current, data) =>
    Object.fromEntries(EDITABLE_ITEM_FIELDS.map(field => [field, data[field] !== undefined ? data[field] : current[field]]));

/**
 * 409 quando o identificador já pertence a outro ativo — nesta auditoria ou
 * em outra (aberta ou finalizada): um identificador valida um único ativo.
 */
function identifierInUseError(other, auditId) {
    const sameAudit = Number(other.audit_id_fk) === Number(auditId);
    const where = sameAudit ? 'nesta auditoria' : `na auditoria #${other.audit_id_fk}`;
    return new AppError(`Identificador já usado para o ativo ${other.active_id_fk} ${where}.`, 409, {
        code: sameAudit ? 'GAPP_AUDIT_IDENTIFIER_DUPLICATED' : 'GAPP_AUDIT_IDENTIFIER_IN_USE',
        details: { active_id: other.active_id_fk, audit_id: other.audit_id_fk },
    });
}

/**
 * Cabeçalho para a API: rótulo do status, prazo vencido e o que QUEM PEDIU
 * pode fazer (`is_requester`: finalizar/cancelar/atribuir; `can_register`:
 * conferir). O prazo (DATE) sai como 'AAAA-MM-DD' — como Date viraria
 * meia-noite em UTC no JSON e o front mostraria o dia anterior.
 */
const present = (audit, now, user) => audit && ({
    ...audit,
    date_deadline: dateKey(audit.date_deadline),
    status_label: AUDIT_STATUS_LABEL[audit.status_audit] ?? null,
    is_overdue: isOverdue(audit, now),
    assignee_ids: assigneeIds(audit),
    // "Decide" e "confere": quem abriu / responsáveis — e SYSTEM_OWNER em qualquer auditoria
    is_requester: canManage(audit, user),
    can_register: canRegisterAs(audit, user),
    // Recontagem: nº de rodadas e, no detalhe, os ativos da rodada (os únicos que ainda se conferem)
    recount_round: Number(audit.recount_round ?? recountsOf(audit).length),
    ...(audit.recount_data !== undefined ? { recount_active_ids: recountActiveIds(audit) } : {}),
});

/** Só quem abriu (ou SYSTEM_OWNER): finalizar, cancelar, trocar o responsável. */
function assertRequester(audit, currentUser, action) {
    if (canManage(audit, currentUser)) return;
    throw new AppError(notRequesterMessage(action), 403, { code: ACCESS_ERROR.NOT_REQUESTER });
}

/** Conferir: quem abriu, o responsável ou SYSTEM_OWNER. */
function assertCanRegister(audit, currentUser) {
    if (canRegisterAs(audit, currentUser)) return;
    throw new AppError(NOT_ASSIGNED_MESSAGE, 403, { code: ACCESS_ERROR.NOT_ASSIGNED });
}

/** Escolhidos que não vieram: não existem, são de outro grupo ou fora da classe/tipo. */
function assertChosenFound(rows, activeIds) {
    const found = new Set(rows.map(row => Number(row.active_id)));
    const missing = activeIds.filter(id => !found.has(id));
    if (!missing.length) return;
    throw new AppError(`Ativo(s) não encontrado(s) ou fora do tipo/classe selecionados: ${missing.join(', ')}.`, 404, {
        code: 'GAPP_AUDIT_ACTIVE_NOT_FOUND', details: { active_ids: missing },
    });
}

/** "Todos os ativos": ao menos um e no máximo o teto. */
function assertAutoSelection(rows) {
    if (!rows.length) {
        throw new AppError('Nenhum ativo encontrado para o tipo/classe selecionados.', 404, { code: 'GAPP_AUDIT_NO_ACTIVES' });
    }
    if (rows.length > MAX_ACTIVES_PER_AUDIT) {
        throw new AppError(`A seleção tem mais de ${MAX_ACTIVES_PER_AUDIT} ativos. Refine por tipo ou classe, ou escolha os ativos.`, 400, {
            code: 'GAPP_AUDIT_TOO_MANY_ACTIVES',
        });
    }
}

/** Identificador repetido dentro da auditoria impede a finalização. */
function assertNoDuplicates(items) {
    const duplicates = findDuplicateIdentifiers(items);
    if (!duplicates.length) return;
    throw new AppError('Há identificadores repetidos entre ativos desta auditoria. Corrija antes de finalizar.', 409, {
        code: 'GAPP_AUDIT_IDENTIFIER_DUPLICATED',
        details: { duplicates },
    });
}

const isClosed = status => [AUDIT_STATUS.FINISHED, AUDIT_STATUS.CANCELED].includes(Number(status));

class GappActiveAuditUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/active-audit-repository.port').ActiveAuditRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     * @param {import('../identifier-type/ports/identifier-type-repository.port').IdentifierTypeRepositoryPort} deps.typeRepository
     * @param {AuditEvents} [deps.events] - avisos e tempo real (sem publisher: só grava)
     * @param {() => Date} [deps.now]
     */
    constructor({ repository, userRepository, typeRepository, events = new AuditEvents(), now = () => new Date() }) {
        this.events = events;
        this.repository = repository;
        this.userRepository = userRepository;
        this.typeRepository = typeRepository; // tipos de identificador (gapp_identifier_type)
        this.now = now;
    }

    /** @private @throws {AppError} 404 se o usuário autenticado não estiver no GAPP. */
    async _resolveGappUser(currentUser) {
        const gappUser = await this.userRepository.findAuthByAccessCode(currentUser?.id);
        if (!gappUser) {
            throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        }
        return gappUser;
    }

    /**
     * @private Auditoria em que o usuário pode escrever, ou 404: a do grupo dele;
     * SYSTEM_OWNER, qualquer uma (e sem precisar de cadastro no GAPP).
     */
    async _getScopedAudit(auditId, currentUser) {
        const gappUser = isSystemOwner(currentUser) ? null : await this._resolveGappUser(currentUser);
        const audit = await this.repository.findById(Number(auditId), writeScope(currentUser, gappUser));
        if (!audit) throw new AppError('Auditoria não encontrada.', 404);
        return audit;
    }

    /**
     * @private Escopo de leitura. SYSTEM_OWNER vê todas e dispensa o cadastro
     * no GAPP; os demais precisam dele e só veem as auditorias em que estão.
     */
    async _viewScope(currentUser) {
        if (!isSystemOwner(currentUser)) await this._resolveGappUser(currentUser);
        return viewScope(currentUser);
    }

    /** @private Auditoria visível para o usuário, ou 404 (não revela que existe). */
    async _getVisibleAudit(auditId, currentUser) {
        const audit = await this.repository.findById(Number(auditId), await this._viewScope(currentUser));
        if (!audit) throw new AppError('Auditoria não encontrada.', 404);
        return audit;
    }

    /** @private Conferir: só ABERTA e EM ANDAMENTO. */
    _assertEditable(status) {
        const message = lockedStatusMessage(status);
        if (message) throw new AppError(message, 409, { code: 'GAPP_AUDIT_LOCKED' });
    }

    /** @private Cancelar e trocar responsáveis: qualquer status não encerrado (EM VALIDAÇÃO inclusive). */
    _assertActive(status) {
        const message = closedStatusMessage(status);
        if (message) throw new AppError(message, 409, { code: 'GAPP_AUDIT_LOCKED' });
    }

    /** @private Finalizar e pedir recontagem: só EM VALIDAÇÃO (todos os ativos conferidos). */
    _assertValidating(status) {
        if (Number(status) === AUDIT_STATUS.VALIDATING) return;
        const message = closedStatusMessage(status) ?? 'A auditoria só pode ser finalizada em validação, com todos os ativos conferidos.';
        throw new AppError(message, 409, { code: 'GAPP_AUDIT_NOT_VALIDATING' });
    }

    // ─── Etapa 1 — Abertura ─────────────────────────────────────────

    /**
     * Abre a auditoria (cabeçalho + responsáveis) com a fotografia dos ativos.
     * @param {{ audit_name: string, date_deadline?: string, id_active_class_fk?: number,
     *           active_type_id_fk?: number, active_ids?: number[], user_assigned_ids?: number[] }} data
     */
    async openAudit(data, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        const { value, error } = normalizeOpenAudit(data, this.now(), currentUser.id);
        if (error) throw new AppError(error, 400);

        await this._assertOpeningRefs(value, gappUser.work_group_fk);
        const rows = await this._activesForAudit(value, gappUser);
        const initialData = { filters: value.filters, assets: rows.map(toSnapshotAsset) };
        const notices = buildAssignedNotices({ auditId: null, auditName: value.name, userIds: value.assignees, actor: currentUser });
        const { insertId, notices: saved = [] } = await this.repository.createAudit({
            notices,
            audit: {
                audit_name: value.name,
                date_deadline: value.deadline,
                user_open_id_fk: currentUser.id,
                id_active_class_fk: value.filters.id_active_class_fk,
                initial_data: initialData,
                quantity_active: rows.length,
            },
            assignees: value.assignees,
        });
        const audience = { audit_id: insertId, user_open_id_fk: currentUser.id, assignee_ids: value.assignees };
        await this.events.publish({ notices: saved, update: buildUpdate({ audit: audience, kinds: value.assignees.length ? [UPDATE_KIND.ASSIGNEES] : [], actor: currentUser, statusAudit: AUDIT_STATUS.OPEN }) });
        return this.getAuditById(insertId, currentUser);
    }

    /** @private Classe/tipo no GAPP e responsáveis do grupo. */
    async _assertOpeningRefs({ filters, assignees }, workGroupFk) {
        const [refs] = await Promise.all([
            this.repository.findRefs(filters),
            this.assertAssignable(assignees, workGroupFk),
        ]);
        const message = validateAuditScope(filters, refs);
        if (message) throw new AppError(message, 400, { code: 'GAPP_AUDIT_INVALID_SCOPE' });
    }

    /** Responsáveis precisam ser usuários ativos do grupo de trabalho — senão nem veriam a auditoria. */
    /** @param {number} workGroupFk - grupo da auditoria (na abertura, o de quem abre) */
    async assertAssignable(userIds, workGroupFk) {
        if (!userIds.length) return;
        const found = new Set(await this.repository.findAssignableUsers(userIds, workGroupFk));
        const invalid = userIds.filter(id => !found.has(id));
        if (!invalid.length) return;
        throw new AppError(`Responsável inválido (usuário ${invalid.map(id => `#${id}`).join(', ')}): escolha usuários ativos do grupo de trabalho da auditoria no GAPP.`, 400, {
            code: ACCESS_ERROR.INVALID_ASSIGNEE, details: { user_ids: invalid },
        });
    }

    /**
     * @private Ativos dos filtros (sem lista: busca um a mais que o teto para
     * saber se estourou). Veículo não é auditado: some da seleção automática e
     * é recusado na lista escolhida.
     */
    async _activesForAudit({ filters, active_ids: activeIds }, gappUser) {
        const rows = await this.repository.findActivesForAudit({
            scope: filters,
            workGroupFk: gappUser.work_group_fk,
            activeIds,
            limit: activeIds ? activeIds.length : MAX_ACTIVES_PER_AUDIT + 1,
            ...(activeIds ? {} : { excludeVehicles: true }),
        });
        if (activeIds) {
            assertChosenFound(rows, activeIds);
            assertNoVehicleChosen(rows);
        } else assertAutoSelection(rows);
        return rows;
    }

    // ─── Consulta / histórico ───────────────────────────────────────

    /** O escopo nunca vem da query: sai do usuário autenticado (`_viewScope`). */
    async listAudits(filters, currentUser) {
        const scope = await this._viewScope(currentUser);
        const { work_group_fk: _group, involved_user_id: _involved, ...screenFilters } = filters ?? {};
        const result = await this.repository.list({ ...screenFilters, ...scope });
        const now = this.now();
        return { ...result, items: await this._withAssignees(result.items.map(audit => present(audit, now, currentUser))) };
    }

    /** @private Responsáveis (nome e foto) de cada auditoria — uma consulta para a página inteira. */
    async _withAssignees(audits) {
        if (!audits.length) return audits;
        const users = await this.repository.findAuditUsers(audits.map(audit => audit.audit_id));
        return audits.map(audit => ({
            ...audit,
            assignees: users.filter(row => Number(row.audit_id_fk) === Number(audit.audit_id))
                .map(({ user_id, name, file_id }) => ({ user_id, name, file_id })),
        }));
    }

    /**
     * Cabeçalho + responsáveis + initial_data + final_data + conferências.
     * Aberta: conferências da temporária. Encerrada: do `final_data`
     * (a temporária foi limpa), no mesmo formato.
     */
    async getAuditById(auditId, currentUser) {
        const audit = await this._getVisibleAudit(auditId, currentUser);
        const items = isClosed(audit.status_audit)
            ? await this._closedItems(audit)
            : await this.repository.listItems(audit.audit_id);
        const [header] = await this._withAssignees([present(audit, this.now(), currentUser)]);
        return { ...header, items };
    }

    /** @private Conferências do final_data; nomes faltantes (formato antigo) são resolvidos no gapp_user. */
    async _closedItems(audit) {
        const items = itemsFromFinalData(audit.audit_id, audit.final_data);
        const missing = [...new Set(items
            .filter(item => item.user_register_id_fk != null && !item.user_register_name)
            .map(item => Number(item.user_register_id_fk)))];
        if (!missing.length) return items;

        const names = new Map((await this.repository.findUserNames(missing)).map(row => [Number(row.user_id), row.name]));
        return items.map(item => (item.user_register_name || item.user_register_id_fk == null
            ? item
            : { ...item, user_register_name: names.get(Number(item.user_register_id_fk)) ?? null }));
    }

    // ─── Etapa 3 — Revisão ──────────────────────────────────────────

    /** Previstos, conferidos, pendentes, divergências e resumos de conservação e ciclo de vida. */
    async getReview(auditId, currentUser) {
        const audit = await this._getVisibleAudit(auditId, currentUser);

        // Finalizada/cancelada: a revisão é o que foi consolidado no fechamento.
        if (isClosed(audit.status_audit)) {
            return { audit_id: audit.audit_id, status_audit: audit.status_audit, status_label: AUDIT_STATUS_LABEL[audit.status_audit], ...audit.final_data };
        }

        const items = await this.repository.listItems(audit.audit_id);
        const history = await this.repository.findIdentifierHistory(audit.audit_id, identifierPairs(items));
        return {
            audit_id: audit.audit_id,
            status_audit: audit.status_audit,
            status_label: AUDIT_STATUS_LABEL[audit.status_audit],
            ...buildReview(audit.initial_data, items, history),
        };
    }

    // ─── Etapa 2 — Conferência ──────────────────────────────────────

    /** Registra a conferência de um ativo previsto (uma por ativo por auditoria). */
    async registerItem(auditId, data, currentUser) {
        return this._saveItem(auditId, data, currentUser, { isUpdate: false });
    }

    /** Edita a conferência já registrada. Campos não enviados mantêm o valor atual. */
    async updateItem(auditId, activeId, data, currentUser) {
        return this._saveItem(auditId, { ...data, active_id_fk: Number(activeId) }, currentUser, { isUpdate: true });
    }

    /** @private */
    async _saveItem(auditId, data, currentUser, { isUpdate }) {
        const audit = await this._getScopedAudit(auditId, currentUser);
        assertCanRegister(audit, currentUser);
        const activeId = Number(data.active_id_fk);

        const expected = (audit.initial_data?.assets ?? []).some(asset => Number(asset.active_id) === activeId);
        if (!expected) {
            throw new AppError('Este ativo não faz parte da auditoria.', 400, { code: 'GAPP_AUDIT_ACTIVE_NOT_EXPECTED' });
        }

        const events = await this.repository.runLocked(audit.audit_id, async tx => {
            if (!tx.audit) throw new AppError('Auditoria não encontrada.', 404);
            this._assertEditable(tx.audit.status_audit);
            const recountLock = recountLockMessage(tx.audit, activeId);
            if (recountLock) throw new AppError(recountLock, 409, { code: 'GAPP_AUDIT_RECOUNT_LOCKED' });

            const current = await tx.findItem(activeId);
            if (!isUpdate && current) {
                throw new AppError('Este ativo já foi conferido nesta auditoria, possivelmente por outra pessoa agora há pouco. Atualize a tela e edite a conferência existente.', 409, { code: 'GAPP_AUDIT_ITEM_DUPLICATED' });
            }
            if (isUpdate && !current) {
                throw new AppError('Conferência não encontrada para este ativo.', 404);
            }

            const merged = isUpdate ? mergeItem(current, data) : data;

            const { value, error } = normalizeRegistration(merged);
            if (error) throw new AppError(error, 400);
            if (value.identifier_type !== IDENTIFIER_TYPE.SEM_IDENTIFICACAO) {
                // Basta estar cadastrado: a edição de uma conferência antiga mantém o tipo mesmo desativado.
                assertUsableType(await this.typeRepository.findByCode(value.identifier_type), value.identifier_type, { requireActive: false });
            }

            if (value.is_transfer) await this._resolveTransfer(tx, activeId, current, value);

            if (value.identifier_value != null) {
                const other = await tx.findItemByIdentifier(value.identifier_type, value.identifier_value, activeId);
                if (other) throw identifierInUseError(other, tx.audit.audit_id);
            }

            const payload = { ...value, active_id_fk: activeId, user_register_id_fk: currentUser.id };
            if (isUpdate) await tx.updateItem(payload);
            else await tx.insertItem(payload);
            const transitions = await this._advanceStatus(tx);
            const kinds = transitions.length ? [UPDATE_KIND.ITEM, UPDATE_KIND.STATUS] : [UPDATE_KIND.ITEM];
            return this.events.record(tx, { actor: currentUser, transitions, kinds, activeId });
        });
        await this.events.publish(events);

        return this.getAuditById(audit.audit_id, currentUser);
    }

    /**
     * @private Depois de gravar uma conferência: ABERTA → EM ANDAMENTO e, sem
     * nenhum ativo pendente, EM ANDAMENTO → EM VALIDAÇÃO.
     * @returns {Promise<Array<{ from: number, to: number }>>} transições feitas (para os avisos)
     */
    async _advanceStatus(tx) {
        const transitions = [];
        const move = async (from, to) => {
            const { updated } = await tx.updateStatus(from, to);
            if (updated) transitions.push({ from, to });
        };
        if (Number(tx.audit.status_audit) === AUDIT_STATUS.OPEN) await move(AUDIT_STATUS.OPEN, AUDIT_STATUS.IN_PROGRESS);
        if (!hasPendingAssets(tx.audit.initial_data, await tx.listItems())) await move(AUDIT_STATUS.IN_PROGRESS, AUDIT_STATUS.VALIDATING);
        return transitions;
    }

    /**
     * @private Completa a transferência em `value` (mutando-o):
     * - setor de destino existe (ele já diz empresa e unidade);
     * - origem = setor do ativo em gapp_active.used_in (mantém a já gravada numa edição);
     * - destino precisa ser diferente da origem.
     */
    async _resolveTransfer(tx, activeId, current, value) {
        const refs = await tx.findRefs({ dep_id_fk: value.transfer_dep_id_fk });
        const destinationError = validateTransferDestination(value, refs);
        if (destinationError) throw new AppError(destinationError, 400, { code: 'GAPP_AUDIT_INVALID_TRANSFER' });
        value.transfer_origin_dep_id_fk = await this._transferOrigin(tx, activeId, current);

        if (isSameDepartment(value.transfer_dep_id_fk, value.transfer_origin_dep_id_fk)) {
            throw new AppError('O setor de destino é o mesmo em que o ativo já está.', 400, {
                code: 'GAPP_AUDIT_INVALID_TRANSFER',
            });
        }
    }

    /** @private Setor de origem: o já gravado numa transferência existente; senão, `gapp_active.used_in`. */
    async _transferOrigin(tx, activeId, current) {
        if (current && Number(current.is_transfer) === 1) return current.transfer_origin_dep_id_fk ?? null;
        const origin = await tx.findActiveLocation(activeId);
        if (!origin) throw new AppError('Ativo não encontrado no cadastro.', 404);
        return origin.used_in ?? null;
    }

    // ─── Etapa 4 — Finalização ──────────────────────────────────────

    /**
     * @private Encerra na transação: grava final_data, relê e confere contra a
     * temporária, e só então a limpa. Qualquer falha desfaz tudo (ROLLBACK) —
     * as conferências continuam na temporária e a auditoria continua aberta.
     */
    async _closeAndClear(tx, { finalData, userId, status, items }) {
        const { updated } = await tx.closeAudit({ finalData, userId, status });
        if (!updated) {
            const action = status === AUDIT_STATUS.FINISHED ? 'finalização' : 'cancelamento';
            throw new AppError(`Status da auditoria não permite ${action}.`, 409, { code: 'GAPP_AUDIT_LOCKED' });
        }

        const saved = await tx.getFinalData();
        const problems = verifyFinalData(saved, items);
        if (problems.length) {
            throw new AppError('Os dados consolidados não conferem com as conferências registradas. Nada foi alterado.', 500, {
                code: 'GAPP_AUDIT_FINAL_DATA_MISMATCH',
                details: { problems },
            });
        }

        const { deleted } = await tx.deleteItems();
        if (deleted !== items.length) {
            throw new AppError('Quantidade de conferências apagadas diferente da consolidada. Nada foi alterado.', 500, {
                code: 'GAPP_AUDIT_CLEANUP_MISMATCH',
                details: { expected: items.length, deleted },
            });
        }
    }

    /**
     * Consolida as conferências em `final_data`, fecha a auditoria e limpa a
     * temporária (transacional). Só EM VALIDAÇÃO (nenhum ativo pendente); as
     * rodadas de recontagem vão em `final_data.recounts`. Conflitos com auditorias
     * anteriores entram como divergência; identificador repetido dentro da
     * auditoria impede a finalização. Corrige SEMPRE o cadastro dos ativos com
     * o que foi encontrado, na MESMA transação, e registra em `final_data.corrections`
     * (o `apply_corrections` do corpo, se vier de um front antigo, é ignorado).
     */
    async finishAudit(auditId, _data, currentUser) {
        const audit = await this._getScopedAudit(auditId, currentUser);
        assertRequester(audit, currentUser, 'finalizá-la');

        const events = await this.repository.runLocked(audit.audit_id, async tx => {
            if (!tx.audit) throw new AppError('Auditoria não encontrada.', 404);
            this._assertValidating(tx.audit.status_audit);
            const items = await tx.listItems();
            assertNoDuplicates(items);

            const history = await tx.findIdentifierHistory(identifierPairs(items));
            const finalData = buildFinalData(audit.audit_id, tx.audit.initial_data, items, history);
            if (recountsOf(tx.audit).length) finalData.recounts = recountsOf(tx.audit);
            const corrections = buildCorrections(items, tx.audit.initial_data?.assets);
            // Grupo da auditoria (de quem abriu) — o SYSTEM_OWNER pode finalizar a de outro grupo
            finalData.corrections = { applied: true, ...await tx.applyCorrections({ ...corrections, workGroupFk: audit.work_group_fk }) };
            await this._closeAndClear(tx, { finalData, userId: currentUser.id, status: AUDIT_STATUS.FINISHED, items });
            return this._statusEvents(tx, currentUser, AUDIT_STATUS.FINISHED);
        });
        await this.events.publish(events);

        return this.getAuditById(audit.audit_id, currentUser);
    }

    /**
     * Cancela a auditoria. As conferências já feitas ficam no `final_data`
     * (rastreabilidade) e a temporária é limpa, como na finalização.
     */
    async cancelAudit(auditId, data, currentUser) {
        const audit = await this._getScopedAudit(auditId, currentUser);
        assertRequester(audit, currentUser, 'cancelá-la');

        const events = await this.repository.runLocked(audit.audit_id, async tx => {
            if (!tx.audit) throw new AppError('Auditoria não encontrada.', 404);
            this._assertActive(tx.audit.status_audit);

            const items = await tx.listItems();
            const finalData = buildCanceledData(audit.audit_id, tx.audit.initial_data, items, data?.reason);
            if (recountsOf(tx.audit).length) finalData.recounts = recountsOf(tx.audit);

            await this._closeAndClear(tx, { finalData, userId: currentUser.id, status: AUDIT_STATUS.CANCELED, items });
            return this._statusEvents(tx, currentUser, AUDIT_STATUS.CANCELED);
        });
        await this.events.publish(events);

        return this.getAuditById(audit.audit_id, currentUser);
    }

    /** @private Aviso e atualização de uma mudança de status feita nesta transação. */
    _statusEvents(tx, actor, to) {
        const transitions = [{ from: Number(tx.audit.status_audit), to }];
        return this.events.record(tx, { actor, transitions, kinds: [UPDATE_KIND.STATUS] });
    }
}

module.exports = { GappActiveAuditUseCases };
