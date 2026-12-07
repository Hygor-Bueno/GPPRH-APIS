const {
    statusChange, reasonError, assertStatusChange, isStatusPayload,
    REASON_REQUIRED_CODE, STATUS_MENU_ONLY_CODE,
} = require('../active-status.rules');

describe('active-status.rules', () => {
    test('statusChange: só quando os dois lados são conhecidos e diferentes', () => {
        expect(statusChange({ status_active: 1 }, { status_active: 0 })).toBe('DEACTIVATE');
        expect(statusChange({ status_active: 0 }, { status_active: 1 })).toBe('ACTIVATE');
        expect(statusChange({ status_active: 1 }, { status_active: 1 })).toBeNull();
        expect(statusChange({ status_active: 1 }, {})).toBeNull();
        expect(statusChange(null, { status_active: 0 })).toBeNull();
        expect(statusChange({ status_active: '1' }, { status_active: 0 })).toBe('DEACTIVATE');
    });

    test('reasonError: 5 a 255 caracteres sem os espaços das pontas', () => {
        expect(reasonError(undefined)).toMatch(/motivo/);
        expect(reasonError('   abc   ')).toMatch(/5/);
        expect(reasonError('Vendido')).toBeNull();
        expect(reasonError('x'.repeat(256))).toMatch(/255/);
    });

    test('isStatusPayload aceita o motivo', () => {
        expect(isStatusPayload({ active_id: 1, status_active: 0, status_reason: 'x' })).toBe(true);
        expect(isStatusPayload({ active_id: 1, status_active: 0, brand: 'X' })).toBe(false);
    });

    test('desativar sem motivo: 400 com o código', () => {
        expect(() => assertStatusChange({ status_active: 1 }, { active_id: 1, status_active: 0 }))
            .toThrow(expect.objectContaining({ statusCode: 400, code: REASON_REQUIRED_CODE }));
    });

    test('desativar com motivo devolve o texto limpo', () => {
        expect(assertStatusChange({ status_active: 1 }, { active_id: 1, status_active: 0, status_reason: '  Furtado na loja  ' }))
            .toBe('Furtado na loja');
    });

    test('ativar não pede motivo', () => {
        expect(assertStatusChange({ status_active: 0 }, { active_id: 1, status_active: 1 })).toBeNull();
    });

    test('mudar a situação pela edição completa é recusado', () => {
        expect(() => assertStatusChange({ status_active: 1 }, { active_id: 1, status_active: 0, brand: 'X', status_reason: 'Vendido' }))
            .toThrow(expect.objectContaining({ statusCode: 400, code: STATUS_MENU_ONLY_CODE }));
    });

    test('edição completa sem mudar a situação passa', () => {
        expect(assertStatusChange({ status_active: 1 }, { active_id: 1, status_active: 1, brand: 'X' })).toBeNull();
    });
});
