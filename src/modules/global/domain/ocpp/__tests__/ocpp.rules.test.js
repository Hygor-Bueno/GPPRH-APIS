/**
 * @fileoverview Regras puras do OCPP: datas locais, situação da ocorrência,
 * indicativo de processo e tipo de anexo pelos primeiros bytes.
 */

const {
    parseLocalDateTime, pastDateTime, toDbDateTime, protheusCode, toFlag, pagination,
    assertOccurrenceOpen, assertUpdateEditable, planStatusChange, planCriminalProceedingsChange, sniffAttachment,
} = require('../ocpp.rules');
const { OccurrenceStatus, MAX_LIMIT } = require('../ocpp.enums');

const NOW = new Date(2026, 11, 9, 10, 0, 0); // 09/12/2026 10:00 local

describe('datas', () => {
    it('aceita data, data+hora com T ou espaço, e normaliza para o banco', () => {
        expect(parseLocalDateTime('2026-12-01', 'x').db).toBe('2026-12-01 00:00:00');
        expect(parseLocalDateTime('2026-12-01T14:30', 'x').db).toBe('2026-12-01 14:30:00');
        expect(parseLocalDateTime('2026-12-01 14:30:15', 'x').db).toBe('2026-12-01 14:30:15');
    });

    it('recusa formato e data inexistente (31/02 não vira 03/03)', () => {
        expect(() => parseLocalDateTime('01/12/2026', 'occurred_at')).toThrow(/occurred_at/);
        expect(() => parseLocalDateTime('2026-02-31', 'x')).toThrow(/inexistente/);
        expect(() => parseLocalDateTime('2026-12-01T25:00', 'x')).toThrow(/inexistente/);
    });

    it('fato no futuro é recusado, com folga de 5 minutos para relógio adiantado', () => {
        expect(pastDateTime('2026-12-09T10:04', 'x', NOW)).toBe('2026-12-09 10:04:00');
        expect(() => pastDateTime('2026-12-09T10:06', 'occurred_at', NOW)).toThrow(/futuro/);
        try { pastDateTime('2027-01-01', 'x', NOW); } catch (e) { expect(e.code).toBe('OCPP_DATE_IN_FUTURE'); }
    });

    it('toDbDateTime usa a hora local', () => {
        expect(toDbDateTime(NOW)).toBe('2026-12-09 10:00:00');
    });
});

describe('normalização', () => {
    it('filial e matrícula continuam texto com zeros à esquerda', () => {
        expect(protheusCode(' 0202 ')).toBe('0202');
        expect(protheusCode('002351')).toBe('002351');
        expect(protheusCode('')).toBeNull();
    });

    it('flag aceita número, texto e booleano', () => {
        expect([toFlag(1), toFlag('1'), toFlag(true), toFlag('true')]).toEqual([1, 1, 1, 1]);
        expect([toFlag(0), toFlag('0'), toFlag(false), toFlag(undefined)]).toEqual([0, 0, 0, 0]);
    });

    it('paginação tem teto', () => {
        expect(pagination({ page: '3', limit: '10' })).toEqual({ page: 3, limit: 10, offset: 20 });
        expect(pagination({ limit: 5000 }).limit).toBe(MAX_LIMIT);
        expect(pagination({})).toEqual({ page: 1, limit: 20, offset: 0 });
    });
});

describe('situação da ocorrência', () => {
    const open = { status: OccurrenceStatus.IN_PROGRESS };
    const closed = { status: OccurrenceStatus.CLOSED };

    it('finalizada não recebe atualização (409)', () => {
        expect(() => assertOccurrenceOpen(open)).not.toThrow();
        try {
            assertOccurrenceOpen(closed);
            throw new Error('deveria recusar');
        } catch (e) {
            expect(e.statusCode).toBe(409);
            expect(e.code).toBe('OCPP_OCCURRENCE_CLOSED');
        }
    });

    it('finalizar com ou sem motivo; o texto vai para o histórico', () => {
        expect(planStatusChange(open, 1, null)).toEqual({ status: 1, pending_reason: null, description: 'Ocorrência finalizada.' });
        expect(planStatusChange(open, 1, 'Cliente ressarcido')).toEqual({
            status: 1, pending_reason: null, description: 'Ocorrência finalizada: Cliente ressarcido',
        });
    });

    it('reabrir exige motivo', () => {
        expect(() => planStatusChange(closed, 0, '  ')).toThrow(/motivo/);
        expect(planStatusChange(closed, 0, 'Nova reclamação')).toEqual({
            status: 0, pending_reason: null, description: 'Ocorrência reaberta: Nova reclamação',
        });
    });

    it('pendente: exige o que está pendente; texto vai para o histórico e para pending_reason', () => {
        expect(() => planStatusChange(open, 2, ' ')).toThrow(/pendente/);
        expect(() => planStatusChange(open, 2, 'x'.repeat(501))).toThrow(/500/);
        expect(planStatusChange(open, 2, 'Aguardando B.O. da delegacia')).toEqual({
            status: 2, pending_reason: 'Aguardando B.O. da delegacia', description: 'Ocorrência marcada como pendente: Aguardando B.O. da delegacia',
        });
    });

    it('pendente: outro texto atualiza; mesmo texto não faz nada; finalizada precisa reabrir antes', () => {
        const pending = { status: OccurrenceStatus.PENDING, pending_reason: 'Aguardando B.O.' };
        expect(planStatusChange(pending, 2, 'Aguardando B.O.')).toBeNull();
        expect(planStatusChange(pending, 2, 'Aguardando laudo')).toMatchObject({ status: 2, pending_reason: 'Aguardando laudo', description: 'Pendência alterada: Aguardando laudo' });
        expect(() => planStatusChange(closed, 2, 'Aguardando B.O.')).toThrow(expect.objectContaining({ statusCode: 409, code: 'OCPP_OCCURRENCE_CLOSED' }));
    });

    it('de pendente só se resolve (volta a em andamento); finalizar direto é 409', () => {
        const pending = { status: OccurrenceStatus.PENDING, pending_reason: 'Aguardando B.O.' };
        expect(planStatusChange(pending, 0, null)).toEqual({ status: 0, pending_reason: null, description: 'Pendência resolvida.' });
        expect(planStatusChange(pending, 0, 'B.O. recebido')).toMatchObject({ description: 'Pendência resolvida: B.O. recebido' });
        expect(() => planStatusChange(pending, 1, null)).toThrow(expect.objectContaining({ statusCode: 409, code: 'OCPP_OCCURRENCE_PENDING' }));
    });

    it('mesma situação não faz nada (nem exige motivo)', () => {
        expect(planStatusChange(open, 0, null)).toBeNull();
        expect(planStatusChange(closed, 1, null)).toBeNull();
    });

    it('indicativo de processo marca e desmarca a qualquer momento', () => {
        const unmarked = { resulted_in_criminal_proceedings: false };
        const marked = { resulted_in_criminal_proceedings: true };
        expect(planCriminalProceedingsChange(unmarked, 1).value).toBe(1);
        expect(planCriminalProceedingsChange(marked, 0).value).toBe(0);
        expect(planCriminalProceedingsChange(marked, 1)).toBeNull();
    });
});

describe('tipo do anexo pelos primeiros bytes', () => {
    it('reconhece PDF, JPEG, PNG e WebP', () => {
        expect(sniffAttachment(Buffer.from('%PDF-1.7\n...'))).toBe('pdf');
        expect(sniffAttachment(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0]))).toBe('image');
        expect(sniffAttachment(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A]))).toBe('image');
        expect(sniffAttachment(Buffer.from('RIFF0000WEBPVP8 '))).toBe('image');
        expect(sniffAttachment(Buffer.from('\u0000\u0000\u0000\u0018ftypmp42'))).toBe('video');
    });

    it('só aceita vídeo MP4: HEIC e MOV também têm `ftyp`, com outra marca', () => {
        expect(sniffAttachment(Buffer.from('\u0000\u0000\u0000\u0018ftypheic'))).toBeNull();
        expect(sniffAttachment(Buffer.from('\u0000\u0000\u0000\u0014ftypqt  '))).toBeNull();
    });

    it('não confia no nome: texto com extensão .pdf não é PDF', () => {
        expect(sniffAttachment(Buffer.from('<html><body>'))).toBeNull();
        expect(sniffAttachment(Buffer.from('PK\u0003\u0004'))).toBeNull();
        expect(sniffAttachment(Buffer.alloc(2))).toBeNull();
    });
});

describe('janela para corrigir ação', () => {
    const update = { created_at: '2026-12-09T09:00:00' };

    it('até 60 minutos depois de gravada pode corrigir', () => {
        expect(() => assertUpdateEditable(update, new Date(2026, 11, 9, 10, 0, 0))).not.toThrow();
    });

    it('depois disso é 409', () => {
        try {
            assertUpdateEditable(update, new Date(2026, 11, 9, 10, 0, 1));
            throw new Error('deveria recusar');
        } catch (e) {
            expect(e.statusCode).toBe(409);
            expect(e.code).toBe('OCPP_UPDATE_EDIT_EXPIRED');
        }
    });
});
