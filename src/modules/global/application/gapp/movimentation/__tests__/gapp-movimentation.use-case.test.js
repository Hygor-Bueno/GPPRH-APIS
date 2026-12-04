/**
 * @fileoverview Movimentação v2: motivo × tipo, destino × unidade, ativo
 * habilitado do grupo, foto da origem, efeito no ativo, e cancelamento que só
 * desfaz quando é seguro.
 */

const { GappMovimentationUseCases } = require('../gapp-movimentation.use-case');
const { MovimentationRepositoryPort } = require('../ports/movimentation-repository.port');

const REASONS = {
    1: { reason_id: 1, description: 'Entrega para uso', applies_to: 'INTERNAL', default_lifecycle: 'IN_USE', allowed_from: 'IN_STOCK', is_active: 1 },
    3: { reason_id: 3, description: 'Recolhimento', applies_to: 'INTERNAL', default_lifecycle: 'IN_STOCK', allowed_from: 'IN_USE', is_active: 1 },
    6: { reason_id: 6, description: 'Venda', applies_to: 'EXTERNAL', default_lifecycle: 'DISCARDED', allowed_from: 'IN_USE,IN_STOCK,IN_MAINTENANCE', is_active: 1 },
};
const DEPARTMENTS = { 10: { dep_id: 10, unit_id_fk: 1, status_dep: 1 }, 12: { dep_id: 12, unit_id_fk: 2, status_dep: 1 } };

class FakeRepository extends MovimentationRepositoryPort {
    constructor() {
        super();
        this.assets = { 5: { active_id: 5, used_in: 12, status_active: 1, lifecycle_status: null, asset_condition: 'REGULAR', work_group_fk: 1 } };
        this.movements = {};
        this.nextId = 100;
    }
    async findReason(id) { return REASONS[id] ?? null; }
    async listReasons() { return Object.values(REASONS); }
    async findDepartment(id) { return DEPARTMENTS[id] ?? null; }
    async findById(id) { return this.movements[id] ? { ...this.movements[id] } : null; }
    async runInTransaction(work) { return work(this._tx()); }
    _tx() {
        return {
            lockAsset: async (id, wg) => (this.assets[id]?.work_group_fk === wg ? { ...this.assets[id] } : null),
            lockMovement: async id => (this.movements[id] ? { ...this.movements[id] } : null),
            findDepartment: async id => DEPARTMENTS[id] ?? null,
            latestMovementId: async activeId => Math.max(0, ...Object.values(this.movements)
                .filter(m => m.active_id_fk === activeId && !m.canceled_at).map(m => m.mov_id)),
            insertMovement: async row => { const id = this.nextId++; this.movements[id] = { ...row, mov_id: id }; return id; },
            cancelMovement: async (id, by, reason) => Object.assign(this.movements[id], { canceled_at: 'agora', status_mov: 0, canceled_by_fk: by, cancel_reason: reason }),
            updateAsset: async (id, changes) => Object.assign(this.assets[id], changes),
        };
    }
}

function setup() {
    const repository = new FakeRepository();
    const userRepository = { findAuthByAccessCode: async () => ({ user_id: 7, work_group_fk: 1 }) };
    return { repository, useCases: new GappMovimentationUseCases({ repository, userRepository }) };
}

const USER = { id: 476 };
const DEPLOY = { active_id_fk: 5, internal: 1, reason_id_fk: 1, unit_id_fk: 1, dep_id_fk: 10, asset_condition: 'GOOD' };

describe('GAPP — movimentação v2', () => {
    it('interna: guarda a origem, usa o ciclo do motivo e move o ativo', async () => {
        const { useCases, repository } = setup();
        const created = await useCases.create(DEPLOY, USER);

        expect(created).toMatchObject({
            internal: 1, status_mov: 1, user_id_fk: 7, lifecycle_status: 'IN_USE', asset_condition: 'GOOD',
            origin_dep_id_fk: 12, origin_unit_id_fk: 2, previous_asset_condition: 'REGULAR', previous_status_active: 1,
        });
        expect(repository.assets[5]).toMatchObject({ used_in: 10, lifecycle_status: 'IN_USE', asset_condition: 'GOOD', status_active: 1 });
    });

    it('externa: exige destinatário e desabilita o ativo como DISCARDED', async () => {
        const { useCases, repository } = setup();
        const sale = { active_id_fk: 5, internal: 0, reason_id_fk: 6, asset_condition: 'REGULAR' };
        await expect(useCases.create(sale, USER)).rejects.toMatchObject({ statusCode: 400 });

        await useCases.create({ ...sale, destiny: 'Comprador X', sale_value: '1500' }, USER);
        expect(repository.assets[5]).toMatchObject({ status_active: 0, lifecycle_status: 'DISCARDED', used_in: 12 });
        await expect(useCases.create(DEPLOY, USER)).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_MOVEMENT_ASSET_INACTIVE' });
    });

    it('recusa motivo de outro tipo, setor de outra unidade, condição inválida e ativo de outro grupo', async () => {
        const { useCases } = setup();
        await expect(useCases.create({ ...DEPLOY, reason_id_fk: 6 }, USER)).rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.create({ ...DEPLOY, dep_id_fk: 12 }, USER)).rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.create({ ...DEPLOY, asset_condition: 'NOVO' }, USER)).rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.create({ ...DEPLOY, active_id_fk: 99 }, USER)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('cancelar a última desfaz o efeito no ativo', async () => {
        const { useCases, repository } = setup();
        const { mov_id } = await useCases.create(DEPLOY, USER);
        const result = await useCases.cancel(mov_id, { cancel_reason: 'lançado errado' }, USER);

        expect(result).toMatchObject({ asset_restored: true, canceled_by_fk: 7, cancel_reason: 'lançado errado' });
        expect(repository.assets[5]).toMatchObject({ used_in: 12, lifecycle_status: null, asset_condition: 'REGULAR' });
    });

    it('cancelar uma que não é a última não mexe no ativo e avisa', async () => {
        const { useCases, repository } = setup();
        const first = await useCases.create(DEPLOY, USER);
        await useCases.create({ ...DEPLOY, reason_id_fk: 3, unit_id_fk: 2, dep_id_fk: 12 }, USER);
        const result = await useCases.cancel(first.mov_id, { cancel_reason: 'x' }, USER);

        expect(result.asset_restored).toBe(false);
        expect(result.cancel_warning).toMatch(/mais recente/);
        expect(repository.assets[5]).toMatchObject({ used_in: 12, lifecycle_status: 'IN_STOCK' });
    });

    it('cancelamento exige motivo e não cancela duas vezes', async () => {
        const { useCases } = setup();
        const { mov_id } = await useCases.create(DEPLOY, USER);
        await expect(useCases.cancel(mov_id, {}, USER)).rejects.toMatchObject({ statusCode: 400 });
        await useCases.cancel(mov_id, { cancel_reason: 'x' }, USER);
        await expect(useCases.cancel(mov_id, { cancel_reason: 'x' }, USER)).rejects.toMatchObject({ statusCode: 409 });
    });

    describe('motivo × ciclo de vida', () => {
        it('o destino é o do motivo: outro ciclo no corpo é recusado (400)', async () => {
            const { useCases } = setup();
            await expect(useCases.create({ ...DEPLOY, lifecycle_status: 'IN_STOCK' }, USER))
                .rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/leva o ativo para "Em uso"/) });
            await expect(useCases.create({ ...DEPLOY, lifecycle_status: 'IN_USE' }, USER)).resolves.toMatchObject({ lifecycle_status: 'IN_USE' });
        });

        it('ativo fora das origens do motivo é recusado (409) e nada é gravado', async () => {
            const { useCases, repository } = setup();
            repository.assets[5].lifecycle_status = 'IN_USE';
            await expect(useCases.create(DEPLOY, USER)).rejects.toMatchObject({
                statusCode: 409, code: 'GAPP_MOVEMENT_LIFECYCLE_MISMATCH',
                message: expect.stringMatching(/está "Em uso".*só vale para ativos: Em estoque/),
            });
            expect(Object.keys(repository.movements)).toHaveLength(0);
            expect(repository.assets[5]).toMatchObject({ used_in: 12, lifecycle_status: 'IN_USE' });
        });

        it('ativo numa origem aceita passa; sem ciclo informado também', async () => {
            const { useCases, repository } = setup();
            repository.assets[5].lifecycle_status = 'IN_STOCK';
            await expect(useCases.create(DEPLOY, USER)).resolves.toMatchObject({ lifecycle_status: 'IN_USE' });
            repository.assets[5] = { ...repository.assets[5], lifecycle_status: null };
            await expect(useCases.create(DEPLOY, USER)).resolves.toMatchObject({ lifecycle_status: 'IN_USE' });
        });

        it('motivo sem origem configurada recusa ativo com ciclo informado', async () => {
            const { useCases, repository } = setup();
            repository.assets[5].lifecycle_status = 'IN_STOCK';
            REASONS[9] = { ...REASONS[1], reason_id: 9, allowed_from: '' };
            await expect(useCases.create({ ...DEPLOY, reason_id_fk: 9 }, USER)).rejects.toMatchObject({ statusCode: 409 });
            delete REASONS[9];
        });

        it('a lista de motivos devolve as origens como lista', async () => {
            const { useCases } = setup();
            const reasons = await useCases.listReasons();
            expect(reasons.find(r => r.reason_id === 6).allowed_from).toEqual(['IN_USE', 'IN_STOCK', 'IN_MAINTENANCE']);
            expect(reasons.find(r => r.reason_id === 1).allowed_from).toEqual(['IN_STOCK']);
        });
    });
});
