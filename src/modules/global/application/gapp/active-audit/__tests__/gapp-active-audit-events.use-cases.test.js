const { GappActiveAuditUseCases } = require('../gapp-active-audit.use-cases');
const { GappActiveAuditAssignmentUseCases } = require('../gapp-active-audit-assignment.use-cases');
const { GappAuditNotificationUseCases } = require('../gapp-audit-notification.use-cases');
const { AuditEvents } = require('../audit-events');
const { AUDIT_STATUS } = require('../../../../domain/gapp/active-audit/active-audit.rules');

const ME = { id: 10, name: 'Ana' };
const INITIAL = { assets: [{ active_id: 120 }, { active_id: 121 }] };
const AUDIT = { audit_id: 15, audit_name: 'Notebooks', user_open_id_fk: 10, assignee_ids: '20', status_audit: AUDIT_STATUS.IN_PROGRESS, initial_data: INITIAL };
const ITEM = { active_id_fk: 120, identifier_type: 'SERIAL', identifier_value: 'SN1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' };

function makeTx(overrides = {}) {
    return {
        audit: { ...AUDIT },
        findItem: jest.fn().mockResolvedValue(null),
        findItemByIdentifier: jest.fn().mockResolvedValue(null),
        insertItem: jest.fn().mockResolvedValue({ insertId: 1 }),
        updateStatus: jest.fn().mockResolvedValue({ updated: 1 }),
        listItems: jest.fn().mockResolvedValue([ITEM]),
        insertNotifications: jest.fn(async notices => notices.map((notice, index) => ({ ...notice, id: 100 + index }))),
        findAssigneeIds: jest.fn().mockResolvedValue([20]),
        saveAssignees: jest.fn(),
        ...overrides,
    };
}

function makeDeps(tx) {
    const publisher = { notify: jest.fn().mockResolvedValue(), update: jest.fn().mockResolvedValue() };
    const repo = {
        findById: jest.fn().mockResolvedValue(AUDIT),
        findAuditUsers: jest.fn().mockResolvedValue([]),
        listItems: jest.fn().mockResolvedValue([]),
        findAssignableUsers: jest.fn(async ids => ids),
        createAudit: jest.fn(async ({ notices }) => ({ insertId: 16, notices: notices.map((n, i) => ({ ...n, audit_id: 16, id: 200 + i })) })),
        findRefs: jest.fn().mockResolvedValue({}),
        findActivesForAudit: jest.fn().mockResolvedValue([{ active_id: 120 }]),
        runLocked: jest.fn().mockImplementation((_id, fn) => fn(tx)),
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ user_id: 77, work_group_fk: 5 }) };
    const typeRepository = { findByCode: jest.fn(async code => ({ type_code: code, status_type: 1 })) };
    const events = new AuditEvents({ publisher });
    const auditUseCases = new GappActiveAuditUseCases({ repository: repo, userRepository, typeRepository, events });
    const assignment = new GappActiveAuditAssignmentUseCases({ auditUseCases, repository: repo, userRepository });
    return { auditUseCases, assignment, publisher, repo };
}

describe('auditoria — avisos e atualização em tempo real', () => {
    test('conferir um ativo só atualiza a tela (sem aviso)', async () => {
        const tx = makeTx({ listItems: jest.fn().mockResolvedValue([ITEM]) }); // ainda falta o 121
        const { auditUseCases, publisher } = makeDeps(tx);
        await auditUseCases.registerItem(15, ITEM, ME);
        expect(tx.insertNotifications).toHaveBeenCalledWith([]);
        expect(publisher.notify).not.toHaveBeenCalled();
        expect(publisher.update).toHaveBeenCalledWith([10, 20], expect.objectContaining({ audit_id: 15, kinds: ['item'], active_id: 120, by_user_id: 10 }));
    });

    test('o último ativo leva a EM VALIDAÇÃO: aviso aos outros e atualização de status', async () => {
        const tx = makeTx({ listItems: jest.fn().mockResolvedValue([ITEM, { ...ITEM, active_id_fk: 121 }]) });
        const { auditUseCases, publisher } = makeDeps(tx);
        await auditUseCases.registerItem(15, ITEM, ME);
        expect(tx.insertNotifications).toHaveBeenCalledWith([expect.objectContaining({ user_id: 20, action: 'status', payload: expect.objectContaining({ from_status: 1, to_status: 4 }) })]);
        expect(publisher.notify).toHaveBeenCalledWith(20, expect.objectContaining({ id: 100, action: 'status', to_status: 4, audit_name: 'Notebooks' }));
        expect(publisher.update).toHaveBeenCalledWith([10, 20], expect.objectContaining({ kinds: ['item', 'status'], status_audit: 4 }));
    });

    test('responsáveis: aviso só a quem entrou; a tela de quem saiu também é avisada', async () => {
        const tx = makeTx({ findAssigneeIds: jest.fn().mockResolvedValue([20]) });
        const { assignment, publisher } = makeDeps(tx);
        await assignment.setAssignees(15, { user_assigned_ids: [31] }, ME);
        expect(tx.saveAssignees).toHaveBeenCalledWith([31]);
        expect(publisher.notify).toHaveBeenCalledTimes(1);
        expect(publisher.notify).toHaveBeenCalledWith(31, expect.objectContaining({ action: 'assigned', audit_id: 15 }));
        expect(publisher.update).toHaveBeenCalledWith(expect.arrayContaining([10, 20, 31]), expect.objectContaining({ kinds: ['assignees'] }));
    });

    test('abrir com responsáveis avisa cada um, depois de gravar', async () => {
        const { auditUseCases, publisher, repo } = makeDeps(makeTx());
        await auditUseCases.openAudit({ audit_name: 'Nova', user_assigned_ids: [20] }, ME);
        expect(repo.createAudit).toHaveBeenCalledWith(expect.objectContaining({ notices: [expect.objectContaining({ user_id: 20, action: 'assigned' })] }));
        expect(publisher.notify).toHaveBeenCalledWith(20, expect.objectContaining({ id: 200, audit_id: 16 }));
    });

    describe('sino', () => {
        test('lista as não lidas do próprio usuário e marca só com ids válidos', async () => {
            const repository = { listUnread: jest.fn().mockResolvedValue([{ id: 1, action: 'status', audit_id: 15, payload: {} }]), markRead: jest.fn().mockResolvedValue(1) };
            const useCases = new GappAuditNotificationUseCases({ repository });
            expect(await useCases.listUnread(ME)).toEqual([expect.objectContaining({ id: 1, audit_id: 15 })]);
            expect(repository.listUnread).toHaveBeenCalledWith(10);
            await expect(useCases.markRead({ ids: [] }, ME)).rejects.toMatchObject({ statusCode: 400 });
            expect(await useCases.markRead({ ids: [1, 1] }, ME)).toEqual({ updated: 1 });
            expect(repository.markRead).toHaveBeenCalledWith(10, [1], 30);
        });
    });
});
