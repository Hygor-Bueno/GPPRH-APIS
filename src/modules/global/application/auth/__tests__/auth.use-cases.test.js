// `bcrypt`'s native binding doesn't load on this Windows dev box over a UNC
// path — mocked with the pure-JS, hash-format-compatible `bcryptjs` for THIS
// TEST ONLY (used transitively via `User.setPassword`). Production code still
// requires the real `bcrypt`, untouched.
jest.mock('bcrypt', () => require('bcryptjs'));

const bcrypt = require('bcrypt');
const { AuthUseCases } = require('../auth.use-cases');
const { AuthRepositoryPort } = require('../ports/auth-repository.port');
const { ProtheusEmployeeRepositoryPort } = require('../ports/protheus-employee-repository.port');
const { LdapAuthenticatorPort } = require('../ports/ldap-authenticator.port');
const { AppError } = require('../../../../../errors/app.error');
const { UnauthorizedError } = require('../../../../../errors/unauthorized.error');

// Espelha o retorno de `sp_get_user_authorization`. Se a procedure ganhar uma
// coluna, este fixture precisa acompanhar — o mapper recusa payload incompleto.
const SESSION_ROW = {
    id: 1, user: 'fulano', name: 'Fulano Silva', registration: '123', ad_status: 'active',
    roles: 'ADMIN', permissions: 'A,B', application_ids: '1,2', branch_code: '0101',
    must_change_password: 0,
};

function makeFakeRepository(overrides = {}) {
    const repo = new AuthRepositoryPort();
    repo.findUserAuthorization = jest.fn().mockResolvedValue(SESSION_ROW);
    repo.findLocalUserByUsername = jest.fn().mockResolvedValue(null);
    // Primeiro login: não há vínculo antes do upsert; depois dele, o usuário 1.
    repo.findUserByAdGuid = jest.fn().mockResolvedValueOnce(null).mockResolvedValue({ id: 1 });
    repo.upsertAdLogin = jest.fn().mockResolvedValue({ result: 'LOGIN_OK' });
    return Object.assign(repo, overrides);
}

function makeFakeProtheusRepository(overrides = {}) {
    const repo = new ProtheusEmployeeRepositoryPort();
    repo.findEmployeeDataByName = jest.fn().mockResolvedValue([{ RA_NOME: 'Fulano', RA_MAT: '123', M0_CODFIL: '0101', TABELA: 'SRA020' }]);
    repo.findUserOrganization = jest.fn().mockResolvedValue({});
    return Object.assign(repo, overrides);
}

function makeFakeLdap(overrides = {}) {
    const ldap = new LdapAuthenticatorPort();
    ldap.authenticate = jest.fn().mockResolvedValue({ guid: 'guid-123', name: 'Fulano' });
    return Object.assign(ldap, overrides);
}

/** Listas completas, como `SessionAuthorizationUseCases#loadLists` devolve. */
const SESSION_LISTS = Object.freeze({ roles: ['ADMIN'], permissions: ['A', 'B'], application_ids: [1, 2] });

function makeFakeSessionAuthorization(overrides = {}) {
    return {
        loadLists: jest.fn().mockResolvedValue({
            roles: [...SESSION_LISTS.roles],
            permissions: [...SESSION_LISTS.permissions],
            application_ids: [...SESSION_LISTS.application_ids],
        }),
        ...overrides,
    };
}

function makeUseCases({ repository, protheusRepository, ldapAuthenticator, sessionAuthorization } = {}) {
    return new AuthUseCases({
        repository: repository ?? makeFakeRepository(),
        protheusRepository: protheusRepository ?? makeFakeProtheusRepository(),
        ldapAuthenticator: ldapAuthenticator ?? makeFakeLdap(),
        sessionAuthorization: sessionAuthorization ?? makeFakeSessionAuthorization(),
    });
}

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

describe('AuthUseCases', () => {
    describe('login via AD — existing user', () => {
        it('should update the cached password and NOT query protheus employee data', async () => {
            const repository = makeFakeRepository({
                findUserByAdGuid: jest.fn().mockResolvedValue({ id: 1, name: 'Fulano', registration: '123', branch_code: '0101', table_protheus: 'SRA020' }),
            });
            const protheusRepository = makeFakeProtheusRepository();
            const useCases = makeUseCases({ repository, protheusRepository });

            const result = await useCases.login('fulano', 'senha123');

            expect(repository.upsertAdLogin).toHaveBeenCalledTimes(1);
            expect(protheusRepository.findEmployeeDataByName).not.toHaveBeenCalled();
            expect(repository.findUserAuthorization).toHaveBeenCalledWith('1');
            expect(result.username).toBe('fulano');
        });
    });

    describe('login via AD — first login (no existing mapping)', () => {
        it('should look up protheus employee data and create the local user', async () => {
            const repository = makeFakeRepository();
            const protheusRepository = makeFakeProtheusRepository();
            const useCases = makeUseCases({ repository, protheusRepository });

            await useCases.login('fulano', 'senha123');

            expect(protheusRepository.findEmployeeDataByName).toHaveBeenCalledWith('Fulano');
            expect(repository.upsertAdLogin).toHaveBeenCalledTimes(1);
            expect(repository.findUserAuthorization).toHaveBeenCalledWith('1');
        });

        it('should refuse the login when the procedure did not link the AD GUID', async () => {
            const repository = makeFakeRepository({ findUserByAdGuid: jest.fn().mockResolvedValue(null) });
            const useCases = makeUseCases({ repository });

            await expect(useCases.login('fulano', 'senha123')).rejects.toMatchObject({ code: 'AD_LINK_MISSING' });
            expect(repository.findUserAuthorization).not.toHaveBeenCalled();
        });
    });

    // Incidente de 06/10/2026: a colaboradora 461 entrou com a sessão do
    // diretor (id 3) porque o GUID dela, '3c214b06…', era passado para a
    // procedure e o MySQL convertia o prefixo numérico em 3 ao comparar com `id`.
    describe('session identity (GUID never reaches sp_get_user_authorization)', () => {
        const MARIA_GUID = '3c214b065be561478711df9be388e9f5';
        const MARIA_ROW = { id: 461, name: 'MARIA', registration: '003780', branch_code: '0209', table_protheus: 'SRA020' };

        it('should look the session up by the local id, never by the GUID', async () => {
            const repository = makeFakeRepository({
                findUserByAdGuid: jest.fn().mockResolvedValue(MARIA_ROW),
                findUserAuthorization: jest.fn().mockResolvedValue({ ...SESSION_ROW, id: 461 }),
            });
            const ldapAuthenticator = makeFakeLdap({ authenticate: jest.fn().mockResolvedValue({ guid: MARIA_GUID, name: 'Maria Elis dos Santos' }) });

            await makeUseCases({ repository, ldapAuthenticator }).login('Maria.Santos', 'x');

            expect(repository.findUserAuthorization).toHaveBeenCalledTimes(1);
            expect(repository.findUserAuthorization).toHaveBeenCalledWith('461');
        });

        it('should refuse the session when the procedure returns a different user', async () => {
            const repository = makeFakeRepository({
                findUserByAdGuid: jest.fn().mockResolvedValue(MARIA_ROW),
                findUserAuthorization: jest.fn().mockResolvedValue({ ...SESSION_ROW, id: 3, user: 'edson' }),
            });
            const ldapAuthenticator = makeFakeLdap({ authenticate: jest.fn().mockResolvedValue({ guid: MARIA_GUID, name: 'Maria Elis dos Santos' }) });
            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

            await expect(makeUseCases({ repository, ldapAuthenticator }).login('Maria.Santos', 'x'))
                .rejects.toMatchObject({ code: 'SESSION_IDENTITY_MISMATCH' });

            errorSpy.mockRestore();
        });
    });

    describe('AD failure -> local fallback', () => {
        it('should fall back to local login when AD rejects with invalid credentials', async () => {
            const ldapAuthenticator = makeFakeLdap({ authenticate: jest.fn().mockRejectedValue(new Error('Invalid Credentials')) });
            const localHash = (await bcrypt.hash('senhaLocal', 10)).replace('$2b$', '$2y$');
            const repository = makeFakeRepository({
                findLocalUserByUsername: jest.fn().mockResolvedValue({ id: 42, password: localHash }),
                findUserAuthorization: jest.fn().mockResolvedValue({ ...SESSION_ROW, id: 42 }),
            });
            const useCases = makeUseCases({ repository, ldapAuthenticator });

            await useCases.login('fulano', 'senhaLocal');

            expect(repository.findLocalUserByUsername).toHaveBeenCalledWith('fulano');
            expect(repository.findUserAuthorization).toHaveBeenCalledWith('42');
        });

        it('should NOT fall back to local login when the AD service itself is unavailable', async () => {
            const ldapAuthenticator = makeFakeLdap({ authenticate: jest.fn().mockRejectedValue(new Error('connect ETIMEDOUT')) });
            const repository = makeFakeRepository();
            const useCases = makeUseCases({ repository, ldapAuthenticator });

            await expect(useCases.login('fulano', 'x')).rejects.toThrow(AppError);
            expect(repository.findLocalUserByUsername).not.toHaveBeenCalled();
        });
    });

    describe('local login', () => {
        it('should throw UnauthorizedError when the user does not exist locally', async () => {
            const ldapAuthenticator = makeFakeLdap({ authenticate: jest.fn().mockRejectedValue(new Error('Invalid Credentials')) });
            const repository = makeFakeRepository({ findLocalUserByUsername: jest.fn().mockResolvedValue(null) });
            const useCases = makeUseCases({ repository, ldapAuthenticator });

            await expect(useCases.login('ninguem', 'x')).rejects.toThrow(UnauthorizedError);
        });

        it('should throw UnauthorizedError for a wrong password', async () => {
            const ldapAuthenticator = makeFakeLdap({ authenticate: jest.fn().mockRejectedValue(new Error('Invalid Credentials')) });
            const localHash = (await bcrypt.hash('senhaCerta', 10)).replace('$2b$', '$2y$');
            const repository = makeFakeRepository({
                findLocalUserByUsername: jest.fn().mockResolvedValue({ id: 42, password: localHash }),
            });
            const useCases = makeUseCases({ repository, ldapAuthenticator });

            await expect(useCases.login('fulano', 'senhaErrada')).rejects.toThrow(UnauthorizedError);
        });
    });

    describe('_buildSessionUser', () => {
        it('should enrich the session payload with protheus organization data', async () => {
            const protheusRepository = makeFakeProtheusRepository({
                findUserOrganization: jest.fn().mockResolvedValue({ M0_NOMECOM: 'Acme' }),
            });
            const useCases = makeUseCases({ protheusRepository });

            const result = await useCases.login('fulano', 'senha123');

            expect(protheusRepository.findUserOrganization).toHaveBeenCalledWith('123', '0101');
            expect(result.company_name).toBe('Acme');
        });

        // A matrícula não é única entre empresas — 86 delas aparecem em mais de
        // uma filial. Como a busca no Protheus usa só a primeira linha, sem a
        // filial a sessão pode herdar empresa e centro de custo de outra pessoa.
        it('should pass the branch along so the Protheus lookup is unambiguous', async () => {
            const protheusRepository = makeFakeProtheusRepository({
                findUserOrganization: jest.fn().mockResolvedValue({}),
            });
            const useCases = makeUseCases({ protheusRepository });

            await useCases.login('fulano', 'senha123');

            const [registration, branchCode] = protheusRepository.findUserOrganization.mock.calls[0];
            expect(registration).toBe('123');
            expect(branchCode).toBe('0101');
        });
    });

    // GIPP-001: as listas vêm por linhas (`loadLists`), nunca do texto
    // GROUP_CONCAT da procedure, que corta em 1.024 bytes.
    describe('listas completas no login (GIPP-001)', () => {
        let errorSpy;
        let warnSpy;

        beforeEach(() => {
            errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
            warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        });

        afterEach(() => {
            errorSpy.mockRestore();
            warnSpy.mockRestore();
        });

        it('deve carregar as listas pelo id local do usuário autenticado', async () => {
            const sessionAuthorization = makeFakeSessionAuthorization();
            await makeUseCases({ sessionAuthorization }).login('fulano', 'senha123');
            expect(sessionAuthorization.loadLists).toHaveBeenCalledWith(1);
        });

        it('deve entregar as 112 permissões (2.168 bytes) mesmo com a procedure cortada em 1.024', async () => {
            const full = catalogLikeCodes();
            const repository = makeFakeRepository({
                findUserAuthorization: jest.fn().mockResolvedValue({
                    ...SESSION_ROW,
                    permissions: full.join(',').slice(0, 1024),
                }),
            });
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockResolvedValue({ roles: ['TI'], permissions: full, application_ids: [1] }),
            });

            const result = await makeUseCases({ repository, sessionAuthorization }).login('fulano', 'senha123');

            expect(result.permissions).toEqual(full);
            expect(result.permissions.join(',')).toHaveLength(2168);
        });

        it.each([
            ['U-102 sem dono: 101 códigos', 101],
            ['U-DONO: 102 códigos com SYSTEM_OWNER por último', 102],
        ])('%s chegam todos', async (_label, count) => {
            const codes = catalogLikeCodes(101, 1984);
            const permissions = count === 102 ? [...codes, 'SYSTEM_OWNER'] : codes;
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockResolvedValue({ roles: ['TI'], permissions, application_ids: [1] }),
            });

            const result = await makeUseCases({ sessionAuthorization }).login('fulano', 'senha123');

            expect(result.permissions).toHaveLength(count);
            expect(result.permissions.includes('SYSTEM_OWNER')).toBe(count === 102);
        });

        it('deve recusar com 503 AUTH_PERMISSIONS_UNAVAILABLE quando a carga falha (RN07)', async () => {
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockRejectedValue(Object.assign(new Error('pool esgotado'), { code: 'ETIMEDOUT' })),
            });

            const promise = makeUseCases({ sessionAuthorization }).login('fulano', 'senha123');

            await expect(promise).rejects.toBeInstanceOf(AppError);
            await expect(promise).rejects.toMatchObject({
                statusCode: 503,
                code: 'AUTH_PERMISSIONS_UNAVAILABLE',
                message: 'Não foi possível carregar suas permissões. Tente novamente; se continuar, procure a TI.',
            });
        });

        it('deve registrar a falha no log com momento login, id, login e causa — sem senha nem lista (RN08)', async () => {
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockRejectedValue(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })),
            });

            await expect(makeUseCases({ sessionAuthorization }).login('fulano', 'senhaSecreta123')).rejects.toThrow();

            expect(errorSpy).toHaveBeenCalledWith('[auth] Falha ao carregar a autorização da sessão', {
                momento: 'login',
                user_id: 1,
                username: 'fulano',
                causa: 'PROTOCOL_CONNECTION_LOST Connection lost',
            });
            const logged = JSON.stringify(errorSpy.mock.calls);
            expect(logged).not.toContain('senhaSecreta123');
        });

        it('não deve consultar o Protheus nem montar sessão quando a carga falha', async () => {
            const protheusRepository = makeFakeProtheusRepository();
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockRejectedValue(new Error('falhou')),
            });

            await expect(makeUseCases({ protheusRepository, sessionAuthorization }).login('fulano', 'x')).rejects.toThrow();
            expect(protheusRepository.findUserOrganization).not.toHaveBeenCalled();
        });

        it.each([
            ['sem papel', { roles: [], permissions: [], application_ids: [1] }],
            ['sem aplicação', { roles: ['TI'], permissions: ['A'], application_ids: [] }],
        ])('deve recusar com a mensagem da RN16 quando a leitura vem %s', async (_label, lists) => {
            const sessionAuthorization = makeFakeSessionAuthorization({ loadLists: jest.fn().mockResolvedValue(lists) });

            await expect(makeUseCases({ sessionAuthorization }).login('fulano', 'x')).rejects.toMatchObject({
                message: 'O usuário não possui permissão atribuída.',
                statusCode: 400,
            });
            expect(warnSpy).toHaveBeenCalledWith(
                '[auth] Login recusado: sem papel ou sem aplicação na leitura das listas',
                expect.objectContaining({ momento: 'login', user_id: 1, username: 'fulano' }),
            );
        });

        it('deve aceitar papel sem nenhuma permissão (CA06)', async () => {
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockResolvedValue({ roles: ['VAZIO'], permissions: [], application_ids: [1] }),
            });

            const result = await makeUseCases({ sessionAuthorization }).login('fulano', 'x');

            expect(result.permissions).toEqual([]);
        });

        it('deve repassar a lista sem repetição como o repositório devolve (CA05)', async () => {
            // O DISTINCT é do SQL: o repositório simulado devolve sem repetir,
            // e o caso de uso não deve duplicar nem reordenar.
            const sessionAuthorization = makeFakeSessionAuthorization({
                loadLists: jest.fn().mockResolvedValue({ roles: ['R1', 'R2'], permissions: ['A', 'B'], application_ids: [1] }),
            });

            const result = await makeUseCases({ sessionAuthorization }).login('fulano', 'x');

            expect(result.permissions).toEqual(['A', 'B']);
        });

        it('não deve carregar as listas quando a identidade não confere', async () => {
            const repository = makeFakeRepository({
                findUserAuthorization: jest.fn().mockResolvedValue({ ...SESSION_ROW, id: 3 }),
            });
            const sessionAuthorization = makeFakeSessionAuthorization();

            await expect(makeUseCases({ repository, sessionAuthorization }).login('fulano', 'x'))
                .rejects.toMatchObject({ code: 'SESSION_IDENTITY_MISMATCH' });
            expect(sessionAuthorization.loadLists).not.toHaveBeenCalled();
        });
    });
});

describe('getPhotoFileId', () => {
    it('repassa o id do usuário para a porta', async () => {
        const repository = makeFakeRepository({ findPhotoFileId: jest.fn().mockResolvedValue(1842) });
        const useCases = makeUseCases({ repository });

        await expect(useCases.getPhotoFileId(397)).resolves.toBe(1842);
        expect(repository.findPhotoFileId).toHaveBeenCalledWith(397);
    });

    it('devolve null quando não há foto ativa', async () => {
        const repository = makeFakeRepository({ findPhotoFileId: jest.fn().mockResolvedValue(null) });

        await expect(makeUseCases({ repository }).getPhotoFileId(397)).resolves.toBeNull();
    });
});
