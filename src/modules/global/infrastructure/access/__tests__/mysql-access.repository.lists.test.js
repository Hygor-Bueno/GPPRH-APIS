/**
 * Listas da Gestão de Acessos sem GROUP_CONCAT (GIPP-001, D2=A).
 *
 * `findUserById` alimenta a trava "conta de dono só outro dono altera" (o
 * alvo vem dele) e a tela do usuário; `findRoles`/`findRoleById`, a tela de
 * papéis; `findUsers`, a coluna de papéis da lista de usuários. Todas
 * devolviam o texto cortado em 1.024 bytes. O formato da resposta é o mesmo;
 * o conteúdo passa a vir inteiro.
 */

const mockGetConnection = jest.fn();

jest.mock('../../../../../config/mysql', () => ({
    poolGlobal: { getConnection: () => mockGetConnection() },
}));

const { MysqlAccessRepository } = require('../mysql-access.repository');
const queries = require('../../../repositories/mysql/access.queries');
const { AppError } = require('../../../../../errors/app.error');

/** `count` códigos distintos que, separados por vírgula, somam `joinedBytes`. */
function catalogLikeCodes(count = 112, joinedBytes = 2168) {
    const codeBytes = joinedBytes - (count - 1);
    const base = Math.floor(codeBytes / count);
    const extra = codeBytes % count;
    return Array.from({ length: count }, (_, i) => {
        const length = base + (i < extra ? 1 : 0);
        return `P${String(i).padStart(3, '0')}_`.padEnd(length, 'X');
    });
}

/** Conexão falsa: responde pela consulta exata; registra a ordem. */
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

const USER_ROW = Object.freeze({ id: 111, user: 'lucas_silva', name: 'LUCAS', ad_status: 'active' });

describe('MysqlAccessRepository — listas completas', () => {
    beforeEach(() => jest.clearAllMocks());

    describe('consultas', () => {
        it.each([
            ['sqlGetUsers', queries.sqlGetUsers({}).sql],
            ['sqlGetUserRolePairs', queries.sqlGetUserRolePairs()],
            ['sqlGetUserById', queries.sqlGetUserById()],
            ['sqlGetUserRoleNames', queries.sqlGetUserRoleNames()],
            ['sqlGetUserPermissionCodes', queries.sqlGetUserPermissionCodes()],
            ['sqlGetRoles', queries.sqlGetRoles()],
            ['sqlGetRolePermissionPairs', queries.sqlGetRolePermissionPairs()],
            ['sqlGetRoleById', queries.sqlGetRoleById()],
            ['sqlGetRolePermissionPairsByRole', queries.sqlGetRolePermissionPairsByRole()],
        ])('%s não usa GROUP_CONCAT', (_name, sql) => {
            expect(sql).not.toMatch(/GROUP_CONCAT/i);
        });

        it('os pares de papel-código têm o mesmo filtro de dono da lista de papéis', () => {
            expect(queries.sqlGetRolePermissionPairs()).toMatch(/NOT EXISTS[\s\S]*'SYSTEM_OWNER'/);
            expect(queries.sqlGetRoles()).toMatch(/NOT EXISTS[\s\S]*'SYSTEM_OWNER'/);
        });

        it('a lista de usuários continua com os filtros parametrizados', () => {
            const { sql, params } = queries.sqlGetUsers({ ad_status: 'active', name: 'luc', registration: '1', branch_code: '0202' });
            expect(params).toEqual(['active', '%LUC%', '1', '0202']);
            expect(sql.match(/\?/g)).toHaveLength(4);
        });
    });

    describe('findUserById', () => {
        it('devolve papéis e permissões em texto, completos (CA29)', async () => {
            const codes = [...catalogLikeCodes(101, 1984), 'SYSTEM_OWNER'];
            const conn = fakeConnection(new Map([
                [queries.sqlGetUserById(), [{ ...USER_ROW }]],
                [queries.sqlGetUserRoleNames(), [{ name: 'DONO' }, { name: 'TI' }]],
                [queries.sqlGetUserPermissionCodes(), codes.map(code => ({ code }))],
            ]));

            const user = await new MysqlAccessRepository().findUserById(111);

            expect(user).toEqual({ ...USER_ROW, roles: 'DONO,TI', permissions: codes.join(',') });
            expect(user.permissions.split(',')).toHaveLength(102);
            expect(user.permissions.endsWith('SYSTEM_OWNER')).toBe(true);
            expect(mockGetConnection).toHaveBeenCalledTimes(1);
            conn.execute.mock.calls.forEach(([, params]) => expect(params).toEqual([111]));
            expect(conn.release).toHaveBeenCalledTimes(1);
        });

        it('sem papel: roles e permissions null, como antes', async () => {
            fakeConnection(new Map([[queries.sqlGetUserById(), [{ ...USER_ROW }]]]));
            const user = await new MysqlAccessRepository().findUserById(111);
            expect(user.roles).toBeNull();
            expect(user.permissions).toBeNull();
        });

        it('usuário inexistente: null, sem consultar as listas', async () => {
            const conn = fakeConnection(new Map());
            await expect(new MysqlAccessRepository().findUserById(999)).resolves.toBeNull();
            expect(conn.execute).toHaveBeenCalledTimes(1);
            expect(conn.release).toHaveBeenCalledTimes(1);
        });

        it('erro do banco vira AppError 500 e libera a conexão', async () => {
            const conn = fakeConnection(new Map([
                [queries.sqlGetUserById(), [{ ...USER_ROW }]],
                [queries.sqlGetUserPermissionCodes(), Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })],
            ]));

            const promise = new MysqlAccessRepository().findUserById(111);

            await expect(promise).rejects.toBeInstanceOf(AppError);
            await expect(promise).rejects.toMatchObject({ statusCode: 500, code: 'PROTOCOL_CONNECTION_LOST' });
            expect(conn.release).toHaveBeenCalledTimes(1);
        });
    });

    describe('findRoles', () => {
        it('monta o texto de cada papel a partir dos pares', async () => {
            const codes = catalogLikeCodes();
            fakeConnection(new Map([
                [queries.sqlGetRoles(), [{ id: 4, name: 'GRANDE', description: null }, { id: 9, name: 'VAZIO', description: 'x' }]],
                [queries.sqlGetRolePermissionPairs(), codes.map(code => ({ role_id: 4, code }))],
            ]));

            const roles = await new MysqlAccessRepository().findRoles();

            expect(roles).toEqual([
                { id: 4, name: 'GRANDE', description: null, permissions: codes.join(',') },
                { id: 9, name: 'VAZIO', description: 'x', permissions: null },
            ]);
            expect(roles[0].permissions).toHaveLength(2168);
        });
    });

    describe('findRoleById', () => {
        it('devolve o papel com o texto completo', async () => {
            const conn = fakeConnection(new Map([
                [queries.sqlGetRoleById(), [{ id: 4, name: 'GRANDE', description: null }]],
                [queries.sqlGetRolePermissionPairsByRole(), [{ role_id: 4, code: 'A' }, { role_id: 4, code: 'B' }]],
            ]));

            await expect(new MysqlAccessRepository().findRoleById(4))
                .resolves.toEqual({ id: 4, name: 'GRANDE', description: null, permissions: 'A,B' });
            expect(conn.execute).toHaveBeenCalledWith(queries.sqlGetRolePermissionPairsByRole(), [4]);
        });

        it('papel inexistente: null', async () => {
            fakeConnection(new Map());
            await expect(new MysqlAccessRepository().findRoleById(4)).resolves.toBeNull();
        });
    });

    describe('findUsers', () => {
        it('a coluna roles vem completa (33 papéis), e null para quem não tem', async () => {
            const roleNames = Array.from({ length: 33 }, (_, i) => `PAPEL_${String(i).padStart(2, '0')}`);
            const { sql, params } = queries.sqlGetUsers({ ad_status: 'active' });
            const conn = fakeConnection(new Map([
                [sql, [{ id: 111, user: 'lucas_silva' }, { id: 5, user: 'sem_papel' }]],
                [queries.sqlGetUserRolePairs(), roleNames.map(name => ({ user_id: 111, name }))],
            ]));

            const users = await new MysqlAccessRepository().findUsers({ ad_status: 'active' });

            expect(users).toEqual([
                { id: 111, user: 'lucas_silva', roles: roleNames.join(',') },
                { id: 5, user: 'sem_papel', roles: null },
            ]);
            expect(conn.execute).toHaveBeenCalledWith(sql, params);
            expect(conn.release).toHaveBeenCalledTimes(1);
        });
    });
});
