/**
 * Mensagens de exemplo (devolução, resposta, resposta automática, mensagem
 * solta) passando pelo mailparser de verdade e pelas regras.
 */

const { parseInboundMessage } = require('../mail-inbox.parser');
const rules = require('../../../modules/global/domain/mail/mail-inbox.rules');

const crlf = (lines) => Buffer.from(lines.join('\r\n'));

const DSN = crlf([
    'From: MAILER-DAEMON@locaweb.com.br (Mail Delivery System)',
    'To: sistema@pegpese.com.br',
    'Subject: Undelivered Mail Returned to Sender',
    'Message-ID: <bounce-123@locaweb>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary="B1"',
    '',
    '--B1',
    'Content-Type: text/plain; charset=us-ascii',
    '',
    'This is the mail system. Your message could not be delivered.',
    '',
    '--B1',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; smtp.locaweb.com.br',
    '',
    'Final-Recipient: rfc822; naoexiste@gmail.com',
    'Action: failed',
    'Status: 5.1.1',
    'Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach does',
    '    not exist.',
    '',
    '--B1',
    'Content-Type: text/rfc822-headers',
    '',
    'From: Sistema GIPP <sistema@pegpese.com.br>',
    'To: naoexiste@gmail.com',
    'Subject: Folha',
    'Message-ID: <abc-original@pegpese.com.br>',
    '',
    '--B1--',
    '',
]);

const REPLY = crlf([
    'From: Fulano <Fulano@Cliente.com>',
    'To: sistema@pegpese.com.br',
    'Cc: Equipe <equipe@cliente.com>',
    'Subject: RE: Folha',
    'Date: Wed, 09 Dec 2026 14:00:00 -0300',
    'Message-ID: <r1@cliente.com>',
    'In-Reply-To: <abc-original@pegpese.com.br>',
    'References: <primeiro@pegpese.com.br> <abc-original@pegpese.com.br>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="X"',
    '',
    '--X',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Ok, recebido</p><img src="https://rastreio.example/x.png"><script>alert(1)</script>',
    '--X',
    'Content-Type: application/pdf; name="doc.pdf"',
    'Content-Disposition: attachment; filename="doc.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 teste').toString('base64'),
    '--X--',
    '',
]);

const AUTO_REPLY = crlf([
    'From: ferias@cliente.com',
    'To: sistema@pegpese.com.br',
    'Subject: Resposta automática: Folha',
    'Auto-Submitted: auto-replied',
    'In-Reply-To: <abc-original@pegpese.com.br>',
    '',
    'Estou de férias até dia 20.',
]);

const PLAIN = crlf([
    'From: alguem@fora.com',
    'To: sistema@pegpese.com.br',
    'Subject: Orçamento',
    'Message-ID: <solta@fora.com>',
    '',
    'Bom dia, segue pedido.',
]);

describe('parseInboundMessage', () => {
    it('devolução: classifica, acha o Message-ID do ORIGINAL, o destinatário e o motivo', async () => {
        const m = await parseInboundMessage(DSN);
        expect(m.kind).toBe('bounce');
        expect(m.messageId).toBe('<bounce-123@locaweb>');
        expect(m.bounce).toEqual({
            originalMessageId: '<abc-original@pegpese.com.br>',
            recipients: ['naoexiste@gmail.com'],
            status: '5.1.1',
            diagnostic: '550-5.1.1 The email account that you tried to reach does not exist.',
        });
        // relatório e cópia do original não viram anexo
        expect(m.attachments).toEqual([]);
    });

    it('resposta: ids da conversa (In-Reply-To primeiro), remetente em minúsculas, anexo e HTML como veio', async () => {
        const m = await parseInboundMessage(REPLY);
        expect(m.kind).toBe('reply');
        expect(m.threadIds).toEqual(['<abc-original@pegpese.com.br>', '<primeiro@pegpese.com.br>']);
        expect(m.fromAddress).toBe('fulano@cliente.com');
        expect(m.fromName).toBe('Fulano');
        expect(m.cc).toEqual(['equipe@cliente.com']);
        expect(m.date.toISOString()).toBe('2026-12-09T17:00:00.000Z');
        expect(m.html).toContain('<script>'); // guardado como veio; quem exibe isola
        expect(m.text).toContain('Ok, recebido'); // prévia tirada do HTML
        expect(m.text).not.toContain('alert');
        expect(m.attachments).toHaveLength(1);
        expect(m.attachments[0]).toMatchObject({ filename: 'doc.pdf', contentType: 'application/pdf', size: 14, inline: false });
        expect(m.attachments[0].content.toString()).toBe('%PDF-1.4 teste');
    });

    it('resposta automática não conta como resposta de uma pessoa', async () => {
        const m = await parseInboundMessage(AUTO_REPLY);
        expect(m.kind).toBe('auto_reply');
        expect(m.threadIds).toEqual(['<abc-original@pegpese.com.br>']);
    });

    it('mensagem solta', async () => {
        const m = await parseInboundMessage(PLAIN);
        expect(m.kind).toBe('message');
        expect(m.subject).toBe('Orçamento');
        expect(m.text).toContain('segue pedido');
        expect(m.bounce).toBeNull();
    });

    it('corta o corpo no teto sem partir caractere', async () => {
        const big = crlf(['From: a@b.com', 'Subject: x', 'Content-Type: text/plain; charset=utf-8', '', 'é'.repeat(100)]);
        const m = await parseInboundMessage(big, { maxBodyBytes: 11 });
        expect(Buffer.byteLength(m.text)).toBeLessThanOrEqual(11);
        expect(m.text).toBe('é'.repeat(5));
    });
});

describe('mail-inbox.rules', () => {
    it('normalizeMessageId', () => {
        expect(rules.normalizeMessageId(' <a@b> ')).toBe('<a@b>');
        expect(rules.normalizeMessageId('a@b')).toBe('<a@b>');
        expect(rules.normalizeMessageId('sem-arroba')).toBeNull();
        expect(rules.normalizeMessageId('<a b@c>')).toBeNull();
        expect(rules.normalizeMessageId(null)).toBeNull();
    });

    it('classify: aviso de servidor pelo remetente + assunto, mesmo sem multipart/report', () => {
        expect(rules.classify({ fromAddress: 'postmaster@x.com', subject: 'Mensagem não entregue' })).toBe('bounce');
        // remetente de servidor sem assunto de falha não é devolução
        expect(rules.classify({ fromAddress: 'postmaster@x.com', subject: 'Relatório semanal' })).toBe('message');
        // assunto parecido vindo de pessoa não é devolução
        expect(rules.classify({ fromAddress: 'fulano@x.com', subject: 'Undelivered?' })).toBe('message');
    });

    it('classify: Auto-Submitted "no" é mensagem normal', () => {
        expect(rules.classify({ autoSubmitted: 'no', threadIds: ['<a@b>'] })).toBe('reply');
        expect(rules.classify({ autoSubmitted: 'auto-generated' })).toBe('auto_reply');
    });

    it('bounceMessage', () => {
        expect(rules.bounceMessage({ recipients: ['a@b.com'], status: '5.1.1', diagnostic: '550 não existe' }))
            .toBe('Devolvido para a@b.com: 550 não existe');
        expect(rules.bounceMessage({ recipients: [], status: '5.2.2', diagnostic: null })).toBe('Devolvido: código 5.2.2');
    });
});
