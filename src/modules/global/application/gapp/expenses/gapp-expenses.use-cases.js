/**
 * @fileoverview Casos de uso — Despesas GAPP.
 *
 * `user_id_fk`/`work_group_fk` nunca vêm do body — resolvidos via
 * `userRepository`. O reuso da gravação de seguro (tipo "Seguro") fica só a
 * nível de SQL cru dentro do adapter — este use-case NÃO recebe o port de
 * Insurance.
 *
 * @module modules/global/application/gapp/expenses/gapp-expenses.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { ExpenseType } = require('../../../domain/gapp/expenses/expense-type.enum');
const { pickTypeDetail } = require('../../../domain/gapp/expenses/expense-detail.selector');
const { resolveFuelDetail } = require('../../../domain/gapp/expenses/fuel-detail.calculator');
const { shapeExpenseDetail } = require('../../../domain/gapp/expenses/expense-detail.shaper');
const { normalizeMaintenanceDetail, maintenanceError, toCents } = require('../../../domain/gapp/expenses/maintenance-detail.rules');
const { validateSchema } = require('../../../../../middlewares/validate.middleware');
const { fuelSchema, finesSchema, maintenanceSchema } = require('../../../../../schemas/gapp.schema');

/**
 * Valida o detalhe contra o schema. `validateSchema` só DEVOLVE os erros (e
 * converte "12" → 12); antes o resultado era ignorado e nada era recusado.
 * @throws {AppError} 400 com os erros juntos
 */
function assertDetailSchema(detail, schema) {
    const errors = validateSchema(detail ?? {}, schema);
    if (errors.length) throw new AppError(errors.join(' | '), 400);
}

/** Desconto maior que o total: comparado em centavos (o body pode chegar como texto). */
function assertDiscount(data) {
    if (toCents(data.discount) > toCents(data.total_value)) {
        throw new AppError('O valor do desconto não pode ser maior que o valor total!', 400);
    }
}

/** Exclusão lógica (`status_expen = 0`): só muda o status, sem revalidar nem regravar o detalhe. */
const isDeletion = data => data?.status_expen != null && Number(data.status_expen) === 0;

class GappExpensesUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/expenses-repository.port').ExpensesRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     */
    constructor({ repository, userRepository }) {
        this.repository = repository;
        this.userRepository = userRepository;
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
     * Se `activeId` vier preenchido, garante que o ativo pertence ao
     * work_group_fk do usuário antes de aceitar o vínculo.
     * @throws {AppError} 404 se o ativo não existir ou for de outro grupo.
     */
    async _assertActiveOwnership(activeId, workGroupFk) {
        if (activeId == null) return;
        const active = await this.repository.findActiveWorkGroup(activeId);
        if (!active || active.work_group_fk !== workGroupFk) {
            throw new AppError('Ativo não encontrado no seu grupo de trabalho', 404);
        }
    }

    /**
     * Seleciona e valida o detalhe do tipo. `expenId` só no update: a
     * quilometragem é conferida com as despesas vizinhas, sem contar a própria.
     */
    async _resolveDetail(data, expTypeId, expenId = null) {
        const detail = pickTypeDetail(data);
        assertDiscount(data);
        if (!detail) return detail;
        switch (Number(expTypeId)) {
            case ExpenseType.FUEL: return this._resolveFuel(data, detail, expenId);
            case ExpenseType.MAINTENANCE: return this._resolveMaintenance(data, detail);
            case ExpenseType.FINE: assertDetailSchema(detail, finesSchema); return detail;
            default: return detail;
        }
    }

    /** Mão de obra + itens = valor total; sem garantia, prazo `null`. @private */
    _resolveMaintenance(data, detail) {
        assertDetailSchema(detail, maintenanceSchema);
        const normalized = normalizeMaintenanceDetail(detail);
        const error = maintenanceError(data.total_value, normalized);
        if (error) throw new AppError(error, 400);
        return normalized;
    }

    /**
     * Litros dentro do tanque (quando a capacidade está cadastrada) e
     * quilometragem entre a do abastecimento anterior e a do seguinte.
     * @private
     */
    async _resolveFuel(data, detail, expenId) {
        assertDetailSchema(detail, fuelSchema);
        const km = Number(detail.km_day);
        const liters = Number(detail.liter_qtd);
        if (!km || !liters) {
            throw new AppError(`Campo '${km ? 'liter_qtd' : 'km_day'}' é obrigatório e não pode ser zero!`, 400);
        }
        const [tank, previous, next] = await Promise.all([
            this.repository.findTankCapacity(data.active_id_fk),
            this.repository.findLastKm(data.active_id_fk, expenId),
            expenId ? this.repository.findNextKm(data.active_id_fk, expenId) : null,
        ]);
        const capacity = Number(tank?.tank_capacity);
        if (capacity > 0 && liters > capacity) throw new AppError('Quantidade de litros excede a capacidade do veículo.', 400);
        if (previous && km < Number(previous.km_day)) {
            throw new AppError('A quilometragem informada é inferior à do abastecimento anterior.', 400);
        }
        if (next && km > Number(next.km_day)) {
            throw new AppError('A quilometragem informada é superior à do abastecimento seguinte.', 400);
        }
        return resolveFuelDetail(detail, data.total_value);
    }

    async create(data, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        await this._assertActiveOwnership(data.active_id_fk, gappUser.work_group_fk);

        const payload = { ...data, user_id_fk: gappUser.user_id };
        const detail = await this._resolveDetail(data, data.exp_type_id_fk);

        return this.repository.createExpenseWithDetail(payload, data.exp_type_id_fk, detail, data.active_id_fk);
    }

    /**
     * `exp_type_id_fk` é definitivo — não pode ser alterado depois do
     * cadastro (trava de segurança; o front tem telas distintas por tipo).
     * Exclusão lógica (`status_expen = 0`) não revalida nem regrava o detalhe:
     * antes, excluir uma manutenção sem reenviar a lista de peças falhava
     * na soma (ou apagava a lista).
     * @throws {AppError} 404 se a despesa não existir; 400 se tentar mudar o tipo.
     */
    async update(id, data, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        await this._assertActiveOwnership(data.active_id_fk, gappUser.work_group_fk);

        // Só despesa do grupo do usuário: antes qualquer id podia ser alterado
        const current = await this.repository.findExpenseType(id, gappUser.work_group_fk);
        if (!current) throw new AppError('Despesa não encontrada', 404);
        if (Number(current.exp_type_id_fk) !== Number(data.exp_type_id_fk)) {
            throw new AppError("Não é possível alterar o tipo de uma despesa já registrada ('exp_type_id_fk')", 400);
        }

        const payload = { ...data, expen_id: id };
        const detail = isDeletion(data) ? null : await this._resolveDetail(data, current.exp_type_id_fk, id);

        return this.repository.updateExpenseWithDetail(id, payload, current.exp_type_id_fk, detail, data.active_id_fk);
    }

    /**
     * Despesas de qualquer ativo, só com os campos genéricos. Restrito ao
     * work_group_fk do usuário.
     */
    async list(filters, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        const scopedFilters = { ...filters, work_group_fk: gappUser.work_group_fk };
        return this.repository.list(scopedFilters);
    }

    /**
     * Despesas restritas a ativos que são veículo. Restrito ao work_group_fk
     * do usuário.
     */
    async listVehicleExpenses(filters, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        const scopedFilters = { ...filters, work_group_fk: gappUser.work_group_fk };
        return this.repository.listVehicleExpenses(scopedFilters);
    }

    /**
     * Despesa com o detalhe do tipo aninhado. Restrito ao work_group_fk do
     * usuário.
     */
    async getById(id, currentUser) {
        const gappUser = await this._resolveGappUser(currentUser);
        const row = await this.repository.findExpenseById(id, gappUser.work_group_fk);
        if (!row) throw new AppError('Despesa não encontrada', 404);
        return shapeExpenseDetail(row);
    }
}

module.exports = { GappExpensesUseCases };
