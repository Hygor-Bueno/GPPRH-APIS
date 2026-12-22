/**
 * `POST /login` depois da GIPP-001: os cookies `accessToken` e `refreshToken`
 * levam só a identidade (`authz_v: 2`, sem `roles`, `permissions` e
 * `application_ids`), o `userRole` leva TODOS os papéis, e nenhum cookie sai
 * quando a carga das permissões falha (RN07).
 *
 * Os adapters são dublados como no teste do `/me`: `config/protheus` e
 * `config/sqlserver` abrem ConnectionPool no import.
 */

process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'teste-local';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'teste-local';
process.env.JWT_EXPIRES_ACCESS_IN = process.env.JWT_EXPIRES_ACCESS_IN || '15m';
process.env.JWT_EXPIRES_REFRESH_IN = process.env.JWT_EXPIRES_REFRESH_IN || '3d';

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const mockLogin = jest.fn();
const mockSessionAuthorization = { loadLists: jest.fn() };

jest.mock('../../application/auth/auth.use-cases', () => ({
    AuthUseCases: jest.fn(() => ({ login: mockLogin })),
}));
jest.mock('../../infrastructure/auth/mysql-auth.repository', () => ({ MysqlAuthRepository: jest.fn() }));
jest.mock('../../infrastructure/auth/sqlserver-protheus-employee.repository', () => ({
    SqlServerProtheusEmployeeRepository: jest.fn(),
}));
jest.mock('../../infrastructure/auth/ldap-authenticator.adapter', () => ({
    LdapAuthenticatorAdapter: jest.fn(),
}));
jest.mock('../../infrastructure/auth/session-authorization.shared', () => ({
    sharedSessionAuthorization: () => mockSessionAuthorization,
}));

const authController = require('../auth.controller');
const { AuthUseCases } = require('../../application/auth/auth.use-cases');
const { asyncHandler } = require('../../../../middlewares/async-handler.middleware');
const { errorHandler } = require('../../../../middlewares/error.middleware');
const { AppError } = require('../../../../errors/app.error');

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

/** 33 papéis, como o maior caso real (`lucas_silva`, V3 do 05-banco.md). */
const ROLES = Array.from({ length: 33 }, (_, i) => `PAPEL_${String(i).padStart(2, '0')}_TESTE`);

/** Sessão como `AuthUseCases#login` devolve (`mapUserWithOrganization`). */
const SESSION_USER = Object.freeze({
    id: 111,
    username: 'lucas_silva',
    name: 'LUCAS SILVA',
    nickname: 'LUCAS SILVA',
    registration: '000123',
    status: 'active',
    roles: ROLES,
    permissions: catalogLikeCodes(),
    application_ids: [1, 2, 3],
    must_change_password: false,
    company_code: '02',
    company_name: 'Pegpese',
    branch_code: '0202',
    branch_name: 'Interlagos',
    cost_center_code: '100',
    cost_center_description: 'TI',
});

function buildApp() {
    const app = express();
    app.use(express.json());
    app.post('/login', asyncHandler(authController.globalLogin));
    app.use(errorHandler);
    return app;
}

function setCookie(res, name) {
    const header = (res.headers['set-cookie'] || []).find(c => c.startsWith(`${name}=`));
    return header ? decodeURIComponent(header.split(';')[0].slice(name.length + 1)) : undefined;
}

let errorSpy;

beforeEach(() => {
    mockLogin.mockReset();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => errorSpy.mockRestore());

describe('POST /login — cookies da sessão (GIPP-001)', () => {
    it('monta o AuthUseCases com a instância única da autorização da sessão', () => {
        expect(AuthUseCases).toHaveBeenCalledWith(expect.objectContaining({ sessionAuthorization: mockSessionAuthorization }));
    });

    it('os tokens não levam as listas e levam authz_v 2', async () => {
        mockLogin.mockResolvedValue({ ...SESSION_USER });

        const res = await request(buildApp()).post('/login').send({ username: 'lucas_silva', password: 'x' });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ error: false, message: 'Login realizado com sucesso.' });

        const access = jwt.verify(setCookie(res, 'accessToken'), process.env.JWT_ACCESS_SECRET);
        const refresh = jwt.verify(setCookie(res, 'refreshToken'), process.env.JWT_REFRESH_SECRET);
        for (const token of [access, refresh]) {
            expect(token.authz_v).toBe(2);
            expect(token).not.toHaveProperty('roles');
            expect(token).not.toHaveProperty('permissions');
            expect(token).not.toHaveProperty('application_ids');
            expect(token).toMatchObject({ id: 111, username: 'lucas_silva', status: 'active', must_change_password: false });
        }
    });

    it('os tokens têm tamanho fixo e pequeno, mesmo com 112 permissões', async () => {
        mockLogin.mockResolvedValue({ ...SESSION_USER });

        const res = await request(buildApp()).post('/login').send({ username: 'lucas_silva', password: 'x' });

        expect(setCookie(res, 'accessToken').length).toBeLessThan(1200);
        expect(setCookie(res, 'refreshToken').length).toBeLessThan(1200);
    });

    it('o userRole leva todos os papéis (D1=A)', async () => {
        mockLogin.mockResolvedValue({ ...SESSION_USER });

        const res = await request(buildApp()).post('/login').send({ username: 'lucas_silva', password: 'x' });

        expect(setCookie(res, 'userRole')).toBe(ROLES.join(','));
    });

    it('os cookies continuam HttpOnly', async () => {
        mockLogin.mockResolvedValue({ ...SESSION_USER });

        const res = await request(buildApp()).post('/login').send({ username: 'lucas_silva', password: 'x' });

        expect(res.headers['set-cookie']).toHaveLength(3);
        res.headers['set-cookie'].forEach(cookie => expect(cookie).toMatch(/HttpOnly/i));
    });

    it('falha na carga das permissões: 503 com código próprio e nenhum cookie (RN07, CA17)', async () => {
        mockLogin.mockRejectedValue(new AppError(
            'Não foi possível carregar suas permissões. Tente novamente; se continuar, procure a TI.',
            503,
            { code: 'AUTH_PERMISSIONS_UNAVAILABLE' },
        ));

        const res = await request(buildApp()).post('/login').send({ username: 'lucas_silva', password: 'x' });

        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({
            error: true,
            code: 'AUTH_PERMISSIONS_UNAVAILABLE',
            message: 'Não foi possível carregar suas permissões. Tente novamente; se continuar, procure a TI.',
        });
        expect(res.headers['set-cookie']).toBeUndefined();
    });
});
