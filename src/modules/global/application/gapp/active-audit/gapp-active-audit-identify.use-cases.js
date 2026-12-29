/**
 * @fileoverview Casos de uso — conferência pelo identificador (GAPP).
 *
 * O auditor não escolhe o ativo nem o tipo: informa (ou lê no QR / código de
 * barras) só o número, procurado em `gapp_active_identifiers` em qualquer tipo.
 * `identify` diz qual é o ativo e se ele faz parte da auditoria. Se o número
 * aponta para mais de um ativo, devolve `{ candidates }` e a tela pede para
 * escolher (`audit-identify.rules`).
 *
 * - A auditoria é a do grupo do usuário (`_scope`), mas a BUSCA do ativo não
 *   filtra grupo: na conferência acha-se o ativo de qualquer grupo/setor, para
 *   o auditor saber o que tem em mãos. O grupo continua valendo no cadastro de
 *   ativos e na abertura da auditoria.
 * - Ativo fora da auditoria só é mostrado: não existe mais inclusão de "não
 *   previsto". Auditorias antigas com não previstos seguem como estão.
 * - Veículo não é auditado: fora da lista, identificar um veículo é recusado
 *   (409); o que já estava na lista segue.
 *
 * @module modules/global/application/gapp/active-audit/gapp-active-audit-identify.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { checkType } = require('../active-identifier/gapp-active-identifier.use-cases');
const { toSnapshotAsset } = require('../../../domain/gapp/active-audit/active-audit.rules');
const { assertAuditable, isVehicle } = require('../../../domain/gapp/active-identifier/identifier-required.rules');
const { normalizeIdentifyRead, uniqueByAsset, toCandidate } = require('../../../domain/gapp/active-audit/audit-identify.rules');
const { isSystemOwner, writeScope } = require('../../../domain/gapp/active-audit/audit-access.rules');

const parseJson = value => (typeof value === 'string' ? JSON.parse(value) : value ?? null);

const findInAudit = (initialData, activeId) =>
    (initialData?.assets ?? []).find(asset => Number(asset.active_id) === Number(activeId)) ?? null;

class GappActiveAuditIdentifyUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/active-audit-repository.port').ActiveAuditRepositoryPort} deps.repository
     * @param {import('../active-identifier/ports/active-identifier-repository.port').ActiveIdentifierRepositoryPort} deps.identifierRepository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     * @param {import('../identifier-type/ports/identifier-type-repository.port').IdentifierTypeRepositoryPort} deps.typeRepository
     */
    constructor({ repository, identifierRepository, userRepository, typeRepository }) {
        this.repository = repository;
        this.identifierRepository = identifierRepository;
        this.userRepository = userRepository;
        this.typeRepository = typeRepository;
    }

    /** @private Auditoria do grupo do usuário (SYSTEM_OWNER: qualquer uma), ou 404. */
    async _scope(auditId, currentUser) {
        const owner = isSystemOwner(currentUser);
        const gappUser = owner ? null : await this.userRepository.findAuthByAccessCode(currentUser?.id);
        if (!owner && !gappUser) throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        // SYSTEM_OWNER confere em qualquer auditoria; os demais, na do grupo
        const audit = await this.repository.findById(Number(auditId), writeScope(currentUser, gappUser));
        if (!audit) throw new AppError('Auditoria não encontrada.', 404);
        return audit;
    }

    /**
     * Ativo(s) do número e se cada um está na auditoria. Um ativo: a resposta
     * de sempre; mais de um: `{ candidates }` para o auditor escolher.
     * @returns {Promise<IdentifyCandidate | { candidates: IdentifyCandidate[] }>}
     * @typedef {{ in_audit: boolean, asset: object, identifier: { identifier_type: string, identifier_value: string } }} IdentifyCandidate
     */
    async identify(auditId, data, currentUser) {
        const audit = await this._scope(auditId, currentUser);
        const read = await this._read(data);
        const owners = await this.identifierRepository.findAllByValue(read.value, read.type);
        if (!owners.length) {
            throw new AppError('Identificador não cadastrado em nenhum ativo. Cadastre-o no formulário do ativo.', 404, { code: 'GAPP_AUDIT_IDENTIFIER_UNKNOWN' });
        }
        const candidates = await this._candidates(audit, uniqueByAsset(owners));
        return candidates.length === 1 ? candidates[0] : { candidates };
    }

    /**
     * Cadastro atual de um ativo PREVISTO, para o formulário da conferência
     * (itens adicionais, condição e ciclo de vida). Pela auditoria, não pela
     * Gestão de Ativos: o SYSTEM_OWNER confere auditoria de outro grupo, e a
     * consulta de ativo é presa ao grupo de quem pede.
     * @throws {AppError} 404 fora da auditoria ou apagado do cadastro
     */
    async getAsset(auditId, activeId, currentUser) {
        const audit = await this._scope(auditId, currentUser);
        const id = Number(activeId);
        const [row] = findInAudit(audit.initial_data, id)
            ? await this.repository.findActivesForAudit({ scope: {}, workGroupFk: null, activeIds: [id], limit: 1 })
            : [];
        if (!row) throw new AppError('Ativo não encontrado nesta auditoria.', 404, { code: 'GAPP_AUDIT_ACTIVE_NOT_FOUND' });
        const { asset_condition, lifecycle_status } = row;
        return { active_id: id, asset_condition, lifecycle_status, list_items: parseJson(row.list_items) };
    }

    /** @private Número (obrigatório) e tipo (opcional; desativado ainda identifica o que já existe). */
    async _read(data) {
        const { value, error } = normalizeIdentifyRead(data);
        if (error) throw new AppError(error, 400);
        if (value.type) await checkType(this.typeRepository, value, { requireActive: false });
        return value;
    }

    /**
     * @private Previstos vêm da fotografia da abertura; os demais, do cadastro,
     * de qualquer grupo (`workGroupFk: null`), sem veículo. Sem nenhum
     * utilizável: veículo 409; ativo apagado do cadastro 404.
     */
    async _candidates(audit, owners) {
        const planned = owners.filter(owner => findInAudit(audit.initial_data, owner.active_id_fk));
        const outsideIds = owners.filter(owner => !planned.includes(owner)).map(owner => Number(owner.active_id_fk));
        const rows = outsideIds.length
            ? await this.repository.findActivesForAudit({ scope: {}, workGroupFk: null, activeIds: outsideIds, limit: outsideIds.length })
            : [];
        const ownerOf = row => owners.find(owner => Number(owner.active_id_fk) === Number(row.active_id));
        const list = [
            ...planned.map(owner => toCandidate(owner, findInAudit(audit.initial_data, owner.active_id_fk), true)),
            ...rows.filter(row => !isVehicle(row) && ownerOf(row)).map(row => toCandidate(ownerOf(row), toSnapshotAsset(row), false)),
        ];
        if (list.length) return list;
        if (rows[0]) assertAuditable(rows[0]);
        throw new AppError('O ativo deste identificador não foi encontrado no cadastro.', 404, { code: 'GAPP_AUDIT_ACTIVE_NOT_FOUND' });
    }
}

module.exports = { GappActiveAuditIdentifyUseCases };
