/**
 * Cache das listas da sessão por token (GIPP-001).
 *
 * O que estes testes protegem é o limite de revogação (RN14): a entrada
 * pertence a UM token (`id + iat`), nunca é servida vencida e nunca guarda
 * falha. Um erro aqui deixaria uma permissão retirada valer além da próxima
 * renovação, ou uma requisição de um usuário receber a lista de outro.
 */

const {
    SessionAuthorizationUseCases,
    LOAD_MOMENT,
    logLoadFailure,
} = require('../session-authorization.use-cases');
const { SessionAuthorizationRepositoryPort } = require('../ports/session-authorization-repository.port');

const T0 = 1_798_000_000_000; // ms
const IAT = T0 / 1000;
const TTL_MS = 30 * 60 * 1000;

function makeRepository(overrides = {}) {
    const repo = new SessionAuthorizationRepositoryPort();
    repo.findSessionLists = jest.fn().mockResolvedValue({
        roles: ['TI'], permissions: ['A', 'B'], application_ids: [1, 2],
    });
    repo.findStatus = jest.fn().mockResolvedValue('active');
    return Object.assign(repo, overrides);
}

function makeUseCases({ repository = makeRepository(), clock = { now: T0 }, maxEntries, accessTtlMs = TTL_MS } = {}) {
    const useCases = new SessionAuthorizationUseCases({
        repository,
        now: () => clock.now,
        maxEntries,
        accessTtlMs,
    });
    return { useCases, repository, clock };
}

function token(overrides = {}) {
    return { id: 111, iat: IAT, exp: IAT + 30 * 60, ...overrides };
}

/** Promise controlável, para simular a carga em andamento. */
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

describe('SessionAuthorizationUseCases', () => {
    describe('loadLists', () => {
        it('vai sempre ao banco, sem cache', async () => {
            const { useCases, repository } = makeUseCases();

            await useCases.loadLists(111);
            await useCases.loadLists(111);

            expect(repository.findSessionLists).toHaveBeenCalledTimes(2);
            expect(repository.findSessionLists).toHaveBeenCalledWith(111);
        });

        it('passa o id como número', async () => {
            const { useCases, repository } = makeUseCases();
            await useCases.loadLists('68');
            expect(repository.findSessionLists).toHaveBeenCalledWith(68);
        });

        it.each([undefined, null, 0, -1, 'abc', '3c214b06', 1.5])('recusa id inválido (%p) sem ir ao banco', async id => {
            const { useCases, repository } = makeUseCases();
            await expect(useCases.loadLists(id)).rejects.toThrow(/Id de usuário inválido/);
            expect(repository.findSessionLists).not.toHaveBeenCalled();
        });

        it('recusa resposta sem alguma das listas (fecha na dúvida)', async () => {
            const repository = makeRepository({
                findSessionLists: jest.fn().mockResolvedValue({ roles: ['TI'], permissions: ['A'] }),
            });
            const { useCases } = makeUseCases({ repository });
            await expect(useCases.loadLists(111)).rejects.toThrow(/incompletas/);
        });

        it('devolve a lista de 112 códigos inteira', async () => {
            const codes = Array.from({ length: 112 }, (_, i) => `CODIGO_${String(i).padStart(3, '0')}_XXXXXX`);
            const repository = makeRepository({
                findSessionLists: jest.fn().mockResolvedValue({ roles: ['TI'], permissions: codes, application_ids: [1] }),
            });
            const { useCases } = makeUseCases({ repository });

            const lists = await useCases.loadLists(111);

            expect(lists.permissions).toEqual(codes);
            expect(lists.permissions.join(',').length).toBeGreaterThan(1024);
        });
    });

    describe('loadStatus', () => {
        it('devolve o ad_status do repositório', async () => {
            const { useCases, repository } = makeUseCases();
            await expect(useCases.loadStatus(111)).resolves.toBe('active');
            expect(repository.findStatus).toHaveBeenCalledWith(111);
        });

        it('devolve null quando o usuário não existe', async () => {
            const { useCases } = makeUseCases({ repository: makeRepository({ findStatus: jest.fn().mockResolvedValue(null) }) });
            await expect(useCases.loadStatus(111)).resolves.toBeNull();
        });
    });

    describe('listsForToken', () => {
        it('falta: carrega do banco', async () => {
            const { useCases, repository } = makeUseCases();

            const lists = await useCases.listsForToken(token());

            expect(lists).toEqual({ roles: ['TI'], permissions: ['A', 'B'], application_ids: [1, 2] });
            expect(repository.findSessionLists).toHaveBeenCalledWith(111);
        });

        it('acerto: o mesmo token não volta ao banco', async () => {
            const { useCases, repository } = makeUseCases();

            await useCases.listsForToken(token());
            await useCases.listsForToken(token());

            expect(repository.findSessionLists).toHaveBeenCalledTimes(1);
        });

        it('chave por iat: dois tokens do mesmo usuário não dividem entrada (RN14)', async () => {
            const repository = makeRepository({
                findSessionLists: jest.fn()
                    .mockResolvedValueOnce({ roles: ['TI'], permissions: ['ANTIGA'], application_ids: [1] })
                    .mockResolvedValueOnce({ roles: ['TI'], permissions: ['NOVA'], application_ids: [1] }),
            });
            const { useCases } = makeUseCases({ repository });

            const before = await useCases.listsForToken(token({ iat: IAT }));
            const after = await useCases.listsForToken(token({ iat: IAT + 1800 }));

            expect(before.permissions).toEqual(['ANTIGA']);
            expect(after.permissions).toEqual(['NOVA']);
            expect(repository.findSessionLists).toHaveBeenCalledTimes(2);
        });

        it('sem mistura entre usuários com o mesmo iat', async () => {
            const repository = makeRepository({
                findSessionLists: jest.fn(async id => ({ roles: [`R${id}`], permissions: [`P${id}`], application_ids: [id] })),
            });
            const { useCases } = makeUseCases({ repository });

            const lucas = await useCases.listsForToken(token({ id: 111 }));
            const devTi = await useCases.listsForToken(token({ id: 68 }));

            expect(lucas.permissions).toEqual(['P111']);
            expect(devTi.permissions).toEqual(['P68']);
        });

        it('vence no exp do token: depois dele, volta ao banco', async () => {
            const { useCases, repository, clock } = makeUseCases();
            const t = token({ exp: IAT + 60 });

            await useCases.listsForToken(t);
            clock.now = T0 + 59_999;
            await useCases.listsForToken(t);
            expect(repository.findSessionLists).toHaveBeenCalledTimes(1);

            clock.now = T0 + 60_000;
            await useCases.listsForToken(t);
            expect(repository.findSessionLists).toHaveBeenCalledTimes(2);
        });

        it('vence pelo teto da validade do access token, mesmo com exp mais longe', async () => {
            const { useCases, repository, clock } = makeUseCases({ accessTtlMs: 10_000 });
            const t = token({ exp: IAT + 24 * 3600 });

            await useCases.listsForToken(t);
            clock.now = T0 + 10_000;
            await useCases.listsForToken(t);

            expect(repository.findSessionLists).toHaveBeenCalledTimes(2);
        });

        it('sem accessTtlMs, o teto vem de JWT_EXPIRES_ACCESS_IN; ilegível vira 60 s', async () => {
            const original = process.env.JWT_EXPIRES_ACCESS_IN;
            process.env.JWT_EXPIRES_ACCESS_IN = 'trinta minutos';
            try {
                const repository = makeRepository();
                const clock = { now: T0 };
                const useCases = new SessionAuthorizationUseCases({ repository, now: () => clock.now });
                const t = token({ exp: IAT + 3600 });

                await useCases.listsForToken(t);
                clock.now = T0 + 59_999;
                await useCases.listsForToken(t);
                expect(repository.findSessionLists).toHaveBeenCalledTimes(1);

                clock.now = T0 + 60_000;
                await useCases.listsForToken(t);
                expect(repository.findSessionLists).toHaveBeenCalledTimes(2);
            } finally {
                if (original === undefined) delete process.env.JWT_EXPIRES_ACCESS_IN;
                else process.env.JWT_EXPIRES_ACCESS_IN = original;
            }
        });

        it('chamadas simultâneas do mesmo token fazem uma carga só', async () => {
            const pending = deferred();
            const repository = makeRepository({ findSessionLists: jest.fn(() => pending.promise) });
            const { useCases } = makeUseCases({ repository });

            const calls = [useCases.listsForToken(token()), useCases.listsForToken(token()), useCases.listsForToken(token())];
            pending.resolve({ roles: ['TI'], permissions: ['A'], application_ids: [1] });
            const results = await Promise.all(calls);

            expect(repository.findSessionLists).toHaveBeenCalledTimes(1);
            results.forEach(r => expect(r.permissions).toEqual(['A']));
        });

        it('falha não é guardada: quem espera recebe o erro, e a próxima tenta de novo', async () => {
            const repository = makeRepository({
                findSessionLists: jest.fn()
                    .mockRejectedValueOnce(new Error('pool esgotado'))
                    .mockResolvedValueOnce({ roles: ['TI'], permissions: ['A'], application_ids: [1] }),
            });
            const { useCases } = makeUseCases({ repository });

            await expect(useCases.listsForToken(token())).rejects.toThrow('pool esgotado');
            await expect(useCases.listsForToken(token())).resolves.toMatchObject({ permissions: ['A'] });
            expect(repository.findSessionLists).toHaveBeenCalledTimes(2);
        });

        it('cada leitura recebe cópia: alterar o array não contamina o cache', async () => {
            const { useCases } = makeUseCases();

            const first = await useCases.listsForToken(token());
            first.permissions.push('SYSTEM_OWNER');
            first.roles.length = 0;
            const second = await useCases.listsForToken(token());

            expect(second).toEqual({ roles: ['TI'], permissions: ['A', 'B'], application_ids: [1, 2] });
            expect(second.permissions).not.toBe(first.permissions);
        });

        it('chamadas simultâneas também recebem cópias independentes', async () => {
            const { useCases } = makeUseCases();
            const [a, b] = await Promise.all([useCases.listsForToken(token()), useCases.listsForToken(token())]);
            expect(a.permissions).not.toBe(b.permissions);
        });

        it('recusa token sem iat, sem ir ao banco', async () => {
            const { useCases, repository } = makeUseCases();
            await expect(useCases.listsForToken({ id: 111, exp: IAT + 60 })).rejects.toThrow(/iat/);
            expect(repository.findSessionLists).not.toHaveBeenCalled();
        });

        it('recusa token sem id válido, sem ir ao banco', async () => {
            const { useCases, repository } = makeUseCases();
            await expect(useCases.listsForToken({ iat: IAT, exp: IAT + 60 })).rejects.toThrow(/Id de usuário inválido/);
            expect(repository.findSessionLists).not.toHaveBeenCalled();
        });

        it('teto de entradas: tira as vencidas primeiro', async () => {
            const { useCases, clock } = makeUseCases({ maxEntries: 2 });

            await useCases.listsForToken(token({ id: 1, exp: IAT + 10 }));
            await useCases.listsForToken(token({ id: 2, exp: IAT + 3600 }));
            clock.now = T0 + 20_000;
            await useCases.listsForToken(token({ id: 3, exp: IAT + 3600 }));

            expect([...useCases._cache.keys()]).toEqual([`2:${IAT}`, `3:${IAT}`]);
        });

        it('teto de entradas: sem vencidas, tira as mais antigas', async () => {
            const { useCases, repository } = makeUseCases({ maxEntries: 2 });

            await useCases.listsForToken(token({ id: 1 }));
            await useCases.listsForToken(token({ id: 2 }));
            await useCases.listsForToken(token({ id: 3 }));

            expect(useCases._cache.size).toBe(2);
            expect(useCases._cache.has(`1:${IAT}`)).toBe(false);

            await useCases.listsForToken(token({ id: 1 }));
            expect(repository.findSessionLists).toHaveBeenCalledTimes(4);
        });
    });

    describe('remember', () => {
        it('guarda as listas do token recém-emitido: o próximo uso não vai ao banco', async () => {
            const { useCases, repository } = makeUseCases();

            useCases.remember(token({ iat: IAT + 5 }), { roles: ['TI'], permissions: ['X'], application_ids: [3] });
            const lists = await useCases.listsForToken(token({ iat: IAT + 5 }));

            expect(lists.permissions).toEqual(['X']);
            expect(repository.findSessionLists).not.toHaveBeenCalled();
        });

        it('guarda cópia: alterar o objeto original depois não muda o cache', async () => {
            const { useCases } = makeUseCases();
            const lists = { roles: ['TI'], permissions: ['X'], application_ids: [3] };

            useCases.remember(token(), lists);
            lists.permissions.push('SYSTEM_OWNER');

            await expect(useCases.listsForToken(token())).resolves.toMatchObject({ permissions: ['X'] });
        });

        it('recusa listas incompletas', () => {
            const { useCases } = makeUseCases();
            expect(() => useCases.remember(token(), { roles: [], permissions: [] })).toThrow(/incompletas/);
        });
    });
});

describe('logLoadFailure', () => {
    it('registra momento, id, login e causa — e nada mais', () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            logLoadFailure({
                momento: LOAD_MOMENT.RENEWAL,
                userId: 68,
                username: 'dev_ti',
                error: Object.assign(new Error('Timeout de 8000ms aguardando conexão livre no pool'), { code: undefined }),
            });

            expect(spy).toHaveBeenCalledWith('[auth] Falha ao carregar a autorização da sessão', {
                momento: 'renovacao',
                user_id: 68,
                username: 'dev_ti',
                causa: 'Timeout de 8000ms aguardando conexão livre no pool',
            });
        } finally {
            spy.mockRestore();
        }
    });

    it('os momentos são login, renovacao e requisicao', () => {
        expect(LOAD_MOMENT).toEqual({ LOGIN: 'login', RENEWAL: 'renovacao', REQUEST: 'requisicao' });
    });
});
