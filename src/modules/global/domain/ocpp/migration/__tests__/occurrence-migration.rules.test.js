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
        expect(R.mapHeader(['Data', 'Loja']).missing).toEqual(['raw_nature', 'raw_title']);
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
        expect(R.matchBranch('santo andre', BRANCHES)).toEqual({ issue: 'BRANCH_AMBIGUOUS' });
        expect(R.matchBranch('mooca', BRANCHES)).toEqual({ issue: 'BRANCH_UNMAPPED' });
    });

    it('resolve a linha inteira; equivalência manual e correção da linha vencem a busca', () => {
        expect(R.resolveRow(ROW, ctx())).toEqual({
            resolved: { occurred_at: '2026-12-10', branch_code: '0101', nature_id_fk: 7, title: 'Cliente escorregou' },
            issues: [],
        });
        const old = { ...ROW, raw_store: 'Sto André Vila', raw_nature: 'acidente cliente' };
        expect(R.resolveRow(old, ctx()).issues).toEqual(['BRANCH_UNMAPPED', 'NATURE_UNMAPPED']);
        const mapped = R.resolveRow(old, ctx({ branch: [['sto andre vila', '0104']], nature: [['acidente cliente', '7']] }));
        expect(mapped.resolved).toMatchObject({ branch_code: '0104', nature_id_fk: 7 });
        expect(R.resolveRow({ ...old, override_branch_code: '0103', override_nature_id: 8 }, ctx()).resolved)
            .toMatchObject({ branch_code: '0103', nature_id_fk: 8 });
    });

    it('data no futuro e título vazio ou longo vão para revisão', () => {
        const issues = R.resolveRow({ ...ROW, raw_date: '11/12/2026', raw_title: ' ' }, ctx()).issues;
        expect(issues).toEqual(['DATE_INVALID', 'TITLE_INVALID']);
        expect(R.resolveRow({ ...ROW, raw_title: 'x'.repeat(251) }, ctx()).issues).toEqual(['TITLE_INVALID']);
    });
});
