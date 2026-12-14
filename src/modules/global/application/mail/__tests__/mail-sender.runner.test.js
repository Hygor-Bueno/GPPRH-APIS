const { loadMailConfig } = require('../../../../../config/mail');
const { MailError } = require('../../../../../infra/mail/mail.errors');
const { MailSenderRunner, MSG_INTERRUPTED, MSG_TIMEOUT } = require('../mail-sender.runner');
const { shouldRetry, backoffMinutes } = require('../../../domain/mail/mail-retry.rules');

const CONFIG = loadMailConfig({
    MAIL_ENABLED: 'true', MAIL_HOST: 'h.test', MAIL_USER: 's@x.com', MAIL_PASSWORD: 'p', MAIL_MAX_PER_HOUR: '2',
});

const silentLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

function queuedRow(overrides = {}) {
    return {
        id: 1, to_addresses: ['a@x.com'], cc_addresses: [], bcc_addresses: ['b@x.com'], reply_to: null,
        subject: 'Oi', body_html: '<p>oi</p>', body_text: null,
        attachments: [{ file_id: 7, filename: 'a.pdf', content_type: 'application/pdf' }],
        attempts: 1, max_attempts: 3, ...overrides,
    };
}

function setup({ due = [1], sentLastHour = 0, row = queuedRow(), sendResult, sendError, loadError, claim = true, config = CONFIG } = {}) {
    const queue = [...due];
    const repository = {
        interruptSending: jest.fn(async () => 0),
        sentLastHour: jest.fn(async () => sentLastHour),
        nextDueId: jest.fn(async () => (queue.length ? queue.shift() : null)),
        claim: jest.fn(async () => claim),
        findById: jest.fn(async () => row),
        markSent: jest.fn(async () => {}),
        scheduleRetry: jest.fn(async () => {}),
        markFailed: jest.fn(async () => {}),
    };
    const attachments = {
        load: jest.fn(async (a) => {
            if (loadError) throw loadError;
            return { filename: a.filename, content: Buffer.from('x'), contentType: a.content_type };
        }),
    };
    const mailService = {
        send: jest.fn(async () => {
            if (sendError) throw sendError;
            return sendResult ?? { messageId: '<m>', accepted: ['a@x.com'], rejected: [], response: '250 OK', redirected: false };
        }),
    };
    const runner = new MailSenderRunner({ repository, attachments, mailService, config, logger: silentLogger });
    return { runner, repository, attachments, mailService };
}

describe('mail-retry.rules', () => {
    it('repete só erro temporário, nunca timeout, e respeita o máximo', () => {
        expect(shouldRetry({ retryable: true, code: 'MAIL_CONNECTION_FAILED' }, 1, 3)).toBe(true);
        expect(shouldRetry({ retryable: true, code: 'MAIL_CONNECTION_FAILED' }, 3, 3)).toBe(false);
        expect(shouldRetry({ retryable: true, code: 'MAIL_TIMEOUT' }, 1, 3)).toBe(false);
        expect(shouldRetry({ retryable: false, code: 'MAIL_AUTH_FAILED' }, 1, 3)).toBe(false);
    });

    it('espera cresce e para em 30 min', () => {
        expect([1, 2, 3, 4, 9].map(backoffMinutes)).toEqual([1, 5, 15, 30, 30]);
    });
});

describe('MailSenderRunner.runCycle', () => {
    it('marca sending órfão como interrupted antes de tudo', async () => {
        const { runner, repository } = setup({ due: [] });
        repository.interruptSending.mockResolvedValueOnce(2);
        const summary = await runner.runCycle();
        expect(repository.interruptSending).toHaveBeenCalledWith(MSG_INTERRUPTED);
        expect(summary.interrupted).toBe(2);
    });

    it('envia com anexos lidos do storage e grava o resultado', async () => {
        const { runner, repository, mailService } = setup();
        const summary = await runner.runCycle();

        expect(repository.claim).toHaveBeenCalledWith(1, 'Enviando...');
        expect(mailService.send).toHaveBeenCalledWith(expect.objectContaining({
            to: ['a@x.com'], bcc: ['b@x.com'], subject: 'Oi', html: '<p>oi</p>',
            attachments: [{ filename: 'a.pdf', content: Buffer.from('x'), contentType: 'application/pdf' }],
        }), {}); // caixa do sistema: sem conta, sem cópia
        expect(repository.markSent).toHaveBeenCalledWith(1, expect.objectContaining({
            message: 'Enviado.', messageId: '<m>', accepted: ['a@x.com'], redirectedTo: null,
        }));
        expect(summary).toMatchObject({ sent: 1, failed: 0, retried: 0 });
    });

    it('registra o modo de teste no resultado', async () => {
        const config = loadMailConfig({ MAIL_ENABLED: 'true', MAIL_HOST: 'h', MAIL_USER: 's@x.com', MAIL_PASSWORD: 'p', MAIL_REDIRECT_TO: 't@x.com' });
        const { runner, repository } = setup({ config, sendResult: { messageId: '<m>', accepted: ['t@x.com'], rejected: [], response: '250', redirected: true } });
        await runner.runCycle();
        expect(repository.markSent).toHaveBeenCalledWith(1, expect.objectContaining({
            message: 'Enviado em MODO DE TESTE para t@x.com.', redirectedTo: 't@x.com',
        }));
    });

    it('para no teto por hora sem pegar nada', async () => {
        const { runner, repository, mailService } = setup({ sentLastHour: 2 });
        const summary = await runner.runCycle();
        expect(summary.throttled).toBe(true);
        expect(repository.claim).not.toHaveBeenCalled();
        expect(mailService.send).not.toHaveBeenCalled();
    });

    it('esvazia a fila, um por vez', async () => {
        const { runner, mailService } = setup({ due: [1, 2] });
        const summary = await runner.runCycle();
        expect(mailService.send).toHaveBeenCalledTimes(2);
        expect(summary.sent).toBe(2);
    });

    it('não envia o que outro processo pegou primeiro', async () => {
        const { runner, mailService } = setup({ claim: false });
        const summary = await runner.runCycle();
        expect(mailService.send).not.toHaveBeenCalled();
        expect(summary.sent).toBe(0);
    });

    it('para entre um e-mail e outro quando o worker pede', async () => {
        const { runner, mailService } = setup({ due: [1, 2] });
        let calls = 0;
        runner.shouldStop = () => calls++ >= 1;
        await runner.runCycle();
        expect(mailService.send).toHaveBeenCalledTimes(1);
    });
});

describe('MailSenderRunner — falhas', () => {
    it('falha temporária volta para a fila com espera', async () => {
        const error = Object.assign(new Error('closed'), { code: 'ECONNECTION' });
        const { runner, repository } = setup({ sendError: error });
        const summary = await runner.runCycle();
        expect(repository.scheduleRetry).toHaveBeenCalledWith(1, expect.objectContaining({
            errorCode: 'MAIL_CONNECTION_FAILED', delayMinutes: 1, message: expect.stringContaining('Tentativa 1 de 3 falhou'),
        }));
        expect(summary.retried).toBe(1);
    });

    it('última tentativa vira failed', async () => {
        const error = Object.assign(new Error('closed'), { code: 'ECONNECTION' });
        const { runner, repository } = setup({ sendError: error, row: queuedRow({ attempts: 3 }) });
        await runner.runCycle();
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markFailed).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_CONNECTION_FAILED' }));
    });

    it('senha recusada falha na hora, sem repetir', async () => {
        const error = Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 });
        const { runner, repository } = setup({ sendError: error });
        await runner.runCycle();
        expect(repository.markFailed).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_AUTH_FAILED' }));
    });

    it('timeout NÃO repete e avisa que pode ter saído', async () => {
        const error = Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT' });
        const { runner, repository } = setup({ sendError: error });
        await runner.runCycle();
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markFailed).toHaveBeenCalledWith(1, expect.objectContaining({ message: MSG_TIMEOUT, errorCode: 'MAIL_TIMEOUT' }));
    });

    it('anexo sumido falha sem chamar o SMTP', async () => {
        const loadError = Object.assign(new Error('O anexo "a.pdf" não foi encontrado.'), { code: 'MAIL_ATTACHMENT_MISSING' });
        const { runner, repository, mailService } = setup({ loadError });
        await runner.runCycle();
        expect(mailService.send).not.toHaveBeenCalled();
        expect(repository.markFailed).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_ATTACHMENT_MISSING' }));
    });

    it('MailError de validação (dado antigo inválido) falha sem repetir', async () => {
        const { runner, repository } = setup({ sendError: new MailError('inválido', { code: 'MAIL_INVALID', statusCode: 400 }) });
        await runner.runCycle();
        expect(repository.markFailed).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_INVALID' }));
    });
});
