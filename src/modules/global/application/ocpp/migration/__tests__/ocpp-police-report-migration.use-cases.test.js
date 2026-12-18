/**
 * Migração dos B.O.s do legado: representante por CPF ou nome (só se único),
 * PDF pelo código do nome do arquivo, palavra-chave de natureza, e nada migra
 * sem loja, representante ou PDF.
 */
const { OcppPoliceReportMigrationUseCases } = require('../ocpp-police-report-migration.use-cases');

class FakeMigrations {
    constructor(rows) {
        this.rows = rows.map((r, i) => ({ id: i + 1, status: 'pending', representative_mat: null, file_id_fk: null, ...r }));
        this.maps = [];
        this.created = [];
    }
    row(id) { return this.rows.find((r) => r.id === id); }
    async loadLegacy() { return 0; }
    async rowsToValidate(ids) { return this.rows.filter((r) => ['pending', 'review', 'validated'].includes(r.status) && (!ids.length || ids.includes(r.id))).map((r) => ({ ...r })); }
    async saveResolution(id, resolved, status, issues) { Object.assign(this.row(id), resolved, { status, issue_detail: issues.join(',') || null }); }
    async patch(id, changes) { Object.assign(this.row(id), changes); return true; }
    async setRepresentative(id, e, source, legacyCode = null) { Object.assign(this.row(id), { representative_branch_code: e.branch_code ?? null, representative_mat: e.registration ?? null, representative_name: e.name ?? null, representative_source: source, representative_legacy_code: legacyCode }); return true; }
    async findByCode(code) { const r = this.rows.find((x) => x.legacy_code === code); return r ? { id: r.id, status: r.status } : null; }
    async setFile(id, fileId, name) { Object.assign(this.row(id), { file_id_fk: fileId, file_name: name, status: 'pending' }); return true; }
    async listMaps() { return this.maps; }
    async upsertMap(kind, source_key, target) { this.maps = this.maps.filter((m) => !(m.kind === kind && m.source_key === source_key)).concat({ kind, source_key, target }); }
    async deleteMap(kind, source_key) { this.maps = this.maps.filter((m) => !(m.kind === kind && m.source_key === source_key)); }
    async clearListRepresentative(branch, mat) {
        const hit = this.rows.filter((r) => r.representative_source === 'list' && r.representative_branch_code === branch && r.representative_mat === mat);
        hit.forEach((r) => Object.assign(r, { representative_branch_code: null, representative_mat: null, representative_source: null }));
        return hit.map((r) => r.id);
    }
    async validatedIds(ids, limit) { return this.rows.filter((r) => r.status === 'validated').slice(0, limit).map((r) => r.id); }
    async claim(id) { const r = this.row(id); if (r.status !== 'validated') return false; r.status = 'processing'; return true; }
    async findById(id) { return { ...this.row(id) }; }
    async migrate(row) { this.created.push(row); this.row(row.id).status = 'migrated'; return this.created.length; }
    async markError() {}
}

const BRANCHES = [{ code: '0101', description: 'PEG PESE INTERLAGOS', cnpj: '' }, { code: '0102', description: 'PEG PESE MORUMBI', cnpj: '' }];
const PEOPLE = [
    { branch_code: '0101', registration: '000123', name: 'JOAO', full_name: 'JOAO DA SILVA' },
    { branch_code: '0102', registration: '000456', name: 'MARIA', full_name: 'MARIA SOUZA' },
    { branch_code: '0102', registration: '000789', name: 'MARIA', full_name: 'MARIA SOUZA' },
];

/** Cadastro do GIPP antigo: Pedro só lá; Ana Paula é a Maria Souza 000456 do Protheus (mesmo CPF); dois José Lima (homônimos). */
const LEGACY = [
    { code: 7, registration: '351', name: 'PEDRO ALVES', admitted: '01/02/2010', type: 'CLT', cpf: '111.444.777-35' },
    { code: 8, registration: '456', name: 'ANA PAULA SOUZA', admitted: null, type: null, cpf: '529.982.247-25' },
    { code: 9, registration: '10', name: 'JOSE LIMA', admitted: null, type: null, cpf: null },
    { code: 10, registration: '11', name: 'JOSE LIMA', admitted: null, type: null, cpf: null },
];

function setup(rows) {
    const migrations = new FakeMigrations(rows);
    const lookup = {
        directory: {
            listBranches: async () => BRANCHES,
            searchEmployees: async ({ search }) => PEOPLE.filter((p) => p.full_name.toLowerCase().includes(search)),
            findEmployees: async (keys) => new Map(PEOPLE.filter((p) => keys.some((k) => k.branch_code === p.branch_code && k.registration === p.registration)).map((p) => [`${p.branch_code}|${p.registration}`, p])),
        },
        assertEmployee: async (branch, mat) => ({ branch_code: branch, registration: mat, name: 'ESCOLHIDO' }),
    };
    const employees = { findByCpfs: async (cpfs) => new Map(cpfs.includes('52998224725') ? [['52998224725', PEOPLE[1]]] : []) };
    const attachments = { save: async (file) => { if (!file.pdf) throw new Error('O arquivo precisa ser um PDF.'); return { fileId: 900 + file.code, fileName: file.originalname }; } };
    const natures = { list: async () => [{ id: 1, title: 'Furto de Mercadorias' }, { id: 2, title: 'Colisão' }] };
    const legacy = {
        all: async () => LEGACY,
        findByCode: async (code) => LEGACY.find((p) => p.code === code) ?? null,
        search: async () => ({ items: LEGACY, total: LEGACY.length }),
    };
    const useCases = new OcppPoliceReportMigrationUseCases({ migrations, natures, lookup, employees, legacy, attachments, now: () => new Date(2026, 11, 10) });
    return { useCases, migrations };
}

const OWNER = { id: 1 };
const legacy = (code, extra = {}) => ({
    legacy_code: code, raw_number: `BO-${code}`, raw_date: '2024-02-01 00:00:00', raw_victim: 'Peg Pese Interlagos',
    raw_representative: 'João da Silva', raw_nature: 'FURTO CONSUMADO', ...extra,
});

describe('migração dos B.O.s do legado', () => {
    it('acha representante por CPF ou por nome único; homônimo fica para escolher', async () => {
        const { useCases, migrations } = setup([
            legacy(1, { raw_representative: 'Maria - CPF 529.982.247-25' }),
            legacy(2),
            legacy(3, { raw_representative: 'Maria Souza' }),
            legacy(4, { raw_representative: '.' }),
        ]);
        await useCases.validate({});
        expect(migrations.rows.map((r) => [r.representative_mat ?? null, r.representative_source ?? null])).toEqual([
            ['000456', 'cpf'], ['000123', 'name'], [null, null], [null, null],
        ]);
        await useCases.setRepresentative(3, { branch_code: '0102', registration: '000789' });
        expect(migrations.row(3)).toMatchObject({ representative_mat: '000789', representative_source: 'manual' });
    });

    it('lista de gestores: inclui por nome (único) ou matrícula; homônimo e nome solto voltam com o motivo', async () => {
        const { useCases, migrations } = setup([]);
        const { results } = await useCases.addManagers([
            { name: 'João da Silva' }, { name: 'Maria Souza' }, { name: 'Maria Souza', branch_code: '0102', registration: '000789' }, { name: 'Maria' }, { name: 'Pedro Alves' },
        ], OWNER);
        expect(results.map((r) => r.result)).toEqual(['ok', 'AMBIGUOUS', 'ok', 'INVALID', 'NOT_FOUND']);
        expect(results[1].candidates).toHaveLength(2);
        expect(migrations.maps.filter((m) => m.kind === 'manager')).toEqual([
            { kind: 'manager', source_key: 'joao da silva', target: '0101|000123' }, { kind: 'manager', source_key: 'maria souza', target: '0102|000789' },
        ]);
        await expect(useCases.addManagers([], OWNER)).rejects.toMatchObject({ statusCode: 400 });
    });

    it('representante pela lista (representante, depois vítima); CPF vem antes; tirar o nome desfaz o que ele achou', async () => {
        const { useCases, migrations } = setup([
            legacy(1, { raw_representative: 'Nome: Maria Souza\nRG 0000 Mãe: Exemplo' }),
            legacy(2, { raw_representative: '.', raw_victim: 'PEG PESE INTERLAGOS\nVítima: Maria Souza - Gerente' }),
            legacy(3, { raw_representative: 'Maria Souza - CPF 529.982.247-25' }),
        ]);
        migrations.maps.push({ kind: 'manager', source_key: 'maria souza', target: '0102|000789' });
        await useCases.validate({});
        expect(migrations.rows.map((r) => [r.representative_mat, r.representative_source])).toEqual([['000789', 'list'], ['000789', 'list'], ['000456', 'cpf']]);
        await useCases.deleteManager({ name: 'Maria Souza' });
        expect(migrations.rows.map((r) => r.representative_mat ?? null)).toEqual([null, null, '000456']);
        await expect(useCases.deleteManager({ name: 'Maria Souza' })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('busca de colaboradores da migração: ativos e demitidos, filtros saneados, página até 50', async () => {
        const { useCases } = setup([]);
        let seen = null;
        useCases.employees.search = async (filters) => { seen = filters; return { items: [{ registration: '000001', active: false }], total: 1 }; };
        const result = await useCases.searchEmployees({ search: '  Maria  ', situation: 'dismissed', page: '2', limit: '500' });
        expect(seen).toEqual({ search: 'Maria', branch_code: null, situation: 'dismissed', page: 2, limit: 50 });
        expect(result).toMatchObject({ total: 1, page: 2, limit: 50 });
        await useCases.searchEmployees({ situation: 'x' });
        expect(seen).toMatchObject({ search: null, situation: 'all', page: 1 });
    });

    it('PDF anexado na própria linha (qualquer nome) revalida; linha ignorada não recebe; abre o anexado', async () => {
        const { useCases, migrations } = setup([legacy(1), legacy(2)]);
        useCases.attachments.resolve = async (fileId) => ({ absolutePath: `/x/${fileId}.pdf` });
        await expect(useCases.file(1)).rejects.toMatchObject({ statusCode: 404 });
        const row = await useCases.attachFile(1, { code: 7, pdf: true, originalname: 'scan.pdf' }, OWNER);
        expect(row).toMatchObject({ file_id_fk: 907, file_name: 'scan.pdf' });
        expect(migrations.row(1).issue_detail).not.toContain('PDF_MISSING');
        expect(await useCases.file(1)).toEqual({ absolutePath: '/x/907.pdf' });
        migrations.row(2).status = 'ignored';
        await expect(useCases.attachFile(2, { code: 8, pdf: true, originalname: 'b.pdf' }, OWNER)).rejects.toMatchObject({ statusCode: 409 });
    });

    it('palavra-chave cadastrada resolve a natureza; sem PDF fica em revisão', async () => {
        const { useCases, migrations } = setup([legacy(1)]);
        await useCases.validate({});
        expect(migrations.row(1).issue_detail).toBe('NATURE_UNMAPPED,PDF_MISSING');
        await useCases.setMap({ kind: 'nature_keyword', source_key: 'FURTO', target: '1' }, OWNER);
        expect(migrations.row(1)).toMatchObject({ nature_id_fk: 1, issue_detail: 'PDF_MISSING', status: 'review' });
    });

    it('PDF entra pelo código do nome; sem código, código desconhecido ou não-PDF são relatados', async () => {
        const { useCases, migrations } = setup([legacy(12), legacy(13)]);
        await useCases.setMap({ kind: 'nature_keyword', source_key: 'furto', target: '1' }, OWNER);
        const { files } = await useCases.uploadFiles([
            { originalname: '12 - Boletim de Ocorrencia.pdf', code: 12, pdf: true },
            { originalname: '13-boletim.pdf', code: 13, pdf: false },
            { originalname: '99 - Boletim.pdf', code: 99, pdf: true },
            { originalname: 'boletim.pdf', code: 0, pdf: true },
        ], OWNER);
        expect(files.map((f) => f.result)).toEqual(['ok', 'REJECTED', 'NOT_FOUND', 'NO_CODE']);
        expect(migrations.row(1)).toMatchObject({ file_id_fk: 912, status: 'validated' });
        expect(migrations.row(2).status).toBe('review');
    });

    it('palavra-chave de loja vale para vítima e local; o local cobre vítima sem loja', async () => {
        const { useCases, migrations } = setup([
            legacy(1, { raw_victim: 'Peg Pese Ltda', raw_location: 'Av. das Nações, 500' }),
            legacy(2, { raw_victim: 'Peg Pese Ltda', raw_location: 'Morumbi' }),
        ]);
        await useCases.validate({});
        expect(migrations.row(1).branch_code).toBeNull();
        expect(migrations.row(2).branch_code).toBe('0102');
        await useCases.setMap({ kind: 'victim_keyword', source_key: 'Av das Nações', target: '0101' }, OWNER);
        expect(migrations.row(1).branch_code).toBe('0101');
    });

    it('prévia da palavra-chave conta linhas, as ainda sem destino e mostra exemplos', async () => {
        const { useCases } = setup([legacy(1, { raw_nature: 'Furto consumado' }), legacy(2, { raw_nature: 'FURTO' }), legacy(3, { raw_nature: 'Roubo' })]);
        await useCases.validate({});
        const preview = await useCases.previewKeyword({ kind: 'nature_keyword', keyword: 'FURTO' });
        expect(preview).toMatchObject({ matches: 2, unresolved: 2 });
        expect(preview.samples[0]).toEqual({ legacy_code: 1, text: 'Furto consumado' });
    });

    it('"Testar" com a natureza escolhida conta as linhas que ficariam com mais de uma natureza', async () => {
        const { useCases } = setup([
            legacy(1, { raw_nature: 'Espécie: Título II - Patrimônio (arts. 155 a 183) Natureza: Roubo (art.157)' }),
            legacy(2, { raw_nature: 'Natureza: Furto (art. 155) e Roubo (art. 157)' }),
        ]);
        await useCases.setMap({ kind: 'nature_keyword', source_key: 'roubo', target: '2' }, OWNER);
        const preview = await useCases.previewKeyword({ kind: 'nature_keyword', keyword: '155', target: '1' });
        expect(preview).toMatchObject({ matches: 1, conflicts: 1, conflict_natures: [2] });
        expect(preview.samples[0].legacy_code).toBe(2);
        expect((await useCases.previewKeyword({ kind: 'nature_keyword', keyword: '155' })).conflicts).toBe(0);
    });

    it('só migra validadas, em lote', async () => {
        const { useCases, migrations } = setup([legacy(1), legacy(2, { raw_victim: 'Cliente' })]);
        await useCases.setMap({ kind: 'nature_keyword', source_key: 'furto', target: '1' }, OWNER);
        await useCases.uploadFiles([{ originalname: '1-bo.pdf', code: 1, pdf: true }, { originalname: '2-bo.pdf', code: 2, pdf: true }], OWNER);
        const result = await useCases.migrate({}, OWNER);
        expect(result.migrated).toHaveLength(1);
        expect(migrations.created[0]).toMatchObject({ legacy_code: 1, branch_code: '0101', representative_mat: '000123', file_id_fk: 901 });
        expect(migrations.row(2)).toMatchObject({ status: 'review', issue_detail: 'BRANCH_UNMAPPED' });
    });

    it('fora do Protheus, acha no GIPP antigo (CPF, depois nome único) e migra com o nome de lá; homônimo fica para escolher', async () => {
        const base = { raw_number: '1', raw_date: '2024-01-05', raw_victim: 'PEG PESE INTERLAGOS', raw_nature: 'Furto de Mercadorias', file_id_fk: 1 };
        const { useCases, migrations } = setup([
            { ...base, legacy_code: 1, raw_representative: 'Nome: Fulano CPF 111.444.777-35' },
            { ...base, legacy_code: 2, raw_representative: 'Nome: Pedro Alves' },
            { ...base, legacy_code: 3, raw_representative: 'Nome: Jose Lima' },
        ]);
        await useCases.validate({});
        expect(migrations.row(1).issue_detail).toBeNull();
        expect(migrations.row(1)).toMatchObject({ representative_mat: null, representative_name: 'PEDRO ALVES', representative_source: 'legacy', representative_legacy_code: 7, status: 'validated' });
        expect(migrations.row(2)).toMatchObject({ representative_source: 'legacy', representative_legacy_code: 7, status: 'validated' });
        expect(migrations.row(3)).toMatchObject({ representative_mat: null, status: 'review', issue_detail: 'REPRESENTATIVE_UNRESOLVED' });
        expect(migrations.row(3).representative_source ?? null).toBeNull();
    });

    it('escolha na revisão: GIPP antigo (vira o do Protheus se a pessoa está lá) ou "não encontrado" — os dois liberam a linha', async () => {
        const base = { raw_number: '1', raw_date: '2024-01-05', raw_victim: 'PEG PESE INTERLAGOS', raw_nature: 'Furto de Mercadorias', file_id_fk: 1, raw_representative: '?' };
        const { useCases, migrations } = setup([{ ...base, legacy_code: 1 }, { ...base, legacy_code: 2 }, { ...base, legacy_code: 3 }]);
        await useCases.setRepresentative(1, { legacy_code: 8 });
        expect(migrations.row(1)).toMatchObject({ representative_branch_code: '0102', representative_mat: '000456', representative_source: 'legacy', representative_legacy_code: 8, status: 'validated' });
        await useCases.setRepresentative(2, { not_found: true });
        expect(migrations.row(2)).toMatchObject({ representative_mat: null, representative_source: 'not_found', status: 'validated' });
        await expect(useCases.setRepresentative(3, {})).rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.setRepresentative(3, { legacy_code: 99 })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('busca no GIPP antigo não devolve CPF e diz quem também está no Protheus', async () => {
        const { useCases } = setup([]);
        const { items } = await useCases.searchLegacyEmployees({ search: 'a' });
        expect(items.find((p) => p.code === 8)).toEqual({ code: 8, registration: '456', name: 'ANA PAULA SOUZA', admitted: null, type: null, has_cpf: true, protheus: { branch_code: '0102', registration: '000456', name: 'MARIA' } });
        expect(items.find((p) => p.code === 7).protheus).toBeNull();
        expect(items.some((p) => 'cpf' in p)).toBe(false);
    });

    it('"Sem PDF" na revisão libera a linha e o B.O. migra sem arquivo', async () => {
        const base = { raw_number: '1', raw_date: '2024-01-05', raw_victim: 'PEG PESE INTERLAGOS', raw_nature: 'Furto de Mercadorias', raw_representative: 'CPF 529.982.247-25', file_id_fk: null };
        const { useCases, migrations } = setup([{ ...base, legacy_code: 1 }]);
        await useCases.validate({});
        expect(migrations.row(1)).toMatchObject({ status: 'review', issue_detail: 'PDF_MISSING' });
        await useCases.patch(1, { without_file: true });
        expect(migrations.row(1)).toMatchObject({ without_file: 1, status: 'validated' });
    });
});

