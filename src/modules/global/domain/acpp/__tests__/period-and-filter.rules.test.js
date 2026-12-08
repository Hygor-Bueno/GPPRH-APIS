/**
 * Datas (fuso de São Paulo, períodos) e filtros de loja/canal do ACPP.
 */

const {
    localClock, parseIsoDate, daysBetween, validatePeriod, overlaps, periodLabel,
} = require('../period.rules');
const { resolveStores, resolveChannelCgos, analysisStores } = require('../filter.rules');
const { parseIdList, descriptionPattern, titleCase, containsAllWords, round, pct } = require('../input.rules');
const { REPORT_CGOS } = require('../acpp.constants');

describe('localClock — "hoje" é o dia de São Paulo, não o do container (UTC)', () => {
    test('01:30 UTC ainda é o dia anterior em São Paulo', () => {
        expect(localClock(new Date('2026-12-09T01:30:00Z'))).toEqual({ date: '2026-12-08', time: '22:30' });
    });
    test('meio-dia UTC', () => {
        expect(localClock(new Date('2026-12-08T15:05:00Z'))).toEqual({ date: '2026-12-08', time: '12:05' });
    });
});

describe('parseIsoDate / validatePeriod', () => {
    const base = { label: 'período', today: '2026-12-08', maxDays: 92 };

    test('aceita data real e corta hora', () => {
        expect(parseIsoDate('2026-11-01T10:00:00', 'Data')).toBe('2026-11-01');
    });
    test('recusa data inexistente e formato brasileiro', () => {
        expect(() => parseIsoDate('2026-02-30', 'Data')).toThrow(/AAAA-MM-DD/);
        expect(() => parseIsoDate('01/11/2026', 'Data')).toThrow(/AAAA-MM-DD/);
    });
    test('final antes do início', () => {
        expect(() => validatePeriod({ ...base, start: '2026-11-10', end: '2026-11-01' })).toThrow(/anterior/);
    });
    test('data futura não tem venda', () => {
        expect(() => validatePeriod({ ...base, start: '2026-12-01', end: '2026-12-09' })).toThrow(/depois de hoje/);
    });
    test('limite de 92 dias, contando os dois extremos', () => {
        expect(validatePeriod({ ...base, start: '2026-09-08', end: '2026-12-08' })).toEqual({ start: '2026-09-08', end: '2026-12-08' });
        expect(() => validatePeriod({ ...base, start: '2026-09-07', end: '2026-12-08' })).toThrow(/93 dias/);
    });
    test('erro de parâmetro é 400 com código do módulo', () => {
        try { validatePeriod({ ...base, start: 'x', end: 'y' }); } catch (e) {
            expect(e.statusCode).toBe(400);
            expect(e.code).toBe('ACPP_INVALID_PARAM');
        }
    });
    test('daysBetween atravessa mês e ano', () => {
        expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
        expect(daysBetween('2026-02-01', '2026-03-01')).toBe(28);
    });
    test('sobreposição', () => {
        const p = { start: '2026-11-01', end: '2026-11-10' };
        expect(overlaps(p, { start: '2026-10-01', end: '2026-10-10' })).toBe(false);
        expect(overlaps(p, { start: '2026-11-10', end: '2026-11-20' })).toBe(true);
    });
    test('rótulo avisa quando o período inclui hoje (parcial)', () => {
        const now = { date: '2026-12-08', time: '14:05' };
        expect(periodLabel({ start: '2026-12-01', end: '2026-12-08' }, now)).toBe('01/12/2026 a 08/12/2026 (hoje parcial, até 14:05)');
        expect(periodLabel({ start: '2026-11-01', end: '2026-11-10' }, now)).toBe('01/11/2026 a 10/11/2026');
    });
});

describe('lojas', () => {
    const active = [
        { code: 1, name: 'MATRIZ' }, { code: 2, name: 'LOJA 2' }, { code: 6, name: 'CD' },
        { code: 3, name: 'LOJA 3' }, { code: 4, name: 'LOJA 4' }, { code: 5, name: 'LOJA 5' },
    ];
    const valid = analysisStores(active);

    test('tira as lojas excluídas da análise (CD, escritório...)', () => {
        expect(valid.map(s => s.code)).not.toContain(6);
    });
    test('vazio ou "all" = todas, em ordem', () => {
        expect(resolveStores(undefined, valid)).toEqual({ ids: [1, 2, 3, 4, 5], label: 'Todas as lojas' });
        expect(resolveStores('ALL', valid).label).toBe('Todas as lojas');
    });
    test('até 4 lojas mostra os nomes; mais que isso, a quantidade', () => {
        expect(resolveStores('1,2', valid).label).toBe('MATRIZ, LOJA 2');
        expect(resolveStores('1,2,3,4,5', valid).label).toBe('5 lojas');
    });
    test('loja inexistente ou excluída devolve a lista de válidas', () => {
        expect(() => resolveStores('6', valid)).toThrow(/Lojas válidas: 1, 2, 3, 4, 5/);
    });
});

describe('canais', () => {
    test('sem canal = todos os CGOs do relatório', () => {
        expect(resolveChannelCgos(undefined, REPORT_CGOS)).toEqual([...REPORT_CGOS]);
    });
    test('canal vira CGOs', () => {
        expect(resolveChannelCgos('ifood,b2b', REPORT_CGOS).sort()).toEqual([518, 529, 531]);
    });
    test('canal inválido lista os válidos', () => {
        expect(() => resolveChannelCgos('loja', REPORT_CGOS)).toThrow(/pdv, b2b, ifood, ecommerce/);
    });
    test('canal sem CGO do relatório', () => {
        expect(() => resolveChannelCgos('ifood', [111])).toThrow(/Nenhum CGO/);
    });
});

describe('entrada e formatação', () => {
    test('parseIdList', () => {
        expect(parseIdList('1, 2;3,2', 'x')).toEqual([1, 2, 3]);
        expect(parseIdList([5], 'x')).toEqual([5]);
        expect(parseIdList('', 'x')).toBeNull();
        expect(() => parseIdList('1,a', 'products')).toThrow(/products/);
    });
    test('padrão de descrição igual ao Consinco', () => {
        expect(descriptionPattern('coca cola 2l')).toBe('%COCA%COLA%2L%');
        expect(descriptionPattern('REFRI%COCA%')).toBe('REFRI%COCA%');
        expect(descriptionPattern('pão')).toBe('%PAO%');
    });
    test('titleCase e busca por palavras sem acento', () => {
        expect(titleCase('  JOÃO  DA\nSILVA ')).toBe('João Da Silva');
        expect(containsAllWords('Mercearia > Bebidas > Cervejas', 'bebidas CERVEJA')).toBe(true);
        expect(containsAllWords('AÇÚCAR', 'acucar')).toBe(true);
    });
    test('round e pct', () => {
        expect(round(34.455, 2)).toBe(34.46);
        expect(round(null)).toBeNull();
        expect(pct(10, 0.5)).toBeNull();
        expect(pct(1, 4)).toBe(25);
    });
});
