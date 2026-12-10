/**
 * @fileoverview Casos de uso das naturezas de ocorrência (`ocpp_natures`).
 *
 * - Sem exclusão: natureza sai de uso com `active = 0`. Ocorrências antigas
 *   continuam mostrando a natureza normalmente.
 * - `generates_bo` é informativo: diz se a natureza costuma gerar B.O., não
 *   obriga B.O. em ocorrência nenhuma.
 * - O autor sai sempre do usuário autenticado.
 *
 * @module modules/global/application/ocpp/nature/ocpp-nature.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { OcppErrorCode } = require('../../../domain/ocpp/ocpp.enums');
const { optionalText, toFlag } = require('../../../domain/ocpp/ocpp.rules');

class OcppNatureUseCases {
    /** @param {{ natures: import('../ports/ocpp-nature-repository.port').OcppNatureRepositoryPort }} deps */
    constructor({ natures }) {
        this.natures = natures;
    }

    /** `active`: `'1'`, `'0'` ou vazio (todas). */
    async list(filters = {}) {
        const active = filters.active === undefined || filters.active === '' ? null : toFlag(filters.active);
        return this.natures.list({ active, search: optionalText(filters.search) });
    }

    async get(id) {
        const nature = await this.natures.findById(Number(id));
        if (!nature) throw new AppError('Natureza não encontrada.', 404, { code: OcppErrorCode.NatureNotFound });
        return nature;
    }

    async create(input, actor) {
        const id = await this.natures.insert({
            title: String(input.title).trim(),
            description: String(input.description).trim(),
            generates_bo: toFlag(input.generates_bo),
            insurance_covered: toFlag(input.insurance_covered),
        }, actor.id);
        return this.get(id);
    }

    /** Edição parcial: o que não vier mantém o valor atual. */
    async update(id, input, actor) {
        const current = await this.get(id);
        const changes = {};
        if (input.title !== undefined) changes.title = String(input.title).trim();
        if (input.description !== undefined) changes.description = String(input.description).trim();
        if (input.generates_bo !== undefined) changes.generates_bo = toFlag(input.generates_bo);
        if (input.insurance_covered !== undefined) changes.insurance_covered = toFlag(input.insurance_covered);
        if (Object.keys(changes).length) await this.natures.update(current.id, changes, actor.id);
        return this.get(current.id);
    }

    async setActive(id, active, actor) {
        const current = await this.get(id);
        const next = toFlag(active);
        if (Number(current.active) !== next) await this.natures.update(current.id, { active: next }, actor.id);
        return this.get(current.id);
    }

    /**
     * Para ocorrência ou B.O. novo (ou troca de natureza): precisa existir e estar ativa.
     * @throws {AppError} 400 inexistente ou inativa
     */
    async assertUsable(id) {
        const nature = await this.natures.findById(Number(id));
        if (!nature) {
            throw new AppError('Natureza não encontrada.', 400, { code: OcppErrorCode.NatureNotFound });
        }
        if (!nature.active) {
            throw new AppError('Natureza desativada não pode ser usada em novos registros.', 400, {
                code: OcppErrorCode.NatureInactive,
            });
        }
        return nature;
    }
}

module.exports = { OcppNatureUseCases };
