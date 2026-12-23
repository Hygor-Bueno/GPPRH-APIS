/**
 * Histórico das caixas: a mudança e o registro dela na mesma transação.
 */

const mockConn = {
    query: jest.fn(), beginTransaction: jest.fn(async () => {}), commit: jest.fn(async () => {}),
    rollback: jest.fn(async () => {}), release: jest.fn(),
};
jest.mock('../../../../../config/mysql', () => ({ poolGlobal: { getConnection: async () => mockConn, query: jest.fn() } }));

const { MysqlMailAccountRepository } = require('../mysql-mail-account.repository');
const Q = require('../../../repositories/mysql/mail-accounts.queries');

/** @param {Record<string, object|Error>} answers resposta por consulta; o padrão é 1 linha afetada */
function setup(answers = {}) {
    jest.clearAllMocks();
    mockConn.query.mockImplementation(async (sql) => {
        const answer = answers[sql] ?? { affectedRows: 1, insertId: 9 };
        if (answer instanceof Error) throw answer;
        return [answer];
    });
    return new MysqlMailAccountRepository();
}
const events = () => mockConn.query.mock.calls.filter(([sql]) => sql === Q.SQL_INSERT_EVENT).map(([, params]) => params);

describe('MysqlMailAccountRepository: histórico', () => {
    it('ligar registra quem ligou quem; editar cargo de quem já está não registra', async () => {
        await setup({ [Q.SQL_FIND_LINK]: [] }).upsertLink(5, 20, { isDefault: false }, 1);
        expect(events()).toEqual([[5, 'linked', 20, 1]]);
        expect(mockConn.commit).toHaveBeenCalledTimes(1);

        await setup({ [Q.SQL_FIND_LINK]: [{ account_id: 5, user_id: 20 }] }).upsertLink(5, 20, { isDefault: true }, 1);
        expect(events()).toEqual([]);
    });

    it('desligar registra; quem não estava ligado não gera registro', async () => {
        expect(await setup().deleteLink(5, 20, 1)).toBe(true);
        expect(events()).toEqual([[5, 'unlinked', 20, 1]]);

        expect(await setup({ [Q.SQL_DELETE_LINK]: { affectedRows: 0 } }).deleteLink(5, 20, 1)).toBe(false);
        expect(events()).toEqual([]);
    });

    it('cadastrar a caixa e trocar a senha registram, sem a senha', async () => {
        expect(await setup().create({ address: 'a@x.com', displayName: 'A', passwordEnc: 'cifra', userId: 1 })).toBe(9);
        expect(events()).toEqual([[9, 'created', null, 1]]);
        await setup().setPassword(5, 'cifra', 1);
        expect(events()).toEqual([[5, 'password_changed', null, 1]]);
    });

    it('sem conseguir registrar, a mudança é desfeita', async () => {
        const repository = setup({ [Q.SQL_INSERT_EVENT]: new Error('tabela não existe') });
        await expect(repository.deleteLink(5, 20, 1)).rejects.toMatchObject({ statusCode: 500 });
        expect(mockConn.rollback).toHaveBeenCalledTimes(1);
        expect(mockConn.commit).not.toHaveBeenCalled();
        expect(mockConn.release).toHaveBeenCalledTimes(1);
    });
});
