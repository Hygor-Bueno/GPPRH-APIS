const { groupMatch } = require('../gapp-group-scope');
const { sqlListMovements } = require('../gapp-movimentation.queries');
const { sqlListExpenses } = require('../gapp-expenses.queries');

describe('filtro de grupo do GAPP', () => {
    test('groupMatch usa um placeholder só e aceita NULL como "qualquer grupo"', () => {
        expect(groupMatch('a.work_group_fk')).toBe('a.work_group_fk <=> COALESCE(?, a.work_group_fk)');
    });

    test('listas sem grupo (SYSTEM_OWNER) não filtram', () => {
        const owner = sqlListMovements({}, null);
        expect(owner.sql).not.toMatch(/work_group_fk = \?/);
        expect(sqlListMovements({}, 5).params[0]).toBe(5);
        const expenses = sqlListExpenses({ work_group_fk: null });
        expect(JSON.stringify(expenses)).not.toMatch(/work_group_fk = \?/);
        expect(JSON.stringify(expenses)).toMatch(/status_expen != 0/);
    });
});
