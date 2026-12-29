const { GappActiveAuditUseCases } = require('../gapp-active-audit.use-cases');
const { GappActiveAuditRecountUseCases } = require('../gapp-active-audit-recount.use-cases');
const { AUDIT_STATUS } = require('../../../../domain/gapp/active-audit/active-audit.rules');

const CURRENT_USER = { id: 10 };
const INITIAL = { assets: [{ active_id: 120 }, { active_id: 121 }] };
const AUDIT = { audit_id: 15, user_open_id_fk: 10, status_audit: AUDIT_STATUS.IN_PROGRESS, initial_data: INITIAL, final_data: null };
const FOUND = { active_id_fk: 120, identifier_type: 'SERIAL', identifier_value: 'SN1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE', is_transfer: 0 };
const NOT_FOUND = { active_id_fk: 121, identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null, asset_condition: null,
    lifecycle_status: null, is_transfer: 0, is_not_found: 1, observations: 'sumiu' };

function makeTx({ status = AUDIT_STATUS.IN_PROGRESS, items = [], recount = null, ...overrides } = {}) {
    return {
        audit: { audit_id: 15, status_audit: status, initial_data: INITIAL, recount_data: recount },
        findItem: jest.fn().mockResolvedValue(null),
        findItemByIdentifier: jest.fn().mockResolvedValue(null),
        insertItem: jest.fn().mockResolvedValue({ insertId: 1 }),
        updateItem: jest.fn().mockResolvedValue({ updated: 1 }),
        updateStatus: jest.fn().mockResolvedValue({ updated: 1 }),
        insertNotifications: jest.fn(async notices => notices.map((notice, index) => ({ ...notice, id: index + 1 }))),
        findAssigneeIds: jest.fn().mockResolvedValue([]),
        listItems: jest.fn().mockResolvedValue(items),
        startRecount: jest.fn().mockResolvedValue({ updated: 1, deleted: 1 }),
        ...overrides,
    };
}

function makeDeps(tx) {
    const repo = {
        findById: jest.fn().mockResolvedValue({ ...AUDIT, status_audit: tx.audit.status_audit }),
        findAuditUsers: jest.fn().mockResolvedValue([]),
        listItems: jest.fn().mockResolvedValue([]),
        runLocked: jest.fn().mockImplementation((_id, fn) => fn(tx)),
    };
    const typeRepository = { findByCode: jest.fn(async code => ({ type_code: code, status_type: 1 })) };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ user_id: 77, work_group_fk: 5 }) };
    const auditUseCases = new GappActiveAuditUseCases({ repository: repo, userRepository, typeRepository, now: () => new Date(2026, 11, 29) });
    const recount = new GappActiveAuditRecountUseCases({ auditUseCases, repository: repo, now: () => new Date('2026-12-29T12:00:00Z') });
    return { auditUseCases, recount, repo };
}

describe('auditoria — validação e recontagem', () => {
    test('a última conferência sem pendentes passa a auditoria para EM VALIDAÇÃO', async () => {
        const tx = makeTx({ items: [FOUND, NOT_FOUND] });
        await makeDeps(tx).auditUseCases.registerItem(15, { active_id_fk: 121, is_not_found: 1 }, CURRENT_USER);
        expect(tx.updateStatus).toHaveBeenCalledWith(AUDIT_STATUS.IN_PROGRESS, AUDIT_STATUS.VALIDATING);
    });

    test('ainda com pendente, continua EM ANDAMENTO', async () => {
        const tx = makeTx({ items: [FOUND] });
        await makeDeps(tx).auditUseCases.registerItem(15, FOUND, CURRENT_USER);
        expect(tx.updateStatus).not.toHaveBeenCalled();
    });

    test('em validação as conferências ficam travadas', async () => {
        const tx = makeTx({ status: AUDIT_STATUS.VALIDATING });
        await expect(makeDeps(tx).auditUseCases.registerItem(15, FOUND, CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 409, code: 'GAPP_AUDIT_LOCKED', message: expect.stringMatching(/recontagem/) });
    });

    test('finalizar fora de validação → 409; cancelar em validação é permitido', async () => {
        const open = makeTx();
        await expect(makeDeps(open).auditUseCases.finishAudit(15, {}, CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 409, code: 'GAPP_AUDIT_NOT_VALIDATING' });
        expect(() => makeDeps(open).auditUseCases._assertActive(AUDIT_STATUS.VALIDATING)).not.toThrow();
    });

    describe('recontagem', () => {
        test('guarda a rodada com a foto dos não encontrados e os devolve a pendente', async () => {
            const tx = makeTx({ status: AUDIT_STATUS.VALIDATING, items: [FOUND, NOT_FOUND] });
            await makeDeps(tx).recount.requestRecount(15, CURRENT_USER);
            const { recountData, activeIds } = tx.startRecount.mock.calls[0][0];
            expect(activeIds).toEqual([121]);
            expect(recountData).toEqual([expect.objectContaining({
                round: 1, requested_by: 10, requested_at: '2026-12-29T12:00:00.000Z',
                items: [expect.objectContaining({ active_id: 121, is_not_found: 1, observations: 'sumiu' })],
            })]);
        });

        test('sem não encontrados, fora de validação ou por quem não abriu → recusa', async () => {
            const none = makeTx({ status: AUDIT_STATUS.VALIDATING, items: [FOUND] });
            await expect(makeDeps(none).recount.requestRecount(15, CURRENT_USER)).rejects.toMatchObject({ code: 'GAPP_AUDIT_NOTHING_TO_RECOUNT' });
            const open = makeTx({ items: [NOT_FOUND] });
            await expect(makeDeps(open).recount.requestRecount(15, CURRENT_USER)).rejects.toMatchObject({ code: 'GAPP_AUDIT_NOT_VALIDATING' });
            const tx = makeTx({ status: AUDIT_STATUS.VALIDATING, items: [NOT_FOUND] });
            await expect(makeDeps(tx).recount.requestRecount(15, { id: 99 })).rejects.toMatchObject({ statusCode: 403 });
            expect(tx.startRecount).not.toHaveBeenCalled();
        });

        test('na volta, só os ativos da rodada se conferem; os demais ficam travados', async () => {
            const recount = [{ round: 1, items: [{ active_id: 121 }] }];
            const tx = makeTx({ recount, items: [FOUND], findItem: jest.fn().mockResolvedValue(FOUND) });
            const { auditUseCases } = makeDeps(tx);
            await expect(auditUseCases.updateItem(15, 120, { asset_condition: 'BAD' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 409, code: 'GAPP_AUDIT_RECOUNT_LOCKED' });
            tx.findItem.mockResolvedValue(null);
            await auditUseCases.registerItem(15, { ...FOUND, active_id_fk: 121, identifier_value: 'SN2' }, CURRENT_USER);
            expect(tx.insertItem).toHaveBeenCalledWith(expect.objectContaining({ active_id_fk: 121 }));
        });

        test('a finalização leva as rodadas para o final_data', async () => {
            const recount = [{ round: 1, items: [{ active_id: 121 }] }];
            const tx = makeTx({ status: AUDIT_STATUS.VALIDATING, recount, items: [FOUND],
                findIdentifierHistory: jest.fn().mockResolvedValue([]),
                closeAudit: jest.fn().mockResolvedValue({ updated: 1 }),
                applyCorrections: jest.fn().mockResolvedValue({ moved: [], skipped: [], deactivated: [] }),
                getFinalData: jest.fn(function getFinalData() { return Promise.resolve(this.closeAudit.mock.calls[0][0].finalData); }),
                deleteItems: jest.fn().mockResolvedValue({ deleted: 1 }) });
            await makeDeps(tx).auditUseCases.finishAudit(15, {}, CURRENT_USER);
            expect(tx.closeAudit.mock.calls[0][0].finalData.recounts).toEqual(recount);
        });
    });
});
