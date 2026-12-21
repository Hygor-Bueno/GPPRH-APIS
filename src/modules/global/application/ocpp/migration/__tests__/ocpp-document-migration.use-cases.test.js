const { OcppDocumentMigrationUseCases } = require('../ocpp-document-migration.use-cases');

class FakeDocs {
    constructor() { this.rows = []; this.migrated = []; }
    async insertRow(r) {
        if (this.rows.some((x) => x.file_id_fk === r.file_id_fk)) return false;
        this.rows.push({ id: this.rows.length + 1, status: 'pending', override_occurrence_id: null, report_date: null, report_number: null, ...r });
        return true;
    }
    async rowsToValidate(ids) { return this.rows.filter((r) => ['pending', 'review', 'validated'].includes(r.status) && (!ids.length || ids.includes(r.id))).map((r) => ({ ...r })); }
    async saveResolution(id, resolved, status, issues) {
        const report = { 100: { report_number: 'AB1/2024', report_date: '2024-01-05' } }[resolved.police_report_id_fk] ?? {};
        Object.assign(this.row(id), resolved, report, { status, issue_detail: issues.join(',') || null });
    }
    async reportsByCodes(codes) { return [{ legacy_code: 57, status: 'migrated', police_report_id_fk: 100, occurrence_id_fk: 10, report_number: 'AB1/2024' }].filter((r) => codes.includes(r.legacy_code)); }
    async existingOccurrences(ids) { return ids.filter((id) => id === 20); }
    async findById(id) { return this.row(id) ? { ...this.row(id) } : null; }
    async validatedIds(ids, limit) { return this.rows.filter((r) => r.status === 'validated').slice(0, limit).map((r) => r.id); }
    async claim(id) { if (this.row(id).status !== 'validated') return false; this.row(id).status = 'processing'; return true; }
    async migrate(row, userId, comment) { this.migrated.push({ occurrence: row.occurrence_id_fk, file: row.file_id_fk, ...comment }); this.row(row.id).status = 'migrated'; return 900 + row.id; }
    async markError(id, message) { Object.assign(this.row(id), { status: 'error', issue_detail: message }); }
    async patch(id, changes) { Object.assign(this.row(id), changes, { status: 'pending' }); return true; }
    row(id) { return this.rows.find((r) => r.id === id); }
}

function setup() {
    const migrations = new FakeDocs();
    let next = 1;
    const attachments = {
        save: async (file) => {
            if (file.reject) throw new Error('Tipo de arquivo não permitido.');
            return { fileId: file.sameAs ?? next++, fileName: file.originalname };
        },
    };
    return { useCases: new OcppDocumentMigrationUseCases({ migrations, attachments, now: () => new Date(2026, 11, 21, 10) }), migrations };
}

const OWNER = { id: 1 };
const pdf = (originalname, extra = {}) => ({ originalname, ...extra });

describe('documentos complementares (casos de uso)', () => {
    it('envia, valida e migra como comentário com o PDF na data do B.O.; repete o mesmo PDF sem duplicar', async () => {
        const { useCases, migrations } = setup();
        const report = await useCases.upload([
            pdf('57 - Depoimento da testemunha.pdf'), pdf('Sem codigo.pdf'), pdf('57 - Depoimento da testemunha (cópia).pdf', { sameAs: 1 }),
            pdf('58 - x.exe', { reject: true }),
        ], OWNER);
        expect(report.files.map((f) => f.result)).toEqual(['ok', 'NO_CODE', 'DUPLICATE', 'REJECTED']);
        expect(migrations.rows.map((r) => [r.status, r.issue_detail])).toEqual([['validated', null], ['review', 'NO_CODE']]);

        const result = await useCases.migrate({}, OWNER);
        expect(result.migrated).toEqual([{ id: 1, occurrence_id: 10, update_id: 901 }]);
        expect(migrations.migrated).toEqual([{
            occurrence: 10, file: 1, text: 'Depoimento da testemunha (documento complementar do B.O. AB1/2024)', actionAt: '2024-01-05 00:00:00',
        }]);
    });

    it('revisão: código corrigido ou ocorrência à mão liberam a linha', async () => {
        const { useCases, migrations } = setup();
        await useCases.upload([pdf('Termo.pdf'), pdf('Outro.pdf')], OWNER);
        await useCases.patch(1, { legacy_code: 57, description: 'Termo de entrega' });
        expect(migrations.row(1)).toMatchObject({ status: 'validated', occurrence_id_fk: 10, description: 'Termo de entrega' });
        await useCases.patch(2, { occurrence_id: 20 });
        expect(migrations.row(2)).toMatchObject({ status: 'validated', occurrence_id_fk: 20 });
        await useCases.migrate({}, OWNER);
        expect(migrations.migrated[1]).toMatchObject({ occurrence: 20, text: 'Outro', actionAt: '2026-12-21 10:00:00' });
    });
});
