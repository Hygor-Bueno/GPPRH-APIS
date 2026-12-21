const R = require('../document-migration.rules');

describe('documentos complementares dos B.O.s', () => {
    it('lê código e descrição do nome ("1234 - Depoimento.pdf"), com variações de separador', () => {
        expect(R.parseDocumentName('1234 - Depoimento da testemunha.pdf')).toEqual({ code: 1234, description: 'Depoimento da testemunha' });
        expect(R.parseDocumentName('001234_Termo_de_entrega.PDF')).toEqual({ code: 1234, description: 'Termo de entrega' });
        expect(R.parseDocumentName('57 Fotos do local.pdf')).toEqual({ code: 57, description: 'Fotos do local' });
        expect(R.parseDocumentName('57.pdf')).toEqual({ code: 57, description: null });
        expect(R.parseDocumentName('Depoimento.pdf')).toEqual({ code: null, description: 'Depoimento' });
    });

    it('texto do comentário leva a descrição e o número do B.O.', () => {
        expect(R.commentText({ description: 'Depoimento', report_number: 'AB1234/2024' })).toBe('Depoimento (documento complementar do B.O. AB1234/2024)');
        expect(R.commentText({ description: null, report_number: null })).toBe('Documento complementar');
    });

    const REPORTS = new Map([
        [1, { status: 'migrated', police_report_id_fk: 100, occurrence_id_fk: 10, report_number: 'A' }],
        [2, { status: 'migrated', police_report_id_fk: 101, occurrence_id_fk: null, report_number: 'B' }],
        [3, { status: 'review', police_report_id_fk: null, occurrence_id_fk: null, report_number: null }],
    ]);
    const ctx = { reportByCode: (c) => REPORTS.get(c) ?? null, occurrenceExists: (id) => [10, 20].includes(id) };

    it('acha a ocorrência pelo B.O. migrado; senão diz o que falta', () => {
        expect(R.resolveDocument({ legacy_code: 1 }, ctx)).toEqual({ resolved: { police_report_id_fk: 100, occurrence_id_fk: 10 }, issues: [] });
        expect(R.resolveDocument({ legacy_code: 2 }, ctx).issues).toEqual(['REPORT_NOT_LINKED']);
        expect(R.resolveDocument({ legacy_code: 3 }, ctx).issues).toEqual(['REPORT_NOT_MIGRATED']);
        expect(R.resolveDocument({ legacy_code: 9 }, ctx).issues).toEqual(['REPORT_NOT_FOUND']);
        expect(R.resolveDocument({ legacy_code: null }, ctx).issues).toEqual(['NO_CODE']);
    });

    it('ocorrência escolhida à mão dispensa o B.O.; inexistente vai para revisão', () => {
        expect(R.resolveDocument({ legacy_code: 9, override_occurrence_id: 20 }, ctx)).toEqual({ resolved: { police_report_id_fk: null, occurrence_id_fk: 20 }, issues: [] });
        expect(R.resolveDocument({ legacy_code: 1, override_occurrence_id: 99 }, ctx).issues).toEqual(['OCCURRENCE_NOT_FOUND']);
    });
});
