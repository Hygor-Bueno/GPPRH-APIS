const R = require('../police-report-migration.rules');

const BRANCHES = [
    { code: '0101', description: 'PEG PESE INTERLAGOS', cnpj: '12.345.678/0001-90' },
    { code: '0102', description: 'PEG PESE CAMPO LIMPO', cnpj: '12345678000270' },
    { code: '0103', description: 'PEG PESE SANTO ANDRE', cnpj: '12345678000350' },
];
const NATURES = [{ id: 1, title: 'Furto de Mercadorias' }, { id: 2, title: 'Roubo' }, { id: 3, title: 'Colisão' }];
const KEYWORDS = [{ keyword: 'furto', natureId: 1 }, { keyword: 'roubo', natureId: 2 }, { keyword: 'colisao', natureId: 3 }, { keyword: 'consumado', natureId: 1 }];
const NOW = new Date(2026, 11, 10);
const ctx = () => ({ branches: BRANCHES, natures: NATURES, keywords: KEYWORDS, now: NOW, maps: { victim: new Map(), nature: new Map() } });

describe('migração de B.O.s — regras', () => {
    it('"." e "-" contam como vazio', () => {
        expect(['.', ' - ', '--', '', null].every(R.isBlank)).toBe(true);
        expect(R.isBlank('A')).toBe(false);
    });

    it('CPF só vale com dígito verificador; RG e telefone não passam', () => {
        expect(R.extractCpfs('João Silva CPF 529.982.247-25, RG 12.345.678-9')).toEqual(['52998224725']);
        expect(R.extractCpfs('tel 11987654321')).toEqual([]);
        expect(R.nameFromText('Sr. João da Silva - RG 12.345.678-9')).toBe('joao da silva');
        expect(R.nameFromText('123')).toBe('');
    });

    it('loja pela vítima: CNPJ de uma filial, senão o nome contido no texto', () => {
        expect(R.matchBranchInText('Peg Pese Ltda CNPJ 12.345.678/0002-70', BRANCHES)).toEqual({ code: '0102' });
        expect(R.matchBranchInText('SUPERMERCADO PEG PESE - LOJA SANTO ANDRÉ', BRANCHES)).toEqual({ code: '0103' });
        expect(R.matchBranchInText('Interlagos e Campo Limpo', BRANCHES)).toEqual({ issue: 'BRANCH_AMBIGUOUS' });
        expect(R.matchBranchInText('Cliente José', BRANCHES)).toEqual({ issue: 'BRANCH_UNMAPPED' });
    });

    it('natureza: título igual, senão palavra-chave; palavras para naturezas diferentes é ambígua', () => {
        expect(R.matchNatureInText('COLISÃO', NATURES, KEYWORDS)).toEqual({ id: 3 });
        expect(R.matchNatureInText('FURTO CONSUMADO EM LOJA', NATURES, KEYWORDS)).toEqual({ id: 1 });
        expect(R.matchNatureInText('Roubo seguido de furto', NATURES, KEYWORDS)).toEqual({ issue: 'NATURE_AMBIGUOUS' });
        expect(R.matchNatureInText('Desacato', NATURES, KEYWORDS)).toEqual({ issue: 'NATURE_UNMAPPED' });
    });

    it('resolve a linha e lista o que falta (representante e PDF inclusive)', () => {
        const row = { raw_number: '1234/2023', raw_date: '2023-05-04 10:00:00', raw_victim: 'Peg Pese Interlagos', raw_nature: 'furto' };
        expect(R.resolveReport(row, ctx())).toEqual({
            resolved: { report_number: '1234/2023', report_date: '2023-05-04', branch_code: '0101', nature_id_fk: 1 },
            issues: ['REPRESENTATIVE_UNRESOLVED', 'PDF_MISSING'],
        });
        const done = { ...row, representative_mat: '000123', file_id_fk: 9, raw_number: '-' };
        expect(R.resolveReport(done, ctx()).issues).toEqual(['NUMBER_EMPTY']);
    });

    it('código do B.O. pelo nome do PDF', () => {
        expect(R.codeFromFileName('1-boletim de ocorrência.pdf')).toBe(1);
        expect(R.codeFromFileName('012 - Boletim de Ocorrencia.PDF')).toBe(12);
        expect(R.codeFromFileName('boletim 12.pdf')).toBeNull();
    });
});
