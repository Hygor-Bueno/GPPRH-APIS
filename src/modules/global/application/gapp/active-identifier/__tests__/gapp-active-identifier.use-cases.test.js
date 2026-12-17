const { GappActiveIdentifierUseCases, normalizeIdentifier } = require('../gapp-active-identifier.use-cases');

const CURRENT_USER = { id: 1 };
const GAPP_USER = { user_id: 10, work_group_fk: 5 };
/** Tipos cadastrados (gapp_identifier_type). */
const TYPES = {
    SERIAL: { type_code: 'SERIAL', description: 'Número de série', status_type: 1 },
    PATRIMONIO: { type_code: 'PATRIMONIO', description: 'Patrimônio', status_type: 1 },
    IMEI: { type_code: 'IMEI', description: 'IMEI', status_type: 1 },
    ANTIGO: { type_code: 'ANTIGO', description: 'Código antigo', status_type: 0 },
};
const row = (id, overrides = {}) => ({ identifier_id: id, active_id_fk: 120, identifier_type: 'PATRIMONIO', identifier_value: `P${id}`, is_primary: 0, ...overrides });

function makeDeps(repository = {}, gappUser = GAPP_USER) {
    const repo = {
        activeInGroup: jest.fn().mockResolvedValue(true),
        listByActive: jest.fn().mockResolvedValue([]),
        findById: jest.fn().mockResolvedValue(row(1)),
        findByValue: jest.fn().mockResolvedValue(null),
        insert: jest.fn().mockResolvedValue({ insertId: 7 }),
        setPrimary: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue({ deleted: 1 }),
        ...repository,
    };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue(gappUser) };
    const typeRepository = { findByCode: jest.fn(async code => TYPES[code] ?? null) };
    return { repo, useCases: new GappActiveIdentifierUseCases({ repository: repo, userRepository, typeRepository }) };
}

describe('normalizeIdentifier', () => {
    test('confere o formato do código do tipo (a existência fica no banco) e tira espaços do valor', () => {
        expect(normalizeIdentifier({ identifier_type: 'imei', identifier_value: '1' }).value.type).toBe('IMEI');
        expect(normalizeIdentifier({ identifier_type: 'SEM_IDENTIFICACAO', identifier_value: '1' }).error).toBeDefined();
        expect(normalizeIdentifier({ identifier_type: 'Nº série', identifier_value: '1' }).error).toBeDefined();
        expect(normalizeIdentifier({ identifier_type: 'SERIAL', identifier_value: '  ' }).error).toMatch(/valor/);
        expect(normalizeIdentifier({ identifier_type: 'PATRIMONIO', identifier_value: ' 00123 ', is_primary: 1 }).value)
            .toEqual({ type: 'PATRIMONIO', value: '00123', isPrimary: true });
    });
});

describe('GappActiveIdentifierUseCases', () => {
    test('ativo de outro grupo → 404 e não consulta a lista', async () => {
        const { useCases, repo } = makeDeps({ activeInGroup: jest.fn().mockResolvedValue(false) });
        await expect(useCases.list(120, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
        expect(repo.activeInGroup).toHaveBeenCalledWith(120, 5);
        expect(repo.listByActive).not.toHaveBeenCalled();
    });

    test('usuário fora do GAPP → 404', async () => {
        const { useCases } = makeDeps({}, null);
        await expect(useCases.list(120, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
    });

    describe('create', () => {
        test('primeiro número de série do ativo já nasce principal', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.create(120, { identifier_type: 'SERIAL', identifier_value: ' SN1 ' }, CURRENT_USER);
            expect(repo.insert).toHaveBeenCalledWith(120, 'SERIAL', 'SN1');
            expect(repo.setPrimary).toHaveBeenCalledWith(7, 120);
        });

        test('patrimônio nunca vira principal (ativo que já tem número de série)', async () => {
            const { useCases, repo } = makeDeps({ listByActive: jest.fn().mockResolvedValue([row(1, { identifier_type: 'SERIAL', is_primary: 1 })]) });
            await useCases.create(120, { identifier_type: 'PATRIMONIO', identifier_value: 'P1' }, CURRENT_USER);
            expect(repo.insert).toHaveBeenCalledWith(120, 'PATRIMONIO', 'P1');
            expect(repo.setPrimary).not.toHaveBeenCalled();
        });

        test('principal de qualquer tipo: ativo sem principal recebe o primeiro, mesmo patrimônio', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.create(120, { identifier_type: 'PATRIMONIO', identifier_value: 'P2' }, CURRENT_USER);
            expect(repo.insert).toHaveBeenCalledWith(120, 'PATRIMONIO', 'P2');
            expect(repo.setPrimary).toHaveBeenCalledWith(7, 120);
        });

        test('patrimônio pedido como principal troca o principal', async () => {
            const { useCases, repo } = makeDeps({ listByActive: jest.fn().mockResolvedValue([row(1, { identifier_type: 'SERIAL', is_primary: 1 })]) });
            await useCases.create(120, { identifier_type: 'PATRIMONIO', identifier_value: 'P1', is_primary: 1 }, CURRENT_USER);
            expect(repo.setPrimary).toHaveBeenCalledWith(7, 120);
        });

        test('com número de série principal, outro só vira principal se pedir', async () => {
            const { useCases, repo } = makeDeps({ listByActive: jest.fn().mockResolvedValue([row(1, { identifier_type: 'SERIAL', is_primary: 1 })]) });
            await useCases.create(120, { identifier_type: 'SERIAL', identifier_value: 'SN1' }, CURRENT_USER);
            expect(repo.setPrimary).not.toHaveBeenCalled();
            await useCases.create(120, { identifier_type: 'SERIAL', identifier_value: 'SN2', is_primary: 1 }, CURRENT_USER);
            expect(repo.setPrimary).toHaveBeenCalledWith(7, 120);
        });

        test('ativo que já tem principal: o novo não assume sem pedir', async () => {
            const { useCases, repo } = makeDeps({ listByActive: jest.fn().mockResolvedValue([row(1, { is_primary: 1 })]) });
            await useCases.create(120, { identifier_type: 'SERIAL', identifier_value: 'SN1' }, CURRENT_USER);
            expect(repo.setPrimary).not.toHaveBeenCalled();
        });

        test('identificador de outro ativo → 409 e não grava', async () => {
            const { useCases, repo } = makeDeps({ findByValue: jest.fn().mockResolvedValue({ identifier_id: 3, active_id_fk: 300 }) });
            await expect(useCases.create(120, { identifier_type: 'SERIAL', identifier_value: 'S1' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 409, code: 'GAPP_ACTIVE_IDENTIFIER_IN_USE', details: { active_id: 300 } });
            expect(repo.insert).not.toHaveBeenCalled();
        });

        test('tipo não cadastrado ou desativado → 400 e não grava', async () => {
            const { useCases, repo } = makeDeps();
            await expect(useCases.create(120, { identifier_type: 'XPTO', identifier_value: '1' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_IDENTIFIER_TYPE_UNKNOWN' });
            await expect(useCases.create(120, { identifier_type: 'ANTIGO', identifier_value: '1' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_IDENTIFIER_TYPE_INACTIVE' });
            expect(repo.insert).not.toHaveBeenCalled();
        });

        test('tipo criado pela tela (IMEI) é aceito e vira principal do ativo sem principal', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.create(120, { identifier_type: 'IMEI', identifier_value: '3567' }, CURRENT_USER);
            expect(repo.insert).toHaveBeenCalledWith(120, 'IMEI', '3567');
            expect(repo.setPrimary).toHaveBeenCalledWith(7, 120);
        });

        test('dado inválido → 400', async () => {
            const { useCases } = makeDeps();
            await expect(useCases.create(120, { identifier_type: 'PATRIMONIO', identifier_value: '' }, CURRENT_USER))
                .rejects.toMatchObject({ statusCode: 400 });
        });
    });

    test('setPrimary em patrimônio também troca o principal', async () => {
        const { useCases, repo } = makeDeps({ findById: jest.fn().mockResolvedValue(row(1)) });
        await useCases.setPrimary(120, 1, CURRENT_USER);
        expect(repo.setPrimary).toHaveBeenCalledWith(1, 120);
    });

    test('setPrimary em número de série troca o principal', async () => {
        const { useCases, repo } = makeDeps({ findById: jest.fn().mockResolvedValue(row(2, { identifier_type: 'SERIAL' })) });
        await useCases.setPrimary(120, 2, CURRENT_USER);
        expect(repo.setPrimary).toHaveBeenCalledWith(2, 120);
    });

    test('setPrimary de identificador de outro ativo → 404', async () => {
        const { useCases, repo } = makeDeps({ findById: jest.fn().mockResolvedValue(null) });
        await expect(useCases.setPrimary(120, 9, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
        expect(repo.setPrimary).not.toHaveBeenCalled();
    });

    describe('cadastro junto com o ativo novo', () => {
        const list = [
            { identifier_type: 'PATRIMONIO', identifier_value: 'P9' },
            { identifier_type: 'SERIAL', identifier_value: ' SN1 ' },
        ];

        test('valida a lista inteira antes (formato, repetido na lista e dono)', async () => {
            const { useCases, repo } = makeDeps();
            await expect(useCases.prepareForNewAsset('x')).rejects.toMatchObject({ statusCode: 400 });
            await expect(useCases.prepareForNewAsset([list[1], { identifier_type: 'SERIAL', identifier_value: 'sn1' }]))
                .rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/repetido/) });
            expect(await useCases.prepareForNewAsset(undefined)).toEqual([]);
            expect(await useCases.prepareForNewAsset(list)).toEqual([
                { type: 'PATRIMONIO', value: 'P9', isPrimary: false },
                { type: 'SERIAL', value: 'SN1', isPrimary: false },
            ]);
            expect(repo.findByValue).toHaveBeenCalledWith('PATRIMONIO', 'P9');
            await expect(useCases.prepareForNewAsset([{ identifier_type: 'XPTO', identifier_value: '1' }]))
                .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_IDENTIFIER_TYPE_UNKNOWN' });
        });

        test('número já usado em outro ativo → 409 antes de qualquer gravação', async () => {
            const { useCases, repo } = makeDeps({ findByValue: jest.fn().mockResolvedValue({ identifier_id: 3, active_id_fk: 300 }) });
            await expect(useCases.prepareForNewAsset(list)).rejects.toMatchObject({ statusCode: 409, details: { active_id: 300 } });
            expect(repo.insert).not.toHaveBeenCalled();
        });

        test('grava todos e o primeiro vira o principal, qualquer que seja o tipo', async () => {
            const insert = jest.fn().mockResolvedValueOnce({ insertId: 11 }).mockResolvedValueOnce({ insertId: 12 });
            const { useCases, repo } = makeDeps({ insert });
            await useCases.addToNewAsset(120, await useCases.prepareForNewAsset(list));
            expect(insert).toHaveBeenNthCalledWith(1, 120, 'PATRIMONIO', 'P9');
            expect(repo.setPrimary).toHaveBeenCalledWith(11, 120);
        });

        test('número de série marcado tem preferência sobre o primeiro', async () => {
            const insert = jest.fn().mockResolvedValueOnce({ insertId: 11 }).mockResolvedValueOnce({ insertId: 12 });
            const { useCases, repo } = makeDeps({ insert });
            await useCases.addToNewAsset(120, [{ type: 'SERIAL', value: 'A', isPrimary: false }, { type: 'SERIAL', value: 'B', isPrimary: true }]);
            expect(repo.setPrimary).toHaveBeenCalledWith(12, 120);
        });

        test('só patrimônio: grava e ele é o principal', async () => {
            const { useCases, repo } = makeDeps();
            await useCases.addToNewAsset(120, [{ type: 'PATRIMONIO', value: 'P1', isPrimary: false }]);
            expect(repo.setPrimary).toHaveBeenCalledWith(7, 120);
        });
    });

    describe('remove', () => {
        const serial = (id, overrides = {}) => row(id, { identifier_type: 'SERIAL', ...overrides });

        test('removendo o principal, o mais antigo que sobrou assume (qualquer tipo)', async () => {
            const listByActive = jest.fn()
                .mockResolvedValueOnce([serial(1, { is_primary: 1 }), row(2, { created_at: '2026-01-01' }), serial(3, { created_at: '2026-02-01' })])
                .mockResolvedValue([row(2, { created_at: '2026-01-01' }), serial(3, { created_at: '2026-02-01' })]);
            const { useCases, repo } = makeDeps({ listByActive });
            await useCases.remove(120, 1, CURRENT_USER);
            expect(repo.delete).toHaveBeenCalledWith(1, 120);
            expect(repo.setPrimary).toHaveBeenCalledWith(2, 120);
        });

        test('o último número de série sai se sobrar outro identificador', async () => {
            const listByActive = jest.fn().mockResolvedValueOnce([serial(1, { is_primary: 1 }), row(2)]).mockResolvedValue([row(2)]);
            const findActiveKind = jest.fn();
            const { useCases, repo } = makeDeps({ listByActive, findActiveKind });
            await useCases.remove(120, 1, CURRENT_USER);
            expect(findActiveKind).not.toHaveBeenCalled();
            expect(repo.setPrimary).toHaveBeenCalledWith(2, 120);
        });

        test('com outro número de série, remove o principal e o outro assume', async () => {
            const listByActive = jest.fn().mockResolvedValueOnce([serial(1, { is_primary: 1 }), serial(2)]).mockResolvedValue([serial(2)]);
            const findActiveKind = jest.fn();
            const { useCases, repo } = makeDeps({ listByActive, findActiveKind });
            await useCases.remove(120, 1, CURRENT_USER);
            expect(findActiveKind).not.toHaveBeenCalled();
            expect(repo.setPrimary).toHaveBeenCalledWith(2, 120);
        });

        test('patrimônio sai livremente se houver outro identificador', async () => {
            const listByActive = jest.fn().mockResolvedValueOnce([serial(1, { is_primary: 1 }), row(2)]).mockResolvedValue([serial(1, { is_primary: 1 })]);
            const { useCases, repo } = makeDeps({ listByActive });
            await useCases.remove(120, 2, CURRENT_USER);
            expect(repo.delete).toHaveBeenCalledWith(2, 120);
            expect(repo.setPrimary).not.toHaveBeenCalled();
        });

        test('sem linha apagada → 404', async () => {
            const { useCases } = makeDeps({ delete: jest.fn().mockResolvedValue({ deleted: 0 }) });
            await expect(useCases.remove(120, 1, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404 });
        });
    });

    describe('último identificador', () => {
        test('ativo que não é veículo não fica sem identificador (409, nada removido)', async () => {
            const { useCases, repo } = makeDeps({
                listByActive: jest.fn().mockResolvedValue([row(1, { is_primary: 1 })]),
                findActiveKind: jest.fn().mockResolvedValue({ active_id: 120, is_vehicle: 0 }),
            });
            await expect(useCases.remove(120, 1, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_ACTIVE_IDENTIFIER_LAST' });
            expect(repo.delete).not.toHaveBeenCalled();
        });

        test('veículo pode ficar sem identificador', async () => {
            const listByActive = jest.fn().mockResolvedValueOnce([row(1, { is_primary: 1 })]).mockResolvedValue([]);
            const { useCases, repo } = makeDeps({ listByActive, findActiveKind: jest.fn().mockResolvedValue({ active_id: 120, is_vehicle: 1 }) });
            await useCases.remove(120, 1, CURRENT_USER);
            expect(repo.delete).toHaveBeenCalledWith(1, 120);
        });

        test('com outro identificador, remove sem consultar o tipo do ativo', async () => {
            const findActiveKind = jest.fn();
            const listByActive = jest.fn().mockResolvedValueOnce([row(1, { is_primary: 1 }), row(2)]).mockResolvedValue([row(2)]);
            const { useCases, repo } = makeDeps({ listByActive, findActiveKind });
            await useCases.remove(120, 1, CURRENT_USER);
            expect(findActiveKind).not.toHaveBeenCalled();
            expect(repo.delete).toHaveBeenCalled();
        });
    });

    test('countForActive conta os identificadores do ativo', async () => {
        const { useCases } = makeDeps({ listByActive: jest.fn().mockResolvedValue([row(1), row(2)]) });
        await expect(useCases.countForActive(120)).resolves.toBe(2);
    });
});
