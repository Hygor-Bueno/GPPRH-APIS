const { pickAssetState } = require('../asset-state.rules');
const { buildUpdateAssetState } = require('../../../repositories/mysql/gapp-active.queries');

describe('pickAssetState', () => {
    it('só devolve os campos enviados', () => {
        expect(pickAssetState({ status_active: 0 })).toEqual({});
        expect(pickAssetState({ lifecycle_status: 'IN_STOCK' })).toEqual({ lifecycle_status: 'IN_STOCK' });
    });

    it('vazio vira null (não informado)', () => {
        expect(pickAssetState({ lifecycle_status: '', asset_condition: null })).toEqual({ lifecycle_status: null, asset_condition: null });
    });

    it('recusa código fora da lista', () => {
        expect(() => pickAssetState({ asset_condition: 'NEW' })).toThrow(/asset_condition/);
    });
});

describe('buildUpdateAssetState', () => {
    it('null quando não há o que gravar', () => {
        expect(buildUpdateAssetState(1, {})).toBeNull();
        expect(buildUpdateAssetState(1, undefined)).toBeNull();
    });

    it('UPDATE só das colunas enviadas', () => {
        const { sql, params } = buildUpdateAssetState(5, { asset_condition: 'BAD' });
        expect(sql).toBe('UPDATE global.gapp_active SET asset_condition = ? WHERE active_id = ?');
        expect(params).toEqual(['BAD', 5]);
    });
});
