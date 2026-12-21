const R = require('../occurrence-migration.rules');

const BRANCHES = [
    { code: '0101', description: 'PEG PESE INTERLAGOS' },
    { code: '0102', description: 'PEG PESE BOLONHA' },
    { code: '0103', description: 'PEG PESE SANTO ANDRE CENTRO' },
    { code: '0104', description: 'PEG PESE SANTO ANDRE VILA' },
];
const NATURES = [{ id: 7, title: 'Acidentes com clientes' }, { id: 8, title: 'Furto' }];
const NOW = new Date(2026, 11, 10, 12, 0);
const ctx = (maps = {}) => ({
    branches: BRANCHES, natures: NATURES, now: NOW,
    maps: { branch: new Map(maps.branch ?? []), nature: new Map(maps.nature ?? []) },
});
const ROW = {
    raw_date: new Date(Date.UTC(2026, 11, 10)), raw_store: 'Interlagos', raw_nature: 'Acidentes com clientes',
    raw_title: 'Cliente escorregou', raw_description: 'x', raw_actions: 'y',
};

describe('migração de ocorrências — regras', () => {
    it('acha o cabeçalho pelo nome, sem acento nem caixa, em qualquer ordem', () => {
        const { columns, missing } = R.mapHeader(['Ações', 'TITULO', ' data ', 'Loja', 'natureza', 'Descricao', 'Obs']);
        expect(missing).toEqual([]);
        expect(columns).toMatchObject({ raw_actions: 0, raw_title: 1, raw_date: 2, raw_store: 3, raw_nature: 4, raw_description: 5 });
        expect(R.mapHeader(['Data', 'Loja']).missing).toEqual(['raw_title']);
    });

    it('planilha antiga: "Caso" é o título e a natureza é opcional', () => {
        const { columns, missing } = R.mapHeader(['Loja', 'Caso', 'Data', 'Descrição', 'Ações']);
        expect(missing).toEqual([]);
        expect(columns).toEqual({ raw_store: 0, raw_title: 1, raw_date: 2, raw_description: 3, raw_actions: 4 });
        expect(R.mapHeader(['Data', 'Filial', 'Tipo', 'Assunto', 'Providências']).columns)
            .toEqual({ raw_date: 0, raw_store: 1, raw_nature: 2, raw_title: 3, raw_actions: 4 });
    });

    it('sem natureza: palavra-chave no título, depois na descrição; sem achar fica NATURE_MISSING', () => {
        const keywords = [{ keyword: 'furto', natureId: 8 }, { keyword: 'escorreg', natureId: 7 }];
        const noNature = { ...ROW, raw_nature: null };
        const c = { ...ctx(), keywords };
        expect(R.resolveRow(noNature, c).resolved.nature_id_fk).toBe(7);
        expect(R.resolveRow({ ...noNature, raw_title: 'Cliente no caixa', raw_description: 'Tentativa de furto de carne' }, c).resolved.nature_id_fk).toBe(8);
        expect(R.resolveRow({ ...noNature, raw_title: 'Cliente', raw_description: 'nada' }, c).issues).toEqual(['NATURE_MISSING']);
        const both = R.resolveRow({ ...noNature, raw_title: 'Furto e cliente escorregou' }, c);
        expect(both.issues).toEqual(['NATURE_AMBIGUOUS']);
        expect(both.resolved.nature_candidates).toBe('7,8');
    });

    it('natureza preenchida sem equivalência: palavra-chave na natureza, depois no título (não na descrição)', () => {
        const c = { ...ctx(), keywords: [{ keyword: 'furto', natureId: 8 }] };
        expect(R.resolveRow({ ...ROW, raw_nature: 'Furto simples' }, c).resolved.nature_id_fk).toBe(8);
        expect(R.resolveRow({ ...ROW, raw_nature: 'Outros', raw_description: 'furto' }, c).issues).toEqual(['NATURE_UNMAPPED']);
    });

    it('título vazio é completado com o nome da natureza', () => {
        const row = { ...ROW, raw_title: null };
        expect(R.resolveRow(row, ctx()).resolved.title).toBe('Acidentes com clientes');
        expect(R.resolveRow({ ...row, raw_nature: null }, ctx()).issues).toEqual(['NATURE_MISSING', 'TITLE_INVALID']);
    });

    it('lê data do Excel, serial e texto; recusa data impossível', () => {
        expect(R.parseSheetDate(new Date(Date.UTC(2024, 0, 5)))).toBe('2024-01-05');
        expect(R.parseSheetDate(45296)).toBe('2024-01-05');
        expect(R.parseSheetDate('05/01/24')).toBe('2024-01-05');
        expect(R.parseSheetDate('5/1/2024')).toBe('2024-01-05');
        expect(R.parseSheetDate('31/02/2024')).toBeNull();
        expect(R.parseSheetDate('ontem')).toBeNull();
    });

    it('chave da loja: só o nome, sem "peg pese", número nem endereço', () => {
        expect(R.storeKey('Peg Pese Interlagos - Av. Interlagos, 123')).toBe('interlagos');
        expect(R.storeKey('LOJA 03 Bolonha')).toBe('bolonha');
        expect(R.storeKey('Santo André (Centro)')).toBe('santo andre');
    });

    it('traço comum, meia-risca e travessão dão a mesma chave (Word/Excel trocam sozinhos)', () => {
        const keys = ['Furto - Outros', 'Furto – Outros', 'FURTO—outros', 'Furto-Outros', ' Furto −  Outros '].map(R.normalize);
        expect(new Set(keys)).toEqual(new Set(['furto - outros']));
        expect(R.normalize('Alegações de mercadorias Esquecidas/Não recebidas')).toBe('alegacoes de mercadorias esquecidas / nao recebidas');
        const natures = [{ id: 3, title: 'Ocorrências Internas – Trânsito e Riscos' }];
        expect(R.matchNature(R.normalize('Ocorrências Internas - Trânsito e Riscos'), natures)).toEqual({ id: 3 });
        expect(R.storeKey('Peg Pese Interlagos – Av. Interlagos')).toBe('interlagos');
        expect(R.storeKey('Santo-André')).toBe('santo - andre');
    });

    it('filial só resolve quando é exatamente uma', () => {
        expect(R.matchBranch('interlagos', BRANCHES)).toEqual({ code: '0101' });
        expect(R.matchBranch('santo andre', BRANCHES)).toEqual({ issue: 'BRANCH_AMBIGUOUS', candidates: ['0103', '0104'] });
        expect(R.matchBranch('mooca', BRANCHES)).toEqual({ issue: 'BRANCH_UNMAPPED' });
    });

    it('resolve a linha inteira; equivalência manual e correção da linha vencem a busca', () => {
        expect(R.resolveRow(ROW, ctx())).toEqual({
            resolved: { occurred_at: '2026-12-10', branch_code: '0101', nature_id_fk: 7, title: 'Cliente escorregou', branch_candidates: null, nature_candidates: null },
            issues: [],
        });
        const old = { ...ROW, raw_store: 'Sto André Vila', raw_nature: 'acidente cliente' };
        expect(R.resolveRow(old, ctx()).issues).toEqual(['BRANCH_UNMAPPED', 'NATURE_UNMAPPED']);
        const mapped = R.resolveRow(old, ctx({ branch: [['sto andre vila', '0104']], nature: [['acidente cliente', '7']] }));
        expect(mapped.resolved).toMatchObject({ branch_code: '0104', nature_id_fk: 7 });
        expect(R.resolveRow({ ...old, override_branch_code: '0103', override_nature_id: 8 }, ctx()).resolved)
            .toMatchObject({ branch_code: '0103', nature_id_fk: 8 });
    });

    it('data no futuro e título longo vão para revisão; curto vale (vazio é completado pela natureza)', () => {
        expect(R.resolveRow({ ...ROW, raw_date: '11/12/2026', raw_title: 'ab' }, ctx()).issues).toEqual(['DATE_INVALID']);
        expect(R.resolveRow({ ...ROW, raw_title: '7' }, ctx()).issues).toEqual([]);
        expect(R.resolveRow({ ...ROW, raw_title: ' ' }, ctx()).issues).toEqual([]);
        expect(R.resolveRow({ ...ROW, raw_title: 'x'.repeat(251) }, ctx()).issues).toEqual(['TITLE_INVALID']);
    });
});
