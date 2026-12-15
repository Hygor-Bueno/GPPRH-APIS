/**
 * Migração das planilhas: importar não duplica, valida e marca revisão,
 * equivalência vale para todas as linhas, duplicada é pega, só migra o que
 * foi validado e a ocorrência nasce com origem + ações no histórico.
 */
const { OcppOccurrenceMigrationUseCases } = require('../ocpp-occurrence-migration.use-cases');
const { duplicateKey } = require('../../../../domain/ocpp/migration/occurrence-migration.rules');

class FakeMigrations {
    constructor() { this.rows = []; this.maps = []; this.created = []; }
    async insertRows(rows, by) {
        let n = 0;
        for (const r of rows) {
            if (this.rows.some((x) => x.file_hash === r.file_hash && x.sheet_name === r.sheet_name && x.row_no === r.row_no)) continue;
            this.rows.push({ id: this.rows.length + 1, status: 'pending', allow_duplicate: false, imported_by: by, ...r });
            n++;
        }
        return n;
    }
    async rowsToValidate(ids) {
        return this.rows.filter((r) => ['pending', 'review', 'validated'].includes(r.status) && (!ids.length || ids.includes(r.id))).map((r) => ({ ...r }));
    }
    async saveResolution(id, resolved, status, issues) {
        Object.assign(this.row(id), resolved, { status, issue_code: issues[0] ?? null, issue_detail: issues.join(',') || null });
    }
    async duplicateSources() {
        return {
            rows: this.rows.filter((r) => r.occurred_at && r.branch_code && r.status !== 'ignored').map((r) => ({ id: r.id, occurred_at: r.occurred_at, branch_code: r.branch_code, title: r.raw_title })),
            existing: [],
        };
    }
    async listMaps() { return this.maps; }
    async upsertMap(kind, source_key, target) { this.maps = this.maps.filter((m) => !(m.kind === kind && m.source_key === source_key)).concat({ kind, source_key, target }); }
    async validatedIds(ids, limit) { return this.rows.filter((r) => r.status === 'validated' && (!ids.length || ids.includes(r.id))).slice(0, limit).map((r) => r.id); }
    async claim(id) { const r = this.row(id); if (r.status !== 'validated') return false; r.status = 'processing'; return true; }
    async findById(id) { return { ...this.row(id) }; }
    async migrate(row, extra, by) {
        const id = this.created.length + 1;
        this.created.push({ id, row, extra, by });
        Object.assign(this.row(row.id), { status: 'migrated', occurrence_id_fk: id });
        return id;
    }
    async markError(id, message) { Object.assign(this.row(id), { status: 'error', issue_detail: message }); }
    async unmapped(kind) {
        const field = kind === 'branch' ? 'raw_store' : 'raw_nature';
        const code = kind === 'branch' ? 'BRANCH_' : 'NATURE_';
        const counts = new Map();
        this.rows.filter((r) => r.status === 'review' && (r.issue_detail ?? '').includes(code)).forEach((r) => counts.set(r[field], (counts.get(r[field]) ?? 0) + 1));
        return [...counts].map(([raw, total]) => ({ raw, total }));
    }
    async patch(id, changes) { Object.assign(this.row(id), changes, { status: 'pending' }); return true; }
    row(id) { return this.rows.find((r) => r.id === id); }
}

const sheetRow = (row_no, extra = {}) => ({
    row_no, raw_date: '2024-03-10', raw_store: 'Peg Pese Interlagos', raw_nature: 'Furto',
    raw_title: `Furto de mercadoria ${row_no}`, raw_description: 'Descrição', raw_actions: 'Acionada a PM', ...extra,
});

function setup(rows) {
    const migrations = new FakeMigrations();
    const reader = { read: async (file) => ({ hash: file.hash, name: file.originalname, sheets: [{ name: 'Folha1', rows, error: null }] }) };
    const lookup = { branchNames: async () => new Map([['0101', 'PEG PESE INTERLAGOS'], ['0102', 'PEG PESE BOLONHA']]) };
    const natures = { list: async () => [{ id: 8, title: 'Furto' }, { id: 9, title: 'Acidentes com clientes' }] };
    const useCases = new OcppOccurrenceMigrationUseCases({ migrations, reader, natures, lookup, now: () => new Date(2026, 11, 10) });
    return { useCases, migrations };
}

const OWNER = { id: 1 };
const FILE = { originalname: 'ocorrencias-2024.xlsx', hash: 'h1' };

describe('migração das planilhas de ocorrências', () => {
    it('importa, valida e não duplica ao reimportar o mesmo arquivo', async () => {
        const { useCases, migrations } = setup([sheetRow(2), sheetRow(3, { raw_store: 'Bolonha' })]);
        const first = await useCases.import([FILE], OWNER);
        expect(first.files[0].sheets[0]).toMatchObject({ rows: 2, imported: 2 });
        expect(migrations.rows.map((r) => [r.status, r.branch_code, r.nature_id_fk])).toEqual([['validated', '0101', 8], ['validated', '0102', 8]]);
        const again = await useCases.import([FILE], OWNER);
        expect(again.files[0].sheets[0].imported).toBe(0);
        expect(migrations.rows).toHaveLength(2);
    });

    it('texto desconhecido vai para revisão; a equivalência resolve todas as linhas com ele', async () => {
        const { useCases, migrations } = setup([sheetRow(2, { raw_store: 'Sto Interlagos' }), sheetRow(3, { raw_store: 'STO INTERLAGOS - Av. X', raw_nature: 'furto loja' })]);
        await useCases.import([FILE], OWNER);
        expect(migrations.rows.map((r) => r.issue_detail)).toEqual(['BRANCH_UNMAPPED', 'BRANCH_UNMAPPED,NATURE_UNMAPPED']);
        expect(await useCases.unmapped('branch')).toEqual([{ source_key: 'sto interlagos', samples: ['Sto Interlagos', 'STO INTERLAGOS - Av. X'], total: 2 }]);
        await useCases.setMap({ kind: 'branch', source_key: 'sto interlagos', target: '0101' }, OWNER);
        await useCases.setMap({ kind: 'nature', source_key: 'Furto Loja', target: '8' }, OWNER);
        expect(migrations.rows.map((r) => [r.status, r.branch_code, r.nature_id_fk])).toEqual([['validated', '0101', 8], ['validated', '0101', 8]]);
    });

    it('mesma data + loja + título: a segunda linha é suspeita até liberar', async () => {
        const { useCases, migrations } = setup([sheetRow(2, { raw_title: 'Furto' }), sheetRow(3, { raw_title: ' furto ' })]);
        await useCases.import([FILE], OWNER);
        expect(migrations.rows.map((r) => r.issue_code)).toEqual([null, 'DUPLICATE_SUSPECT']);
        await useCases.patch(2, { allow_duplicate: true });
        expect(migrations.row(2).status).toBe('validated');
        expect(duplicateKey('2024-03-10', '0101', 'Furto')).toBe('2024-03-10|0101|furto');
    });

    it('migra só validadas, em lote (padrão 5), com origem e ações no histórico', async () => {
        const rows = Array.from({ length: 7 }, (_, i) => sheetRow(i + 2));
        rows[6].raw_date = 'sem data';
        const { useCases, migrations } = setup(rows);
        await useCases.import([FILE], OWNER);
        const result = await useCases.migrate({}, OWNER);
        expect(result.migrated).toHaveLength(5);
        expect(migrations.created[0].extra).toEqual({
            description: 'Descrição', actions: 'Acionada a PM', originNote: 'Migrado da planilha "ocorrencias-2024.xlsx", aba "Folha1", linha 2.',
        });
        expect((await useCases.migrate({ limit: 50 }, OWNER)).migrated).toHaveLength(1);
        expect(migrations.row(7)).toMatchObject({ status: 'review', issue_code: 'DATE_INVALID' });
    });

    it('falha ao gravar marca erro e não para o lote', async () => {
        const { useCases, migrations } = setup([sheetRow(2), sheetRow(3)]);
        await useCases.import([FILE], OWNER);
        const original = migrations.migrate.bind(migrations);
        migrations.migrate = async (row, ...rest) => { if (row.id === 1) throw new Error('falhou'); return original(row, ...rest); };
        const result = await useCases.migrate({}, OWNER);
        expect(result.failed).toEqual([{ id: 1, message: 'falhou' }]);
        expect(result.migrated).toHaveLength(1);
        expect(migrations.row(1).status).toBe('error');
    });

    it('"Testar" palavra-chave: natureza e título; sem natureza, título/caso e descrição; conta conflitos', async () => {
        const { useCases, migrations } = setup();
        migrations.rows.push(
            { id: 91, status: 'review', raw_nature: null, raw_title: 'Furto de carne', raw_description: 'x', nature_id_fk: null },
            { id: 92, status: 'review', raw_nature: null, raw_title: 'Cliente', raw_description: 'tentou furto e fez ameaça', nature_id_fk: null },
            { id: 93, status: 'review', raw_nature: 'Outros', raw_title: 'Cliente', raw_description: 'furto', nature_id_fk: null },
        );
        migrations.maps.push({ kind: 'nature_keyword', source_key: 'ameaca', target: '9' });
        const preview = await useCases.previewKeyword({ keyword: 'furto', target: '8' });
        expect(preview).toMatchObject({ matches: 2, unresolved: 2, conflicts: 1, conflict_natures: [9] });
        expect(preview.samples[0]).toEqual({ legacy_code: 92, text: 'Cliente' });
    });
});
