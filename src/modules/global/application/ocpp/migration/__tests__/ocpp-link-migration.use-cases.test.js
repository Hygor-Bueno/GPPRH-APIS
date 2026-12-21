const { OcppLinkMigrationUseCases } = require('../ocpp-link-migration.use-cases');

class FakeLinks {
    constructor() {
        this.rows = [];
        this.occurrences = [
            { id: 10, date: '2024-01-05', branch_code: '0101', title: 'Furto de carne', status: 0 },
            { id: 11, date: '2024-01-05', branch_code: '0101', title: 'Cliente escorregou', status: 0 },
        ];
        this.reports = [{ id: 100, report_number: 'AB1234/2024', branch_code: '0101', report_date: '2024-01-05', occurrence_id_fk: null }];
        this.linked = [];
    }
    async insertRows(rows) { rows.forEach((r) => this.rows.push({ id: this.rows.length + 1, status: 'pending', ...r })); return rows.length; }
    async rowsToValidate(ids) { return this.rows.filter((r) => (['pending', 'review', 'validated'].includes(r.status) || (r.status === 'ignored' && r.issue_code === 'NO_REPORT')) && (!ids.length || ids.includes(r.id))).map((r) => ({ ...r })); }
    async saveResolution(id, resolved, status, issues) { Object.assign(this.row(id), resolved, { status, issue_code: issues[0] ?? null, issue_detail: issues.join(',') || null }); }
    async indexes() { return { occurrences: this.occurrences, reports: this.reports }; }
    async listMaps() { return []; }
    async findById(id) { return this.row(id) ? { ...this.row(id) } : null; }
    async occurrencesByIds(ids) { return this.occurrences.filter((o) => ids.includes(o.id)); }
    async reportsByIds(ids) { return this.reports.filter((r) => ids.includes(r.id)); }
    async validatedIds(ids, limit) { return this.rows.filter((r) => r.status === 'validated').slice(0, limit).map((r) => r.id); }
    async claim(id) { if (this.row(id).status !== 'validated') return false; this.row(id).status = 'processing'; return true; }
    async migrate(row, userId, options) { if (row.as_update) { this.updates = [row.occurrence_id_fk, row.raw_report_number, options.updateAt]; this.row(row.id).status = 'migrated'; return; } if (row.pending_reason) { this.pendingMarked = [row.occurrence_id_fk, row.pending_reason]; this.row(row.id).status = 'migrated'; return; } this.reports.find((r) => r.id === row.police_report_id_fk).occurrence_id_fk = row.occurrence_id_fk; this.row(row.id).status = 'migrated'; }
    async markError(id, message) { Object.assign(this.row(id), { status: 'error', issue_detail: message }); }
    async searchOccurrences(filters) { this.lastSearch = filters; return this.occurrences; }
    async searchReports(filters) { this.lastSearch = filters; return this.reports; }
    async patch(id, changes) { Object.assign(this.row(id), changes, { status: 'pending' }); return true; }
    row(id) { return this.rows.find((r) => r.id === id); }
}

function setup(sheetRows) {
    const migrations = new FakeLinks();
    const reader = { read: async (file) => ({ hash: file.hash, name: file.originalname, sheets: [{ name: 'Plan1', rows: sheetRows, error: null }], skipped: [] }) };
    const lookup = { branchNames: async () => new Map([['0101', 'PEG PESE INTERLAGOS']]) };
    return { useCases: new OcppLinkMigrationUseCases({ migrations, reader, lookup }), migrations };
}

const OWNER = { id: 1 };
const FILE = { originalname: 'vinculos.xlsx', hash: 'h1' };
const line = (row_no, extra = {}) => ({ row_no, raw_date: '2024-01-05', raw_store: 'Interlagos', raw_title: 'Furto de carne', raw_has_report: 'Sim', raw_report_number: 'AB 1234/2024', ...extra });

describe('migração dos vínculos (casos de uso)', () => {
    it('importa, valida, sugere, corrige e vincula; sem B.O. vira ignorada', async () => {
        const { useCases, migrations } = setup([line(2), line(3, { raw_title: 'Outro título' }), line(4, { raw_report_number: null, raw_has_report: 'Não' })]);
        await useCases.import([FILE], OWNER);
        expect(migrations.rows.map((r) => [r.status, r.issue_code])).toEqual([['validated', null], ['review', 'OCCURRENCE_AMBIGUOUS'], ['ignored', 'NO_REPORT']]);

        const review = await useCases.get(2);
        expect(review.occurrence_options.map((o) => [o.id, o.branch_name])).toEqual([[10, 'PEG PESE INTERLAGOS'], [11, 'PEG PESE INTERLAGOS']]);
        expect(review.report_options.map((r) => r.id)).toEqual([100]);

        const result = await useCases.migrate({ limit: 5 }, OWNER);
        expect(result.migrated).toEqual([{ id: 1, occurrence_id: 10, police_report_id: 100, pending: false, update: false }]);
        expect(migrations.reports[0].occurrence_id_fk).toBe(10);

        await useCases.patch(2, { occurrence_id: 11 });
        expect(migrations.row(2)).toMatchObject({ occurrence_id_fk: 11, issue_code: 'REPORT_LINKED_ELSEWHERE' });
    });

    it('sem planilha é 400', async () => {
        const { useCases } = setup([]);
        await expect(useCases.import([], OWNER)).rejects.toMatchObject({ statusCode: 400 });
    });

    it('"Aguardando B.O." valida sem B.O. e migrar marca a ocorrência como pendente', async () => {
        const { useCases, migrations } = setup([line(2, { raw_report_number: 'Aguardando B.O. - Isaque - 22.05' })]);
        await useCases.import([FILE], OWNER);
        expect(migrations.row(1)).toMatchObject({ status: 'validated', occurrence_id_fk: 10, police_report_id_fk: null, pending_reason: 'Aguardando B.O. - Isaque - 22.05' });
        const result = await useCases.migrate({ limit: 5 }, OWNER);
        expect(result.migrated).toEqual([{ id: 1, occurrence_id: 10, police_report_id: null, pending: true, update: false }]);
        expect(migrations.pendingMarked).toEqual([10, 'Aguardando B.O. - Isaque - 22.05']);
    });

    it('"É comentário" migra o texto como atualização na data da linha', async () => {
        const { useCases, migrations } = setup([line(2, { raw_report_number: 'Cliente desistiu' })]);
        await useCases.import([FILE], OWNER);
        expect(migrations.row(1).status).toBe('review');
        await useCases.patch(1, { as_update: true });
        expect(migrations.row(1)).toMatchObject({ as_update: 1, status: 'validated', police_report_id_fk: null });
        const result = await useCases.migrate({ limit: 5 }, OWNER);
        expect(result.migrated[0]).toMatchObject({ update: true, police_report_id: null });
        expect(migrations.updates).toEqual([10, 'Cliente desistiu', '2024-01-05 00:00:00']);
    });

    it('busca da revisão: sem data nem texto não busca; data inválida é descartada; devolve o nome da filial', async () => {
        const { useCases, migrations } = setup([]);
        expect(await useCases.search('occurrences', {})).toEqual([]);
        const found = await useCases.search('occurrences', { date: '05/01/2024', search: ' furto ' });
        expect(migrations.lastSearch).toEqual({ date: null, search: 'furto' });
        expect(found[0]).toMatchObject({ id: 10, branch_name: 'PEG PESE INTERLAGOS' });
        await useCases.search('reports', { date: '2024-01-05' });
        expect(migrations.lastSearch).toEqual({ date: '2024-01-05', search: null });
    });

    it('pendência à mão: grava o motivo, desmarca o comentário e migra como pendência; vazio desmarca', async () => {
        const { useCases, migrations } = setup([line(2, { raw_report_number: 'Cliente desistiu' })]);
        await useCases.import([FILE], OWNER);
        await useCases.patch(1, { as_update: true });
        await useCases.patch(1, { pending_reason: ' Aguardar retorno da loja ' });
        expect(migrations.row(1)).toMatchObject({ as_update: 0, manual_pending_reason: 'Aguardar retorno da loja', pending_reason: 'Aguardar retorno da loja', status: 'validated' });
        await useCases.patch(1, { pending_reason: '' });
        expect(migrations.row(1)).toMatchObject({ manual_pending_reason: null, pending_reason: null, status: 'review' });
        await useCases.patch(1, { pending_reason: 'Aguardar retorno da loja' });
        const result = await useCases.migrate({ limit: 5 }, OWNER);
        expect(result.migrated[0]).toMatchObject({ pending: true, update: false });
        expect(migrations.pendingMarked).toEqual([10, 'Aguardar retorno da loja']);
    });
});

