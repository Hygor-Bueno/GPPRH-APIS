/**
 * Pool Oracle compartilhado — tempo máximo por consulta e erros com código.
 * Sem banco: o `oracledb` é substituído por um falso.
 */

const mockPool = { getConnection: jest.fn() };
const pool = mockPool;

jest.mock('oracledb', () => ({
    OUT_FORMAT_OBJECT: 4002,
    initOracleClient: jest.fn(),
    createPool: jest.fn(() => Promise.resolve(mockPool)),
}));

process.env.ORACLE_USER = 'teste';
process.env.ORACLE_CONNECT_STRING = 'localhost:1521/teste';

const {
    oracleQuery, isOracleCallTimeout, isOraclePoolBusy, DEFAULT_CALL_TIMEOUT_MS,
} = require('../oracle');

function fakeConn({ rows = [{ A: 1 }], executeError = null, closeError = null } = {}) {
    return {
        callTimeout: 0,
        execute: jest.fn(() => (executeError ? Promise.reject(executeError) : Promise.resolve({ rows }))),
        close: jest.fn(() => (closeError ? Promise.reject(closeError) : Promise.resolve())),
    };
}

const TIMEOUT_ERR = Object.assign(new Error('NJS-123: call timeout of 45000 ms exceeded'), { code: 'NJS-123', errorNum: 0 });
const BUSY_ERR = Object.assign(new Error('NJS-040: connection request timeout. Request exceeded "queueTimeout" of 60000'), { code: 'NJS-040' });

beforeEach(() => {
    delete process.env.ORACLE_CALL_TIMEOUT_MS;
    pool.getConnection.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('oracleQuery — tempo máximo', () => {
    test('toda consulta sai com o tempo máximo padrão e devolve as linhas', async () => {
        const conn = fakeConn();
        pool.getConnection.mockResolvedValue(conn);

        await expect(oracleQuery('select 1 from dual')).resolves.toEqual([{ A: 1 }]);
        expect(conn.callTimeout).toBe(DEFAULT_CALL_TIMEOUT_MS);
        expect(conn.close).toHaveBeenCalledWith();
    });

    test('ORACLE_CALL_TIMEOUT_MS troca o padrão; timeoutMs troca só a consulta', async () => {
        process.env.ORACLE_CALL_TIMEOUT_MS = '20000';
        const a = fakeConn();
        pool.getConnection.mockResolvedValue(a);
        await oracleQuery('select 1 from dual');
        expect(a.callTimeout).toBe(20000);

        const b = fakeConn();
        pool.getConnection.mockResolvedValue(b);
        await oracleQuery('select 1 from dual', {}, { timeoutMs: 90000 });
        expect(b.callTimeout).toBe(90000);
    });

    test('valor inválido no .env cai no padrão (nunca 0 = sem limite)', async () => {
        process.env.ORACLE_CALL_TIMEOUT_MS = 'abc';
        const conn = fakeConn();
        pool.getConnection.mockResolvedValue(conn);
        await oracleQuery('select 1 from dual');
        expect(conn.callTimeout).toBe(DEFAULT_CALL_TIMEOUT_MS);
    });

    test('tempo estourado vira 504 ORACLE_QUERY_TIMEOUT e a conexão é descartada', async () => {
        const conn = fakeConn({ executeError: TIMEOUT_ERR });
        pool.getConnection.mockResolvedValue(conn);

        await expect(oracleQuery('select 1 from dual')).rejects.toMatchObject({
            statusCode: 504, code: 'ORACLE_QUERY_TIMEOUT',
        });
        expect(conn.close).toHaveBeenCalledWith({ drop: true });
    });

    test('outro erro de banco sai como veio e a conexão volta ao pool', async () => {
        const err = Object.assign(new Error('ORA-00942: table or view does not exist'), { errorNum: 942 });
        const conn = fakeConn({ executeError: err });
        pool.getConnection.mockResolvedValue(conn);

        await expect(oracleQuery('select 1 from x')).rejects.toBe(err);
        expect(conn.close).toHaveBeenCalledWith();
    });

    test('falha ao devolver a conexão não esconde o resultado', async () => {
        const conn = fakeConn({ closeError: new Error('DPI-1010: not connected') });
        pool.getConnection.mockResolvedValue(conn);

        await expect(oracleQuery('select 1 from dual')).resolves.toEqual([{ A: 1 }]);
        expect(console.error).toHaveBeenCalled();
    });
});

describe('oracleQuery — pool esgotado', () => {
    test('NJS-040 vira 503 ORACLE_BUSY em vez de 500 genérico', async () => {
        pool.getConnection.mockRejectedValue(BUSY_ERR);

        await expect(oracleQuery('select 1 from dual')).rejects.toMatchObject({
            statusCode: 503, code: 'ORACLE_BUSY',
        });
    });

    test('outra falha ao pedir conexão sai como veio', async () => {
        const err = new Error('ORA-12541: TNS:no listener');
        pool.getConnection.mockRejectedValue(err);

        await expect(oracleQuery('select 1 from dual')).rejects.toBe(err);
    });
});

describe('classificadores', () => {
    test('isOracleCallTimeout reconhece o erro do driver novo e do antigo', () => {
        expect(isOracleCallTimeout(TIMEOUT_ERR)).toBe(true);
        expect(isOracleCallTimeout({ code: 'DPI-1067' })).toBe(true);
        expect(isOracleCallTimeout({ errorNum: 3156 })).toBe(true);
        expect(isOracleCallTimeout({ message: 'ORA-00942' })).toBe(false);
        expect(isOracleCallTimeout(null)).toBe(false);
    });

    test('isOraclePoolBusy reconhece o NJS-040', () => {
        expect(isOraclePoolBusy(BUSY_ERR)).toBe(true);
        expect(isOraclePoolBusy({ message: 'Error: NJS-040: connection request timeout' })).toBe(true);
        expect(isOraclePoolBusy(TIMEOUT_ERR)).toBe(false);
        expect(isOraclePoolBusy(undefined)).toBe(false);
    });
});
