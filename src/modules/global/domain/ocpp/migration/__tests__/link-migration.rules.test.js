const R = require('../link-migration.rules');

const BRANCHES = [
    { code: '0101', description: 'PEG PESE INTERLAGOS' },
    { code: '0103', description: 'PEG PESE SANTO ANDRE CENTRO' },
    { code: '0104', description: 'PEG PESE SANTO ANDRE VILA' },
];
const OCCURRENCES = [
    { id: 10, date: '2024-01-05', branch_code: '0101', title: 'Furto de carne', status: 0 },
    { id: 11, date: '2024-01-05', branch_code: '0101', title: 'Cliente escorregou', status: 0 },
    { id: 12, date: '2024-01-06', branch_code: '0103', title: 'Furto', status: 0 },
    { id: 13, date: '2024-01-08', branch_code: '0101', title: 'Roubo', status: 1 },
];
const REPORTS = [
    { id: 100, report_number: 'AB1234/2024', branch_code: '0101', occurrence_id_fk: null },
    { id: 101, report_number: '555/2024', branch_code: '0101', occurrence_id_fk: null },
    { id: 102, report_number: '555/2024', branch_code: '0103', occurrence_id_fk: null },
    { id: 103, report_number: '777/2024', branch_code: '0101', occurrence_id_fk: 99 },
];

function ctx() {
    const byDate = new Map();
    OCCURRENCES.forEach((o) => byDate.set(o.date, [...(byDate.get(o.date) ?? []), o]));
    const byKey = new Map();
    REPORTS.forEach((r) => byKey.set(R.reportKey(r.report_number), [...(byKey.get(R.reportKey(r.report_number)) ?? []), r]));
    return {
        branches: BRANCHES, maps: { branch: new Map() },
        occurrencesOn: (d) => byDate.get(d) ?? [], occurrenceById: (id) => OCCURRENCES.find((o) => o.id === id) ?? null,
        reportsByKey: byKey, reportById: (id) => REPORTS.find((r) => r.id === id) ?? null,
    };
}

const ROW = { raw_date: '2024-01-05', raw_store: 'Interlagos', raw_title: 'Furto de Carne', raw_has_report: 'Sim', raw_report_number: 'AB 1234/2024' };

describe('migração dos vínculos ocorrência × B.O.', () => {
    it('cabeçalho da planilha (Mês e Semana ignoradas; "Nº do Boletim" sem o º)', () => {
        const { columns, missing } = R.mapLinkHeader(['Ocorrência', 'Loja', 'Data ', 'Mês', 'Semana', 'Natureza', 'Descrição', 'BO', 'Nº do Boletim de Ocorrência']);
        expect(missing).toEqual([]);
        expect(columns).toEqual({ raw_title: 0, raw_store: 1, raw_date: 2, raw_nature: 5, raw_description: 6, raw_has_report: 7, raw_report_number: 8 });
        expect(R.mapLinkHeader(['Loja', 'Data']).missing).toEqual(['raw_report_number']);
    });

    it('número do B.O. comparável: sem pontuação, espaço nem zero à esquerda', () => {
        expect(R.reportKey('AB 1234/2024')).toBe(R.reportKey('ab1234-2024'));
        expect(R.reportKey('0001.234/2024')).toBe(R.reportKey('1234/2024'));
    });

    it('acha ocorrência (loja + data + título) e B.O. (número) → pronta', () => {
        expect(R.resolveLink(ROW, ctx())).toEqual({
            resolved: { occurrence_id_fk: 10, police_report_id_fk: 100, occurrence_candidates: null, police_report_candidates: null, pending_reason: null },
            issues: [],
        });
    });

    it('única ocorrência no dia/loja vale mesmo com título diferente; várias sem título igual → sugestões', () => {
        const single = R.resolveLink({ ...ROW, raw_date: '06/01/2024', raw_store: 'Santo André Centro', raw_title: 'Outra coisa', raw_report_number: '555/2024' }, ctx());
        expect(single).toMatchObject({ resolved: { occurrence_id_fk: 12, police_report_id_fk: 102 }, issues: [] });
        const many = R.resolveLink({ ...ROW, raw_title: 'Sem título igual' }, ctx());
        expect(many.issues).toEqual(['OCCURRENCE_AMBIGUOUS']);
        expect(many.resolved.occurrence_candidates).toBe('10,11');
    });

    it('sem ocorrência no dia sugere as da loja até 3 dias; finalizada e B.O. de outra ocorrência vão para revisão', () => {
        const none = R.resolveLink({ ...ROW, raw_date: '2024-01-07' }, ctx());
        expect(none.issues).toEqual(['OCCURRENCE_NOT_FOUND']);
        expect(none.resolved.occurrence_candidates).toBe('10,11,13');
        const closed = R.resolveLink({ ...ROW, raw_date: '2024-01-08', raw_report_number: '777/2024' }, ctx());
        expect(closed.issues).toEqual(['OCCURRENCE_CLOSED', 'REPORT_LINKED_ELSEWHERE']);
    });

    it('B.O.: número repetido desempata pela loja; não achado; sem número e BO=sim; sem número e sem BO → ignorada', () => {
        expect(R.resolveLink({ ...ROW, raw_report_number: '555/2024' }, ctx()).resolved.police_report_id_fk).toBe(101);
        expect(R.resolveLink({ ...ROW, raw_report_number: '999/2024' }, ctx()).issues).toEqual(['REPORT_NOT_FOUND']);
        expect(R.resolveLink({ ...ROW, raw_report_number: null }, ctx()).issues).toEqual(['REPORT_NUMBER_EMPTY']);
        expect(R.resolveLink({ ...ROW, raw_report_number: '', raw_has_report: 'Não' }, ctx())).toMatchObject({ skip: true, issues: ['NO_REPORT'] });
    });

    it('escolha manual (override) vence a busca', () => {
        const chosen = R.resolveLink({ ...ROW, raw_title: 'x', override_occurrence_id: 11, override_police_report_id: 101 }, ctx());
        expect(chosen).toMatchObject({ resolved: { occurrence_id_fk: 11, police_report_id_fk: 101 }, issues: [] });
    });

    it('"Aguardando" no número: não procura B.O. e a ocorrência fica pendente com o texto', () => {
        const awaiting = R.resolveLink({ ...ROW, raw_report_number: '  Aguardando B.O. - Renato -  08.06 ' }, ctx());
        expect(awaiting).toEqual({
            resolved: { occurrence_id_fk: 10, police_report_id_fk: null, occurrence_candidates: null, police_report_candidates: null, pending_reason: 'Aguardando B.O. - Renato - 08.06' },
            issues: [],
        });
        expect(R.awaitingReason({ raw_report_number: 'AGUARDANDO' })).toBe('AGUARDANDO');
        expect(R.awaitingReason({ raw_report_number: 'Aguardando', override_police_report_id: 101 })).toBeNull();
        expect(R.resolveLink({ ...ROW, raw_date: '2024-01-08', raw_title: 'Roubo', raw_report_number: 'Aguardando B.O.' }, ctx()).issues).toEqual(['OCCURRENCE_CLOSED']);
    });

    it('"É comentário": não procura B.O., aceita ocorrência finalizada e exige texto; B.O. escolhido vence', () => {
        const comment = R.resolveLink({ ...ROW, raw_report_number: 'Cliente desistiu do registro', as_update: 1 }, ctx());
        expect(comment).toEqual({
            resolved: { occurrence_id_fk: 10, police_report_id_fk: null, occurrence_candidates: null, police_report_candidates: null, pending_reason: null },
            issues: [],
        });
        expect(R.resolveLink({ ...ROW, raw_date: '2024-01-08', raw_title: 'Roubo', raw_report_number: 'Aguardando', as_update: 1 }, ctx()).issues).toEqual([]);
        expect(R.resolveLink({ ...ROW, raw_report_number: ' ', as_update: 1 }, ctx()).issues).toEqual(['UPDATE_TEXT_EMPTY']);
        expect(R.resolveLink({ ...ROW, as_update: 1, override_police_report_id: 100 }, ctx()).resolved.police_report_id_fk).toBe(100);
    });

    it('pendência à mão: vence o comentário e o B.O.; finalizada vai para revisão; B.O. escolhido vence', () => {
        const pending = R.resolveLink({ ...ROW, manual_pending_reason: '  Falta  o B.O. ', as_update: 1 }, ctx());
        expect(pending).toEqual({
            resolved: { occurrence_id_fk: 10, police_report_id_fk: null, occurrence_candidates: null, police_report_candidates: null, pending_reason: 'Falta o B.O.' },
            issues: [],
        });
        expect(R.resolveLink({ ...ROW, raw_date: '2024-01-08', raw_title: 'Roubo', manual_pending_reason: 'x' }, ctx()).issues).toEqual(['OCCURRENCE_CLOSED']);
        expect(R.resolveLink({ ...ROW, manual_pending_reason: 'x', override_police_report_id: 100 }, ctx()).resolved).toMatchObject({ police_report_id_fk: 100, pending_reason: null });
    });
});

