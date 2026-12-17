const { oldestIdentifier, hasPrimary, newAssetPrimaryIndex } = require('../identifier-primary.rules');

const row = (id, type, extra = {}) => ({ identifier_id: id, identifier_type: type, is_primary: 0, ...extra });

describe('identifier-primary.rules (principal de qualquer tipo)', () => {
    test('oldestIdentifier ordena por cadastro, sem olhar o tipo', () => {
        const rows = [row(5, 'SERIAL', { created_at: '2026-02-01' }), row(1, 'PATRIMONIO', { created_at: '2020-01-01' }), row(4, 'IMEI', { created_at: '2026-01-01' })];
        expect(oldestIdentifier(rows).identifier_id).toBe(1);
        expect(oldestIdentifier([])).toBeNull();
        expect(oldestIdentifier([row(9, 'SERIAL', { created_at: new Date('2026-01-01') }), row(8, 'SERIAL', { created_at: new Date('2026-01-01') })]).identifier_id).toBe(8);
    });

    test('hasPrimary', () => {
        expect(hasPrimary([row(1, 'PATRIMONIO', { is_primary: 1 })])).toBe(true);
        expect(hasPrimary([row(1, 'SERIAL')])).toBe(false);
    });

    test('newAssetPrimaryIndex: marcado, senão o primeiro, senão -1', () => {
        expect(newAssetPrimaryIndex([{ type: 'PATRIMONIO' }, { type: 'SERIAL', isPrimary: true }])).toBe(1);
        expect(newAssetPrimaryIndex([{ type: 'PATRIMONIO' }, { type: 'SERIAL' }])).toBe(0);
        expect(newAssetPrimaryIndex([])).toBe(-1);
    });
});
