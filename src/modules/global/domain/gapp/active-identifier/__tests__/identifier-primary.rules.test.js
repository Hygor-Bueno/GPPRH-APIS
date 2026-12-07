const {
    oldestSerial, hasSerialPrimary, assertCanBePrimary, newAssetPrimaryIndex, assertCanRemoveSerial,
    PRIMARY_NOT_SERIAL_CODE, LAST_SERIAL_CODE,
} = require('../identifier-primary.rules');

const row = (id, type, extra = {}) => ({ identifier_id: id, identifier_type: type, is_primary: 0, ...extra });

describe('identifier-primary.rules', () => {
    test('oldestSerial ignora patrimônio e ordena por cadastro', () => {
        const rows = [row(1, 'PATRIMONIO', { created_at: '2020-01-01' }), row(5, 'SERIAL', { created_at: '2026-02-01' }), row(4, 'SERIAL', { created_at: '2026-01-01' })];
        expect(oldestSerial(rows).identifier_id).toBe(4);
        expect(oldestSerial([row(1, 'PATRIMONIO')])).toBeNull();
        expect(oldestSerial([row(9, 'SERIAL', { created_at: new Date('2026-01-01') }), row(8, 'SERIAL', { created_at: new Date('2026-01-01') })]).identifier_id).toBe(8);
    });

    test('hasSerialPrimary', () => {
        expect(hasSerialPrimary([row(1, 'PATRIMONIO', { is_primary: 1 })])).toBe(false);
        expect(hasSerialPrimary([row(1, 'SERIAL', { is_primary: 1 })])).toBe(true);
    });

    test('assertCanBePrimary recusa patrimônio', () => {
        expect(() => assertCanBePrimary(row(1, 'PATRIMONIO'))).toThrow(expect.objectContaining({ statusCode: 409, code: PRIMARY_NOT_SERIAL_CODE }));
        expect(() => assertCanBePrimary({ type: 'SERIAL' })).not.toThrow();
    });

    test('newAssetPrimaryIndex: marcado, senão primeiro número de série, senão -1', () => {
        expect(newAssetPrimaryIndex([{ type: 'PATRIMONIO' }, { type: 'SERIAL' }, { type: 'SERIAL', isPrimary: true }])).toBe(2);
        expect(newAssetPrimaryIndex([{ type: 'PATRIMONIO' }, { type: 'SERIAL' }])).toBe(1);
        expect(newAssetPrimaryIndex([{ type: 'PATRIMONIO' }])).toBe(-1);
        expect(() => newAssetPrimaryIndex([{ type: 'PATRIMONIO', isPrimary: true }])).toThrow(expect.objectContaining({ statusCode: 400 }));
    });

    test('assertCanRemoveSerial: último número de série só sai de veículo', () => {
        const rows = [row(1, 'SERIAL'), row(2, 'PATRIMONIO')];
        expect(() => assertCanRemoveSerial(rows, rows[0], false)).toThrow(expect.objectContaining({ statusCode: 409, code: LAST_SERIAL_CODE }));
        expect(() => assertCanRemoveSerial(rows, rows[0], true)).not.toThrow();
        expect(() => assertCanRemoveSerial(rows, rows[1], false)).not.toThrow();
        expect(() => assertCanRemoveSerial([...rows, row(3, 'SERIAL')], rows[0], false)).not.toThrow();
    });
});

describe('número de série primeiro (ativo antigo)', () => {
    const { needsSerialFirst, assertSerialFirst, SERIAL_FIRST_CODE } = require('../identifier-primary.rules');
    test('sem número de série, patrimônio espera', () => {
        expect(needsSerialFirst([], { type: 'PATRIMONIO' })).toBe(true);
        expect(needsSerialFirst([{ identifier_type: 'PATRIMONIO' }], { type: 'PATRIMONIO' })).toBe(true);
        expect(needsSerialFirst([], { type: 'SERIAL' })).toBe(false);
        expect(needsSerialFirst([{ identifier_type: 'SERIAL' }], { type: 'PATRIMONIO' })).toBe(false);
        expect(() => assertSerialFirst([], { type: 'PATRIMONIO' }, false)).toThrow(expect.objectContaining({ statusCode: 409, code: SERIAL_FIRST_CODE }));
        expect(() => assertSerialFirst([], { type: 'PATRIMONIO' }, true)).not.toThrow();
    });
});
