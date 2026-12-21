jest.mock('../../ocpp-mysql.helper', () => {
    const calls = [];
    const conn = {};
    return {
        calls,
        query: jest.fn(async (sql) => (/FOR UPDATE/.test(sql) ? [{ id: 10, status: 0, pending_reason: null }] : [])),
        execute: jest.fn(async (sql, params) => { calls.push({ sql, params }); return { affectedRows: 1 }; }),
        transaction: jest.fn(async (work) => work(conn)),
        count: jest.fn(),
    };
});

const helper = require('../../ocpp-mysql.helper');
const { MysqlLinkMigrationRepository } = require('../mysql-link-migration.repository');

const ROW = { id: 1, occurrence_id_fk: 10, police_report_id_fk: null, raw_report_number: 'Cliente desistiu' };

describe('migração dos vínculos — comentário e pendência gravam com SQL de verdade', () => {
    beforeEach(() => { helper.calls.length = 0; });

    it('"É comentário": insere a atualização na ocorrência e dá baixa na linha', async () => {
        await new MysqlLinkMigrationRepository().migrate({ ...ROW, as_update: true }, 7, { updateAt: '2025-12-05 00:00:00' });
        expect(helper.calls.every((c) => typeof c.sql === 'string' && c.sql.trim())).toBe(true);
        expect(helper.calls[0].sql).toMatch(/INSERT INTO ocpp_occurrence_updates/);
        expect(helper.calls[0].params).toEqual([10, expect.anything(), '2025-12-05 00:00:00', 'Cliente desistiu', 7]);
    });

    it('pendência: muda o status, grava o histórico e dá baixa na linha', async () => {
        await new MysqlLinkMigrationRepository().migrate({ ...ROW, pending_reason: 'Aguardando B.O.' }, 7);
        expect(helper.calls.every((c) => typeof c.sql === 'string' && c.sql.trim())).toBe(true);
        expect(helper.calls.map((c) => c.sql.match(/UPDATE ocpp_occurrences|INSERT INTO ocpp_occurrence_updates|ocpp_link_migration/)?.[0])).toEqual([
            'UPDATE ocpp_occurrences', 'INSERT INTO ocpp_occurrence_updates', 'ocpp_link_migration',
        ]);
    });
});
