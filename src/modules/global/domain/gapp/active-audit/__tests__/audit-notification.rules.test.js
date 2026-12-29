const {
    audienceOf, buildAssignedNotices, buildStatusNotices, buildUpdate, toEventPayload, shapeNotification, normalizeNotificationIds,
} = require('../audit-notification.rules');

const AUDIT = { audit_id: 15, audit_name: 'Notebooks', user_open_id_fk: 10, assignee_ids: '20,31', recount_data: [{ round: 1 }] };
const ACTOR = { id: 20, name: ' Bia ' };

describe('audit-notification.rules', () => {
    test('quem acompanha: quem abriu e os responsáveis, sem repetir', () => {
        expect(audienceOf(AUDIT)).toEqual([10, 20, 31]);
        expect(audienceOf({ user_open_id_fk: 10, assignee_ids: [10] })).toEqual([10]);
    });

    test('entrou como responsável: um aviso por pessoa, sem quem agiu', () => {
        const notices = buildAssignedNotices({ auditId: 15, auditName: 'Notebooks', userIds: [31, 20, 31], actor: ACTOR });
        expect(notices).toEqual([{ user_id: 31, audit_id: 15, action: 'assigned', by_user_id: 20, payload: { audit_name: 'Notebooks', by_name: 'Bia' } }]);
    });

    test('status: várias transições viram um aviso (de onde saiu, onde parou), para todos menos quem agiu', () => {
        const notices = buildStatusNotices({ audit: AUDIT, transitions: [{ from: 0, to: 1 }, { from: 1, to: 4 }], actor: ACTOR });
        expect(notices.map(n => n.user_id)).toEqual([10, 31]);
        expect(notices[0].payload).toEqual({ audit_name: 'Notebooks', from_status: 0, to_status: 4, by_name: 'Bia', recount_round: 1 });
        expect(buildStatusNotices({ audit: AUDIT, transitions: [], actor: ACTOR })).toEqual([]);
    });

    test('atualização vai para todos (inclusive quem saiu); sem tipo, nada', () => {
        const update = buildUpdate({ audit: AUDIT, kinds: ['item', 'item'], actor: ACTOR, activeId: '120', statusAudit: 1, extraUserIds: [44] });
        expect(update).toEqual({ to: [10, 20, 31, 44], payload: { audit_id: 15, kinds: ['item'], active_id: 120, status_audit: 1, by_user_id: 20 } });
        expect(buildUpdate({ audit: AUDIT, kinds: [], actor: ACTOR })).toBeNull();
    });

    test('evento e GET no mesmo formato, só com os campos do contrato', () => {
        const row = { id: '7', action: 'status', audit_id: 15, by_user_id: 20, payload: '{"audit_name":"N","x":1}', created_at: '2026-12-29T10:00:00', read_at: null };
        expect(shapeNotification(row)).toEqual({
            id: 7, action: 'status', audit_id: 15, audit_name: 'N', from_status: null, to_status: null, by_name: null, recount_round: null,
            by_user_id: 20, created_at: '2026-12-29T10:00:00', read_at: null,
        });
        expect(toEventPayload(3, { action: 'assigned', audit_id: 15, by_user_id: 1, payload: {} }).id).toBe(3);
    });

    test('ids das lidas: lista de positivos, sem repetir', () => {
        expect(normalizeNotificationIds([3, '3', 4])).toEqual([3, 4]);
        expect(normalizeNotificationIds([])).toBeNull();
        expect(normalizeNotificationIds([0])).toBeNull();
        expect(normalizeNotificationIds('1')).toBeNull();
    });
});
