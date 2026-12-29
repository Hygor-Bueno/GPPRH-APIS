const { hasPendingAssets, recountLockMessage, recountActiveIds, buildRecountRound } = require('../audit-recount.rules');

const INITIAL = { assets: [{ active_id: 1 }, { active_id: 2 }] };

describe('audit-recount.rules', () => {
    test('pendente = ativo da abertura sem conferência', () => {
        expect(hasPendingAssets(INITIAL, [{ active_id_fk: 1 }])).toBe(true);
        expect(hasPendingAssets(INITIAL, [{ active_id_fk: 1 }, { active_id_fk: '2' }])).toBe(false);
    });

    test('sem recontagem nada trava; com recontagem, só os ativos da última rodada se conferem', () => {
        expect(recountLockMessage({ recount_data: null }, 1)).toBeNull();
        const audit = { recount_data: [{ items: [{ active_id: 1 }] }, { items: [{ active_id: 2 }] }] };
        expect(recountActiveIds(audit)).toEqual([2]);
        expect(recountLockMessage(audit, 2)).toBeNull();
        expect(recountLockMessage(audit, 1)).toMatch(/não encontrados/);
    });

    test('a rodada numera em sequência e guarda só os não encontrados', () => {
        const round = buildRecountRound({ recount_data: [{ round: 1, items: [] }] },
            [{ active_id_fk: 1 }, { active_id_fk: 2, is_not_found: 1, identifier_type: 'SEM_IDENTIFICACAO' }],
            { userId: 10, now: new Date('2026-12-29T10:00:00Z') });
        expect(round).toMatchObject({ round: 2, requested_by: 10, requested_at: '2026-12-29T10:00:00.000Z' });
        expect(round.items.map(item => item.active_id)).toEqual([2]);
    });
});
