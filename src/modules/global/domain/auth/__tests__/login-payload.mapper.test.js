const {
    nicknameFromName,
    mapUserWithOrganization,
    toTokenClaims,
    REQUIRED_AUTHORIZATION_FIELDS,
    AUTHZ_FORMAT_VERSION,
} = require('../login-payload.mapper');

/**
 * Linha como `sp_get_user_authorization` devolve. Os campos obrigatórios ficam
 * aqui para que cada teste sobrescreva só o que lhe interessa — e para que
 * acrescentar um campo à procedure quebre um lugar só.
 *
 * `application_ids`, `roles` e `permissions` continuam vindo da procedure
 * (texto de GROUP_CONCAT), mas o mapper não os lê desde a GIPP-001.
 */
function makeUserRow(overrides = {}) {
    return {
        id: 1,
        user: 'fulano',
        name: 'Fulano Silva',
        registration: '123',
        branch_code: '0101',
        ad_status: 'active',
        must_change_password: 0,
        application_ids: null,
        roles: null,
        permissions: null,
        ...overrides,
    };
}

/** Listas como `SessionAuthorizationUseCases#loadLists` devolve. */
function makeLists(overrides = {}) {
    return {
        roles: ['ADMIN', 'USER'],
        permissions: ['A', 'B', 'C'],
        application_ids: [1, 2, 3],
        ...overrides,
    };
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

describe('login-payload.mapper', () => {
    describe('nicknameFromName', () => {
        it('should return null for a falsy name', () => {
            expect(nicknameFromName(null)).toBeNull();
            expect(nicknameFromName('')).toBeNull();
        });

        it('should return the first name alone when there is only one word', () => {
            expect(nicknameFromName('Fulano')).toBe('Fulano');
        });

        it('should return first + last name for multi-word names', () => {
            expect(nicknameFromName('Fulano de Tal Silva')).toBe('Fulano Silva');
        });
    });

    describe('mapUserWithOrganization', () => {
        it('deve usar as listas recebidas no argumento', () => {
            const result = mapUserWithOrganization(makeUserRow(), {}, makeLists());
            expect(result.roles).toEqual(['ADMIN', 'USER']);
            expect(result.permissions).toEqual(['A', 'B', 'C']);
            expect(result.application_ids).toEqual([1, 2, 3]);
        });

        it('deve ignorar o texto cortado das colunas GROUP_CONCAT da procedure', () => {
            // Como a procedure entrega hoje para quem passa de 1.024 bytes: o
            // texto para no byte 1.024 e o último código chega pela metade.
            const full = catalogLikeCodes();
            const cut = full.join(',').slice(0, 1024);
            const user = makeUserRow({ permissions: cut, roles: 'CORTA', application_ids: '9' });

            const result = mapUserWithOrganization(user, {}, makeLists({ permissions: full }));

            expect(result.permissions).toEqual(full);
            expect(result.permissions).toHaveLength(112);
            expect(result.permissions.join(',')).toHaveLength(2168);
            expect(result.roles).toEqual(['ADMIN', 'USER']);
            expect(result.application_ids).toEqual([1, 2, 3]);
        });

        it('deve entregar os códigos exatamente como no banco (RN01)', () => {
            const lists = makeLists({ permissions: [' COM_ESPACO ', 'minuscula', 'SYSTEM_OWNER'] });
            const result = mapUserWithOrganization(makeUserRow(), {}, lists);
            expect(result.permissions).toEqual([' COM_ESPACO ', 'minuscula', 'SYSTEM_OWNER']);
        });

        it('deve aceitar listas vazias (papel sem permissão é resposta válida, CA06)', () => {
            const result = mapUserWithOrganization(makeUserRow(), {}, makeLists({ permissions: [] }));
            expect(result.permissions).toEqual([]);
        });

        it('deve converter application_ids para número', () => {
            const result = mapUserWithOrganization(makeUserRow(), {}, makeLists({ application_ids: ['7', 8] }));
            expect(result.application_ids).toEqual([7, 8]);
        });

        it('não deve devolver os mesmos arrays recebidos (cópia)', () => {
            const lists = makeLists();
            const result = mapUserWithOrganization(makeUserRow(), {}, lists);
            result.permissions.push('INJETADA');
            expect(lists.permissions).toEqual(['A', 'B', 'C']);
        });

        it.each(['roles', 'permissions', 'application_ids'])(
            'deve lançar quando a lista %s não vem como array (fecha na dúvida)',
            field => {
                const lists = makeLists();
                delete lists[field];
                expect(() => mapUserWithOrganization(makeUserRow(), {}, lists)).toThrow(new RegExp(field));
            },
        );

        it('deve lançar quando as listas não são informadas', () => {
            expect(() => mapUserWithOrganization(makeUserRow(), {})).toThrow(/Listas de autorização ausentes/);
        });

        it('should enrich with trimmed protheus organization data when present', () => {
            const orgData = {
                M0_CODIGO: ' 01 ', M0_NOMECOM: ' Acme ', M0_CODFIL: ' 0202 ', M0_FILIAL: ' Matriz ',
                CTT_CUSTO: ' CC1 ', CTT_DESC01: ' TI ',
            };
            const result = mapUserWithOrganization(makeUserRow(), orgData, makeLists());
            expect(result.company_code).toBe('01');
            expect(result.company_name).toBe('Acme');
            expect(result.branch_code).toBe('0202');
            expect(result.branch_name).toBe('Matriz');
            expect(result.cost_center_code).toBe('CC1');
            expect(result.cost_center_description).toBe('TI');
        });

        it('should fall back to the mysql branch_code when protheus has none', () => {
            const result = mapUserWithOrganization(makeUserRow(), {}, makeLists());
            expect(result.branch_code).toBe('0101');
        });

        it('should default all organization fields to null when orgData is omitted', () => {
            const result = mapUserWithOrganization(makeUserRow(), undefined, makeLists());
            expect(result.company_code).toBeNull();
            expect(result.company_name).toBeNull();
            expect(result.branch_name).toBeNull();
            expect(result.cost_center_code).toBeNull();
            expect(result.cost_center_description).toBeNull();
        });

        describe('must_change_password', () => {
            it('should convert the TINYINT 1 to true', () => {
                // MySQL devolve TINYINT como número, não booleano.
                const result = mapUserWithOrganization(makeUserRow({ must_change_password: 1 }), {}, makeLists());
                expect(result.must_change_password).toBe(true);
            });

            it('should convert the TINYINT 0 to false', () => {
                const result = mapUserWithOrganization(makeUserRow({ must_change_password: 0 }), {}, makeLists());
                expect(result.must_change_password).toBe(false);
            });
        });

        describe('campos ausentes na procedure', () => {
            it.each(REQUIRED_AUTHORIZATION_FIELDS)(
                'deve lançar quando a procedure não devolve %s',
                field => {
                    const user = makeUserRow();
                    delete user[field];

                    // Sem isto o campo vira undefined e some sem erro: foi assim que
                    // must_change_password ficou false para todo mundo em 08/2026,
                    // desativando a troca de senha obrigatória por inteiro.
                    expect(() => mapUserWithOrganization(user, {}, makeLists())).toThrow(new RegExp(field));
                },
            );

            it('não deve exigir as colunas GROUP_CONCAT, que passaram a ser ignoradas', () => {
                expect(REQUIRED_AUTHORIZATION_FIELDS).not.toContain('roles');
                expect(REQUIRED_AUTHORIZATION_FIELDS).not.toContain('permissions');
                expect(REQUIRED_AUTHORIZATION_FIELDS).not.toContain('application_ids');

                const user = makeUserRow();
                delete user.roles;
                delete user.permissions;
                delete user.application_ids;
                expect(() => mapUserWithOrganization(user, {}, makeLists())).not.toThrow();
            });
        });
    });

    describe('toTokenClaims', () => {
        function sessionUser(overrides = {}) {
            return {
                ...mapUserWithOrganization(makeUserRow(), { M0_NOMECOM: 'Acme' }, makeLists({ permissions: catalogLikeCodes() })),
                ...overrides,
            };
        }

        it('deve tirar roles, permissions e application_ids do token', () => {
            const claims = toTokenClaims(sessionUser());
            expect(claims).not.toHaveProperty('roles');
            expect(claims).not.toHaveProperty('permissions');
            expect(claims).not.toHaveProperty('application_ids');
        });

        it('deve marcar o formato com authz_v = 2', () => {
            expect(AUTHZ_FORMAT_VERSION).toBe(2);
            expect(toTokenClaims(sessionUser()).authz_v).toBe(2);
        });

        it('deve manter a identidade e os dados organizacionais', () => {
            const claims = toTokenClaims(sessionUser());
            expect(claims).toEqual({
                id: 1,
                username: 'fulano',
                name: 'Fulano Silva',
                nickname: 'Fulano Silva',
                registration: '123',
                status: 'active',
                must_change_password: false,
                company_code: null,
                company_name: 'Acme',
                branch_code: '0101',
                branch_name: null,
                cost_center_code: null,
                cost_center_description: null,
                authz_v: 2,
            });
        });

        it('deve tirar os claims registrados do JWT (iat, exp...)', () => {
            const claims = toTokenClaims(sessionUser({ iat: 1, exp: 2, nbf: 3, jti: 'x', aud: 'y', iss: 'z', sub: 'w' }));
            for (const claim of ['iat', 'exp', 'nbf', 'jti', 'aud', 'iss', 'sub']) {
                expect(claims).not.toHaveProperty(claim);
            }
        });

        it('deve sobrescrever um authz_v que já venha no payload', () => {
            expect(toTokenClaims(sessionUser({ authz_v: 1 })).authz_v).toBe(2);
        });

        it('não deve alterar o objeto recebido', () => {
            const user = sessionUser();
            toTokenClaims(user);
            expect(user.permissions).toHaveLength(112);
            expect(user).not.toHaveProperty('authz_v');
        });

        it('deve ter o mesmo tamanho com 3 ou com 300 permissões', () => {
            const small = JSON.stringify(toTokenClaims(sessionUser({ permissions: ['A', 'B', 'C'] })));
            const large = JSON.stringify(toTokenClaims(sessionUser({ permissions: catalogLikeCodes(300, 6000) })));
            expect(large).toBe(small);
        });
    });
});
