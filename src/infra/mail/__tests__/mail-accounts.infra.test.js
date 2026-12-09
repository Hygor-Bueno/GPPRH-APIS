/**
 * Fase 5 — peças de infraestrutura das caixas por colaborador: cifra da
 * senha, assinatura Peg Pese e envio pela caixa (remetente, login, cópia).
 */

const crypto = require('crypto');
const { loadMailConfig } = require('../../../config/mail');
const { MailCredentialsCipher, MAX_PASSWORD_LENGTH } = require('../mail-credentials.cipher');
const {
    renderSignature, applySignature, senderDisplayName, previewSignature, textToHtml, LOGO_CID,
} = require('../mail-signature');
const { MailService } = require('../mail.service');

const KEY_HEX = crypto.randomBytes(32).toString('hex');
const keyFrom = (value) => loadMailConfig({ MAIL_ACCOUNTS_KEY: value }).accountsKey;

describe('MAIL_ACCOUNTS_KEY', () => {
    it('aceita 64 hex ou base64 de 32 bytes', () => {
        expect(keyFrom(KEY_HEX).key).toHaveLength(32);
        expect(keyFrom(crypto.randomBytes(32).toString('base64')).key).toHaveLength(32);
    });

    it('chave curta ou ausente fica sem chave, com motivo (sem o valor)', () => {
        const short = keyFrom('abc123');
        expect(short.key).toBeNull();
        expect(short.error).toEqual(expect.any(String));
        expect(short.error).not.toContain('abc123');
        expect(keyFrom(undefined).key).toBeNull();
    });
});

describe('MailCredentialsCipher', () => {
    const cipher = new MailCredentialsCipher(keyFrom(KEY_HEX));

    it('cifra e decifra; a cifra não contém a senha e muda a cada vez', () => {
        const a = cipher.encrypt('S3nh@-da-caixa', 'bi@pegpese.test');
        const b = cipher.encrypt('S3nh@-da-caixa', 'bi@pegpese.test');
        expect(a).toMatch(/^v1:/);
        expect(a).not.toContain('S3nh@');
        expect(a).not.toBe(b);
        expect(cipher.decrypt(a, 'bi@pegpese.test')).toBe('S3nh@-da-caixa');
    });

    it('cifra presa ao endereço: em outra caixa não abre', () => {
        const enc = cipher.encrypt('x', 'a@pegpese.test');
        expect(() => cipher.decrypt(enc, 'b@pegpese.test')).toThrow(expect.objectContaining({ code: 'MAIL_ACCOUNT_PASSWORD_UNREADABLE' }));
        // Maiúscula/minúscula não importa.
        expect(cipher.decrypt(enc, 'A@PegPese.test')).toBe('x');
    });

    it('cifra adulterada ou chave trocada não abre', () => {
        const enc = cipher.encrypt('x', 'a@pegpese.test');
        const tampered = `v1:${Buffer.from(Buffer.from(enc.slice(3), 'base64').map((byte, i, all) => (i === all.length - 1 ? byte ^ 1 : byte))).toString('base64')}`;
        expect(() => cipher.decrypt(tampered, 'a@pegpese.test')).toThrow(expect.objectContaining({ code: 'MAIL_ACCOUNT_PASSWORD_UNREADABLE' }));
        const other = new MailCredentialsCipher(keyFrom(crypto.randomBytes(32).toString('hex')));
        expect(() => other.decrypt(enc, 'a@pegpese.test')).toThrow(expect.objectContaining({ code: 'MAIL_ACCOUNT_PASSWORD_UNREADABLE' }));
    });

    it('sem chave: 503 ao cifrar, nada é gravado em claro', () => {
        const none = new MailCredentialsCipher(keyFrom(undefined));
        expect(none.ready).toBe(false);
        expect(() => none.encrypt('x', 'a@pegpese.test')).toThrow(expect.objectContaining({ code: 'MAIL_ACCOUNTS_KEY_MISSING' }));
    });

    it('senha vazia ou longa demais é recusada', () => {
        expect(() => cipher.encrypt('', 'a@pegpese.test')).toThrow(expect.objectContaining({ code: 'MAIL_ACCOUNT_PASSWORD_REQUIRED' }));
        expect(() => cipher.encrypt('x'.repeat(MAX_PASSWORD_LENGTH + 1), 'a@pegpese.test'))
            .toThrow(expect.objectContaining({ code: 'MAIL_ACCOUNT_PASSWORD_INVALID' }));
    });
});

describe('assinatura', () => {
    const DATA = {
        name: 'Ana <Souza>', job_title: 'Analista de B.I.', department: 'B.I.',
        email: 'bi@pegpese.test', phone: '(16) 3333-0000 r. 21',
    };

    it('escapa HTML dos dados e usa o logo por cid', () => {
        const { html, text } = renderSignature(DATA, { site: 'www.pegpese.com.br', notice: 'Aviso.' });
        expect(html).toContain('Ana &lt;Souza&gt;');
        expect(html).not.toContain('<Souza>');
        expect(html).toContain(`cid:${LOGO_CID}`);
        expect(html).toContain('www.pegpese.com.br');
        expect(text).toContain('Ana <Souza>');
        expect(text).toContain('bi@pegpese.test');
    });

    it('campos vazios somem (sem cargo, sem telefone, sem aviso)', () => {
        const { html } = renderSignature({ name: 'Ana', email: 'a@pegpese.test' }, { site: '', notice: '' });
        expect(html).not.toContain('undefined');
        expect(html).not.toContain('null');
    });

    it('applySignature: entra antes do </body> e leva o logo como anexo inline', () => {
        const out = applySignature({ html: '<html><body><p>Oi</p></body></html>', text: 'Oi' }, DATA, {});
        expect(out.html.indexOf('Oi')).toBeLessThan(out.html.indexOf('Ana &lt;Souza&gt;'));
        expect(out.html.trim().endsWith('</html>')).toBe(true);
        expect(out.text.startsWith('Oi')).toBe(true);
        expect(out.attachments).toEqual([expect.objectContaining({ cid: LOGO_CID, contentType: 'image/png', content: expect.any(Buffer) })]);
    });

    it('corpo só texto vira HTML escapado para levar a assinatura', () => {
        const out = applySignature({ text: 'Linha <1>\nLinha 2' }, DATA, {});
        expect(out.html).toContain('Linha &lt;1&gt;');
        expect(out.text).toContain('Linha <1>');
        expect(textToHtml('a\nb')).toContain('<br');
    });

    it('prévia usa data: no lugar do cid', () => {
        expect(previewSignature(DATA, {}).html).toContain('data:image/png;base64,');
    });

    it('De: na caixa compartilhada mostra "Pessoa · Caixa"', () => {
        expect(senderDisplayName({ personName: 'Ana', accountName: 'B.I. Peg Pese', shared: true })).toBe('Ana · B.I. Peg Pese');
        expect(senderDisplayName({ personName: 'Ana', accountName: 'Ana Souza', shared: false })).toBe('Ana Souza');
    });
});

describe('MailService.send pela caixa do colaborador', () => {
    function service(envOverrides = {}) {
        const transports = [];
        const factory = jest.fn((options) => {
            const transport = {
                options,
                sendMail: jest.fn(async () => ({ messageId: '<x>', accepted: ['d@fora.test'], rejected: [], response: '250 OK' })),
                verify: jest.fn(async () => true),
                close: jest.fn(),
            };
            transports.push(transport);
            return transport;
        });
        const config = loadMailConfig({
            MAIL_ENABLED: 'true', MAIL_HOST: 'smtp.exemplo.test', MAIL_USER: 'sistema@exemplo.test', MAIL_PASSWORD: 'p',
            ...envOverrides,
        });
        return { svc: new MailService({ config, createTransport: factory }), transports };
    }
    const ACCOUNT = { address: 'bi@pegpese.test', password: 'senha-da-caixa', fromName: 'Ana\r\nBcc: x@y · B.I.' };

    it('loga com a caixa, sai com o nome dela e fecha a conexão', async () => {
        const { svc, transports } = service();
        await svc.send({ to: 'd@fora.test', subject: 'S', text: 'x' }, { account: ACCOUNT });
        expect(transports).toHaveLength(1);
        expect(transports[0].options.auth).toEqual({ user: 'bi@pegpese.test', pass: 'senha-da-caixa' });
        const mail = transports[0].sendMail.mock.calls[0][0];
        expect(mail.from).toEqual({ name: 'Ana Bcc: x@y · B.I.', address: 'bi@pegpese.test' });
        expect(mail.messageId).toMatch(/^<[0-9a-f-]+@pegpese\.test>$/);
        expect(transports[0].close).toHaveBeenCalled();
    });

    it('keepCopy devolve a mensagem crua com o mesmo Message-ID e o Cco', async () => {
        const { svc, transports } = service();
        const result = await svc.send({ to: 'd@fora.test', bcc: 'oculto@fora.test', subject: 'S', text: 'x' }, { account: ACCOUNT, keepCopy: true });
        const raw = result.copy.toString('utf8');
        expect(raw).toContain(`Message-ID: ${transports[0].sendMail.mock.calls[0][0].messageId}`);
        expect(raw).toContain('oculto@fora.test');
    });

    it('sem caixa segue pela do sistema, sem cópia', async () => {
        const { svc, transports } = service({ MAIL_FROM: 'Sistema GIPP <sistema@exemplo.test>' });
        const result = await svc.send({ to: 'd@fora.test', subject: 'S', text: 'x' });
        expect(transports[0].options.auth.user).toBe('sistema@exemplo.test');
        expect(transports[0].sendMail.mock.calls[0][0].messageId).toMatch(/@exemplo\.test>$/);
        expect(result.copy).toBeNull();
    });

    it('verifyAccount: senha recusada vira MAIL_AUTH_FAILED', async () => {
        const { svc } = service();
        svc._createTransport = () => ({ verify: async () => { throw Object.assign(new Error('535'), { code: 'EAUTH' }); }, close: jest.fn() });
        await expect(svc.verifyAccount(ACCOUNT)).rejects.toMatchObject({ code: 'MAIL_AUTH_FAILED' });
    });
});
