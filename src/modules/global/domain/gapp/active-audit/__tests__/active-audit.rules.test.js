const {
    AUDIT_STATUS, lockedStatusMessage, normalizeActiveIds, validateAuditScope,
    validateTransferDestination, isSameDepartment, normalizeRegistration,
    findDuplicateIdentifiers, findIdentifierConflicts, buildReview, buildCorrections, buildFinalData, buildCanceledData,
    verifyFinalData, itemsFromFinalData,
} = require('../active-audit.rules');

const INITIAL = {
    assets: [
        { active_id: 120, brand: 'Dell', model: 'Latitude 5440' },
        { active_id: 121, brand: 'Lenovo', model: 'ThinkPad E14' },
        { active_id: 122, brand: 'HP', model: 'ProBook' },
    ],
};

const item = (activeId, overrides = {}) => ({
    active_id_fk: activeId, identifier_type: 'SERIAL', identifier_value: `SN${activeId}`,
    asset_condition: 'GOOD', lifecycle_status: 'IN_USE', additional_items: null, observations: null, ...overrides,
});

describe('active-audit.rules', () => {
    test('só ABERTA e EM ANDAMENTO são editáveis', () => {
        expect(lockedStatusMessage(AUDIT_STATUS.OPEN)).toBeNull();
        expect(lockedStatusMessage(AUDIT_STATUS.IN_PROGRESS)).toBeNull();
        expect(lockedStatusMessage(AUDIT_STATUS.FINISHED)).toMatch(/finalizada/);
        expect(lockedStatusMessage(AUDIT_STATUS.CANCELED)).toMatch(/cancelada/);
    });

    describe('normalizeActiveIds', () => {
        test('remove repetidos e converte texto', () => {
            expect(normalizeActiveIds([1, '2', 1])).toEqual({ ids: [1, 2] });
        });
        test.each([[undefined], [[]], [[0]], [['abc']], [[1.5]]])('recusa %p', input => {
            expect(normalizeActiveIds(input).error).toBeDefined();
        });
    });

    describe('filtros da abertura (corpo da abertura: audit-opening.rules)', () => {
        test('classe existe e pertence ao tipo', () => {
            const filters = { id_active_class_fk: 7, active_type_id_fk: 2 };
            const ok = { activeClass: { active_type_id_fk: 2 }, activeType: {} };
            expect(validateAuditScope(filters, ok)).toBeNull();
            expect(validateAuditScope(filters, { ...ok, activeClass: null })).toMatch(/Classe/);
            expect(validateAuditScope(filters, { ...ok, activeClass: { active_type_id_fk: 9 } })).toMatch(/classe/);
        });
    });

    describe('normalizeRegistration', () => {
        test('tipo com valor exige valor e tira espaços', () => {
            expect(normalizeRegistration({ identifier_type: 'SERIAL', identifier_value: '  ', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' }).error).toMatch(/identificador/);
            expect(normalizeRegistration({ identifier_type: 'IMEI', identifier_value: '35', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' }).value.identifier_type).toBe('IMEI');
            expect(normalizeRegistration({ identifier_type: 'SERIAL', identifier_value: ' SN1 ', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' }).value.identifier_value).toBe('SN1');
        });
        test('SEM_IDENTIFICACAO descarta o valor', () => {
            const { value } = normalizeRegistration({ identifier_type: 'SEM_IDENTIFICACAO', identifier_value: 'x', asset_condition: 'BAD', lifecycle_status: 'IN_STOCK' });
            expect(value.identifier_value).toBeNull();
        });
        test('recusa tipo e conservação fora da lista', () => {
            expect(normalizeRegistration({ identifier_type: 'nº série', identifier_value: '1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' }).error).toMatch(/identifier_type/);
            expect(normalizeRegistration({ identifier_type: 'SERIAL', identifier_value: '1', asset_condition: 'OTIMO', lifecycle_status: 'IN_USE' }).error).toBeDefined();
        });
        test('ciclo de vida obrigatório e dentro da lista', () => {
            const base = { identifier_type: 'SERIAL', identifier_value: '1', asset_condition: 'GOOD' };
            expect(normalizeRegistration(base).error).toMatch(/lifecycle_status/);
            expect(normalizeRegistration({ ...base, lifecycle_status: 'LOST' }).error).toMatch(/lifecycle_status/);
            expect(normalizeRegistration({ ...base, lifecycle_status: 'DISCARDED' }).value.lifecycle_status).toBe('DISCARDED');
        });
        test('additional_items precisa ser objeto de valores simples', () => {
            const base = { identifier_type: 'PATRIMONIO', identifier_value: 'P1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' };
            expect(normalizeRegistration({ ...base, additional_items: ['charger'] }).error).toBeDefined();
            expect(normalizeRegistration({ ...base, additional_items: { charger: { a: 1 } } }).error).toBeDefined();
            expect(normalizeRegistration({ ...base, additional_items: { charger: true, case: false } }).value.additional_items)
                .toEqual({ charger: true, case: false });
            expect(normalizeRegistration({ ...base, additional_items: {} }).value.additional_items).toBeNull();
        });
    });

    test('identificador repetido ignora caixa/espaços e SEM_IDENTIFICACAO', () => {
        const dups = findDuplicateIdentifiers([
            item(120, { identifier_value: 'sn1' }),
            item(121, { identifier_value: 'SN1 ' }),
            item(122, { identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null }),
        ]);
        expect(dups).toEqual([{ identifier_type: 'SERIAL', identifier_value: 'sn1', active_ids: [120, 121] }]);
    });

    test('conflito só quando o identificador já foi de OUTRO ativo', () => {
        const history = [
            { audit_id_fk: 3, active_id_fk: 120, identifier_type: 'SERIAL', identifier_value: 'SN120' }, // mesmo ativo: ok
            { audit_id_fk: 4, active_id_fk: 999, identifier_type: 'SERIAL', identifier_value: 'SN121' },
        ];
        expect(findIdentifierConflicts([item(120), item(121)], history)).toEqual([
            { active_id: 121, identifier_type: 'SERIAL', identifier_value: 'SN121', other_assets: [999], audit_ids: [4] },
        ]);
    });

    test('revisão: pendentes, conservação e divergências', () => {
        const review = buildReview(INITIAL, [item(120), item(121, { asset_condition: 'REGULAR' })]);
        expect(review).toMatchObject({
            quantity_expected: 3, quantity_found: 2, quantity_pending: 1,
            pending: [{ active_id: 122, brand: 'HP', model: 'ProBook' }],
            conditions: { GOOD: 1, REGULAR: 1, BAD: 0, UNUSABLE: 0 },
            has_divergence: true,
        });
        expect(review.divergences).toEqual([expect.objectContaining({ type: 'PENDING', active_id: 122 })]);
    });

    test('final_data segue o formato da especificação', () => {
        const final = buildFinalData(15, INITIAL, [item(120, { additional_items: { charger: true }, observations: 'ok' })]);
        expect(final).toMatchObject({ audit_id: 15, quantity_expected: 3, quantity_found: 1 });
        expect(final.items[0]).toMatchObject({
            active_id: 120, identifier_type: 'SERIAL', identifier_value: 'SN120',
            condition: 'GOOD', additional_items: { charger: true }, observations: 'ok',
        });
    });

    describe('transferência', () => {
        const base = { identifier_type: 'PATRIMONIO', identifier_value: 'P1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' };

        test('exige motivo e setor de destino; origem nunca vem do body e não há unidade', () => {
            expect(normalizeRegistration({ ...base, is_transfer: 1, transfer_reason: '  ', transfer_dep_id_fk: 40 }).error).toMatch(/motivo/);
            expect(normalizeRegistration({ ...base, is_transfer: 1, transfer_reason: 'x', transfer_unit_id_fk: 4 }).error).toMatch(/setor de destino/);
            const { value } = normalizeRegistration({
                ...base, is_transfer: 1, transfer_reason: ' Mudou de loja ', transfer_dep_id_fk: '40',
                transfer_unit_id_fk: 999, transfer_origin_unit_id_fk: 999,
            });
            expect(value).toEqual(expect.objectContaining({
                is_transfer: 1, transfer_reason: 'Mudou de loja', transfer_dep_id_fk: 40, transfer_origin_dep_id_fk: null,
            }));
            expect(value).not.toHaveProperty('transfer_unit_id_fk');
            expect(value).not.toHaveProperty('transfer_origin_unit_id_fk');
        });

        test('sem transferência, motivo, origem e destino ficam nulos', () => {
            const { value } = normalizeRegistration({ ...base, is_transfer: 0, transfer_reason: 'x', transfer_unit_id_fk: 4 });
            expect(value).toMatchObject({ is_transfer: 0, transfer_reason: null, transfer_dep_id_fk: null, transfer_origin_dep_id_fk: null });
        });

        test('destino: setor existe; igualdade de local é só pelo setor (nulo = nulo)', () => {
            const value = { is_transfer: 1, transfer_dep_id_fk: 40 };
            expect(validateTransferDestination(value, { department: { dep_id: 40 } })).toBeNull();
            expect(validateTransferDestination(value, { department: null })).toMatch(/Setor de destino não encontrado/);
            expect(isSameDepartment(null, null)).toBe(true);
            expect(isSameDepartment(40, null)).toBe(false);
            expect(isSameDepartment(40, '40')).toBe(true);
        });

        test('final_data traz origem × destino GAPP com nomes e conta como divergência', () => {
            const final = buildFinalData(1, INITIAL, [item(120, {
                is_transfer: 1, transfer_reason: 'Mudou',
                transfer_origin_dep_id_fk: 30, transfer_origin_dep_name: 'TI', transfer_origin_dep_path: 'Frugal > Matriz > TI',
                transfer_dep_id_fk: 40, transfer_dep_name: 'Caixa', transfer_dep_path: 'Frugal > Filial > Caixa',
            })]);
            expect(final.quantity_transferred).toBe(1);
            expect(final.items[0].transfer).toEqual({
                reason: 'Mudou',
                origin: { dep_id: 30, dep_name: 'TI', dep_path: 'Frugal > Matriz > TI' },
                destination: { dep_id: 40, dep_name: 'Caixa', dep_path: 'Frugal > Filial > Caixa' },
            });
            expect(final.divergences).toContainEqual(expect.objectContaining({ type: 'TRANSFERRED', active_id: 120 }));
        });

        test('conferência sem transferência segue com transfer = null', () => {
            expect(buildFinalData(1, INITIAL, [item(120)]).items[0].transfer).toBeNull();
        });
    });

    test('ativo não previsto (auditoria antiga): fica pendente até conferir, vira divergência e não conta como previsto', () => {
        const initial = { ...INITIAL, assets: [...INITIAL.assets, { active_id: 300, brand: 'HP', is_expected: false, added_by: 10 }] };
        const review = buildReview(initial, [item(300)]);
        expect(review).toMatchObject({ quantity_expected: 3, quantity_unexpected: 1, quantity_pending: 3 });
        expect(review.divergences).toContainEqual(expect.objectContaining({ type: 'UNEXPECTED', active_id: 300 }));
    });

    test('correções: transferido vai para o setor de destino; descartado fica inativo', () => {
        const items = [
            item(120, { lifecycle_status: 'DISCARDED' }),
            item(121, { is_transfer: 1, transfer_reason: 'x', transfer_origin_dep_id_fk: null, transfer_dep_id_fk: 40, transfer_dep_name: 'TI' }),
            item(122),
        ];
        expect(buildCorrections(items)).toMatchObject({
            transfers: [{ active_id: 121, from_dep_id: null, from_dep_path: null, to_dep_id: 40, to_dep_path: 'TI' }],
            discarded: [{ active_id: 120 }],
        });
        expect(buildReview(INITIAL, items).corrections.discarded).toHaveLength(1);
    });

    describe('não encontrado', () => {
        const { isNotFoundItem, verifyFinalData, itemsFromFinalData, buildFinalData } = require('../active-audit.rules');
        const notFound = item(121, { is_not_found: 1, identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null,
            asset_condition: null, lifecycle_status: null, observations: 'Procurado no depósito' });

        test('dispensa identificador, condição e ciclo de vida e limpa o resto; fica a observação', () => {
            const { value } = normalizeRegistration({ is_not_found: 1, identifier_type: 'SERIAL', identifier_value: 'SN1',
                asset_condition: 'GOOD', is_transfer: 1, transfer_reason: 'x', transfer_dep_id_fk: 40, observations: '  sumiu ' });
            expect(value).toEqual({
                identifier_type: 'SEM_IDENTIFICACAO', identifier_value: null, asset_condition: null, lifecycle_status: null,
                additional_items: null, observations: 'sumiu', is_transfer: 0, transfer_reason: null,
                transfer_origin_dep_id_fk: null, transfer_dep_id_fk: null, is_not_found: 1,
            });
            expect(normalizeRegistration({ identifier_type: 'SERIAL', identifier_value: '1', asset_condition: 'GOOD', lifecycle_status: 'IN_USE' })
                .value.is_not_found).toBe(0);
        });

        test('revisão: conta à parte, vira divergência e não entra nos encontrados nem nas correções', () => {
            const review = buildReview(INITIAL, [item(120), notFound]);
            expect(review).toMatchObject({ quantity_found: 1, quantity_not_found: 1, not_found: [121], quantity_pending: 1 });
            expect(review.conditions.GOOD).toBe(1);
            expect(review.divergences).toContainEqual(expect.objectContaining({ type: 'NOT_FOUND', active_id: 121 }));
            expect(review.corrections.states.map(state => state.active_id)).not.toContain(121);
            expect(isNotFoundItem(notFound)).toBe(true);
        });

        test('final_data guarda a marca, confere e volta igual', () => {
            const finalData = buildFinalData(15, INITIAL, [item(120), notFound]);
            expect(finalData.quantity_not_found).toBe(1);
            expect(verifyFinalData(finalData, [item(120), notFound])).toEqual([]);
            expect(verifyFinalData(finalData, [item(120), { ...notFound, is_not_found: 0 }])).toHaveLength(1);
            expect(itemsFromFinalData(15, finalData).find(row => row.active_id_fk === 121).is_not_found).toBe(1);
        });
    });

    describe('correções de condição e ciclo de vida', () => {
        const snap = (id, state) => ({ active_id: id, asset_condition: 'GOOD', lifecycle_status: 'IN_USE', ...state });

        test('com a foto da abertura: só o que mudou, protegido pelo estado de antes', () => {
            const assets = [snap(120), snap(121), snap(122, { asset_condition: null, lifecycle_status: null })];
            const items = [
                item(120, { asset_condition: 'BAD', lifecycle_status: 'IN_MAINTENANCE' }),
                item(121, { asset_condition: 'GOOD', lifecycle_status: 'IN_USE' }),
                item(122, { asset_condition: 'REGULAR', lifecycle_status: '' }),
            ];
            expect(buildCorrections(items, assets).states).toEqual([
                { active_id: 120, guarded: true, from_condition: 'GOOD', to_condition: 'BAD', from_lifecycle: 'IN_USE', to_lifecycle: 'IN_MAINTENANCE' },
                { active_id: 122, guarded: true, from_condition: null, to_condition: 'REGULAR', from_lifecycle: null, to_lifecycle: null },
            ]);
        });

        test('auditoria antiga (sem a foto do estado): entra o informado, sem proteção', () => {
            const states = buildCorrections([item(120, { asset_condition: 'GOOD', lifecycle_status: 'IN_USE' })], [{ active_id: 120 }]).states;
            expect(states).toEqual([{ active_id: 120, guarded: false, from_condition: null, to_condition: 'GOOD', from_lifecycle: null, to_lifecycle: 'IN_USE' }]);
        });

        test('a revisão usa a foto da abertura', () => {
            const initial = { assets: [snap(120)] };
            expect(buildReview(initial, [item(120, { asset_condition: 'BAD' })]).corrections.states).toHaveLength(1);
        });

        test('a fotografia guarda o estado do cadastro', () => {
            const { toSnapshotAsset } = require('../active-audit.rules');
            expect(toSnapshotAsset({ active_id: 1, asset_condition: 'BAD', lifecycle_status: 'IN_STOCK' })).toMatchObject({ asset_condition: 'BAD', lifecycle_status: 'IN_STOCK' });
        });
    });

    test('revisão conta o ciclo de vida', () => {
        const review = buildReview(INITIAL, [item(120), item(121, { lifecycle_status: 'IN_MAINTENANCE' })]);
        expect(review.lifecycles).toEqual({ IN_USE: 1, IN_STOCK: 0, IN_MAINTENANCE: 1, DISCARDED: 0 });
    });

    describe('limpeza da temporária', () => {
        const items = [
            item(120, { user_register_id_fk: 10, user_register_name: 'Ana' }),
            item(121, { is_transfer: 1, transfer_reason: 'x', transfer_dep_id_fk: 40, transfer_dep_path: 'Frugal > Filial > Caixa' }),
        ];
        const roundTrip = value => JSON.parse(JSON.stringify(value));

        test('final_data relido igual às conferências → sem problemas', () => {
            expect(verifyFinalData(roundTrip(buildFinalData(1, INITIAL, items)), items)).toEqual([]);
            expect(verifyFinalData(roundTrip(buildCanceledData(1, INITIAL, items, 'x')), items)).toEqual([]);
        });

        test('qualquer diferença bloqueia', () => {
            const saved = roundTrip(buildFinalData(1, INITIAL, items));
            expect(verifyFinalData(null, items)).toHaveLength(1);
            expect(verifyFinalData({ ...saved, items: saved.items.slice(1) }, items)[0]).toMatch(/1 conferência/);
            saved.items[1].transfer.destination.dep_id = 41;
            saved.items[0].lifecycle_status = 'DISCARDED';
            expect(verifyFinalData(saved, items)).toEqual([
                expect.stringMatching(/120: 'lifecycle_status'/),
                expect.stringMatching(/121: 'transfer_dep_id_fk'/),
            ]);
        });

        test('itemsFromFinalData devolve as linhas no formato da temporária', () => {
            const rows = itemsFromFinalData(1, roundTrip(buildFinalData(1, INITIAL, items)));
            expect(rows[0]).toMatchObject({
                audit_temp_id: null, audit_id_fk: 1, active_id_fk: 120, user_register_name: 'Ana',
                asset_condition: 'GOOD', lifecycle_status: 'IN_USE', is_transfer: 0,
            });
            expect(rows[1]).toMatchObject({ is_transfer: 1, transfer_dep_id_fk: 40, transfer_dep_path: 'Frugal > Filial > Caixa' });
        });
    });

    test('cancelamento guarda motivo e conferências', () => {
        expect(buildCanceledData(1, INITIAL, [item(120)], ' duplicada ')).toMatchObject({
            canceled: true, reason: 'duplicada', quantity_expected: 3, quantity_found: 1,
        });
    });
});
