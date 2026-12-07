/**
 * @fileoverview Casos de uso — Ativos GAPP.
 *
 * `user_id_fk`/`work_group_fk` nunca vêm do body/query — são sempre
 * resolvidos a partir do usuário autenticado via `userRepository`.
 *
 * @module modules/global/application/gapp/active/gapp-active.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { batchQuantity, batchError, batchWarning } = require('../../../domain/gapp/active-batch.rules');
const { pickAssetState } = require('../../../domain/gapp/asset-state.rules');
const { assertStatusChange } = require('../../../domain/gapp/active-status.rules');
const {
    REQUIRED_CODE, isStatusOnlyPayload, newAssetIdentifierError, assertEditHasIdentifier,
} = require('../../../domain/gapp/active-identifier/identifier-required.rules');

/** Ativos do lote cujo identificador não foi gravado (o ativo ficou). */
const identifiersWarning = failed => (failed.length
    ? { identifiers_warning: `Os identificadores dos ativos ${failed.map(id => `#${id}`).join(', ')} não foram gravados. Cadastre-os editando cada ativo.` }
    : {});

class GappActiveUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/active-repository.port').ActiveRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     * @param {import('../ports/gapp-insurance-repository.port').GappInsuranceRepositoryPort} deps.insuranceRepository
     * @param {import('../active-identifier/gapp-active-identifier.use-cases').GappActiveIdentifierUseCases} [deps.identifierUseCases]
     *        identificadores enviados junto com o cadastro do ativo novo (`identifiers`)
     * @param {import('../asset-term/gapp-asset-term.use-cases').GappAssetTermUseCases} [deps.termUseCases]
     *        colaboradores vinculados sem termo no cadastro do ativo novo (`assignees`)
     */
    constructor({ repository, userRepository, insuranceRepository, identifierUseCases, termUseCases }) {
        this.repository = repository;
        this.userRepository = userRepository;
        this.insuranceRepository = insuranceRepository;
        this.identifierUseCases = identifierUseCases;
        this.termUseCases = termUseCases;
    }

    /**
     * Grava o ativo. No cadastro (sem `active_id`), os `identifiers` e os
     * `assignees` (colaboradores vinculados sem termo) do body são validados
     * ANTES e gravados DEPOIS (precisam do id). Se a gravação deles falhar com o
     * ativo já criado, o cadastro não é desfeito: volta 201 com
     * `identifiers_warning` / `assignees_warning`, para a tela não reenviar e
     * duplicar o ativo. No PUT, as duas listas são ignoradas.
     */
    async _persist(payload, data, userId) {
        const isNew = !data.active_id;
        const identifiers = isNew && this.identifierUseCases ? await this.identifierUseCases.prepareForNewAsset(data.identifiers) : [];
        const assignees = isNew && this.termUseCases ? this.termUseCases.prepareAssignees(data.assignees) : [];
        const { identifiers: _identifiers, assignees: _assignees, ...activePayload } = payload;
        const saved = await this.repository.saveActive(activePayload);
        return {
            ...saved,
            ...await this._afterCreate(saved.id, 'identifiers', identifiers, () => this.identifierUseCases.addToNewAsset(saved.id, identifiers)),
            ...await this._afterCreate(saved.id, 'assignees', assignees, () => this.termUseCases.addAssigneesToNewAsset(saved.id, assignees, userId)),
        };
    }

    /**
     * Grava uma lista dependente do ativo recém-criado; falha vira aviso.
     * @returns {Promise<object>} `{}` ou `{ <kind>_warning }`
     * @private
     */
    async _afterCreate(activeId, kind, items, write) {
        if (!items.length) return {};
        try {
            await write();
            return {};
        } catch (error) {
            const reason = error?.message || 'erro ao gravar';
            const what = kind === 'identifiers'
                ? 'os identificadores não foram gravados'
                : 'os colaboradores vinculados não foram gravados';
            const fix = kind === 'identifiers' ? 'Cadastre-os editando o ativo.' : 'Vincule-os editando o ativo.';
            return { [`${kind}_warning`]: `Ativo #${activeId} registrado, mas ${what} (${reason}). ${fix}` };
        }
    }

    /**
     * Lote (`quantity` > 1, só ativo sem tipo): grava um por vez. A procedure
     * tem a própria transação, então não dá para desfazer os anteriores se um
     * falhar no meio: os gravados ficam e a resposta traz `batch_warning`
     * (como o `identifiers_warning`), para a tela não reenviar e duplicar.
     * Falha no primeiro = erro normal, nada gravado.
     *
     * Identificadores: um por ativo, validados todos ANTES do primeiro (formato,
     * repetidos, já usados em outro ativo); o ativo i recebe o identificador i.
     */
    async _persistMany(payload, quantity, data) {
        const { quantity: _quantity, identifiers: _identifiers, assignees: _assignees, ...activePayload } = payload;
        const items = this.identifierUseCases ? await this.identifierUseCases.prepareForNewAsset(data.identifiers) : [];
        const ids = [];
        const failed = [];
        for (let index = 0; index < quantity; index += 1) {
            try {
                ids.push((await this.repository.saveActive(activePayload)).id);
            } catch (error) {
                if (!ids.length) throw error;
                const unused = items.slice(index).map(item => item.value);
                return { id: ids[0], ids, batch_warning: batchWarning(ids, quantity, error?.message || 'erro ao gravar', unused), ...identifiersWarning(failed) };
            }
            if (items[index] && !(await this._addBatchIdentifier(ids[index], items[index]))) failed.push(ids[index]);
        }
        return { id: ids[0], ids, ...identifiersWarning(failed) };
    }

    /** @private Grava o identificador do ativo do lote; falha não interrompe o lote. */
    async _addBatchIdentifier(activeId, item) {
        try {
            await this.identifierUseCases.addToNewAsset(activeId, [item]);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Regra do identificador obrigatório (exceto veículo), antes de gravar.
     * Cadastro: confere a lista do corpo. Edição completa: o ativo precisa já
     * ter um (a seção grava na hora). Ativar/desativar do menu: livre.
     * @private
     */
    async _assertIdentifierRule(data, isVehicle) {
        const vehicle = Number(isVehicle) === 1;
        if (!data.active_id) {
            const error = newAssetIdentifierError(data, vehicle);
            if (error) throw new AppError(error, 400, { code: REQUIRED_CODE });
            return;
        }
        if (vehicle || isStatusOnlyPayload(data) || !this.identifierUseCases) return;
        assertEditHasIdentifier(vehicle, await this.identifierUseCases.countForActive(Number(data.active_id)));
    }

    /**
     * @throws {AppError} 404 se o usuário autenticado não estiver no GAPP.
     */
    async _resolveGappUser(currentUser) {
        const gappUser = await this.userRepository.findAuthByAccessCode(currentUser?.id);
        if (!gappUser) {
            throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        }
        return gappUser;
    }

    /**
     * No update, `is_vehicle` é opcional: se o cliente não mandar, mantém o
     * valor atual do ativo em vez de assumir um default.
     */
    async save(data, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        const invalidBatch = batchError(data);
        if (invalidBatch) throw new AppError(invalidBatch, 400, { code: 'GAPP_ACTIVE_BATCH_INVALID' });

        let isVehicle = data.is_vehicle;
        if (data.active_id && isVehicle == null) {
            const current = await this.repository.findIsVehicleByActiveId(data.active_id, gappUser.work_group_fk);
            if (!current) throw new AppError('Ativo não encontrado', 404);
            isVehicle = current.is_vehicle;
        }

        // Ciclo de vida e condição não passam pela procedure: vão em `asset_state`.
        // O motivo da desativação não vai para a procedure: só carimba o histórico (`status_reason` abaixo).
        const { lifecycle_status: _lifecycle, asset_condition: _condition, status_reason: _reason, ...fields } = data;
        const payload = {
            ...fields,
            asset_state: pickAssetState(data),
            is_vehicle: isVehicle,
            user_id_fk: gappUser.user_id,
            work_group_fk: gappUser.work_group_fk
        };
        const isExists = await this.repository.findById(data.active_id, gappUser.work_group_fk)

        if (!data.status_active && !data.active_id) {
            throw new AppError("Não foi possivel realizar ação, o ativo esta desabilitado.", 400)
        }

        if (isExists && !isExists.status_active && !data.status_active) {
            throw new AppError("Não foi possivel realizar ação, o ativo esta desabilitado.", 400)
        }

        // Situação só muda pelo menu; desativar exige motivo, que vai para o histórico
        const statusReason = data.active_id ? assertStatusChange(isExists, data) : null;
        if (statusReason) payload.status_reason = statusReason;

        await this._assertIdentifierRule(data, isVehicle);
        const quantity = batchQuantity(data);
        if (quantity > 1) return this._persistMany(payload, quantity, data);
        const { quantity: _quantity, ...single } = payload;
        return this._persist(single, data, currentUser?.id);
    }

    /**
     * `work_group_fk` no filtro nunca vem da query string — é sempre o grupo
     * de trabalho do usuário autenticado.
     */
    async list(filters, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        const scopedFilters = { ...filters, work_group_fk: gappUser.work_group_fk };
        return this.repository.list(scopedFilters);
    }

    /**
     * Só retorna o ativo se pertencer ao work_group_fk do usuário autenticado.
     */
    async getById(id, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);

        const active = await this.repository.findById(id, gappUser.work_group_fk);
        if (!active) throw new AppError('Ativo não encontrado', 404);

        if (active.is_vehicle === 1) {
            const vehicle = await this.repository.findVehicleByActiveId(id);
            active.vehicle = vehicle || null;
        }

        active.insurance = await this.insuranceRepository.findActiveInsuranceByActiveId(active.active_id) || null;

        /** 
        * Realiza a busca pelo tipo, permitindo criar novas classes derivadas das existentes 
        */
        const typeId = await this.repository.findTypeActiveById(active.id_active_class_fk)

        if (typeId.active_type_id === 5) {
            const smartphone = await this.repository.findSmartphoneByActiveId(id)
            const numbers = smartphone.sim_biding_id_fk ? await this.repository.findNumbersById(smartphone.sim_biding_id_fk) : null;
            active.smartphone = { ...smartphone, numbers: numbers }
        }

        if (typeId.active_type_id === 11) {
            const sim = await this.repository.findSimByActiveId(id);
            active.sim = sim
        }

        return active;
    }
}

module.exports = { GappActiveUseCases };
