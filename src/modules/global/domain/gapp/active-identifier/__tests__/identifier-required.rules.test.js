const {
    isStatusOnlyPayload, newAssetIdentifierError, assertEditHasIdentifier, assertCanRemoveLast, assertAuditable, assertNoVehicleChosen,
} = require('../identifier-required.rules');

const ID = { identifier_type: 'SERIAL', identifier_value: 'S1' };

describe('identifier-required.rules', () => {
    test('payload só de status (menu) x edição completa', () => {
        expect(isStatusOnlyPayload({ active_id: 1, status_active: 0 })).toBe(true);
        expect(isStatusOnlyPayload({ active_id: 1, status_active: 1, brand: undefined })).toBe(true);
        expect(isStatusOnlyPayload({ active_id: 1, status_active: 1, brand: 'Dell' })).toBe(false);
    });

    test('cadastro: um identificador no mínimo; lote: exatamente um por ativo; veículo livre', () => {
        expect(newAssetIdentifierError({}, false)).toMatch('exceto veículo');
        expect(newAssetIdentifierError({ identifiers: [ID] }, false)).toBeNull();
        expect(newAssetIdentifierError({}, true)).toBeNull();
        expect(newAssetIdentifierError({ quantity: 3, identifiers: [ID, ID] }, false)).toMatch('3 ativos, 2 identificador');
        expect(newAssetIdentifierError({ quantity: 2, identifiers: [ID, ID] }, false)).toBeNull();
    });

    test('edição, remoção do último e auditoria', () => {
        expect(() => assertEditHasIdentifier(false, 0)).toThrow(expect.objectContaining({ statusCode: 409 }));
        expect(() => assertEditHasIdentifier(true, 0)).not.toThrow();
        expect(() => assertCanRemoveLast({ is_vehicle: 0 })).toThrow(expect.objectContaining({ code: 'GAPP_ACTIVE_IDENTIFIER_LAST' }));
        expect(() => assertCanRemoveLast({ is_vehicle: 1 })).not.toThrow();
        expect(() => assertAuditable({ active_id: 9, is_vehicle: 1 })).toThrow('#9');
        expect(() => assertNoVehicleChosen([{ active_id: 1 }, { active_id: 2, is_vehicle: '1' }])).toThrow(expect.objectContaining({ details: { active_ids: [2] } }));
    });
});
