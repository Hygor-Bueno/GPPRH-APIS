/**
 * Adapter MySQL das listas da sessão (GIPP-001).
 *
 * Protege três coisas: as listas vêm uma linha por item (nada de
 * GROUP_CONCAT, que cortava em 1.024 bytes), as três consultas usam a mesma
 * conexão, e a conexão volta ao pool mesmo quando uma consulta falha.
 */

const mockGetConnection = jest.fn();

jest.mock('../../../../../config/mysql', () => ({
    poolGlobal: { getConnection: () => mockGetConnection() },
}));

const { MysqlSessionAuthorizationRepository } = require('../mysql-session-authorization.repository');
const queries = require('../../../repositories/mysql/session-authorization.queries');

/** 112 códigos que, separados por vírgula, somam 2.168 bytes (catálogo real). */
function catalogLikeCodes(count = 112, joinedBytes = 2168) {
    const codeBytes = joinedBytes - (count - 1);
    const base = Math.floor(codeBytes / count);
    const extra = codeBytes % count;
    return Array.from({ length: count }, (_, i) => {
        const length = base + (i < extra ? 1 : 0);
        return `P${String(i).padStart(3, '0')}_`.padEnd(length, 'X');
    });
}

function fakeConnection(resultsBySql) {
    const conn = {
        execute: jest.fn(async (sql) => {
            const result = resultsBySql.get(sql);
            if (result instanceof Error) throw result;
            return [result ?? []];
        }),
        release: jest.fn(),
    };
    mockGetConnection.mockResolvedValue(conn);
    return conn;
}

describe('MysqlSessionAuthorizationRepository', () => {
    beforeEach(() => jest.clearAllMocks());

    describe('consultas', () => {
        it.each(Object.entries(queries))('%s não usa GROUP_CONCAT, TRIM nem UPPER', (_name, sql) => {
            expect(sql).not.toMatch(/GROUP_CONCAT|group_concat_max_len|TRIM\(|UPPER\(|LOWER\(/i);
        });

        it.each(Object.entries(queries))('%s tem exatamente um parâmetro', (_name, sql) => {
            expect(sql.match(/\?/g)).toHaveLength(1);
        });

        it('permissões passam por _roles (vínculo órfão não dá permissão) e usam DISTINCT', () => {
            expect(queries.SQL_FIND_USER_PERMISSION_CODES).toMatch(/JOIN _roles\s+r\s+ON r\.id\s+= ur\.role_id/);
            expect(queries.SQL_FIND_USER_PERMISSION_CODES).toMatch(/SELECT DISTINCT p\.code/);
            expect(queries.SQL_FIND_USER_ROLE_NAMES).toMatch(/SELECT DISTINCT r\.name/);
            expect(queries.SQL_FIND_USER_APPLICATION_IDS).toMatch(/SELECT DISTINCT acc\.application_id/);
        });
    });

    describe('findSessionLists', () => {
        it('devolve as três listas completas, numa conexão só', async () => {
            const codes = catalogLikeCodes();
            const conn = fakeConnection(new Map([
                [queries.SQL_FIND_USER_PERMISSION_CODES, codes.map(code => ({ code }))],
                [queries.SQL_FIND_USER_ROLE_NAMES, [{ name: 'GTPP_USER' }, { name: 'TI' }]],
                [queries.SQL_FIND_USER_APPLICATION_IDS, [{ application_id: 3 }, { application_id: '12' }]],
            ]));

            const lists = await new MysqlSessionAuthorizationRepository().findSessionLists(111);

            expect(lists.permissions).toEqual(codes);
            expect(lists.permissions.join(',')).toHaveLength(2168);
            expect(lists.roles).toEqual(['GTPP_USER', 'TI']);
            expect(lists.application_ids).toEqual([3, 12]);
            expect(mockGetConnection).toHaveBeenCalledTimes(1);
            expect(conn.execute).toHaveBeenCalledTimes(3);
            conn.execute.mock.calls.forEach(([, params]) => expect(params).toEqual([111]));
            expect(conn.release).toHaveBeenCalledTimes(1);
        });

        it('lista vazia é resposta válida', async () => {
            fakeConnection(new Map());
            await expect(new MysqlSessionAuthorizationRepository().findSessionLists(111))
                .resolves.toEqual({ roles: [], permissions: [], application_ids: [] });
        });

        it('erro do banco propaga com o código e a conexão volta ao pool', async () => {
            const error = Object.assign(new Error('SELECT command denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
            const conn = fakeConnection(new Map([[queries.SQL_FIND_USER_ROLE_NAMES, error]]));

            await expect(new MysqlSessionAuthorizationRepository().findSessionLists(111))
                .rejects.toMatchObject({ code: 'ER_TABLEACCESS_DENIED_ERROR' });
            expect(conn.release).toHaveBeenCalledTimes(1);
        });
    });

    describe('findStatus', () => {
        it('devolve o ad_status', async () => {
            const conn = fakeConnection(new Map([[queries.SQL_FIND_USER_STATUS, [{ ad_status: 'blocked' }]]]));
            await expect(new MysqlSessionAuthorizationRepository().findStatus(68)).resolves.toBe('blocked');
            expect(conn.execute).toHaveBeenCalledWith(queries.SQL_FIND_USER_STATUS, [68]);
            expect(conn.release).toHaveBeenCalledTimes(1);
        });

        it('devolve null quando o usuário não existe', async () => {
            fakeConnection(new Map());
            await expect(new MysqlSessionAuthorizationRepository().findStatus(68)).resolves.toBeNull();
        });

        it('libera a conexão quando a consulta falha', async () => {
            const conn = fakeConnection(new Map([[queries.SQL_FIND_USER_STATUS, new Error('Connection lost')]]));
            await expect(new MysqlSessionAuthorizationRepository().findStatus(68)).rejects.toThrow('Connection lost');
            expect(conn.release).toHaveBeenCalledTimes(1);
        });
    });
});
