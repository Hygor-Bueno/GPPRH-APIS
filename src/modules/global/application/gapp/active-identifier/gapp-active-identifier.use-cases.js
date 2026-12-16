/**
 * @fileoverview Casos de uso — identificadores do ativo GAPP, na tabela
 * `gapp_active_identifiers`. Os tipos vêm de `gapp_identifier_type`.
 *
 * - Só ativos do grupo do usuário autenticado; um tipo + valor, um único ativo.
 * - Cadastro novo só com tipo cadastrado e ativo (`identifier-type.rules`).
 * - Cada ativo tem no máximo um principal, de qualquer tipo
 *   (`identifier-primary.rules`): o primeiro cadastrado (ou o marcado) é o
 *   principal; saindo o principal, o mais antigo que restar assume.
 * - Ativo que não é veículo não fica sem identificador: o último não se
 *   remove (`identifier-required.rules`).
 *
 * @module modules/global/application/gapp/active-identifier/gapp-active-identifier.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { MAX_BATCH } = require('../../../domain/gapp/active-batch.rules');
const { assertCanRemoveLast } = require('../../../domain/gapp/active-identifier/identifier-required.rules');
const { oldestIdentifier, hasPrimary, newAssetPrimaryIndex } = require('../../../domain/gapp/active-identifier/identifier-primary.rules');
const { normalizeTypeCode, assertUsableType } = require('../../../domain/gapp/active-identifier/identifier-type.rules');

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
 * Formato do código do tipo e valor sem espaços nas pontas. Se o tipo existe
 * (e o flag de principal) quem confere é o use-case, no banco (`withType`).
 * @returns {{ value?: { type: string, value: string, isPrimary: boolean }, error?: string }}
 */
function normalizeIdentifier(data = {}) {
    const type = normalizeTypeCode(data.identifier_type);
    if (type.error) return { error: `Tipo de identificador inválido: ${type.error}` };
    const value = String(data.identifier_value ?? '').trim();
    if (!value) return { error: 'Informe o valor do identificador.' };
    if (value.length > MAX_IDENTIFIER_LENGTH) {
        return { error: `O identificador deve ter no máximo ${MAX_IDENTIFIER_LENGTH} caracteres.` };
    }
    const isPrimary = data.is_primary === true || Number(data.is_primary) === 1;
    return { value: { type: type.value, value, isPrimary } };
}

/**
 * Confere no banco o tipo do item normalizado.
 * @param {import('../identifier-type/ports/identifier-type-repository.port').IdentifierTypeRepositoryPort} typeRepository
 * @throws {AppError} 400 tipo não cadastrado (ou desativado, com `requireActive`)
 */
async function checkType(typeRepository, item, { requireActive = true } = {}) {
    assertUsableType(await typeRepository.findByCode(item.type), item.type, { requireActive });
}

class GappActiveIdentifierUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/active-identifier-repository.port').ActiveIdentifierRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     * @param {import('../identifier-type/ports/identifier-type-repository.port').IdentifierTypeRepositoryPort} deps.typeRepository
     */
    constructor({ repository, userRepository, typeRepository }) {
        this.repository = repository;
        this.userRepository = userRepository;
        this.typeRepository = typeRepository;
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
        for (const item of items) await checkType(this.typeRepository, item);
        for (const item of items) await this._assertAvailable(0, item);
        return items;
    }

    /** Grava a lista já validada no ativo recém-criado; principal = o marcado, ou o primeiro. */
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

    /** Cadastra e devolve a lista atualizada; vira o principal se pedir ou se o ativo ainda não tem um. */
    async create(activeId, data, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        const { value, error } = normalizeIdentifier(data);
        if (error) throw new AppError(error, 400);
        await checkType(this.typeRepository, value);
        await this._assertAvailable(id, value);

        const current = await this.repository.listByActive(id);
        const { insertId } = await this.repository.insert(id, value.type, value.value);
        if (value.isPrimary || !hasPrimary(current)) await this.repository.setPrimary(insertId, id);
        return this.repository.listByActive(id);
    }

    async setPrimary(activeId, identifierId, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        const identifier = await this.repository.findById(Number(identifierId), id);
        if (!identifier) throw new AppError('Identificador não encontrado.', 404);
        await this.repository.setPrimary(identifier.identifier_id, id);
        return this.repository.listByActive(id);
    }

    /** Remove; se era o principal, o mais antigo que sobrou assume. O último identificador só sai de veículo. */
    async remove(activeId, identifierId, currentUser) {
        const id = await this._scopedActiveId(activeId, currentUser);
        const current = await this.repository.listByActive(id);
        const target = current.find(row => Number(row.identifier_id) === Number(identifierId));
        if (current.length === 1 && target) assertCanRemoveLast(await this.repository.findActiveKind(id));
        const { deleted } = await this.repository.delete(Number(identifierId), id);
        if (!deleted) throw new AppError('Identificador não encontrado.', 404);

        const remaining = await this.repository.listByActive(id);
        const successor = hasPrimary(remaining) ? null : oldestIdentifier(remaining);
        if (!successor) return remaining;
        await this.repository.setPrimary(successor.identifier_id, id);
        return this.repository.listByActive(id);
    }
}

module.exports = { GappActiveIdentifierUseCases, normalizeIdentifier, normalizeIdentifierList, checkType };
