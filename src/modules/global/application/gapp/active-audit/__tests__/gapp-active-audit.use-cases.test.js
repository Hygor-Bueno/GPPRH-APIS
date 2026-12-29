const { GappActiveAuditUseCases } = require('../gapp-active-audit.use-cases');
const { AUDIT_STATUS } = require('../../../../domain/gapp/active-audit/active-audit.rules');

// O gravado é o _user.id (req.user.id = 10); o gapp_user (77) só dá o grupo de trabalho.
const GAPP_USER = { user_id: 77, work_group_fk: 5 };
const CURRENT_USER = { id: 10 };
const NOW = () => new Date(2026, 10, 24, 10, 0);
const INITIAL = { assets: [{ active_id: 120, brand: 'Dell' }, { active_id: 121, brand: 'Lenovo' }] };
const REFS = { unit: { unit_id: 3 }, department: { dep_id: 30, unit_id_fk: 3 }, activeClass: null, activeType: null };
// Aberta pelo próprio usuário (10): finalizar/cancelar/conferir são dele.
// work_group_fk = grupo de quem abriu (vem da consulta): é o grupo das correções na finalização
const AUDIT = { audit_id: 15, user_open_id_fk: 10, work_group_fk: 5, status_audit: AUDIT_STATUS.OPEN, initial_data: INITIAL, final_data: null };
const ITEM = {
    active_id_fk: 120, identifier_type: 'SERIAL', identifier_value: 'SN1',
    asset_condition: 'GOOD', lifecycle_status: 'IN_USE', additional_items: { charger: true }, observations: null,
};
const OPEN_BODY = { audit_name: ' Inventário de notebooks ', date_deadline: '2026-12-10' };

function makeTx(overrides = {}) {
    return {
        audit: { audit_id: 15, status_audit: AUDIT_STATUS.OPEN, initial_data: INITIAL },
        findItem: jest.fn().mockResolvedValue(null),
        findActiveLocation: jest.fn().mockResolvedValue({ active_id: 120, units_id_fk: 3, used_in: 30 }),
        findRefs: jest.fn().mockResolvedValue({ unit: { unit_id: 4 }, department: { dep_id: 40, unit_id_fk: 4 } }),
        findItemByIdentifier: jest.fn().mockResolvedValue(null),
        insertItem: jest.fn().mockResolvedValue({ insertId: 1 }),
        updateItem: jest.fn().mockResolvedValue({ updated: 1 }),
        updateStatus: jest.fn().mockResolvedValue({ updated: 1 }),
        insertNotifications: jest.fn(async notices => notices.map((notice, index) => ({ ...notice, id: index + 1 }))),
        findAssigneeIds: jest.fn().mockResolvedValue([]),
        listItems: jest.fn().mockResolvedValue([]),
        findIdentifierHistory: jest.fn().mockResolvedValue([]),
        closeAudit: jest.fn().mockResolvedValue({ updated: 1 }),
        applyCorrections: jest.fn(async ({ transfers, discarded }) => ({
            moved: transfers.map(move => move.active_id), skipped: [], deactivated: discarded.map(item => item.active_id),
        })),
        // Por padrão o banco devolve exatamente o que foi gravado.
        getFinalData: jest.fn(function getFinalData() {
            return Promise.resolve(JSON.parse(JSON.stringify(this.closeAudit.mock.calls.at(-1)[0].finalData)));
        }),
        deleteItems: jest.fn(function deleteItems() {
            return this.listItems().then(items => ({ deleted: items.length }));
        }),
        ...overrides,
    };
}

/** Finalizar só EM VALIDAÇÃO. */
const validatingTx = (overrides = {}) =>
    makeTx({ audit: { audit_id: 15, status_audit: AUDIT_STATUS.VALIDATING, initial_data: INITIAL }, ...overrides });

function makeDeps({ repository = {}, tx = makeTx(), gappUser = GAPP_USER } = {}) {
    const repo = {
        findRefs: jest.fn().mockResolvedValue(REFS),
        findUserNames: jest.fn().mockResolvedValue([]),
        findActivesForAudit: jest.fn().mockResolvedValue([
            { active_id: 120, brand: 'Dell', value_purchase: '4500.00' },
            { active_id: 121, brand: 'Lenovo' },
        ]),
        createAudit: jest.fn().mockResolvedValue({ insertId: 15 }),
        findAuditUsers: jest.fn().mockResolvedValue([{ audit_id_fk: 15, user_id: 20, name: 'Bia', file_id: null }]),
        list: jest.fn().mockResolvedValue({ items: [{ audit_id: 15, status_audit: 0 }], total: 1, page: 1, limit: 20 }),
        findById: jest.fn().mockResolvedValue(AUDIT),
        listItems: jest.fn().mockResolvedValue([]),
        findIdentifierHistory: jest.fn().mockResolvedValue([]),
        runLocked: jest.fn().mockImplementation((_id, fn) => fn(tx)),
        ...repository,
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue(gappUser) };
    const typeRepository = { findByCode: jest.fn(async code => (['PATRIMONIO', 'SERIAL'].includes(code) ? { type_code: code, status_type: 1 } : null)) };
    const useCases = new GappActiveAuditUseCases({ repository: repo, userRepository, typeRepository, now: NOW });
    return { repo, tx, useCases };
}

describe('GappActiveAuditUseCases', () => {
    test('usuário fora do GAPP recebe 404', async () => {
        const { useCases } = makeDeps({ gappUser: null });
        await expect(useCases.listAudits({}, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
    });

    test('lista só as auditorias em que o usuário está, nunca o escopo da query', async () => {
        const { useCases, repo } = makeDeps();
        const result = await useCases.listAudits({ work_group_fk: 999, involved_user_id: 1, page: 2 }, CURRENT_USER);
        expect(repo.list).toHaveBeenCalledWith({ page: 2, involved_user_id: 10 });
        expect(result.items[0].status_label).toBe('ABERTA');
        expect(repo.findAuditUsers).toHaveBeenCalledWith([15]);
        expect(result.items[0].assignees).toEqual([{ user_id: 20, name: 'Bia', file_id: null }]);
        expect(result.items[0]).not.toHaveProperty('scope');
    });

    describe('quem vê', () => {
        const OWNER = { id: 1, permissions: ['SYSTEM_OWNER'] };

        test('SYSTEM_OWNER lista todas, de todos os grupos, mesmo sem cadastro no GAPP', async () => {
            const { useCases, repo } = makeDeps({ gappUser: null });
            await useCases.listAudits({ page: 1 }, OWNER);
            expect(repo.list).toHaveBeenCalledWith({ page: 1 });
        });

        test('detalhe e revisão usam o mesmo escopo; fora dele é 404', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.getAuditById(15, CURRENT_USER);
            expect(repo.findById).toHaveBeenCalledWith(15, { involved_user_id: 10 });
            await useCases.getAuditById(15, OWNER);
            expect(repo.findById).toHaveBeenLastCalledWith(15, {});
            repo.findById.mockResolvedValue(null);
            await expect(useCases.getReview(15, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
        });

        test('escrever continua preso ao grupo de trabalho', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.registerItem(15, ITEM, CURRENT_USER);
            expect(repo.findById).toHaveBeenCalledWith(15, { work_group_fk: 5 });
        });
    });

    test('detalhe: prazo como AAAA-MM-DD e vencido só em aberta/em andamento', async () => {
        const deadline = new Date(2026, 10, 20); // como o mysql2 lê DATE: meia-noite local
        const { useCases } = makeDeps({ repository: { findById: jest.fn().mockResolvedValue({ ...AUDIT, date_deadline: deadline }) } });
        const audit = await useCases.getAuditById(15, CURRENT_USER);
        expect(audit).toMatchObject({ date_deadline: '2026-11-20', is_overdue: true });
        const closed = makeDeps({ repository: { findById: jest.fn().mockResolvedValue({ ...AUDIT, status_audit: 2, date_deadline: deadline }) } });
        expect((await closed.useCases.getAuditById(15, CURRENT_USER)).is_overdue).toBe(false);
    });

    test('auditoria de outro grupo é 404', async () => {
        const { useCases } = makeDeps({ repository: { findById: jest.fn().mockResolvedValue(null) } });
        await expect(useCases.getAuditById(15, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
    });

    describe('openAudit', () => {
        test('com lista: grava nome, prazo, fotografia e o _user como quem abriu', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.openAudit({ ...OPEN_BODY, active_ids: [120, 121, 120], user_open_id_fk: 999 }, CURRENT_USER);
            expect(repo.findActivesForAudit).toHaveBeenCalledWith({
                scope: { id_active_class_fk: null, active_type_id_fk: null }, workGroupFk: 5, activeIds: [120, 121], limit: 2,
            });
            const { audit, ...rest } = repo.createAudit.mock.calls[0][0];
            expect(audit).toMatchObject({
                audit_name: 'Inventário de notebooks', date_deadline: '2026-12-10', user_open_id_fk: 10,
                id_active_class_fk: null, quantity_active: 2,
                initial_data: { filters: { id_active_class_fk: null, active_type_id_fk: null }, assets: [
                    expect.objectContaining({ active_id: 120, brand: 'Dell', value_purchase: 4500 }),
                    expect.objectContaining({ active_id: 121, brand: 'Lenovo' }),
                ] },
            });
            expect(audit).not.toHaveProperty('unit_id_fk');
            expect(rest).not.toHaveProperty('scope');
        });

        test('com lista: ativo inexistente, de outro grupo ou fora da classe/tipo → 404 com os ids', async () => {
            const { useCases, repo } = makeDeps();
            await expect(useCases.openAudit({ ...OPEN_BODY, active_ids: [120, 121, 300] }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 404, details: { active_ids: [300] } });
            expect(repo.createAudit).not.toHaveBeenCalled();
        });

        test('sem active_ids: todos os ativos da classe, até o teto + 1', async () => {
            const refs = { ...REFS, activeClass: { id_active_class: 7, active_type_id_fk: 2 } };
            const { useCases, repo } = makeDeps({ repository: { findRefs: jest.fn().mockResolvedValue(refs) } });
            await useCases.openAudit({ ...OPEN_BODY, id_active_class_fk: 7, active_ids: [] }, CURRENT_USER);
            expect(repo.findActivesForAudit).toHaveBeenCalledWith(expect.objectContaining({
                activeIds: null, limit: 1001, scope: { id_active_class_fk: 7, active_type_id_fk: null },
            }));
            expect(repo.createAudit.mock.calls[0][0].audit).toMatchObject({ id_active_class_fk: 7, quantity_active: 2 });
        });

        test('sem lista: a seleção automática tira os veículos', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.openAudit(OPEN_BODY, CURRENT_USER);
            expect(repo.findActivesForAudit).toHaveBeenCalledWith(expect.objectContaining({ activeIds: null, excludeVehicles: true }));
        });

        test('com lista: veículo escolhido → 400 com os ids, nada gravado', async () => {
            const rows = [{ active_id: 120, brand: 'Dell' }, { active_id: 121, brand: 'Fiat', is_vehicle: 1 }];
            const { useCases, repo } = makeDeps({ repository: { findActivesForAudit: jest.fn().mockResolvedValue(rows) } });
            await expect(useCases.openAudit({ ...OPEN_BODY, active_ids: [120, 121] }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_AUDIT_VEHICLE_NOT_AUDITED', details: { active_ids: [121] } });
            expect(repo.createAudit).not.toHaveBeenCalled();
        });

        test('sem lista e sem nenhum ativo → 404', async () => {
            const { useCases, repo } = makeDeps({ repository: { findActivesForAudit: jest.fn().mockResolvedValue([]) } });
            await expect(useCases.openAudit(OPEN_BODY, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404, code: 'GAPP_AUDIT_NO_ACTIVES' });
            expect(repo.createAudit).not.toHaveBeenCalled();
        });

        test('sem lista e acima do teto → 400', async () => {
            const many = Array.from({ length: 1001 }, (_, i) => ({ active_id: i + 1 }));
            const { useCases } = makeDeps({ repository: { findActivesForAudit: jest.fn().mockResolvedValue(many) } });
            await expect(useCases.openAudit(OPEN_BODY, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400, code: 'GAPP_AUDIT_TOO_MANY_ACTIVES' });
        });

        test('classe de outro tipo → 400', async () => {
            const refs = { activeClass: { id_active_class: 7, active_type_id_fk: 9 }, activeType: { active_type_id: 2 } };
            const { useCases } = makeDeps({ repository: { findRefs: jest.fn().mockResolvedValue(refs) } });
            await expect(useCases.openAudit({ ...OPEN_BODY, id_active_class_fk: 7, active_type_id_fk: 2 }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_AUDIT_INVALID_SCOPE' });
        });
    });

    describe('registerItem', () => {
        test('grava com o _user e passa a auditoria para EM ANDAMENTO', async () => {
            const { useCases, tx } = makeDeps();
            await useCases.registerItem(15, { ...ITEM, user_register_id_fk: 999 }, CURRENT_USER);
            expect(tx.insertItem).toHaveBeenCalledWith(expect.objectContaining({
                active_id_fk: 120, user_register_id_fk: 10, identifier_value: 'SN1',
            }));
            expect(tx.updateStatus).toHaveBeenCalledWith(AUDIT_STATUS.OPEN, AUDIT_STATUS.IN_PROGRESS);
        });

        test('tipo de identificador não cadastrado → 400 e não grava; SEM_IDENTIFICACAO não consulta o tipo', async () => {
            const { useCases, tx } = makeDeps();
            await expect(useCases.registerItem(15, { ...ITEM, identifier_type: 'XPTO' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_IDENTIFIER_TYPE_UNKNOWN' });
            expect(tx.insertItem).not.toHaveBeenCalled();
            await useCases.registerItem(15, { ...ITEM, identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null }, CURRENT_USER);
            expect(tx.insertItem).toHaveBeenCalledWith(expect.objectContaining({ identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null }));
        });

        test('não muda o status se já estiver EM ANDAMENTO', async () => {
            const tx = makeTx({ audit: { audit_id: 15, status_audit: AUDIT_STATUS.IN_PROGRESS, initial_data: INITIAL } });
            const { useCases } = makeDeps({ tx });
            await useCases.registerItem(15, ITEM, CURRENT_USER);
            expect(tx.updateStatus).not.toHaveBeenCalled();
        });

        test('ativo fora da auditoria → 400', async () => {
            const { useCases, repo } = makeDeps();
            await expect(useCases.registerItem(15, { ...ITEM, active_id_fk: 999 }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400 });
            expect(repo.runLocked).not.toHaveBeenCalled();
        });

        test('mesmo ativo duas vezes → 409', async () => {
            const tx = makeTx({ findItem: jest.fn().mockResolvedValue(ITEM) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.registerItem(15, ITEM, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409 });
            expect(tx.insertItem).not.toHaveBeenCalled();
        });

        test('identificador já usado por outro ativo da auditoria → 409', async () => {
            const tx = makeTx({ findItemByIdentifier: jest.fn().mockResolvedValue({ active_id_fk: 121, audit_id_fk: 15 }) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.registerItem(15, ITEM, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 409, code: 'GAPP_AUDIT_IDENTIFIER_DUPLICATED' });
        });

        test('identificador já usado por outro ativo em outra auditoria → 409 e não grava', async () => {
            const tx = makeTx({ findItemByIdentifier: jest.fn().mockResolvedValue({ active_id_fk: 300, audit_id_fk: 9 }) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.registerItem(15, ITEM, CURRENT_USER)).rejects.toMatchObject({
                statusCode: 409, code: 'GAPP_AUDIT_IDENTIFIER_IN_USE', details: { active_id: 300, audit_id: 9 },
            });
            expect(tx.insertItem).not.toHaveBeenCalled();
        });

        test.each([AUDIT_STATUS.FINISHED, AUDIT_STATUS.CANCELED])('status %p não aceita registro (409)', async status => {
            const tx = makeTx({ audit: { audit_id: 15, status_audit: status, initial_data: INITIAL } });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.registerItem(15, ITEM, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409 });
            expect(tx.insertItem).not.toHaveBeenCalled();
        });

        test('dados inválidos → 400', async () => {
            const { useCases } = makeDeps();
            await expect(useCases.registerItem(15, { ...ITEM, identifier_value: '' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400 });
        });
    });

    describe('não encontrado', () => {
        test('registra só com o ativo e a observação, sem consultar tipo nem identificador', async () => {
            const { useCases, tx } = makeDeps();
            await useCases.registerItem(15, { active_id_fk: 120, is_not_found: 1, observations: 'Não estava na sala' }, CURRENT_USER);
            expect(tx.insertItem).toHaveBeenCalledWith(expect.objectContaining({
                active_id_fk: 120, is_not_found: 1, identifier_type: 'SEM_IDENTIFICACAO', asset_condition: null, observations: 'Não estava na sala',
            }));
            expect(tx.findItemByIdentifier).not.toHaveBeenCalled();
        });

        test('encontrado depois: a edição com os dados completos volta a conferido', async () => {
            const current = { ...ITEM, is_not_found: 1, identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null, asset_condition: null, lifecycle_status: null };
            const tx = makeTx({ findItem: jest.fn().mockResolvedValue(current) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.updateItem(15, 120, { is_not_found: 0 }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400 });
            await useCases.updateItem(15, 120, { is_not_found: 0, identifier_type: 'SERIAL', identifier_value: 'SN9', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' }, CURRENT_USER);
            expect(tx.updateItem).toHaveBeenCalledWith(expect.objectContaining({ is_not_found: 0, identifier_value: 'SN9' }));
        });
    });

    describe('updateItem', () => {
        test('mantém o que não foi enviado', async () => {
            const tx = makeTx({ findItem: jest.fn().mockResolvedValue(ITEM) });
            const { useCases } = makeDeps({ tx });
            await useCases.updateItem(15, 120, { asset_condition: 'BAD' }, CURRENT_USER);
            expect(tx.updateItem).toHaveBeenCalledWith(expect.objectContaining({
                active_id_fk: 120, asset_condition: 'BAD', identifier_value: 'SN1',
                additional_items: { charger: true }, user_register_id_fk: 10,
            }));
        });

        test('mantém a transferência registrada (e a origem gravada) quando a edição não a envia', async () => {
            const transferred = {
                ...ITEM, is_transfer: 1, transfer_reason: 'Mudou',
                transfer_origin_dep_id_fk: 30, transfer_dep_id_fk: 40,
            };
            const tx = makeTx({ findItem: jest.fn().mockResolvedValue(transferred) });
            const { useCases } = makeDeps({ tx });
            await useCases.updateItem(15, 120, { observations: 'ok' }, CURRENT_USER);
            expect(tx.findActiveLocation).not.toHaveBeenCalled();
            expect(tx.updateItem).toHaveBeenCalledWith(expect.objectContaining({
                is_transfer: 1, transfer_reason: 'Mudou', observations: 'ok',
                transfer_origin_dep_id_fk: 30, transfer_dep_id_fk: 40,
            }));
        });

        test('transferência sem motivo → 400', async () => {
            const { useCases, tx } = makeDeps();
            await expect(useCases.registerItem(15, { ...ITEM, is_transfer: 1, transfer_dep_id_fk: 40 }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400 });
            expect(tx.insertItem).not.toHaveBeenCalled();
        });

        test('nova transferência: origem = gapp_active.used_in, nunca do body; sem unidade', async () => {
            const { useCases, tx } = makeDeps();
            await useCases.registerItem(15, {
                ...ITEM, is_transfer: 1, transfer_reason: 'Mudou', transfer_unit_id_fk: 999, transfer_dep_id_fk: 40,
                transfer_origin_unit_id_fk: 999,
            }, CURRENT_USER);
            expect(tx.findRefs).toHaveBeenCalledWith({ dep_id_fk: 40 });
            expect(tx.findActiveLocation).toHaveBeenCalledWith(120);
            expect(tx.insertItem).toHaveBeenCalledWith(expect.objectContaining({ transfer_origin_dep_id_fk: 30, transfer_dep_id_fk: 40 }));
            expect(tx.insertItem.mock.calls[0][0]).not.toHaveProperty('transfer_unit_id_fk');
        });

        test('destino igual à origem → 400', async () => {
            const tx = makeTx({ findRefs: jest.fn().mockResolvedValue({ department: { dep_id: 30, unit_id_fk: 3 } }) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.registerItem(15, {
                ...ITEM, is_transfer: 1, transfer_reason: 'x', transfer_dep_id_fk: 30,
            }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400, code: 'GAPP_AUDIT_INVALID_TRANSFER' });
            expect(tx.insertItem).not.toHaveBeenCalled();
        });

        test('setor de destino inexistente → 400', async () => {
            const tx = makeTx({ findRefs: jest.fn().mockResolvedValue({ department: null }) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.registerItem(15, {
                ...ITEM, is_transfer: 1, transfer_reason: 'x', transfer_dep_id_fk: 50,
            }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400, code: 'GAPP_AUDIT_INVALID_TRANSFER' });
            expect(tx.insertItem).not.toHaveBeenCalled();
        });

        test('sem ciclo de vida → 400', async () => {
            const { useCases } = makeDeps();
            await expect(useCases.registerItem(15, { ...ITEM, lifecycle_status: undefined }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400 });
        });

        test('conferência inexistente → 404', async () => {
            const { useCases } = makeDeps();
            await expect(useCases.updateItem(15, 120, { asset_condition: 'BAD' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 404 });
        });
    });

    describe('finishAudit', () => {
        test('consolida, confere o gravado, fecha como FINALIZADA e limpa a temporária', async () => {
            const tx = validatingTx({ listItems: jest.fn().mockResolvedValue([ITEM]) });
            const { useCases } = makeDeps({ tx });
            await useCases.finishAudit(15, {}, CURRENT_USER);

            expect(tx.findIdentifierHistory).toHaveBeenCalledWith([['SERIAL', 'SN1']]);
            const { finalData, userId, status } = tx.closeAudit.mock.calls[0][0];
            expect(userId).toBe(10);
            expect(status).toBe(AUDIT_STATUS.FINISHED);
            expect(finalData).toMatchObject({ audit_id: 15, quantity_expected: 2, quantity_found: 1, quantity_pending: 1, has_divergence: true });
            expect(finalData.items[0]).toMatchObject({ active_id: 120, lifecycle_status: 'IN_USE' });
            expect(tx.getFinalData).toHaveBeenCalled();
            expect(tx.deleteItems).toHaveBeenCalled();
        });

        test('sempre corrige o cadastro (o apply_corrections antigo é ignorado): transferido muda de setor e descartado fica inativo, antes de fechar', async () => {
            const transferred = {
                ...ITEM, active_id_fk: 121, identifier_value: 'SN2', is_transfer: 1, transfer_reason: 'x',
                transfer_origin_dep_id_fk: 30, transfer_dep_id_fk: 40, transfer_dep_path: 'Frugal > Loja > TI',
            };
            const items = [{ ...ITEM, lifecycle_status: 'DISCARDED' }, transferred];
            const tx = validatingTx({ listItems: jest.fn().mockResolvedValue(items) });
            const { useCases } = makeDeps({ tx });
            await useCases.finishAudit(15, { apply_corrections: false }, CURRENT_USER);
            expect(tx.applyCorrections).toHaveBeenCalledWith({
                transfers: [expect.objectContaining({ active_id: 121, from_dep_id: 30, to_dep_id: 40 })],
                discarded: [{ active_id: 120 }],
                // Auditoria sem a foto do estado (anterior à regra): condição/ciclo informados, sem proteção
                states: [
                    expect.objectContaining({ active_id: 120, to_lifecycle: 'DISCARDED', guarded: false }),
                    expect.objectContaining({ active_id: 121, to_lifecycle: 'IN_USE', guarded: false }),
                ],
                workGroupFk: 5,
            });
            expect(tx.applyCorrections.mock.invocationCallOrder[0]).toBeLessThan(tx.closeAudit.mock.invocationCallOrder[0]);
            expect(tx.closeAudit.mock.calls[0][0].finalData.corrections)
                .toEqual({ applied: true, moved: [121], skipped: [], deactivated: [120] });
        });

        test('final_data gravado diferente → erro e NÃO limpa (rollback)', async () => {
            const tx = validatingTx({
                listItems: jest.fn().mockResolvedValue([ITEM]),
                getFinalData: jest.fn().mockResolvedValue({ items: [] }),
            });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.finishAudit(15, {}, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 500, code: 'GAPP_AUDIT_FINAL_DATA_MISMATCH' });
            expect(tx.deleteItems).not.toHaveBeenCalled();
        });

        test('apagou quantidade diferente da consolidada → erro (rollback)', async () => {
            const tx = validatingTx({
                listItems: jest.fn().mockResolvedValue([ITEM]),
                deleteItems: jest.fn().mockResolvedValue({ deleted: 2 }),
            });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.finishAudit(15, {}, CURRENT_USER))
                .rejects.toMatchObject({ code: 'GAPP_AUDIT_CLEANUP_MISMATCH' });
        });

        test('identificador repetido na auditoria impede a finalização', async () => {
            const tx = validatingTx({ listItems: jest.fn().mockResolvedValue([ITEM, { ...ITEM, active_id_fk: 121 }]) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.finishAudit(15, {}, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409 });
            expect(tx.closeAudit).not.toHaveBeenCalled();
            expect(tx.deleteItems).not.toHaveBeenCalled();
        });

        test('auditoria já finalizada → 409', async () => {
            const tx = validatingTx({ audit: { audit_id: 15, status_audit: AUDIT_STATUS.FINISHED, initial_data: INITIAL } });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.finishAudit(15, {}, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409 });
        });

        test('status mudou no meio (UPDATE não afetou) → 409 e não limpa', async () => {
            const tx = validatingTx({ closeAudit: jest.fn().mockResolvedValue({ updated: 0 }) });
            const { useCases } = makeDeps({ tx });
            await expect(useCases.finishAudit(15, {}, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409 });
            expect(tx.deleteItems).not.toHaveBeenCalled();
        });
    });

    test('cancelamento fecha como CANCELADA com o motivo e limpa a temporária', async () => {
        const tx = validatingTx({ listItems: jest.fn().mockResolvedValue([ITEM]) });
        const { useCases } = makeDeps({ tx });
        await useCases.cancelAudit(15, { reason: 'aberta por engano' }, CURRENT_USER);
        expect(tx.closeAudit).toHaveBeenCalledWith(expect.objectContaining({
            status: AUDIT_STATUS.CANCELED,
            finalData: expect.objectContaining({ canceled: true, reason: 'aberta por engano' }),
        }));
        expect(tx.deleteItems).toHaveBeenCalled();
    });

    test('auditoria encerrada: conferências vêm do final_data (nome resolvido no _user)', async () => {
        const closed = {
            ...AUDIT, status_audit: AUDIT_STATUS.FINISHED,
            final_data: { items: [{ active_id: 120, identifier_type: 'SERIAL', identifier_value: 'SN1', condition: 'GOOD', user_register_id: 10, transfer: null }] },
        };
        const { useCases, repo } = makeDeps({ repository: {
            findById: jest.fn().mockResolvedValue(closed),
            findUserNames: jest.fn().mockResolvedValue([{ user_id: 10, name: 'Ana' }]),
        } });
        const result = await useCases.getAuditById(15, CURRENT_USER);
        expect(repo.listItems).not.toHaveBeenCalled();
        expect(result.items).toEqual([expect.objectContaining({
            active_id_fk: 120, asset_condition: 'GOOD', user_register_name: 'Ana', audit_temp_id: null, is_transfer: 0,
        })]);
    });

    test('revisão de auditoria em aberto calcula na hora', async () => {
        const { useCases, repo } = makeDeps({ repository: { listItems: jest.fn().mockResolvedValue([ITEM]) } });
        const review = await useCases.getReview(15, CURRENT_USER);
        expect(repo.findIdentifierHistory).toHaveBeenCalledWith(15, [['SERIAL', 'SN1']]);
        expect(review).toMatchObject({ quantity_expected: 2, quantity_found: 1, quantity_pending: 1, status_label: 'ABERTA' });
    });
});
