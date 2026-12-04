const { AppError } = require('../../../../../errors/app.error');
const {
    normalizeMovement, applyReason, assertLifecycleOrigin, assertDestination, assertMovable, snapshotOrigin, assetChanges,
    toReasonView,
    normalizeCancelReason, assertCancelable, cancelPlan, undoChanges,
} = require('../../../domain/gapp/movimentation/movement.rules');

/**
 * Movimentação de ativo GAPP (v2): qualquer tipo de ativo, com motivo, ciclo
 * de vida e condição. Registrar atualiza o ativo na mesma transação; não há
 * edição — cancela (desfazendo o efeito quando é seguro).
 */
class GappMovimentationUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/movimentation-repository.port').MovimentationRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     */
    constructor({ repository, userRepository }) {
        this.repository = repository;
        this.userRepository = userRepository;
    }

    /** @throws {AppError} 404 se o usuário autenticado não estiver no GAPP. */
    async _resolveGappUser(currentUser) {
        const gappUser = await this.userRepository.findAuthByAccessCode(currentUser?.id);
        if (!gappUser) {
            throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        }
        return gappUser;
    }

    async list(filters = {}, user) {
        const { work_group_fk } = await this._resolveGappUser(user);
        return this.repository.list(filters, work_group_fk);
    }

    async findById(movId, user) {
        const { work_group_fk } = await this._resolveGappUser(user);
        const movement = await this.repository.findById(movId, work_group_fk);
        if (!movement) throw new AppError('Movimentação não encontrada.', 404, { code: 'GAPP_MOVEMENT_NOT_FOUND' });
        return movement;
    }

    /** Cada motivo com `allowed_from` em lista: o front filtra pelo ciclo atual do ativo. */
    async listReasons() {
        return (await this.repository.listReasons()).map(toReasonView);
    }

    /** Valida fora da transação o que não depende do ativo (motivo, destino, ciclo de destino). */
    async _prepare(data) {
        const normalized = normalizeMovement(data);
        const reason = await this.repository.findReason(normalized.reason_id_fk);
        const movement = applyReason(normalized, reason);
        if (movement.internal) assertDestination(movement, await this.repository.findDepartment(movement.dep_id_fk));
        return { movement, reason };
    }

    async create(data, user) {
        const gappUser = await this._resolveGappUser(user);
        const { movement, reason } = await this._prepare(data);

        const movId = await this.repository.runInTransaction(async tx => {
            const asset = await tx.lockAsset(movement.active_id_fk, gappUser.work_group_fk);
            assertMovable(asset);
            // Origem conferida com o ativo travado: o ciclo de vida não muda no meio
            assertLifecycleOrigin(reason, asset);
            const origin = await tx.findDepartment(asset.used_in);
            const row = { ...movement, ...snapshotOrigin(asset, origin?.unit_id_fk), status_mov: 1, user_id_fk: gappUser.user_id };
            const id = await tx.insertMovement(row);
            await tx.updateAsset(asset.active_id, assetChanges(movement), id);
            return id;
        });
        return this.repository.findById(movId, gappUser.work_group_fk);
    }

    async cancel(movId, data, user) {
        const gappUser = await this._resolveGappUser(user);
        const reason = normalizeCancelReason(data?.cancel_reason);

        const plan = await this.repository.runInTransaction(async tx => {
            const movement = await tx.lockMovement(movId, gappUser.work_group_fk);
            assertCancelable(movement);
            const asset = await tx.lockAsset(movement.active_id_fk, gappUser.work_group_fk);
            const decision = cancelPlan(movement, asset, await tx.latestMovementId(movement.active_id_fk));
            await tx.cancelMovement(movId, gappUser.user_id, reason);
            if (decision.undo) await tx.updateAsset(movement.active_id_fk, undoChanges(movement), movId);
            return decision;
        });

        const canceled = await this.repository.findById(movId, gappUser.work_group_fk);
        return plan.undo ? { ...canceled, asset_restored: true }
            : { ...canceled, asset_restored: false, cancel_warning: `Cancelada sem alterar o ativo: ${plan.reason}` };
    }
}

module.exports = { GappMovimentationUseCases };
