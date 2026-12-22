/**
 * Autenticação por cookie depois da GIPP-001, de ponta a ponta no Express:
 * `auth.middleware` (intocado) → `authenticateFromCookies` → `canAny`.
 *
 * O token `authz_v: 2` não carrega as listas; o servidor as carrega do banco
 * por linhas. O que estes testes protegem:
 * - lista acima de 1.024 bytes chega inteira ao `req.user` (o defeito);
 * - token antigo (sem `authz_v`) e token do portal gpprh seguem como antes;
 * - a renovação descarta as listas do refresh antigo e emite token sem elas;
 * - falha na carga nunca vira sessão parcial: 401 "Sessão expirada" + log.
 *
 * Só o repositório MySQL é dublado; o cache (`SessionAuthorizationUseCases`),
 * o JWT, o middleware e o `canAny` são os reais.
 */

process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'teste-local';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'teste-local';
process.env.JWT_EXPIRES_ACCESS_IN = process.env.JWT_EXPIRES_ACCESS_IN || '15m';
process.env.JWT_EXPIRES_REFRESH_IN = process.env.JWT_EXPIRES_REFRESH_IN || '3d';

jest.mock('../../../modules/global/infrastructure/auth/session-authorization.shared', () => {
    const { SessionAuthorizationUseCases } = jest.requireActual(
        '../../../modules/global/application/auth/session-authorization.use-cases',
    );
    const repository = { findSessionLists: jest.fn(), findStatus: jest.fn() };
    const instance = new SessionAuthorizationUseCases({ repository });
    return { sharedSessionAuthorization: () => instance, mockRepository: repository, mockInstance: instance };
});

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const authMiddleware = require('../../../middlewares/auth.middleware');
const { optionalAuth } = require('../../../middlewares/optional-auth.middleware');
const { canAny } = require('../../../middlewares/permission.middleware');
const { authenticateFromCookies } = require('../auth-session.service');
const { mockRepository, mockInstance } = require('../../../modules/global/infrastructure/auth/session-authorization.shared');

const FORBIDDEN = 'Você não tem permissão para acessar este recurso.';
const SESSION_EXPIRED = 'Sessão expirada. Faça login novamente.';

/**
 * `count` códigos distintos que, separados por vírgula, somam `joinedBytes`.
 * O padrão é o catálogo real de 21/12/2026: 112 permissões, 2.168 bytes.
 */
function catalogLikeCodes(count = 112, joinedBytes = 2168) {
    const codeBytes = joinedBytes - (count - 1);
    const base = Math.floor(codeBytes / count);
    const extra = codeBytes % count;
    return Array.from({ length: count }, (_, i) => {
        const length = base + (i < extra ? 1 : 0);
        return `P${String(i).padStart(3, '0')}_`.padEnd(length, 'X');
    });
}

const CATALOG = catalogLikeCodes();
const LAST_CODE = CATALOG[CATALOG.length - 1];

/** Identidade do token, como `toTokenClaims` monta (sem as listas). */
const IDENTITY = Object.freeze({
    id: 111,
    username: 'lucas_silva',
    name: 'LUCAS SILVA',
    nickname: 'LUCAS SILVA',
    registration: '000123',
    status: 'active',
    must_change_password: false,
    company_code: '02',
    company_name: 'Pegpese',
    branch_code: '0202',
    branch_name: 'Interlagos',
    cost_center_code: '100',
    cost_center_description: 'TI',
});

function lists(overrides = {}) {
    return { roles: ['TI', 'GTPP_USER'], permissions: [...CATALOG], application_ids: [1, 2, 3], ...overrides };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function accessToken(payload, { expired = false } = {}) {
    if (expired) {
        return jwt.sign({ ...payload, iat: nowSeconds() - 3600, exp: nowSeconds() - 60 }, process.env.JWT_ACCESS_SECRET);
    }
    return jwt.sign(payload, process.env.JWT_ACCESS_SECRET, { expiresIn: '15m' });
}

function refreshToken(payload) {
    return jwt.sign(payload, process.env.JWT_REFRESH_SECRET, { expiresIn: '3d' });
}

function cookieHeader(cookies) {
    return Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
}

/** Valor do cookie `name` no `Set-Cookie` da resposta, ou undefined. */
function setCookie(res, name) {
    const header = (res.headers['set-cookie'] || []).find(c => c.startsWith(`${name}=`));
    return header ? decodeURIComponent(header.split(';')[0].slice(name.length + 1)) : undefined;
}

function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.get('/ultima', authMiddleware, canAny(LAST_CODE), (req, res) => res.json({
        permissions: req.user.permissions,
        roles: req.user.roles,
        application_ids: req.user.application_ids,
    }));
    app.get('/nao-concedida', authMiddleware, canAny('PERMISSAO_QUE_NINGUEM_TEM'), (req, res) => res.json({ ok: true }));
    app.get('/publica', optionalAuth, (req, res) => res.json({ user: req.user ? req.user.id : null }));
    return app;
}

let errorSpy;
let logSpy;

beforeEach(() => {
    mockRepository.findSessionLists.mockReset();
    mockRepository.findStatus.mockReset();
    mockInstance._cache.clear();
    mockInstance._loading.clear();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
    errorSpy.mockRestore();
    logSpy.mockRestore();
});

describe('access token authz_v = 2 (formato novo)', () => {
    const token = () => accessToken({ ...IDENTITY, authz_v: 2 });

    it('o req.user recebe as 112 permissões (2.168 bytes) do banco', async () => {
        mockRepository.findSessionLists.mockResolvedValue(lists());

        const res = await request(buildApp()).get('/ultima').set('Cookie', cookieHeader({ accessToken: token() }));

        expect(res.status).toBe(200);
        expect(res.body.permissions).toEqual(CATALOG);
        expect(res.body.permissions.join(',')).toHaveLength(2168);
        expect(res.body.roles).toEqual(['TI', 'GTPP_USER']);
        expect(res.body.application_ids).toEqual([1, 2, 3]);
        expect(mockRepository.findSessionLists).toHaveBeenCalledWith(111);
    });

    it('o segundo uso do mesmo token nesta instância não vai ao banco', async () => {
        mockRepository.findSessionLists.mockResolvedValue(lists());
        const cookies = cookieHeader({ accessToken: token() });
        const app = buildApp();

        await request(app).get('/ultima').set('Cookie', cookies);
        const res = await request(app).get('/ultima').set('Cookie', cookies);

        expect(res.status).toBe(200);
        expect(mockRepository.findSessionLists).toHaveBeenCalledTimes(1);
    });

    it('SYSTEM_OWNER como último de 102 códigos dá bypass (CA09)', async () => {
        mockRepository.findSessionLists.mockResolvedValue(lists({ permissions: [...catalogLikeCodes(101, 1984), 'SYSTEM_OWNER'] }));

        const res = await request(buildApp()).get('/nao-concedida').set('Cookie', cookieHeader({ accessToken: token() }));

        expect(res.status).toBe(200);
    });

    it('sem SYSTEM_OWNER, rota de permissão não concedida responde 403 com a mensagem padrão (RN15)', async () => {
        mockRepository.findSessionLists.mockResolvedValue(lists());

        const res = await request(buildApp()).get('/nao-concedida').set('Cookie', cookieHeader({ accessToken: token() }));

        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: true, message: FORBIDDEN });
    });

    it('falha na carga do primeiro uso responde 401 "Sessão expirada" e registra momento requisicao', async () => {
        mockRepository.findSessionLists.mockRejectedValue(
            Object.assign(new Error('Timeout de 8000ms aguardando conexão livre no pool'), { code: undefined }),
        );
        const value = token();

        const res = await request(buildApp()).get('/ultima').set('Cookie', cookieHeader({ accessToken: value }));

        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: true, message: SESSION_EXPIRED });
        expect(errorSpy).toHaveBeenCalledWith('[auth] Falha ao carregar a autorização da sessão', {
            momento: 'requisicao',
            user_id: 111,
            username: 'lucas_silva',
            causa: 'Timeout de 8000ms aguardando conexão livre no pool',
        });
        expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(value);
    });

    it('depois de uma falha, a próxima requisição tenta de novo (falha não fica no cache)', async () => {
        mockRepository.findSessionLists
            .mockRejectedValueOnce(new Error('Connection lost'))
            .mockResolvedValueOnce(lists());
        const cookies = cookieHeader({ accessToken: token() });
        const app = buildApp();

        expect((await request(app).get('/ultima').set('Cookie', cookies)).status).toBe(401);
        expect((await request(app).get('/ultima').set('Cookie', cookies)).status).toBe(200);
    });

    it('optional-auth: falha na carga segue como anônimo, sem erro', async () => {
        mockRepository.findSessionLists.mockRejectedValue(new Error('Connection lost'));

        const res = await request(buildApp()).get('/publica').set('Cookie', cookieHeader({ accessToken: token() }));

        expect(res.status).toBe(200);
        expect(res.body.user).toBeNull();
    });
});

describe('access token sem authz_v', () => {
    it('formato antigo: usa as listas do próprio token, sem ir ao banco (D5=A)', async () => {
        const old = accessToken({ ...IDENTITY, roles: ['TI'], permissions: [LAST_CODE], application_ids: [1] });

        const res = await request(buildApp()).get('/ultima').set('Cookie', cookieHeader({ accessToken: old }));

        expect(res.status).toBe(200);
        expect(res.body.permissions).toEqual([LAST_CODE]);
        expect(mockRepository.findSessionLists).not.toHaveBeenCalled();
    });

    it('portal gpprh: token de candidato passa intocado (CA22)', async () => {
        const candidate = accessToken({ id: 9001, name: 'Candidato', permissions: 'CANDIDATE' });

        const { user, newAccessToken } = await authenticateFromCookies({ accessToken: candidate });

        expect(user.permissions).toBe('CANDIDATE');
        expect(newAccessToken).toBeNull();
        expect(mockRepository.findSessionLists).not.toHaveBeenCalled();
    });
});

describe('renovação (refresh)', () => {
    const expiredAccess = () => accessToken({ ...IDENTITY, authz_v: 2 }, { expired: true });

    it('refresh antigo: descarta as listas cortadas, relê do banco e emite access sem listas com authz_v 2', async () => {
        const cut = CATALOG.join(',').slice(0, 1024).split(',');
        const oldRefresh = refreshToken({ ...IDENTITY, roles: ['TI'], permissions: cut, application_ids: [1] });
        mockRepository.findStatus.mockResolvedValue('active');
        mockRepository.findSessionLists.mockResolvedValue(lists());

        const res = await request(buildApp()).get('/ultima')
            .set('Cookie', cookieHeader({ accessToken: expiredAccess(), refreshToken: oldRefresh }));

        expect(res.status).toBe(200);
        expect(res.body.permissions).toEqual(CATALOG);
        expect(res.body.application_ids).toEqual([1, 2, 3]);

        const issued = jwt.verify(setCookie(res, 'accessToken'), process.env.JWT_ACCESS_SECRET);
        expect(issued.authz_v).toBe(2);
        expect(issued).not.toHaveProperty('roles');
        expect(issued).not.toHaveProperty('permissions');
        expect(issued).not.toHaveProperty('application_ids');
        expect(issued).toMatchObject({ id: 111, username: 'lucas_silva', status: 'active', branch_code: '0202' });
    });

    it('refresh novo (authz_v 2): mesma renovação, e o access emitido já está no cache', async () => {
        const newRefresh = refreshToken({ ...IDENTITY, authz_v: 2 });
        mockRepository.findStatus.mockResolvedValue('active');
        mockRepository.findSessionLists.mockResolvedValue(lists());
        const app = buildApp();

        const renewed = await request(app).get('/ultima')
            .set('Cookie', cookieHeader({ accessToken: expiredAccess(), refreshToken: newRefresh }));
        const issued = setCookie(renewed, 'accessToken');
        const next = await request(app).get('/ultima').set('Cookie', cookieHeader({ accessToken: issued, refreshToken: newRefresh }));

        expect(renewed.status).toBe(200);
        expect(next.status).toBe(200);
        expect(next.body.permissions).toEqual(CATALOG);
        expect(mockRepository.findSessionLists).toHaveBeenCalledTimes(1);
    });

    it('relê o status: bloqueado responde 403 (CA13)', async () => {
        mockRepository.findStatus.mockResolvedValue('blocked');
        mockRepository.findSessionLists.mockResolvedValue(lists());

        const res = await request(buildApp()).get('/ultima')
            .set('Cookie', cookieHeader({ accessToken: expiredAccess(), refreshToken: refreshToken({ ...IDENTITY, authz_v: 2 }) }));

        expect(res.status).toBe(403);
        expect(res.body.message).toBe('Usuário inativo ou bloqueado');
    });

    it('falha na carga responde 401 "Sessão expirada" e registra momento renovacao (CA19)', async () => {
        mockRepository.findStatus.mockResolvedValue('active');
        mockRepository.findSessionLists.mockRejectedValue(
            Object.assign(new Error("SELECT command denied to user for table '_role_permissions'"), { code: 'ER_TABLEACCESS_DENIED_ERROR' }),
        );

        const res = await request(buildApp()).get('/ultima')
            .set('Cookie', cookieHeader({ accessToken: expiredAccess(), refreshToken: refreshToken({ ...IDENTITY, authz_v: 2 }) }));

        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: true, message: SESSION_EXPIRED });
        expect(res.headers['set-cookie']).toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith('[auth] Falha ao carregar a autorização da sessão', {
            momento: 'renovacao',
            user_id: 111,
            username: 'lucas_silva',
            causa: "ER_TABLEACCESS_DENIED_ERROR SELECT command denied to user for table '_role_permissions'",
        });
    });

    it('falha ao ler o status também responde 401', async () => {
        mockRepository.findStatus.mockRejectedValue(new Error('Connection lost'));

        const res = await request(buildApp()).get('/ultima')
            .set('Cookie', cookieHeader({ refreshToken: refreshToken({ ...IDENTITY, authz_v: 2 }) }));

        expect(res.status).toBe(401);
        expect(mockRepository.findSessionLists).not.toHaveBeenCalled();
    });

    it('usuário que não existe mais em _user responde 401', async () => {
        mockRepository.findStatus.mockResolvedValue(null);

        const res = await request(buildApp()).get('/ultima')
            .set('Cookie', cookieHeader({ refreshToken: refreshToken({ ...IDENTITY, authz_v: 2 }) }));

        expect(res.status).toBe(401);
        expect(res.body.message).toBe(SESSION_EXPIRED);
    });

    it('portal gpprh (sem status): renova como antes, sem ir ao banco', async () => {
        const candidateRefresh = refreshToken({ id: 9001, name: 'Candidato', permissions: 'CANDIDATE' });

        const { user, newAccessToken } = await authenticateFromCookies({ refreshToken: candidateRefresh });

        expect(user.permissions).toBe('CANDIDATE');
        const issued = jwt.verify(newAccessToken, process.env.JWT_ACCESS_SECRET);
        expect(issued.permissions).toBe('CANDIDATE');
        expect(issued).not.toHaveProperty('authz_v');
        expect(mockRepository.findStatus).not.toHaveBeenCalled();
        expect(mockRepository.findSessionLists).not.toHaveBeenCalled();
    });

    it('o access emitido para 300 códigos / 6.000 bytes fica abaixo de 1.200 caracteres (RN05)', async () => {
        const huge = catalogLikeCodes(300, 6000);
        mockRepository.findStatus.mockResolvedValue('active');
        mockRepository.findSessionLists.mockResolvedValue(lists({ permissions: huge }));

        const { user, newAccessToken } = await authenticateFromCookies({
            refreshToken: refreshToken({ ...IDENTITY, authz_v: 2 }),
        });

        expect(user.permissions).toHaveLength(300);
        expect(user.permissions.join(',')).toHaveLength(6000);
        expect(newAccessToken.length).toBeLessThan(1200);
    });
});

describe('sem tokens ou token inválido (sem mudança)', () => {
    it('sem cookie: 401 "Autenticação necessária."', async () => {
        const res = await request(buildApp()).get('/ultima');
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Autenticação necessária.');
    });

    it('token adulterado: 401 "Token de acesso inválido." sem ir ao banco', async () => {
        const forged = jwt.sign({ ...IDENTITY, authz_v: 2 }, 'outro-segredo', { expiresIn: '15m' });

        const res = await request(buildApp()).get('/ultima').set('Cookie', cookieHeader({ accessToken: forged }));

        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Token de acesso inválido.');
        expect(mockRepository.findSessionLists).not.toHaveBeenCalled();
    });
});
