const { sheetPeriod, dateInPeriod } = require('../sheet-period.rules');

const DEC_2025 = { start: '2025-12-01', end: '2025-12-31' };

describe('período da planilha pelo nome da aba/arquivo', () => {
    it('lê a aba (mês-ano, mês por extenso) antes do arquivo (intervalo de datas)', () => {
        expect(sheetPeriod('Ocorrências Lojas - 01.12.25 até 31.12.2025.xlsx', 'Ocorrências Lojas 12-2025')).toEqual(DEC_2025);
        expect(sheetPeriod('Ocorrências Lojas - 01.12.25 até 31.12.2025.xlsx', 'Plan1')).toEqual(DEC_2025);
        expect(sheetPeriod('x.xlsx', 'Dezembro 2025')).toEqual(DEC_2025);
        expect(sheetPeriod('x.xlsx', 'dez-25')).toEqual(DEC_2025);
        expect(sheetPeriod('a 01.12.25 a 31.01.2026.xlsx', 'Plan1')).toEqual({ start: '2025-12-01', end: '2026-01-31' });
    });

    it('sem período reconhecível (ou ano implausível) → null', () => {
        expect(sheetPeriod('ocorrencias-2024.xlsx', 'Folha1')).toBeNull();
        expect(sheetPeriod('x.xlsx', 'Loja 03-04')).toBeNull();
    });

    it('troca só o ano quando o dia/mês cabe no período; o resto fica como veio', () => {
        expect(dateInPeriod('2026-12-29', DEC_2025)).toBe('2025-12-29');
        expect(dateInPeriod('2025-12-03', DEC_2025)).toBe('2025-12-03');
        expect(dateInPeriod('2026-11-29', DEC_2025)).toBe('2026-11-29');
        expect(dateInPeriod('2026-01-05', { start: '2025-12-01', end: '2026-01-31' })).toBe('2026-01-05');
        expect(dateInPeriod('2025-01-05', { start: '2025-12-01', end: '2026-01-31' })).toBe('2026-01-05');
        expect(dateInPeriod(null, DEC_2025)).toBeNull();
        expect(dateInPeriod('2026-12-29', null)).toBe('2026-12-29');
    });
});
