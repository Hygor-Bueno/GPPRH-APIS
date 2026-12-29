const { GappActiveAuditUseCases } = require('../gapp-active-audit.use-cases');
const { GappActiveAuditAssignmentUseCases } = require('../gapp-active-audit-assignment.use-cases');
const { GappActiveAuditRecountUseCases } = require('../gapp-active-audit-recount.use-cases');
const { AUDIT_STATUS } = require('../../../../domain/gapp/active-audit/active-audit.rules');

// Auditoria aberta por 20, do grupo 7; o dono do sistema (1) não está nela nem no GAPP.
const OWNER = { id: 1, name: 'Admin', permissions: ['SYSTEM_OWNER'] };
const OTHER = { id: 30, permissions: [] };
const INITIAL = { assets: [{ active_id: 120 }, { active_id: 121 }] };
const AUDIT = { audit_id: 15, user_open_id_fk: 20, work_group_fk: 7, assignee_ids: null, status_audit: AUDIT_STATUS.IN_PROGRESS, initial_data: INITIAL };
const ITEM = { active_id_fk: 120, identifier_type: 'SERIAL', identifier_value: 'SN1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' };
const NOT_FOUND = { active_id_fk: 121, identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null, is_not_found: 1 };

function makeTx(status = AUDIT_STATUS.IN_PROGRESS, items = [ITEM]) {
    return {
        audit: { ...AUDIT, status_audit: status },
        findItem: jest.fn().mockResolvedValue(null),
        findItemByIdentifier: jest.fn().mockResolvedValue(null),
        insertItem: jest.fn().mockResolvedValue({ insertId: 1 }),
        updateStatus: jest.fn().mockResolvedValue({ updated: 1 }),
        listItems: jest.fn().mockResolvedValue(items),
        insertNotifications: jest.fn(async notices => notices.map((notice, index) => ({ ...notice, id: index + 1 }))),
        findAssigneeIds: jest.fn().mockResolvedValue([]),
        saveAssignees: jest.fn(),
        findIdentifierHistory: jest.fn().mockResolvedValue([]),
        applyCorrections: jest.fn().mockResolvedValue({ moved: [], skipped: [], deactivated: [] }),
        closeAudit: jest.fn().mockResolvedValue({ updated: 1 }),
        getFinalData: jest.fn(function getFinalData() { return Promise.resolve(this.closeAudit.mock.calls[0][0].finalData); }),
        deleteItems: jest.fn(async () => ({ deleted: items.length })),
        startRecount: jest.fn().mockResolvedValue({ updated: 1, deleted: 1 }),
    };
}

function makeDeps(tx) {
    const repo = {
        findById: jest.fn().mockResolvedValue({ ...AUDIT, status_audit: tx.audit.status_audit }),
        findAuditUsers: jest.fn().mockResolvedValue([]),
        listItems: jest.fn().mockResolvedValue([]),
        findAssignableUsers: jest.fn(async ids => ids),
        listAssignableUsers: jest.fn().mockResolvedValue([{ user_id: 1 }, { user_id: 20 }, { user_id: 31 }]),
        runLocked: jest.fn().mockImplementation((_id, fn) => fn(tx)),
    };
    // Usuário comum do grupo 7; o dono não está no GAPP
    const userRepository = { findAuthByAccessCode: jest.fn(async id => (id === 1 ? null : { user_id: 99, work_group_fk: 7 })) };
    const typeRepository = { findByCode: jest.fn(async code => ({ type_code: code, status_type: 1 })) };
    const auditUseCases = new GappActiveAuditUseCases({ repository: repo, userRepository, typeRepository });
    const assignment = new GappActiveAuditAssignmentUseCases({ auditUseCases, repository: repo, userRepository });
    const recount = new GappActiveAuditRecountUseCases({ auditUseCases, repository: repo });
    return { repo, auditUseCases, assignment, recount };
}

describe('SYSTEM_OWNER age em qualquer auditoria', () => {
    test('confere em auditoria de outro grupo, sem estar nela nem no GAPP', async () => {
        const tx = makeTx();
        const { repo, auditUseCases } = makeDeps(tx);
        await auditUseCases.registerItem(15, ITEM, OWNER);
        expect(repo.findById).toHaveBeenCalledWith(15, {});
        expect(tx.insertItem).toHaveBeenCalledWith(expect.objectContaining({ active_id_fk: 120, user_register_id_fk: 1 }));
    });

    test('quem não está na auditoria (e não é dono) continua recebendo 403', async () => {
        const { auditUseCases } = makeDeps(makeTx());
        await expect(auditUseCases.registerItem(15, ITEM, OTHER)).rejects.toMatchObject({ statusCode: 403 });
    });

    test('finaliza auditoria de outra pessoa; as correções usam o grupo da auditoria', async () => {
        const tx = makeTx(AUDIT_STATUS.VALIDATING);
        const { auditUseCases } = makeDeps(tx);
        await auditUseCases.finishAudit(15, {}, OWNER);
        expect(tx.applyCorrections).toHaveBeenCalledWith(expect.objectContaining({ workGroupFk: 7 }));
        expect(tx.closeAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 1, status: AUDIT_STATUS.FINISHED }));
    });

    test('pede recontagem e troca responsáveis de auditoria que não abriu', async () => {
        const tx = makeTx(AUDIT_STATUS.VALIDATING, [ITEM, NOT_FOUND]);
        const { recount, assignment, repo } = makeDeps(tx);
        await recount.requestRecount(15, OWNER);
        expect(tx.startRecount).toHaveBeenCalled();
        await assignment.setAssignees(15, { user_assigned_ids: [31] }, OWNER);
        expect(repo.findAssignableUsers).toHaveBeenCalledWith([31], 7);
        expect(tx.saveAssignees).toHaveBeenCalledWith([31]);
    });

    test('responsáveis possíveis de uma auditoria: o grupo dela, sem quem pede nem quem abriu', async () => {
        const { assignment, repo } = makeDeps(makeTx());
        expect(await assignment.listAssignableUsers(OWNER, { audit_id: '15' })).toEqual([{ user_id: 31 }]);
        expect(repo.listAssignableUsers).toHaveBeenCalledWith(7);
    });

    test('o detalhe já diz à tela que ele decide e confere', async () => {
        const { auditUseCases } = makeDeps(makeTx());
        const audit = await auditUseCases.getAuditById(15, OWNER);
        expect(audit).toMatchObject({ is_requester: true, can_register: true });
    });
});
