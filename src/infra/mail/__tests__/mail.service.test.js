const nodemailer = require('nodemailer');
const { loadMailConfig, describeMailConfig } = require('../../../config/mail');
const { MailService, isValidEmail, normalizeAddresses } = require('../mail.service');
const { MailError, classifyMailError } = require('../mail.errors');

const BASE_ENV = {
    MAIL_ENABLED: 'true',
    MAIL_HOST: 'smtp.exemplo.test',
    MAIL_USER: 'sistema@exemplo.test',
    MAIL_PASSWORD: 'senha-de-teste',
};

function fakeTransportFactory({ sendResult, sendError, verifyError } = {}) {
    const transport = {
        sendMail: jest.fn(async () => {
            if (sendError) throw sendError;
            return sendResult ?? {
                messageId: '<id@exemplo.test>',
                accepted: ['destino@exemplo.test'],
                rejected: [],
                response: '250 OK',
            };
        }),
        verify: jest.fn(async () => {
            if (verifyError) throw verifyError;
            return true;
        }),
        close: jest.fn(),
    };
    const factory = jest.fn(() => transport);
    return { factory, transport };
}

function serviceWith(envOverrides = {}, transportOptions) {
    const config = loadMailConfig({ ...BASE_ENV, ...envOverrides });
    const { factory, transport } = fakeTransportFactory(transportOptions);
    return { service: new MailService({ config, createTransport: factory }), factory, transport, config };
}

const VALID_MESSAGE = {
    to: 'destino@exemplo.test',
    subject: 'Assunto',
    text: 'Corpo',
};

describe('loadMailConfig', () => {
    it('vem desligado quando MAIL_ENABLED não foi definido', () => {
        expect(loadMailConfig({ ...BASE_ENV, MAIL_ENABLED: undefined }).enabled).toBe(false);
    });

    it('erro de digitação em MAIL_ENABLED não liga o envio', () => {
        expect(loadMailConfig({ ...BASE_ENV, MAIL_ENABLED: 'ture' }).enabled).toBe(false);
    });

    it('porta 465 usa SSL direto; 587 usa STARTTLS', () => {
        expect(loadMailConfig(BASE_ENV).secure).toBe(true);
        expect(loadMailConfig({ ...BASE_ENV, MAIL_PORT: '587' }).secure).toBe(false);
    });

    it('remetente padrão é a própria conta autenticada', () => {
        expect(loadMailConfig(BASE_ENV).from).toBe('sistema@exemplo.test');
    });

    it('lista só os NOMES das variáveis que faltam', () => {
        const config = loadMailConfig({ MAIL_ENABLED: 'true' });
        expect(config.missing).toEqual(['MAIL_HOST', 'MAIL_USER', 'MAIL_PASSWORD']);
    });

    it('verificação de TLS fica ligada se o valor não for reconhecido', () => {
        expect(loadMailConfig({ ...BASE_ENV, MAIL_VERIFY_TLS: 'talvez' }).verifyTls).toBe(true);
    });

    it('describeMailConfig nunca expõe a senha', () => {
        const described = describeMailConfig(loadMailConfig(BASE_ENV));
        expect(JSON.stringify(described)).not.toContain('senha-de-teste');
        expect(described.passwordSet).toBe(true);
    });

    it('tira quebra de linha do nome do remetente', () => {
        expect(loadMailConfig({ ...BASE_ENV, MAIL_FROM_NAME: 'GIPP\r\nBcc: x@y.com' }).fromName)
            .toBe('GIPP Bcc: x@y.com');
    });
});

describe('isValidEmail / normalizeAddresses', () => {
    it('aceita endereços comuns, inclusive .com.br', () => {
        expect(isValidEmail('fulano@empresa.com.br')).toBe(true);
        expect(isValidEmail('nome.sobrenome+tag@empresa.com')).toBe(true);
    });

    it('recusa lixo', () => {
        for (const bad of ['', 'sem-arroba', 'a@b', 'a b@c.com', 'a@b.c', '<a@b.com>', 'a@b.com\r\n']) {
            expect(isValidEmail(bad)).toBe(false);
        }
    });

    it('separa por vírgula e ponto e vírgula e remove repetidos', () => {
        expect(normalizeAddresses('a@x.com; b@x.com, A@X.com', 'to')).toEqual(['a@x.com', 'b@x.com']);
    });

    it('lança MAIL_INVALID com o endereço ruim', () => {
        expect(() => normalizeAddresses(['ok@x.com', 'ruim'], 'cc')).toThrow(/ruim/);
    });
});

describe('MailService — travas', () => {
    it('desligado: recusa com MAIL_DISABLED e não abre conexão', async () => {
        const { service, factory } = serviceWith({ MAIL_ENABLED: 'false' });
        await expect(service.send(VALID_MESSAGE)).rejects.toMatchObject({ code: 'MAIL_DISABLED' });
        await expect(service.verify()).rejects.toMatchObject({ code: 'MAIL_DISABLED' });
        expect(factory).not.toHaveBeenCalled();
    });

    it('configuração incompleta: MAIL_CONFIG_MISSING com os nomes, sem valores', async () => {
        const { service } = serviceWith({ MAIL_PASSWORD: '' });
        await expect(service.send(VALID_MESSAGE)).rejects.toMatchObject({
            code: 'MAIL_CONFIG_MISSING',
            message: expect.stringContaining('MAIL_PASSWORD'),
        });
    });

    it('cria o transporte com TLS 1.2+, timeouts e sem acesso a arquivo/URL', async () => {
        const { service, factory } = serviceWith({ MAIL_TIMEOUT_SECONDS: '12' });
        await service.verify();
        expect(factory).toHaveBeenCalledWith(expect.objectContaining({
            host: 'smtp.exemplo.test',
            port: 465,
            secure: true,
            auth: { user: 'sistema@exemplo.test', pass: 'senha-de-teste' },
            connectionTimeout: 12000,
            socketTimeout: 12000,
            tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
            disableFileAccess: true,
            disableUrlAccess: true,
        }));
    });

    it('reaproveita o mesmo transporte entre envios', async () => {
        const { service, factory } = serviceWith();
        await service.send(VALID_MESSAGE);
        await service.send(VALID_MESSAGE);
        expect(factory).toHaveBeenCalledTimes(1);
    });
});

describe('MailService.buildMessage — validação', () => {
    const { service } = serviceWith({ MAIL_MAX_RECIPIENTS: '3', MAIL_MAX_ATTACHMENTS_MB: '1' });

    it.each([
        ['sem destinatário', { ...VALID_MESSAGE, to: [] }, /destinatário/],
        ['sem assunto', { ...VALID_MESSAGE, subject: '  ' }, /assunto/],
        ['assunto com quebra de linha', { ...VALID_MESSAGE, subject: 'Oi\r\nBcc: x@y.com' }, /quebra de linha/],
        ['assunto longo demais', { ...VALID_MESSAGE, subject: 'x'.repeat(256) }, /255/],
        ['sem corpo', { to: 'a@x.com', subject: 'S' }, /corpo/],
        ['destinatários demais', { ...VALID_MESSAGE, to: ['a@x.com', 'b@x.com'], cc: 'c@x.com', bcc: 'd@x.com' }, /Máximo de 3/],
        ['anexo por caminho', { ...VALID_MESSAGE, attachments: [{ filename: 'a.txt', path: '/etc/passwd' }] }, /conteúdo/],
        ['anexo por URL', { ...VALID_MESSAGE, attachments: [{ filename: 'a.txt', href: 'http://x' }] }, /conteúdo/],
        ['anexo sem conteúdo', { ...VALID_MESSAGE, attachments: [{ filename: 'a.txt' }] }, /sem conteúdo/],
        ['anexo grande demais', { ...VALID_MESSAGE, attachments: [{ filename: 'a.bin', content: Buffer.alloc(1024 * 1024 + 1) }] }, /limite de 1 MB/],
    ])('recusa %s', (_label, message, pattern) => {
        try {
            service.buildMessage(message);
            throw new Error('deveria ter lançado');
        } catch (err) {
            expect(err).toBeInstanceOf(MailError);
            expect(err.code).toBe('MAIL_INVALID');
            expect(err.statusCode).toBe(400);
            expect(err.message).toMatch(pattern);
        }
    });

    it('monta remetente com nome e mantém cc/bcc', () => {
        const { service: named } = serviceWith({ MAIL_FROM_NAME: 'Sistema GIPP' });
        const { mail, redirected } = named.buildMessage({ ...VALID_MESSAGE, cc: 'c@x.com', bcc: 'd@x.com', html: '<p>oi</p>' });
        expect(redirected).toBe(false);
        expect(mail.from).toEqual({ name: 'Sistema GIPP', address: 'sistema@exemplo.test' });
        expect(mail.cc).toEqual(['c@x.com']);
        expect(mail.bcc).toEqual(['d@x.com']);
        expect(mail.html).toBe('<p>oi</p>');
    });
});

describe('MailService — modo de teste (MAIL_REDIRECT_TO)', () => {
    it('manda só para o endereço de teste, inclusive tirando cópia oculta', async () => {
        const { service, transport } = serviceWith({ MAIL_REDIRECT_TO: 'teste@exemplo.test' });
        const result = await service.send({ ...VALID_MESSAGE, to: 'cliente@fora.com', cc: 'c@fora.com', bcc: 'oculto@fora.com' });

        const sent = transport.sendMail.mock.calls[0][0];
        expect(sent.to).toEqual(['teste@exemplo.test']);
        expect(sent.cc).toBeUndefined();
        expect(sent.bcc).toBeUndefined();
        expect(sent.subject).toBe('[TESTE para cliente@fora.com, c@fora.com, oculto@fora.com] Assunto');
        expect(sent.headers['X-Original-To']).toContain('oculto@fora.com');
        expect(result.redirected).toBe(true);
    });
});

describe('MailService.send — resultado e falhas', () => {
    it('devolve messageId, aceitos e recusados', async () => {
        const { service } = serviceWith({}, {
            sendResult: { messageId: '<m1>', accepted: ['a@x.com'], rejected: [{ address: 'b@x.com' }], response: '250 OK' },
        });
        await expect(service.send(VALID_MESSAGE)).resolves.toEqual({
            messageId: '<m1>', accepted: ['a@x.com'], rejected: ['b@x.com'], response: '250 OK', redirected: false, copy: null,
        });
    });

    it('traduz falha de login em MAIL_AUTH_FAILED não repetível', async () => {
        const error = Object.assign(new Error('Invalid login: 535 Authentication failed'), { code: 'EAUTH', responseCode: 535 });
        const { service } = serviceWith({}, { verifyError: error });
        await expect(service.verify()).rejects.toMatchObject({ code: 'MAIL_AUTH_FAILED', retryable: false });
    });

    it('a mensagem do erro nunca carrega a senha', async () => {
        const error = Object.assign(new Error('Invalid login'), { code: 'EAUTH' });
        const { service } = serviceWith({}, { sendError: error });
        const thrown = await service.send(VALID_MESSAGE).catch((e) => e);
        expect(JSON.stringify({ message: thrown.message, details: thrown.details })).not.toContain('senha-de-teste');
    });

    it('fecha o transporte', async () => {
        const { service, transport } = serviceWith();
        await service.verify();
        service.close();
        expect(transport.close).toHaveBeenCalled();
    });
});

describe('classifyMailError', () => {
    const err = (props) => Object.assign(new Error(props.message ?? 'x'), props);

    it.each([
        ['EAUTH', 'MAIL_AUTH_FAILED', false, { code: 'EAUTH' }],
        ['ETLS', 'MAIL_TLS_FAILED', false, { code: 'ETLS' }],
        ['ETIMEDOUT', 'MAIL_TIMEOUT', true, { code: 'ETIMEDOUT' }],
        ['ECONNECTION', 'MAIL_CONNECTION_FAILED', true, { code: 'ECONNECTION' }],
        ['EDNS', 'MAIL_CONNECTION_FAILED', true, { code: 'EDNS' }],
        ['550 destinatário', 'MAIL_RECIPIENT_REJECTED', false, { code: 'EENVELOPE', responseCode: 550, permanent: true }],
        ['450 destinatário', 'MAIL_RECIPIENT_REJECTED', true, { code: 'EENVELOPE', responseCode: 450, permanent: false }],
        ['EENVELOPE local', 'MAIL_INVALID', false, { code: 'EENVELOPE' }],
        ['554 mensagem', 'MAIL_REJECTED', false, { code: 'EMESSAGE', responseCode: 554 }],
        ['421 limite', 'MAIL_TEMPORARY_FAILURE', true, { code: 'EPROTOCOL', responseCode: 421 }],
        ['503 sequência', 'MAIL_TEMPORARY_FAILURE', true, { code: 'EPROTOCOL', responseCode: 503 }],
        ['tamanho', 'MAIL_TOO_LARGE', false, { code: 'EMESSAGE', message: 'Message size larger than allowed 100' }],
        ['desconhecido', 'MAIL_SEND_FAILED', false, { code: 'EQUALQUER' }],
    ])('%s → %s (repetível: %s)', (_label, code, retryable, props) => {
        const classified = classifyMailError(err(props));
        expect(classified).toBeInstanceOf(MailError);
        expect(classified.code).toBe(code);
        expect(classified.retryable).toBe(retryable);
    });

    it('devolve o mesmo MailError se já for um', () => {
        const original = new MailError('x', { code: 'MAIL_INVALID' });
        expect(classifyMailError(original)).toBe(original);
    });
});

describe('MailService com o nodemailer de verdade (jsonTransport, sem rede)', () => {
    it('monta a mensagem final com anexo em memória', async () => {
        const config = loadMailConfig({ ...BASE_ENV, MAIL_FROM_NAME: 'Sistema GIPP' });
        // Mesmas opções de segurança do transporte real, só que sem SMTP.
        // O jsonTransport só monta a mensagem e a devolve em `info.message`.
        let lastInfo = null;
        const createTransport = (options) => {
            const real = nodemailer.createTransport({
                jsonTransport: true,
                disableFileAccess: options.disableFileAccess,
                disableUrlAccess: options.disableUrlAccess,
            });
            return {
                verify: async () => true,
                sendMail: async (mail) => (lastInfo = await real.sendMail(mail)),
            };
        };
        const service = new MailService({ config, createTransport });

        const result = await service.send({
            ...VALID_MESSAGE,
            html: '<p>Olá</p>',
            attachments: [{ filename: 'relatorio.csv', content: Buffer.from('a;b\n1;2'), contentType: 'text/csv' }],
        });

        const built = JSON.parse(lastInfo.message);
        expect(built.from).toEqual({ name: 'Sistema GIPP', address: 'sistema@exemplo.test' });
        expect(built.to).toEqual([{ name: '', address: 'destino@exemplo.test' }]);
        expect(built.attachments).toHaveLength(1);
        expect(built.attachments[0].filename).toBe('relatorio.csv');
        expect(result.messageId).toMatch(/@/);
    });
});
