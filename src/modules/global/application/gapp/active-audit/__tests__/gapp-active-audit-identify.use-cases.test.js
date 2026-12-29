const { GappActiveAuditIdentifyUseCases } = require('../gapp-active-audit-identify.use-cases');
const { AUDIT_STATUS } = require('../../../../domain/gapp/active-audit/active-audit.rules');

// _user.id de quem está logado; o gapp_user (user_id 10) só dá o grupo.
const CURRENT_USER = { id: 1 };
const INITIAL = { assets: [{ active_id: 120, brand: 'Dell' }] };
const AUDIT = { audit_id: 15, user_open_id_fk: 1, status_audit: AUDIT_STATUS.IN_PROGRESS, initial_data: INITIAL };
// Leitura livre: só o número
const QUERY = { identifier_value: ' 000123 ' };
const owner = (activeId, extra = {}) => ({ identifier_id: activeId, active_id_fk: activeId, identifier_type: 'PATRIMONIO', identifier_value: '000123', is_primary: 0, ...extra });

function makeDeps({ repository = {}, owners = [owner(120)], tx } = {}) {
    const lockedTx = tx ?? { audit: AUDIT, updateInitialData: jest.fn().mockResolvedValue({ updated: 1 }) };
    const repo = {
        findById: jest.fn().mockResolvedValue(AUDIT),
        findActivesForAudit: jest.fn().mockResolvedValue([{ active_id: 300, brand: 'HP', units_id_fk: 3 }]),
        runLocked: jest.fn().mockImplementation((_id, fn) => fn(lockedTx)),
        ...repository,
    };
    const identifierRepository = { findAllByValue: jest.fn().mockResolvedValue(owners) };
    const userRepository = { findAuthByAccessCode: jest.fn().mockResolvedValue({ user_id: 10, work_group_fk: 5 }) };
    // Tipo desativado ainda identifica o que já está cadastrado
    const typeRepository = { findByCode: jest.fn(async code => (['PATRIMONIO', 'SERIAL', 'ANTIGO'].includes(code) ? { type_code: code, description: code, status_type: code === 'ANTIGO' ? 0 : 1 } : null)) };
    const useCases = new GappActiveAuditIdentifyUseCases({ repository: repo, identifierRepository, userRepository, typeRepository });
    return { useCases, repo, identifierRepository, tx: lockedTx };
}

describe('identify', () => {
    test('identificador de ativo previsto → in_audit com a fotografia da abertura (sem informar o tipo)', async () => {
        const { useCases, identifierRepository, repo } = makeDeps();
        const result = await useCases.identify(15, QUERY, CURRENT_USER);
        expect(identifierRepository.findAllByValue).toHaveBeenCalledWith('000123', null);
        expect(result).toEqual({ in_audit: true, asset: INITIAL.assets[0], identifier: { identifier_type: 'PATRIMONIO', identifier_value: '000123' } });
        expect(repo.findActivesForAudit).not.toHaveBeenCalled();
    });

    test('tipo não cadastrado → 400; tipo desativado ainda identifica', async () => {
        const { useCases, identifierRepository } = makeDeps();
        await expect(useCases.identify(15, { ...QUERY, identifier_type: 'XPTO' }, CURRENT_USER))
            .rejects.toMatchObject({ statusCode: 400, code: 'GAPP_IDENTIFIER_TYPE_UNKNOWN' });
        expect(identifierRepository.findAllByValue).not.toHaveBeenCalled();
        await useCases.identify(15, { ...QUERY, identifier_type: 'antigo' }, CURRENT_USER);
        expect(identifierRepository.findAllByValue).toHaveBeenCalledWith('000123', 'ANTIGO');
    });

    test('ativo fora da auditoria → in_audit false com os dados do cadastro, de qualquer grupo', async () => {
        const { useCases, repo } = makeDeps({ owners: [owner(300)] });
        const result = await useCases.identify(15, QUERY, CURRENT_USER);
        expect(repo.findActivesForAudit).toHaveBeenCalledWith({ scope: {}, workGroupFk: null, activeIds: [300], limit: 1 });
        expect(result).toMatchObject({ in_audit: false, asset: { active_id: 300, brand: 'HP' } });
    });

    test('identificador não cadastrado → 404', async () => {
        const { useCases } = makeDeps({ owners: [] });
        await expect(useCases.identify(15, QUERY, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404, code: 'GAPP_AUDIT_IDENTIFIER_UNKNOWN' });
    });

    test('ativo de outro grupo aparece (a busca não filtra grupo)', async () => {
        const findActivesForAudit = jest.fn().mockResolvedValue([{ active_id: 300, brand: 'HP', work_group_fk: 9 }]);
        const { useCases } = makeDeps({ owners: [owner(300)], repository: { findActivesForAudit } });
        await expect(useCases.identify(15, QUERY, CURRENT_USER)).resolves.toMatchObject({ in_audit: false, asset: { active_id: 300, work_group_fk: 9 } });
    });

    test('identificador de ativo que não existe mais no cadastro → 404', async () => {
        const { useCases } = makeDeps({ owners: [owner(300)], repository: { findActivesForAudit: jest.fn().mockResolvedValue([]) } });
        await expect(useCases.identify(15, QUERY, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404, code: 'GAPP_AUDIT_ACTIVE_NOT_FOUND' });
    });

    test('número vazio → 400', async () => {
        const { useCases } = makeDeps();
        await expect(useCases.identify(15, { identifier_value: '  ' }, CURRENT_USER)).rejects.toMatchObject({ statusCode: 400 });
    });

    describe('mesmo número em mais de um ativo', () => {
        const OWNERS = [owner(120), owner(300, { identifier_type: 'SERIAL' }), owner(400, { identifier_type: 'SERIAL' })];

        test('devolve os candidatos (previsto e fora da auditoria, de qualquer grupo) para escolher', async () => {
            const findActivesForAudit = jest.fn().mockResolvedValue([{ active_id: 300, brand: 'HP', work_group_fk: 5 }, { active_id: 400, work_group_fk: 9 }]);
            const { useCases, repo } = makeDeps({ owners: OWNERS, repository: { findActivesForAudit } });
            const result = await useCases.identify(15, QUERY, CURRENT_USER);
            expect(repo.findActivesForAudit).toHaveBeenCalledWith({ scope: {}, workGroupFk: null, activeIds: [300, 400], limit: 2 });
            expect(result.candidates).toHaveLength(3);
            expect(result.candidates[0]).toMatchObject({ in_audit: true, asset: { active_id: 120 }, identifier: { identifier_type: 'PATRIMONIO' } });
            expect(result.candidates[1]).toMatchObject({ in_audit: false, asset: { active_id: 300 }, identifier: { identifier_type: 'SERIAL', identifier_value: '000123' } });
        });

        test('sobrando um só (os outros veículo ou fora do cadastro) → resposta direta', async () => {
            const findActivesForAudit = jest.fn().mockResolvedValue([{ active_id: 300, is_vehicle: 1 }]);
            const { useCases } = makeDeps({ owners: OWNERS, repository: { findActivesForAudit } });
            await expect(useCases.identify(15, QUERY, CURRENT_USER)).resolves.toMatchObject({ in_audit: true, asset: { active_id: 120 } });
        });

        test('o mesmo ativo com o número em dois tipos conta uma vez (o principal)', async () => {
            const owners = [owner(120), owner(120, { identifier_id: 9, identifier_type: 'SERIAL', is_primary: 1 })];
            const { useCases } = makeDeps({ owners });
            await expect(useCases.identify(15, QUERY, CURRENT_USER)).resolves.toMatchObject({ in_audit: true, identifier: { identifier_type: 'SERIAL' } });
        });
    });
});

describe('veículo não é auditado', () => {
    const VEHICLE = { active_id: 300, brand: 'Fiat', is_vehicle: 1 };

    test('identificar veículo fora da lista → 409', async () => {
        const { useCases } = makeDeps({ owners: [owner(300)], repository: { findActivesForAudit: jest.fn().mockResolvedValue([VEHICLE]) } });
        await expect(useCases.identify(15, QUERY, CURRENT_USER)).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_AUDIT_VEHICLE_NOT_AUDITED' });
    });

    test('veículo que já estava na lista (auditoria antiga) segue normal', async () => {
        const initial = { assets: [{ active_id: 300, brand: 'Fiat', is_vehicle: 1 }] };
        const { useCases } = makeDeps({ owners: [owner(300)], repository: { findById: jest.fn().mockResolvedValue({ ...AUDIT, initial_data: initial }) } });
        await expect(useCases.identify(15, QUERY, CURRENT_USER)).resolves.toMatchObject({ in_audit: true });
    });
});

describe('getAsset — cadastro atual do ativo previsto (formulário da conferência)', () => {
    const OWNER = { id: 99, permissions: ['SYSTEM_OWNER'] };
    const ROW = { active_id: 120, asset_condition: 'GOOD', lifecycle_status: 'IN_USE', list_items: '{"list":["Carregador"]}', work_group_fk: 7 };

    test('SYSTEM_OWNER lê o ativo de auditoria de outro grupo, sem filtro de grupo', async () => {
        const { useCases, repo } = makeDeps({ repository: { findActivesForAudit: jest.fn().mockResolvedValue([ROW]) } });
        const result = await useCases.getAsset(15, '120', OWNER);
        expect(repo.findById).toHaveBeenCalledWith(15, {});
        expect(repo.findActivesForAudit).toHaveBeenCalledWith({ scope: {}, workGroupFk: null, activeIds: [120], limit: 1 });
        expect(result).toEqual({ active_id: 120, asset_condition: 'GOOD', lifecycle_status: 'IN_USE', list_items: { list: ['Carregador'] } });
    });

    test('ativo fora da auditoria → 404 sem consultar o cadastro', async () => {
        const { useCases, repo } = makeDeps();
        await expect(useCases.getAsset(15, 300, CURRENT_USER)).rejects.toMatchObject({ statusCode: 404, code: 'GAPP_AUDIT_ACTIVE_NOT_FOUND' });
        expect(repo.findActivesForAudit).not.toHaveBeenCalled();
    });
});
