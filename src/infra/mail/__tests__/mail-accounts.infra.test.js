/**
 * Fase 5 — peças de infraestrutura das caixas por colaborador: cifra da
 * senha, assinatura Peg Pese e envio pela caixa (remetente, login, cópia).
 */

const crypto = require('crypto');
const { loadMailConfig } = require('../../../config/mail');
const { MailCredentialsCipher, MAX_PASSWORD_LENGTH } = require('../mail-credentials.cipher');
const {
    renderSignature, applySignature, senderDisplayName, previewSignature, textToHtml, isMobile, LOGO_CID,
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

    it('modelo: celular com WhatsApp, telefone, e-mail e rodapé da empresa', () => {
        const { html, text } = renderSignature({ ...DATA, whatsapp: '11 9 1234-5678', phone: '11 3333-0000' }, { site: 'www.pegpese.com.br' });
        expect(html).toContain('href="https://wa.me/5511912345678"');
        expect(html).toContain('href="tel:1133330000"');
        expect(html).toContain('company/pegpesehortifruti');
        expect(html).toContain('Av. Interlagos');
        expect(text).toContain('WhatsApp: 11 9 1234-5678');
    });

    it('nome todo em maiúsculas sai em caixa normal; o resto fica como está', () => {
        const nameOf = (name) => renderSignature({ name, email: 'a@pegpese.test' }).text.split('\n')[1];
        expect(nameOf('ANA MARIA DOS SANTOS')).toBe('Ana Maria dos Santos');
        expect(nameOf('JOÃO D\'ÁVILA')).toBe('João D\'Ávila');
        expect(nameOf('Ana McDonald')).toBe('Ana McDonald');
    });

    it('celular é reconhecido pelo número, com ou sem código do país', () => {
        expect(['11 9 1234-5678', '(11) 91234-5678', '+55 11 91234-5678', '011 91234-5678'].every(isMobile)).toBe(true);
        expect(['11 3333-0000', '(16) 3333-0000 r. 21', 'r. 21', '91234-5678', '', null].some(isMobile)).toBe(false);
    });

    it('cada imagem citada no HTML vai anexada, e só elas', () => {
        const { html, attachments } = applySignature({ html: '<p>Oi</p>' }, DATA, { site: 'www.pegpese.com.br' });
        const cited = [...html.matchAll(/src="cid:([^"]+)"/g)].map((match) => match[1]);
        expect(attachments.map((a) => a.cid).sort()).toEqual([...cited].sort());
        expect(new Set(cited).size).toBe(cited.length);
        expect(cited).not.toContain('whatsapp-pegpese@gipp');
        expect(attachments.reduce((total, a) => total + a.content.length, 0)).toBeLessThan(20 * 1024);
    });

    it('applySignature: entra antes do </body> e leva as imagens como anexo inline', () => {
        const out = applySignature({ html: '<html><body><p>Oi</p></body></html>', text: 'Oi' }, DATA, {});
        expect(out.html.indexOf('Oi')).toBeLessThan(out.html.indexOf('Ana &lt;Souza&gt;'));
        expect(out.html.trim().endsWith('</html>')).toBe(true);
        expect(out.text.startsWith('Oi')).toBe(true);
        expect(out.attachments).toContainEqual(expect.objectContaining({ cid: LOGO_CID, contentType: 'image/png', content: expect.any(Buffer) }));
    });

    it('corpo só texto vira HTML escapado para levar a assinatura', () => {
        const out = applySignature({ text: 'Linha <1>\nLinha 2' }, DATA, {});
        expect(out.html).toContain('Linha &lt;1&gt;');
        expect(out.text).toContain('Linha <1>');
        expect(textToHtml('a\nb')).toContain('<br');
    });

    it('prévia usa data: no lugar do cid', () => {
        expect(previewSignature(DATA, {}).html).toContain('data:image/png;base64,');
        expect(previewSignature(DATA, {}).html).not.toContain('cid:');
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
