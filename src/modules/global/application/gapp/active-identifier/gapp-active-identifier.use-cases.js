/**
 * @fileoverview Casos de uso — identificadores do ativo GAPP (patrimônio e
 * número de série), na tabela `gapp_active_identifiers`.
 *
 * - Só ativos do `work_group_fk` do usuário autenticado (nunca do body).
 * - Um identificador (tipo + valor) pertence a um único ativo.
 * - Cada ativo tem no máximo um principal, e ele é sempre número de série
 *   (`identifier-primary.rules`): o número de série do cadastro já nasce
 *   principal; patrimônio nunca é principal; saindo o principal, o número de
 *   série mais antigo que restar assume.
 * - Ativo que não é veículo não fica sem identificador nem sem número de série:
 *   o último identificador e o último número de série não se removem
 *   (`identifier-required.rules`, `identifier-primary.rules`).
 *
 * @module modules/global/application/gapp/active-identifier/gapp-active-identifier.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { MAX_BATCH } = require('../../../domain/gapp/active-batch.rules');
const { assertCanRemoveLast, isVehicle } = require('../../../domain/gapp/active-identifier/identifier-required.rules');
const {
    isSerial, oldestSerial, hasSerialPrimary, assertCanBePrimary, newAssetPrimaryIndex, assertCanRemoveSerial,
    needsSerialFirst, assertSerialFirst,
} = require('../../../domain/gapp/active-identifier/identifier-primary.rules');

const IDENTIFIER_TYPES = Object.freeze(['PATRIMONIO', 'SERIAL']);
const MAX_IDENTIFIER_LENGTH = 150;
/** Teto de identificadores no cadastro: o lote manda um por ativo, até o teto do lote. */
const MAX_IDENTIFIERS_ON_CREATE = MAX_BATCH;

const identifierKey = ({ type, value }) => `${type}|${value.toUpperCase()}`;

/** Lista do cadastro do ativo novo: cada item válido e nenhum repetido entre si. */
function normalizeIdentifierList(list) {
    if (!Array.isArray(list)) return { error: "O campo 'identifiers' deve ser uma lista." };
    if (list.length > MAX_IDENTIFIERS_ON_CREATE) return { error: `Envie no máximo ${MAX_IDENTIFIERS_ON_CREATE} identificadores.` };
    const items = [];
    for (const raw of list) {
        const { value, error } = normalizeIdentifier(raw);
        if (error) return { error };
        if (items.some(item => identifierKey(item) === identifierKey(value))) return { error: `Identificador repetido na lista: ${value.value}.` };
        items.push(value);
    }
    return { items };
}

/**
 * Tipo da lista e valor sem espaços nas pontas.
 * @returns {{ value?: { type: string, value: string, isPrimary: boolean }, error?: string }}
 */
function normalizeIdentifier(data = {}) {
    if (!IDENTIFIER_TYPES.includes(data.identifier_type)) {
        return { error: "O campo 'identifier_type' deve ser PATRIMONIO (patrimônio) ou SERIAL (número de série)." };
    }
    const value = String(data.identifier_value ?? '').trim();
    if (!value) return { error: `Informe o número de ${data.identifier_type === 'SERIAL' ? 'série' : 'patrimônio'}.` };
    if (value.length > MAX_IDENTIFIER_LENGTH) {
        return { error: `O identificador deve ter no máximo ${MAX_IDENTIFIER_LENGTH} caracteres.` };
    }
    const isPrimary = data.is_primary === true || Number(data.is_primary) === 1;
    return { value: { type: data.identifier_type, value, isPrimary } };
}

class GappActiveIdentifierUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/active-identifier-repository.port').ActiveIdentifierRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     */
    constructor({ repository, userRepository }) {
        this.repository = repository;
        this.userRepository = userRepository;
    }

    /** @private 404 se o usuário não está no GAPP ou o ativo não é do grupo dele. */
    async _scopedActiveId(activeId, currentUser) {
        const gappUser = await this.userRepository.findAuthByAccessCode(currentUser?.id);
        if (!gappUser) throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        const id = Number(activeId);
        if (!(await this.repository.activeInGroup(id, gappUser.work_group_fk))) throw new AppError('Ativo não encontrado', 404);
        return id;
    }

    /** @private 409 quando o tipo + valor já pertence a outro ativo (ou já está neste). */
    async _assertAvailable(activeId, { type, value }) {
        const owner = await this.repository.findByValue(type, value);
        if (!owner) return;
        const sameAsset = Number(owner.active_id_fk) === activeId;
        throw new AppError(sameAsset ? 'Este identificador já está cadastrado neste ativo.' : `Este identificador já está cadastrado no ativo #${owner.active_id_fk}.`, 409, {
            code: 'GAPP_ACTIVE_IDENTIFIER_IN_USE',
            details: { active_id: owner.active_id_fk },
        });
    }

    /**
     * Cadastro do ativo novo: valida a lista ANTES de gravar o ativo, para uma
     * recusa (formato, repetido, já usado em outro ativo) não deixar ativo criado.
     * @returns {Promise<object[]>} itens prontos para `addToNewAsset`
     */
    async prepareForNewAsset(list) {
        if (list == null) return [];
        const { items, error } = normalizeIdentifierList(list);
        if (error) throw new AppError(error, 400);
        newAssetPrimaryIndex(items); // patrimônio marcado como principal: 400
        for (const item of items) await this._assertAvailable(0, item);
        return items;
    }

    /** Grava a lista já validada no ativo recém-criado; principal = o número de série marcado, ou o primeiro número de série. */
    async addToNewAsset(activeId, items) {
        if (!items.length) return;
        const primary = newAssetPrimaryIndex(items);
        const ids = [];
        for (const item of items) ids.push((await this.repository.insert(activeId, item.type, item.value)).insertId);
        if (primary >= 0) await this.repository.setPrimary(ids[primary], activeId);
    }

    /** Quantos identificadores o ativo tem (uso interno: o escopo já foi conferido por quem chama). */
    async countForActive(activeId) {
        return (await this.repository.listByActive(Number(activeId))).length;
    }

    async list(activeId, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        return this.repository.listByActive(id);
    }

    /**
     * Cadastra e devolve a lista atualizada. Número de série vira o principal
     * se pedir ou se o ativo ainda não tem um número de série como principal;
     * patrimônio nunca (pedir é 409). Ativo sem número de série (anterior à
     * regra) só aceita número de série até ter um (veículo livre).
     */
    async create(activeId, data, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        const { value, error } = normalizeIdentifier(data);
        if (error) throw new AppError(error, 400);
        if (value.isPrimary) assertCanBePrimary(value);
        await this._assertAvailable(id, value);

        const current = await this.repository.listByActive(id);
        if (needsSerialFirst(current, value)) assertSerialFirst(current, value, isVehicle(await this.repository.findActiveKind(id)));
        const { insertId } = await this.repository.insert(id, value.type, value.value);
        if (isSerial(value) && (value.isPrimary || !hasSerialPrimary(current))) await this.repository.setPrimary(insertId, id);
        return this.repository.listByActive(id);
    }

    async setPrimary(activeId, identifierId, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        const identifier = await this.repository.findById(Number(identifierId), id);
        if (!identifier) throw new AppError('Identificador não encontrado.', 404);
        assertCanBePrimary(identifier);
        await this.repository.setPrimary(identifier.identifier_id, id);
        return this.repository.listByActive(id);
    }

    /**
     * Remove; se era o principal, o número de série mais antigo que sobrou
     * assume (sem nenhum, o ativo fica sem principal). O último identificador e
     * o último número de série só saem de veículo.
     */
    async remove(activeId, identifierId, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        const current = await this.repository.listByActive(id);
        const target = current.find(row => Number(row.identifier_id) === Number(identifierId));
        const isLast = current.length === 1 && Boolean(target);
        const lastSerial = isSerial(target) && current.filter(isSerial).length === 1;
        if (isLast || lastSerial) {
            const kind = await this.repository.findActiveKind(id);
            if (isLast) assertCanRemoveLast(kind);
            assertCanRemoveSerial(current, target, isVehicle(kind));
        }
        const { deleted } = await this.repository.delete(Number(identifierId), id);
        if (!deleted) throw new AppError('Identificador não encontrado.', 404);

        const remaining = await this.repository.listByActive(id);
        const successor = remaining.some(row => Number(row.is_primary) === 1) ? null : oldestSerial(remaining);
        if (!successor) return remaining;
        await this.repository.setPrimary(successor.identifier_id, id);
        return this.repository.listByActive(id);
    }
}

module.exports = { GappActiveIdentifierUseCases, normalizeIdentifier, normalizeIdentifierList, IDENTIFIER_TYPES };
