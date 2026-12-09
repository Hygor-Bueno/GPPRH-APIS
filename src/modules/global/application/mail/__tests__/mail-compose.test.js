'use strict';

/**
 * Tela de escrever (A+B): HTML do editor limpo no servidor, sugestões de
 * destinatário e resposta encadeada a um recebido.
 */

const { loadMailConfig } = require('../../../../../config/mail');
const { MailService } = require('../../../../../infra/mail/mail.service');
const { sanitizeMailHtml, htmlHasText } = require('../../../../../infra/mail/mail-html');
const { MailQueueUseCases } = require('../mail-queue.use-cases');

const config = loadMailConfig({
    MAIL_ENABLED: 'true', MAIL_HOST: 'smtp.exemplo.test', MAIL_USER: 'sistema@exemplo.test', MAIL_PASSWORD: 'x',
});

describe('sanitizeMailHtml', () => {
    it('mantém a formatação do editor', () => {
        const html = '<p>Bom <b>dia</b>, <i>Ana</i> <u>sub</u> <s>x</s></p><ul><li>1</li></ul><ol><li>2</li></ol><blockquote>c</blockquote>';
        expect(sanitizeMailHtml(html)).toBe(html);
    });

    it('tira script, evento, estilo, imagem e iframe — o texto fica', () => {
        const out = sanitizeMailHtml('<p onclick="x()" style="color:red" class="a">oi<img src=x onerror=alert(1)></p><script>roubo()</script><iframe src="https://x"></iframe><style>p{}</style>');
        expect(out).toBe('<p>oi</p>');
    });

    it('link só http(s)/mailto, sempre abrindo fora com noopener', () => {
        expect(sanitizeMailHtml('<a href="https://a.com" target="_self" onclick="x">ok</a>'))
            .toBe('<a href="https://a.com" target="_blank" rel="noopener noreferrer">ok</a>');
        expect(sanitizeMailHtml('<a href="javascript:alert(1)">x</a>')).not.toContain('javascript');
        expect(sanitizeMailHtml('<a href="data:text/html,oi">x</a>')).not.toContain('data:');
        expect(sanitizeMailHtml('<a href="mailto:a@b.com">m</a>')).toContain('href="mailto:a@b.com"');
    });

    it('editor vazio não é corpo', () => {
        expect(sanitizeMailHtml('<p><br></p>')).toBe('');
        expect(sanitizeMailHtml('<div>&nbsp;</div>')).toBe('');
        expect(sanitizeMailHtml(null)).toBe('');
        expect(htmlHasText('<p>a</p>')).toBe(true);
    });
});

describe('MailService — cabeçalhos de conversa', () => {
    const service = new MailService({ config, createTransport: jest.fn() });
    const base = { to: 'a@x.com', subject: 'Re: S', text: 'oi' };

    it('In-Reply-To e References válidos entram', () => {
        const { mail } = service.buildMessage({ ...base, inReplyTo: '<m1@fora.com>', references: '<m0@fora.com> <m1@fora.com>' });
        expect(mail.inReplyTo).toBe('<m1@fora.com>');
        expect(mail.references).toEqual(['<m0@fora.com>', '<m1@fora.com>']);
    });

    it('id fora do formato é descartado (nunca injeta cabeçalho)', () => {
        const { mail } = service.buildMessage({
            ...base, inReplyTo: '<a@b.com>\r\nBcc: x@y.com', references: ['sem-colchete@x.com', '<ok@x.com>'],
        });
        expect(mail.inReplyTo).toBeUndefined();
        expect(mail.references).toEqual(['<ok@x.com>']);
    });

    it('References longas guardam só as 20 mais recentes', () => {
        const ids = Array.from({ length: 30 }, (_, i) => `<m${i}@x.com>`);
        const { mail } = service.buildMessage({ ...base, references: ids });
        expect(mail.references).toHaveLength(20);
        expect(mail.references[19]).toBe('<m29@x.com>');
    });
});

function useCasesWith({ recipients = [], inboxRow = null } = {}) {
    const repository = {
        countUserLastHour: jest.fn(async () => 0),
        recentRecipients: jest.fn(async () => recipients),
        create: jest.fn(async () => 1),
        findById: jest.fn(async () => ({ id: 1, to_addresses: ['a@x.com'], attachments: [] })),
    };
    const inbox = { findById: jest.fn(async () => inboxRow) };
    const useCases = new MailQueueUseCases({
        repository, inbox, config,
        attachments: { save: jest.fn() },
        mailService: new MailService({ config, createTransport: jest.fn() }),
    });
    return { useCases, repository, inbox };
}

const SENDER = { id: 10, name: 'Fulano', permissions: ['MAIL_SEND'] };
const MANAGER = { id: 2, name: 'Gestor', permissions: ['MAIL_MANAGE'] };

describe('recipientSuggestions', () => {
    const recipients = [
        { to: ['ana@cliente.com'], cc: ['bia@x.com'], bcc: [] },
        { to: ['carlos@cliente.com', 'ANA@cliente.com'], cc: [], bcc: [] },
        { to: ['ana@cliente.com'], cc: [], bcc: ['zeca@ana.com'] },
    ];

    it('mais usados primeiro, sem repetir (maiúscula não conta)', async () => {
        const { useCases, repository } = useCasesWith({ recipients });
        const out = await useCases.recipientSuggestions(SENDER, '');
        expect(out[0]).toEqual({ address: 'ana@cliente.com', count: 3 });
        expect(out.map((o) => o.address.toLowerCase())).toHaveLength(4);
        expect(repository.recentRecipients).toHaveBeenCalledWith(10, expect.any(Number));
    });

    it('com termo: contém o termo, e quem começa por ele vem antes', async () => {
        const { useCases } = useCasesWith({ recipients });
        const out = await useCases.recipientSuggestions(SENDER, 'ana');
        expect(out.map((o) => o.address)).toEqual(['ana@cliente.com', 'zeca@ana.com']);
    });
});

describe('enqueue — HTML da tela e resposta encadeada', () => {
    const REPLY = {
        id: 5, kind: 'message', related_mail_id: null, related_requested_by: null,
        message_id: '<orig@fora.com>', thread_ids: ['<raiz@fora.com>'],
    };

    it('HTML da tela é limpo antes de gravar', async () => {
        const { useCases, repository } = useCasesWith();
        await useCases.enqueue({ to: 'a@x.com', subject: 'S', html: '<p>oi<script>x()</script></p>', text: 'oi' }, SENDER);
        expect(repository.create.mock.calls[0][0].html).toBe('<p>oi</p>');
    });

    it('HTML de outro módulo passa como está', async () => {
        const { useCases, repository } = useCasesWith();
        const html = '<table style="width:100%"><tr><td>relatório</td></tr></table>';
        await useCases.enqueue({ to: 'a@x.com', subject: 'S', html }, SENDER, [], { source: 'RELATORIO' });
        expect(repository.create.mock.calls[0][0].html).toBe(html);
    });

    it('editor vazio sem texto: 400', async () => {
        const { useCases } = useCasesWith();
        await expect(useCases.enqueue({ to: 'a@x.com', subject: 'S', html: '<p><br></p>' }, SENDER))
            .rejects.toMatchObject({ statusCode: 400 });
    });

    it('responder: fotografa In-Reply-To e References da conversa', async () => {
        const { useCases, repository } = useCasesWith({ inboxRow: REPLY });
        await useCases.enqueue({ to: 'a@x.com', subject: 'Re: S', text: 'ok', reply_inbox_id: '5' }, MANAGER);
        expect(repository.create.mock.calls[0][0]).toMatchObject({
            replyInboxId: 5, inReplyTo: '<orig@fora.com>', references: ['<raiz@fora.com>', '<orig@fora.com>'],
        });
    });

    it('responder mensagem que a pessoa não vê: 404 (não revela que existe)', async () => {
        const { useCases, repository } = useCasesWith({ inboxRow: REPLY }); // solta: só MAIL_MANAGE vê
        await expect(useCases.enqueue({ to: 'a@x.com', subject: 'Re', text: 'ok', reply_inbox_id: 5 }, SENDER))
            .rejects.toMatchObject({ statusCode: 404, code: 'MAIL_REPLY_NOT_FOUND' });
        await expect(useCases.enqueue({ to: 'a@x.com', subject: 'Re', text: 'ok', reply_inbox_id: 'abc' }, MANAGER))
            .rejects.toMatchObject({ statusCode: 404 });
        expect(repository.create).not.toHaveBeenCalled();
    });
});
