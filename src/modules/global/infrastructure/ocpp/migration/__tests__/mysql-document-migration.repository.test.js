jest.mock('../../ocpp-mysql.helper', () => {
    const calls = [];
    return {
        calls,
        query: jest.fn(async () => [{ id: 10 }]),
        execute: jest.fn(async (sql, params) => { calls.push({ sql, params }); return { affectedRows: 1, insertId: 77 }; }),
        transaction: jest.fn(async (work) => work({})),
        count: jest.fn(),
    };
});

const helper = require('../../ocpp-mysql.helper');
const { MysqlDocumentMigrationRepository } = require('../mysql-document-migration.repository');

describe('documentos complementares — migrar grava comentário, mídia e baixa', () => {
    it('usa SQL existente e liga o PDF ao comentário criado', async () => {
        const updateId = await new MysqlDocumentMigrationRepository().migrate({ id: 1, occurrence_id_fk: 10, file_id_fk: 5 }, 7, { text: 'Depoimento', actionAt: '2024-01-05 00:00:00' });
        expect(updateId).toBe(77);
        expect(helper.calls.every((c) => typeof c.sql === 'string' && c.sql.trim())).toBe(true);
        expect(helper.calls.map((c) => c.sql.match(/INSERT INTO ocpp_occurrence_updates|ocpp_occurrence_update_media|ocpp_document_migration/)?.[0]))
            .toEqual(['INSERT INTO ocpp_occurrence_updates', 'ocpp_occurrence_update_media', 'ocpp_document_migration']);
        expect(helper.calls[1].params).toEqual([[[77, 5, 0, 7]]]);
    });
});
