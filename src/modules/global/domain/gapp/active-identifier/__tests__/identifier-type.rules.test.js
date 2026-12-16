const {
    normalizeTypeCode, normalizeTypeFields, assertUsableType, TYPE_UNKNOWN_CODE, TYPE_INACTIVE_CODE,
} = require('../identifier-type.rules');

describe('identifier-type.rules', () => {
    test('normalizeTypeCode: maiúsculas, números e _, de 2 a 30', () => {
        expect(normalizeTypeCode(' imei_2 ').value).toBe('IMEI_2');
        for (const bad of ['', 'A', 'COM ESPAÇO', 'SÉRIE', 'X'.repeat(31), null]) expect(normalizeTypeCode(bad).error).toBeDefined();
        expect(normalizeTypeCode('sem_identificacao').error).toMatch(/reservado/);
    });

    test('normalizeTypeFields: descrição obrigatória e status 0/1', () => {
        expect(normalizeTypeFields({ description: 'x'.repeat(81) }).error).toBeDefined();
        expect(normalizeTypeFields({ description: ' IMEI ', status_type: '0' }).value).toEqual({ description: 'IMEI', status_type: 0 });
        expect(normalizeTypeFields({ description: 'A' }).value).toEqual({ description: 'A', status_type: 1 });
    });

    test('assertUsableType: não cadastrado sempre 400; desativado só no cadastro novo', () => {
        expect(() => assertUsableType(null, 'X')).toThrow(expect.objectContaining({ statusCode: 400, code: TYPE_UNKNOWN_CODE }));
        const old = { description: 'Antigo', status_type: 0 };
        expect(() => assertUsableType(old, 'OLD')).toThrow(expect.objectContaining({ statusCode: 400, code: TYPE_INACTIVE_CODE }));
        expect(() => assertUsableType(old, 'OLD', { requireActive: false })).not.toThrow();
    });
});
