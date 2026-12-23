const { loadMailConfig } = require('../../../../../config/mail');
const { MailService } = require('../../../../../infra/mail/mail.service');
const { MailQueueUseCases, toPublic } = require('../mail-queue.use-cases');

const ENV = {
    MAIL_ENABLED: 'true',
    MAIL_HOST: 'smtp.exemplo.test',
    MAIL_USER: 'sistema@exemplo.test',
    MAIL_PASSWORD: 'senha-de-teste',
    MAIL_USER_MAX_PER_HOUR: '5',
    MAIL_MAX_ATTACHMENT_FILES: '2',
    MAIL_MAX_BODY_KB: '1',
};

const SENDER = { id: 10, name: 'Fulano', permissions: ['MAIL_SEND'] };
const OTHER = { id: 20, name: 'Ciclano', permissions: ['MAIL_SEND'] };
const MANAGER = { id: 30, name: 'Gestor', permissions: ['MAIL_MANAGE'] };
const OWNER = { id: 40, name: 'Dono', permissions: ['SYSTEM_OWNER'] };

function row(overrides = {}) {
    return {
        id: 1, source: 'API', requested_by: SENDER.id, requested_by_name: 'Fulano',
        to_addresses: ['a@x.com'], cc_addresses: [], bcc_addresses: [],
        subject: 'Oi', attachments: [{ file_id: 7, filename: 'a.pdf', size: 3, content_type: 'application/pdf' }],
        status: 'queued', attempts: 0, max_attempts: 3, message: 'Na fila.', error_code: null,
        error_detail: 'segredo técnico', redirected_to: null, next_attempt_at: '2026-12-09T10:00:00',
        created_at: '2026-12-09T10:00:00', sent_at: null, finished_at: null,
        reply_to: null, body_html: '<p>oi</p>', body_text: null, smtp_message_id: null, accepted: [], rejected: [],
        ...overrides,
    };
}

function setup(envOverrides = {}, repoOverrides = {}, senders = null) {
    const config = loadMailConfig({ ...ENV, ...envOverrides });
    let stored = null;
    const repository = {
        countUserLastHour: jest.fn(async () => 0),
        create: jest.fn(async (data) => { stored = data; return 99; }),
        findById: jest.fn(async (id) => (id === 99 && stored
            ? row({ id: 99, subject: stored.subject, to_addresses: stored.to, attachments: stored.attachments })
            : row({ id }))),
        list: jest.fn(async () => [row()]),
        cancel: jest.fn(async () => true),
        ...repoOverrides,
    };
    const attachments = {
        save: jest.fn(async (file) => ({ file_id: 7, filename: file.originalname, size: file.buffer.length, content_type: file.mimetype })),
    };
    const useCases = new MailQueueUseCases({ repository, attachments, mailService: new MailService({ config }), config, senders });
    return { useCases, repository, attachments, getStored: () => stored };
}

const INPUT = { to: 'a@x.com, b@x.com', subject: 'Assunto', html: '<p>oi</p>' };
const FILE = { originalname: 'relatorio.pdf', buffer: Buffer.from('%PDF'), mimetype: 'application/pdf', size: 4 };

describe('caixa do sistema no banco', () => {
    const NO_LOGIN = { MAIL_USER: '', MAIL_PASSWORD: '', MAIL_IMAP_ENABLED: 'true' };
    const senders = ({ status = 'active', own = [], system = true } = {}) => ({
        sendersFor: jest.fn(async () => own),
        resolveSender: jest.fn(async () => {
            if (!own.length) throw Object.assign(new Error('sem caixa'), { statusCode: 403, code: 'MAIL_ACCOUNT_NOT_LINKED' });
            return { accountId: 7, fromAddress: 'ana@x.test', fromName: 'Ana', signature: {} };
        }),
        systemMailbox: jest.fn(async () => (system ? { address: 'gipp@x.test', display_name: 'GIPP', status } : null)),
    });

    it('quem não tem caixa não envia pela do sistema; outro módulo envia', async () => {
        const { useCases, getStored } = setup(NO_LOGIN, {}, senders());
        expect(await useCases.getSettings(SENDER)).toMatchObject({
            enabled: true, account_required: true, inbox_enabled: true, from: 'gipp@x.test', from_name: 'GIPP',
        });
        await expect(useCases.enqueue(INPUT, SENDER)).rejects.toMatchObject({ statusCode: 403, code: 'MAIL_ACCOUNT_NOT_LINKED' });
        expect(getStored()).toBeNull();
        await useCases.enqueue(INPUT, SENDER, [], { source: 'CPPP' });
        expect(getStored()).toMatchObject({ accountId: null, fromAddress: null });
    });

    it('a do banco vence a do .env; sem nenhuma marcada, vale o .env', async () => {
        expect((await setup({}, {}, senders()).useCases.getSettings(SENDER)).from).toBe('gipp@x.test');
        expect(await setup({}, {}, senders({ system: false })).useCases.getSettings(SENDER)).toMatchObject({ enabled: true, from: 'sistema@exemplo.test' });
    });

    it('senha recusada: outro módulo entra na fila e espera', async () => {
        const { useCases, repository } = setup({}, {}, senders({ status: 'invalid_credentials' }));
        expect(await useCases.getSettings(SENDER)).toMatchObject({ inbox_enabled: false });
        await useCases.enqueue(INPUT, SENDER, [], { source: 'CPPP' });
        expect(repository.create).toHaveBeenCalledTimes(1);
    });

    it('nem banco nem .env: só quem tem caixa própria envia', async () => {
        const without = setup(NO_LOGIN, {}, senders({ system: false }));
        await expect(without.useCases.enqueue(INPUT, SENDER, [], { source: 'CPPP' })).rejects.toMatchObject({ code: 'MAIL_CONFIG_MISSING' });

        const own = setup(NO_LOGIN, {}, senders({ system: false, own: [{ id: 7 }] }));
        expect(await own.useCases.getSettings(SENDER)).toMatchObject({ enabled: true, account_required: false });
        await own.useCases.enqueue(INPUT, SENDER);
        expect(own.getStored()).toMatchObject({ accountId: 7 });
    });
});

describe('MailQueueUseCases.enqueue', () => {
    it('guarda o pedido normalizado, os anexos e quem pediu (da sessão)', async () => {
        const { useCases, repository, attachments, getStored } = setup();
        const result = await useCases.enqueue(INPUT, SENDER, [FILE]);

        expect(attachments.save).toHaveBeenCalledWith(FILE, SENDER.id);
        expect(repository.create).toHaveBeenCalledTimes(1);
        expect(getStored()).toMatchObject({
            source: 'API', requestedBy: 10, requestedByName: 'Fulano',
            to: ['a@x.com', 'b@x.com'], cc: [], bcc: [], subject: 'Assunto', html: '<p>oi</p>',
            maxAttempts: 3, attachments: [{ file_id: 7, filename: 'relatorio.pdf' }],
        });
        expect(result.id).toBe(99);
        expect(result.status).toBe('queued');
    });

    it('no modo de teste guarda o assunto e os destinatários ORIGINAIS (o desvio é no envio)', async () => {
        const { useCases, getStored } = setup({ MAIL_REDIRECT_TO: 'teste@exemplo.test' });
        await useCases.enqueue({ ...INPUT, bcc: 'oculto@x.com' }, SENDER);
        expect(getStored().subject).toBe('Assunto');
        expect(getStored().to).toEqual(['a@x.com', 'b@x.com']);
        expect(getStored().bcc).toEqual(['oculto@x.com']);
    });

    it('recusa com MAIL_DISABLED se o envio está desligado, sem gravar nada', async () => {
        const { useCases, repository, attachments } = setup({ MAIL_ENABLED: 'false' });
        await expect(useCases.enqueue(INPUT, SENDER, [FILE])).rejects.toMatchObject({ code: 'MAIL_DISABLED', statusCode: 503 });
        expect(attachments.save).not.toHaveBeenCalled();
        expect(repository.create).not.toHaveBeenCalled();
    });

    it('recusa com MAIL_CONFIG_MISSING se falta variável', async () => {
        const { useCases } = setup({ MAIL_PASSWORD: '' });
        await expect(useCases.enqueue(INPUT, SENDER)).rejects.toMatchObject({ code: 'MAIL_CONFIG_MISSING' });
    });

    it('valida ANTES de salvar anexo (endereço ruim não deixa arquivo órfão)', async () => {
        const { useCases, attachments } = setup();
        await expect(useCases.enqueue({ ...INPUT, to: 'ruim' }, SENDER, [FILE])).rejects.toMatchObject({ code: 'MAIL_INVALID', statusCode: 400 });
        expect(attachments.save).not.toHaveBeenCalled();
    });

    it('recusa anexos demais', async () => {
        const { useCases } = setup();
        await expect(useCases.enqueue(INPUT, SENDER, [FILE, FILE, FILE])).rejects.toMatchObject({ code: 'MAIL_INVALID' });
    });

    it('recusa corpo grande demais', async () => {
        const { useCases } = setup();
        await expect(useCases.enqueue({ ...INPUT, html: 'x'.repeat(1025) }, SENDER)).rejects.toMatchObject({ code: 'MAIL_INVALID' });
    });

    it('limite por pessoa por hora → 429 MAIL_USER_RATE_LIMIT, sem salvar anexo', async () => {
        const { useCases, attachments } = setup({}, { countUserLastHour: jest.fn(async () => 5) });
        await expect(useCases.enqueue(INPUT, SENDER, [FILE])).rejects.toMatchObject({ code: 'MAIL_USER_RATE_LIMIT', statusCode: 429 });
        expect(attachments.save).not.toHaveBeenCalled();
    });

    it('não grava reply_to do servidor (só o que veio no pedido)', async () => {
        const { useCases, getStored } = setup({ MAIL_REPLY_TO: 'padrao@exemplo.test' });
        await useCases.enqueue(INPUT, SENDER);
        expect(getStored().replyTo).toBeNull();
        await useCases.enqueue({ ...INPUT, reply_to: 'resp@x.com' }, SENDER);
        expect(getStored().replyTo).toBe('resp@x.com');
    });

    it('origem de módulo precisa ser código em maiúsculas', async () => {
        const { useCases, getStored } = setup();
        await useCases.enqueue(INPUT, SENDER, [], { source: 'ACPP' });
        expect(getStored().source).toBe('ACPP');
        await expect(useCases.enqueue(INPUT, SENDER, [], { source: 'x; drop' })).rejects.toMatchObject({ code: 'MAIL_INVALID_SOURCE' });
    });
});

describe('MailQueueUseCases.list', () => {
    it('quem só envia vê só os próprios, mesmo pedindo tudo', async () => {
        const { useCases, repository } = setup();
        await useCases.list(SENDER, { mine: '0' });
        expect(repository.list).toHaveBeenCalledWith({ userId: 10, status: null, limit: 100 });
    });

    it('MAIL_MANAGE e SYSTEM_OWNER veem todos; mine=1 restringe', async () => {
        const { useCases, repository } = setup();
        await useCases.list(MANAGER, {});
        expect(repository.list).toHaveBeenLastCalledWith({ userId: null, status: null, limit: 100 });
        await useCases.list(OWNER, { mine: '1', status: 'failed', limit: '20' });
        expect(repository.list).toHaveBeenLastCalledWith({ userId: 40, status: 'failed', limit: 20 });
    });

    it('limite não passa do teto da configuração', async () => {
        const { useCases, repository } = setup();
        await useCases.list(MANAGER, { limit: '999' });
        expect(repository.list).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('status desconhecido → 400', async () => {
        const { useCases } = setup();
        await expect(useCases.list(SENDER, { status: 'xpto' })).rejects.toMatchObject({ statusCode: 400 });
    });

    it('a lista nunca leva o detalhe técnico nem o corpo', async () => {
        const { useCases } = setup();
        const [item] = await useCases.list(SENDER);
        expect(item).not.toHaveProperty('error_detail');
        expect(item).not.toHaveProperty('html');
        expect(item.attachments[0]).toEqual({ filename: 'a.pdf', size: 3, content_type: 'application/pdf' });
    });
});

describe('MailQueueUseCases.get / cancel', () => {
    it('dono vê o detalhe com corpo, sem error_detail', async () => {
        const { useCases } = setup();
        const view = await useCases.get(1, SENDER);
        expect(view.html).toBe('<p>oi</p>');
        expect(view).not.toHaveProperty('error_detail');
    });

    it('e-mail de outra pessoa responde 404 (não 403)', async () => {
        const { useCases } = setup();
        await expect(useCases.get(1, OTHER)).rejects.toMatchObject({ statusCode: 404, code: 'MAIL_NOT_FOUND' });
        await expect(useCases.cancel(1, OTHER)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('MAIL_MANAGE vê e cancela o de qualquer um', async () => {
        const { useCases, repository } = setup();
        await expect(useCases.get(1, MANAGER)).resolves.toMatchObject({ id: 1 });
        await useCases.cancel(1, MANAGER);
        expect(repository.cancel).toHaveBeenCalledWith(1, 'Cancelado por Gestor.');
    });

    describe('envio de caixa de colaborador: o corpo cita mensagem pessoal', () => {
        const build = ({ mail, linked = [], original = null }) => {
            const { useCases } = setup({}, { findById: jest.fn(async () => row(mail)) });
            useCases.senders = { isLinked: async (accountId, userId) => linked.includes(userId) };
            useCases.inbox = { findById: async () => original };
            return useCases;
        };
        const HIDDEN = { html: null, text: null, body_restricted: true, subject: 'Oi' };

        it('MAIL_MANAGE e dono veem o envio sem o corpo; autor e ligado à caixa veem tudo', async () => {
            const useCases = build({ mail: { account_id: 5 }, linked: [31] });
            expect(await useCases.get(1, MANAGER)).toMatchObject(HIDDEN);
            expect(await useCases.get(1, OWNER)).toMatchObject(HIDDEN);
            expect(await useCases.get(1, SENDER)).toMatchObject({ html: '<p>oi</p>', body_restricted: false });
            expect(await useCases.get(1, { ...MANAGER, id: 31 })).toMatchObject({ html: '<p>oi</p>', body_restricted: false });
        });

        it('resposta enviada pela caixa do sistema a uma mensagem pessoal também esconde o corpo', async () => {
            const mail = { account_id: null, reply_inbox_id: 8 };
            expect(await build({ mail, original: { account_id: 5, viewer_linked: false } }).get(1, MANAGER)).toMatchObject(HIDDEN);
            expect(await build({ mail, original: null }).get(1, MANAGER)).toMatchObject(HIDDEN);
            expect(await build({ mail, original: { account_id: null } }).get(1, MANAGER)).toMatchObject({ body_restricted: false });
        });

        it('envio comum da caixa do sistema continua visível a MAIL_MANAGE', async () => {
            expect(await build({ mail: { account_id: null } }).get(1, MANAGER)).toMatchObject({ html: '<p>oi</p>', body_restricted: false });
        });
    });

    it('só cancela o que está na fila', async () => {
        const { useCases } = setup({}, { findById: jest.fn(async () => row({ status: 'sent' })) });
        await expect(useCases.cancel(1, SENDER)).rejects.toMatchObject({ statusCode: 409, code: 'MAIL_NOT_CANCELLABLE' });
    });

    it('worker pegou entre a leitura e o cancelamento → 409', async () => {
        const { useCases } = setup({}, { cancel: jest.fn(async () => false) });
        await expect(useCases.cancel(1, SENDER)).rejects.toMatchObject({ statusCode: 409 });
    });
});

describe('MailQueueUseCases.getSettings', () => {
    it('mostra saldo da hora e esconde o endereço do modo de teste de quem não administra', async () => {
        const { useCases } = setup({ MAIL_REDIRECT_TO: 'teste@exemplo.test' }, { countUserLastHour: jest.fn(async () => 2) });
        const forSender = await useCases.getSettings(SENDER);
        expect(forSender).toMatchObject({ enabled: true, test_mode: true, redirect_to: null, user_remaining_this_hour: 3, can_manage_all: false });
        const forManager = await useCases.getSettings(MANAGER);
        expect(forManager).toMatchObject({ redirect_to: 'teste@exemplo.test', can_manage_all: true });
    });
});

describe('toPublic', () => {
    it('next_attempt_at só aparece enquanto está na fila', () => {
        expect(toPublic(row({ status: 'sent' })).next_attempt_at).toBeNull();
        expect(toPublic(row()).can_cancel).toBe(true);
    });
});
