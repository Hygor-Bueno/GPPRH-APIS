/**
 * Rotas /mail de ponta a ponta no Express (sem banco e sem SMTP): sessão,
 * permissão, JSON, multipart com anexo e os códigos HTTP.
 */

const express = require('express');
const request = require('supertest');

process.env.MAIL_ENABLED = 'true';
process.env.MAIL_HOST = 'smtp.exemplo.test';
process.env.MAIL_USER = 'sistema@exemplo.test';
process.env.MAIL_PASSWORD = 'senha-de-teste';
process.env.MAIL_MAX_ATTACHMENT_FILES = '2';
delete process.env.MAIL_REDIRECT_TO;

// Sessão falsa: o usuário vem do cabeçalho de teste.
jest.mock('../../../../middlewares/auth.middleware', () => (req, res, next) => {
    const raw = req.get('x-test-user');
    if (!raw) return res.status(401).json({ error: true, message: 'Não autenticado' });
    req.user = JSON.parse(raw);
    return next();
});

const mockStore = { rows: new Map(), nextId: 1 };

jest.mock('../../infrastructure/mail/mysql-mail-queue.repository', () => ({
    MysqlMailQueueRepository: class {
        async countUserLastHour() { return 0; }
        async create(data) {
            const id = mockStore.nextId++;
            mockStore.rows.set(id, {
                id, source: data.source, account_id: data.accountId, from_address: data.fromAddress, from_name: data.fromName,
                signature: data.signature, requested_by: data.requestedBy, requested_by_name: data.requestedByName,
                to_addresses: data.to, cc_addresses: data.cc, bcc_addresses: data.bcc, reply_to: data.replyTo,
                subject: data.subject, body_html: data.html ?? null, body_text: data.text ?? null,
                reply_inbox_id: data.replyInboxId ?? null, in_reply_to: data.inReplyTo ?? null,
                attachments: data.attachments, status: 'queued', attempts: 0, max_attempts: data.maxAttempts,
                message: data.message, error_code: null, error_detail: null, redirected_to: null,
                next_attempt_at: '2026-12-09T10:00:00', created_at: '2026-12-09T10:00:00', sent_at: null, finished_at: null,
            });
            return id;
        }
        async findById(id) { return mockStore.rows.get(id) ?? null; }
        async recentRecipients(userId) {
            return [...mockStore.rows.values()].filter((r) => r.requested_by === userId)
                .map((r) => ({ to: r.to_addresses, cc: r.cc_addresses ?? [], bcc: r.bcc_addresses ?? [] }));
        }
        async list({ userId }) { return [...mockStore.rows.values()].filter((r) => userId === null || r.requested_by === userId); }
        async cancel(id) {
            const row = mockStore.rows.get(id);
            if (row?.status !== 'queued') return false;
            row.status = 'cancelled';
            return true;
        }
    },
}));

jest.mock('../../infrastructure/mail/mail-attachment.storage', () => ({
    MailAttachmentStorage: class {
        async save(file) { return { file_id: 500, filename: file.originalname, size: file.buffer.length, content_type: file.mimetype }; }
        async load(attachment) { return { filename: attachment.filename, content: Buffer.from(`conteudo-${attachment.file_id}`) }; }
    },
}));

// Caixas por colaborador (Fase 5): o que o teste puser aqui.
const mockAccounts = { senders: new Map() };

// Protheus nunca é tocado no teste de rotas.
jest.mock('../../infrastructure/mail/protheus-job-title.repository', () => ({
    ProtheusJobTitleRepository: class {
        async findByEmployee() { return { function_code: '1', function_name: 'ANALISTA DE SISTEMAS' }; }
    },
}));

jest.mock('../../infrastructure/mail/mysql-mail-account.repository', () => ({
    MysqlMailAccountRepository: class {
        async findSystem() { return null; }
        async sendersForUser(userId) { return mockAccounts.senders.get(userId) ?? []; }
        async findById(id) {
            const rows = [...mockAccounts.senders.values()].flat();
            return rows.find((r) => r.id === id) ?? null;
        }
        async findLink(accountId, userId) {
            return (mockAccounts.senders.get(userId) ?? []).find((r) => r.id === accountId) ?? null;
        }
        async findUser(userId) {
            return {
                id: userId, name: `Pessoa ${userId}`, login: `p${userId}`, active: true,
                registration: '000123', branch_code: '0101', table_protheus: 'SRA010',
            };
        }
    },
}));

// Recebidos: linhas como o repositório devolve (já com o dono do envio ligado).
// `linked` = quem está ligado à caixa de colaborador em que a mensagem chegou.
const mockInbox = { rows: [] };
const mockLinked = (row, userId) => row.account_id != null && (row.linked ?? []).includes(userId);
// `fromSystem` = responde a envio que saiu pela caixa do sistema.
const mockRequested = (row, userId) => Boolean(row.fromSystem) && row.related_requested_by === userId;

jest.mock('../../infrastructure/mail/mysql-mail-inbox.repository', () => ({
    MysqlMailInboxRepository: class {
        async list({ userId, manageAll, kind, limit }) {
            mockInbox.lastLimit = limit;
            return mockInbox.rows
                .filter((r) => mockLinked(r, userId) || mockRequested(r, userId) || (r.account_id == null && (manageAll || r.related_requested_by === userId)))
                .filter((r) => !kind || r.kind === kind);
        }
        async findById(id, userId) {
            const row = mockInbox.rows.find((r) => r.id === id);
            return row ? { ...row, viewer_linked: mockLinked(row, userId), viewer_requested: mockRequested(row, userId) } : null;
        }
        async listForMail(mailId, userId) {
            return mockInbox.rows.filter((r) => r.related_mail_id === mailId && (r.account_id == null || mockLinked(r, userId)))
                .map(({ id, kind, from_address, subject }) => ({ id, kind, from_address, subject }));
        }
    },
}));

function inboxRow(overrides) {
    return {
        id: 1, kind: 'reply', related_mail_id: 1, related_requested_by: 10, related_subject: 'S',
        from_address: 'cliente@fora.com', from_name: 'Cliente', to_addresses: ['sistema@exemplo.test'], cc_addresses: [],
        subject: 'RE: S', received_at: '2026-12-09T11:00:00', sent_at: null, size: 100, truncated: false,
        parse_error: null, bounce: null, reply_to: null, message_id: '<r@fora.com>', body_text: 'ok', body_html: '<p>ok</p>',
        attachments: [
            { file_id: 900, filename: 'nota.pdf', size: 10, content_type: 'application/pdf', inline: true, cid: 'logo@gipp' },
            { file_id: 901, filename: 'pagina.html', size: 10, content_type: 'text/html', cid: 'x" onerror="y' },
            { file_id: null, filename: 'virus.exe', size: 10, content_type: 'application/x-msdownload', skipped: 'Tipo de arquivo não permitido.' },
        ],
        ...overrides,
    };
}

const mailRoutes = require('../../mail.routes');
const { errorHandler } = require('../../../../middlewares/error.middleware');

const app = express();
app.use(express.json());
app.use('/mail', mailRoutes);
app.use(errorHandler);

const SENDER = JSON.stringify({ id: 10, name: 'Fulano', permissions: ['MAIL_SEND'] });
const OTHER = JSON.stringify({ id: 20, name: 'Ciclano', permissions: ['MAIL_SEND'] });
const NOBODY = JSON.stringify({ id: 30, name: 'Sem acesso', permissions: ['EPP_USE'] });

beforeEach(() => {
    mockStore.rows.clear();
    mockStore.nextId = 1;
    mockInbox.rows = [];
    // Da tela só envia quem tem caixa vinculada: cada um com a sua.
    mockAccounts.senders.clear();
    for (const [userId, id] of [[2, 102], [10, 110], [20, 120], [99, 199]]) {
        mockAccounts.senders.set(userId, [{
            id, address: `p${userId}@pegpese.test`, display_name: `Pessoa ${userId}`, shared: false, status: 'active',
            is_default: true, job_title: null, user_phone: null, account_phone: null,
        }]);
    }
});

describe('/mail', () => {
    it('sem sessão → 401; sem permissão → 403', async () => {
        await request(app).get('/mail/settings').expect(401);
        await request(app).get('/mail/settings').set('x-test-user', NOBODY).expect(403);
    });

    it('GET /settings mostra ligado e limites', async () => {
        const res = await request(app).get('/mail/settings').set('x-test-user', SENDER).expect(200);
        expect(res.body.data).toMatchObject({ enabled: true, account_required: false, test_mode: false, max_attachment_files: 2 });
        mockAccounts.senders.delete(10);
        const none = await request(app).get('/mail/settings').set('x-test-user', SENDER).expect(200);
        expect(none.body.data).toMatchObject({ enabled: true, account_required: true, senders: [] });
    });

    it('POST JSON enfileira e responde 202', async () => {
        const res = await request(app).post('/mail').set('x-test-user', SENDER)
            .send({ to: ['a@x.com', 'b@x.com'], subject: 'Oi', text: 'Corpo' })
            .expect(202);
        expect(res.body.data).toMatchObject({ id: 1, status: 'queued', to: ['a@x.com', 'b@x.com'], requested_by: 10 });
    });

    it('POST multipart com anexo', async () => {
        const res = await request(app).post('/mail').set('x-test-user', SENDER)
            .field('to', 'a@x.com, b@x.com')
            .field('subject', 'Com anexo')
            .field('html', '<p>segue</p>')
            .attach('attachments', Buffer.from('a;b\n1;2'), 'planilha.csv')
            .expect(202);
        expect(res.body.data.attachments).toEqual([{ filename: 'planilha.csv', size: 7, content_type: 'text/csv' }]);
    });

    it('anexos demais no multipart → 400 MAIL_INVALID', async () => {
        const res = await request(app).post('/mail').set('x-test-user', SENDER)
            .field('to', 'a@x.com').field('subject', 'S').field('text', 'T')
            .attach('attachments', Buffer.from('1'), 'a.txt')
            .attach('attachments', Buffer.from('2'), 'b.txt')
            .attach('attachments', Buffer.from('3'), 'c.txt')
            .expect(400);
        expect(res.body.code).toBe('MAIL_INVALID');
    });

    it('sem assunto → 400; sem destinatário → 400 MAIL_INVALID', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', text: 'x' }).expect(400);
        const res = await request(app).post('/mail').set('x-test-user', SENDER).send({ subject: 'S', text: 'x' }).expect(400);
        expect(res.body.code).toBe('MAIL_INVALID');
    });

    it('detalhe: dono vê; outra pessoa recebe 404', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', html: '<b>x</b>' }).expect(202);
        const mine = await request(app).get('/mail/1').set('x-test-user', SENDER).expect(200);
        expect(mine.body.data.html).toBe('<b>x</b>');
        await request(app).get('/mail/1').set('x-test-user', OTHER).expect(404);
    });

    it('lista só os próprios', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', text: 'x' });
        await request(app).post('/mail').set('x-test-user', OTHER).send({ to: 'a@x.com', subject: 'S', text: 'x' });
        const res = await request(app).get('/mail').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.map((m) => m.requested_by)).toEqual([10]);
    });

    it('cancelar: 200 na fila, 409 depois', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', text: 'x' });
        const res = await request(app).post('/mail/1/cancel').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.status).toBe('cancelled');
        await request(app).post('/mail/1/cancel').set('x-test-user', SENDER).expect(409);
    });

    it('id inválido → 400', async () => {
        await request(app).get('/mail/abc').set('x-test-user', SENDER).expect(400);
    });
});

describe('/mail/inbox', () => {
    const MANAGER = JSON.stringify({ id: 99, name: 'Gestor', permissions: ['MAIL_MANAGE'] });

    beforeEach(() => {
        mockInbox.rows = [
            inboxRow({ id: 1 }),
            inboxRow({ id: 2, kind: 'message', related_mail_id: null, related_requested_by: null, subject: 'Solta' }),
        ];
    });

    it('"inbox" não cai no /:id (rota registrada antes)', async () => {
        await request(app).get('/mail/inbox').set('x-test-user', SENDER).expect(200);
    });

    it('quem administra vê tudo; MAIL_SEND só o que responde a envio seu', async () => {
        const all = await request(app).get('/mail/inbox').set('x-test-user', MANAGER).expect(200);
        expect(all.body.data.map((m) => m.id)).toEqual([1, 2]);
        const mine = await request(app).get('/mail/inbox').set('x-test-user', SENDER).expect(200);
        expect(mine.body.data.map((m) => m.id)).toEqual([1]);
        const other = await request(app).get('/mail/inbox').set('x-test-user', OTHER).expect(200);
        expect(other.body.data).toEqual([]);
    });

    it('detalhe fora do alcance → 404; com corpo para quem vê', async () => {
        await request(app).get('/mail/inbox/2').set('x-test-user', SENDER).expect(404);
        await request(app).get('/mail/inbox/1').set('x-test-user', OTHER).expect(404);
        const res = await request(app).get('/mail/inbox/1').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.html).toBe('<p>ok</p>');
        expect(res.body.data.attachments.map((a) => a.available)).toEqual([true, true, false]);
        // cid vai para a tela trocar a imagem embutida; com espaço/aspas, não.
        expect(res.body.data.attachments.map((a) => a.cid)).toEqual(['logo@gipp', null, null]);
        expect(res.body.data).not.toHaveProperty('related_requested_by');
    });

    it('anexo sai sempre como download, e HTML vira octet-stream', async () => {
        const pdf = await request(app).get('/mail/inbox/1/attachments/0').set('x-test-user', SENDER).expect(200);
        expect(pdf.headers['content-type']).toMatch(/^application\/pdf/);
        expect(pdf.headers['content-disposition']).toMatch(/^attachment; filename="nota\.pdf"/);
        expect(pdf.headers['x-content-type-options']).toBe('nosniff');

        const html = await request(app).get('/mail/inbox/1/attachments/1').set('x-test-user', SENDER).expect(200);
        expect(html.headers['content-type']).toMatch(/^application\/octet-stream/);
    });

    it('anexo não guardado → 409; índice inexistente → 404; de outra pessoa → 404', async () => {
        await request(app).get('/mail/inbox/1/attachments/2').set('x-test-user', SENDER).expect(409);
        await request(app).get('/mail/inbox/1/attachments/7').set('x-test-user', SENDER).expect(404);
        await request(app).get('/mail/inbox/1/attachments/0').set('x-test-user', OTHER).expect(404);
    });

    it('filtro de tipo inválido → 400', async () => {
        await request(app).get('/mail/inbox?kind=spam').set('x-test-user', MANAGER).expect(400);
    });

    it('responder um recebido: só quem vê a mensagem, e o envio fica ligado a ela', async () => {
        // #2 é mensagem solta: só MAIL_MANAGE vê.
        await request(app).post('/mail').set('x-test-user', SENDER)
            .send({ to: 'cliente@fora.com', subject: 'Re: Solta', text: 'ok', reply_inbox_id: 2 }).expect(404);
        const res = await request(app).post('/mail').set('x-test-user', MANAGER)
            .send({ to: 'cliente@fora.com', subject: 'Re: Solta', text: 'ok', reply_inbox_id: 2 }).expect(202);
        expect(res.body.data.reply_inbox_id).toBe(2);
        expect(mockStore.rows.get(res.body.data.id).in_reply_to).toBe('<r@fora.com>');
    });

    it('detalhe do envio traz as respostas ligadas a ele', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', text: 'x' }).expect(202);
        const res = await request(app).get('/mail/1').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.replies.map((r) => r.id)).toEqual([1]);
    });

    it('`limit` acima do padrão vale até 500 (para ver as antigas)', async () => {
        await request(app).get('/mail/inbox?limit=300').set('x-test-user', SENDER).expect(200);
        expect(mockInbox.lastLimit).toBe(300);
        await request(app).get('/mail/inbox?limit=999').set('x-test-user', SENDER).expect(200);
        expect(mockInbox.lastLimit).toBe(500);
        await request(app).get('/mail/inbox').set('x-test-user', SENDER).expect(200);
        expect(mockInbox.lastLimit).toBe(100);
    });
});

describe('/mail/inbox — caixa de colaborador: só quem está ligado a ela vê', () => {
    const LINKED = OTHER; // id 20
    const MANAGER = JSON.stringify({ id: 99, name: 'Gestor', permissions: ['MAIL_MANAGE'] });
    const OWNER = JSON.stringify({ id: 98, name: 'Dono', permissions: ['SYSTEM_OWNER', 'MAIL_MANAGE'] });

    beforeEach(() => {
        // Resposta ao envio #1 (do usuário 10) que chegou na caixa do usuário 20.
        mockInbox.rows = [inboxRow({ id: 7, account_id: 5, account_address: 'bi@pegpese.test', account_name: 'B.I.', linked: [20] })];
    });

    it('ligado vê a lista (com a caixa), o detalhe e o anexo', async () => {
        const list = await request(app).get('/mail/inbox').set('x-test-user', LINKED).expect(200);
        expect(list.body.data).toHaveLength(1);
        expect(list.body.data[0].account).toEqual({ id: 5, address: 'bi@pegpese.test', display_name: 'B.I.' });
        expect(list.body.data[0]).not.toHaveProperty('viewer_linked');
        await request(app).get('/mail/inbox/7').set('x-test-user', LINKED).expect(200);
        await request(app).get('/mail/inbox/7/attachments/0').set('x-test-user', LINKED).expect(200);
    });

    it.each([['MAIL_MANAGE', MANAGER], ['dono do sistema', OWNER], ['quem fez o envio original', SENDER]])(
        '%s sem vínculo: some da lista e responde 404 em detalhe, anexo e resposta', async (_who, user) => {
            const list = await request(app).get('/mail/inbox').set('x-test-user', user).expect(200);
            expect(list.body.data).toEqual([]);
            await request(app).get('/mail/inbox/7').set('x-test-user', user).expect(404);
            await request(app).get('/mail/inbox/7/attachments/0').set('x-test-user', user).expect(404);
            await request(app).post('/mail').set('x-test-user', user)
                .send({ to: 'x@fora.com', subject: 'Re', text: 'ok', reply_inbox_id: 7 }).expect(404);
        },
    );

    it('caixa do sistema que também é de colaborador: quem enviou pelo sistema vê a resposta; MAIL_MANAGE não', async () => {
        mockInbox.rows[0].fromSystem = true;
        const res = await request(app).get('/mail/inbox/7').set('x-test-user', SENDER).expect(200);
        expect(res.body.data).not.toHaveProperty('viewer_requested');
        await request(app).get('/mail/inbox/7').set('x-test-user', MANAGER).expect(404);
    });

    it('detalhe do envio não mostra a MAIL_MANAGE a resposta da caixa alheia', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', text: 'x' }).expect(202);
        const res = await request(app).get('/mail/1').set('x-test-user', MANAGER).expect(200);
        expect(res.body.data.replies).toEqual([]);
    });
});

describe('/mail — caixas por colaborador (Fase 5)', () => {
    const TI = JSON.stringify({ id: 1, name: 'TI', permissions: ['MAIL_ACCOUNTS_MANAGE'] });
    const MANAGER = JSON.stringify({ id: 2, name: 'Gestor', permissions: ['MAIL_MANAGE'] });
    const box = (overrides = {}) => ({
        id: 5, address: 'bi@pegpese.test', display_name: 'B.I.', shared: true, status: 'active',
        is_default: true, job_title: 'Analista', user_phone: null, account_phone: '3333', ...overrides,
    });

    it('gestão das caixas é só da TI (MAIL_MANAGE não basta)', async () => {
        await request(app).get('/mail/accounts').set('x-test-user', SENDER).expect(403);
        await request(app).get('/mail/accounts').set('x-test-user', MANAGER).expect(403);
        await request(app).post('/mail/accounts').set('x-test-user', MANAGER)
            .send({ address: 'a@pegpese.test', display_name: 'A', password: 'x' }).expect(403);
    });

    it('escolher a caixa do sistema é só da TI', async () => {
        await request(app).post('/mail/accounts/5/system').set('x-test-user', SENDER).expect(403);
        await request(app).post('/mail/accounts/5/system').set('x-test-user', MANAGER).expect(403);
        await request(app).post('/mail/accounts/abc/system').set('x-test-user', TI).expect(400);
        await request(app).post('/mail/accounts/99/system').set('x-test-user', TI).expect(404);
    });

    it('cargo sugerido vem do Protheus, só para a TI', async () => {
        await request(app).get('/mail/accounts/users/10/job-title').set('x-test-user', SENDER).expect(403);
        const res = await request(app).get('/mail/accounts/users/10/job-title').set('x-test-user', TI).expect(200);
        expect(res.body.data).toEqual({ job_title: 'Analista de Sistemas', raw: 'ANALISTA DE SISTEMAS', reason: null });
        await request(app).get('/mail/accounts/users/abc/job-title').set('x-test-user', TI).expect(400);
    });

    it('cadastro valida formato antes de tudo', async () => {
        await request(app).post('/mail/accounts').set('x-test-user', TI).send({ address: 'a@pegpese.test' }).expect(400);
        await request(app).put('/mail/accounts/abc/users/1').set('x-test-user', TI).send({}).expect(400);
    });

    it('settings lista as caixas da pessoa para o "Enviar como"', async () => {
        mockAccounts.senders.set(10, [box()]);
        const res = await request(app).get('/mail/settings').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.senders).toEqual([expect.objectContaining({ id: 5, address: 'bi@pegpese.test', is_default: true })]);
        expect(JSON.stringify(res.body.data.senders)).not.toMatch(/password/);
    });

    it('sem escolha sai pela caixa padrão, com o nome da pessoa', async () => {
        mockAccounts.senders.set(10, [box()]);
        const res = await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', text: 'x' }).expect(202);
        expect(res.body.data).toMatchObject({ account_id: 5, from_address: 'bi@pegpese.test', from_name: 'Pessoa 10 · B.I.' });
        expect(mockStore.rows.get(1).signature).toMatchObject({ name: 'Pessoa 10', job_title: 'Analista', phone: '3333' });
    });

    it('quem tem caixa não sai pela do sistema; caixa de outro → 403; fora do ar → 409', async () => {
        // Sem caixa vinculada não envia, nem pedindo a do sistema.
        mockAccounts.senders.delete(10);
        for (const extra of [{}, { account_id: 0 }]) {
            const none = await request(app).post('/mail').set('x-test-user', SENDER)
                .send({ to: 'a@x.com', subject: 'S', text: 'x', ...extra }).expect(403);
            expect(none.body.code).toBe('MAIL_ACCOUNT_NOT_LINKED');
        }
        expect(mockStore.rows.size).toBe(0);

        mockAccounts.senders.set(10, [box(), box({ id: 6, address: 'ti@pegpese.test', is_default: false, status: 'invalid_credentials' })]);
        const locked = await request(app).post('/mail').set('x-test-user', SENDER)
            .send({ to: 'a@x.com', subject: 'S', text: 'x', account_id: 0 }).expect(403);
        expect(locked.body.message).toContain('caixa de e-mail própria');
        await request(app).post('/mail').set('x-test-user', SENDER)
            .send({ to: 'a@x.com', subject: 'S', text: 'x', account_id: 99 }).expect(403);
        const off = await request(app).post('/mail').set('x-test-user', SENDER)
            .send({ to: 'a@x.com', subject: 'S', text: 'x', account_id: '6' }).expect(409);
        expect(off.body.message).toContain('ti@pegpese.test');
    });

    it('assinatura própria: só numa caixa sua', async () => {
        await request(app).get('/mail/senders/5/signature').set('x-test-user', SENDER).expect(404);
        mockAccounts.senders.set(10, [box()]);
        const res = await request(app).get('/mail/senders/5/signature').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.from).toContain('bi@pegpese.test');
        expect(res.body.data.html).toContain('Analista');
        await request(app).get('/mail/senders/x/signature').set('x-test-user', SENDER).expect(400);
    });

    it('sugestões de destinatário vêm só dos próprios envios', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'ana@cliente.com', subject: 'S', text: 'x' }).expect(202);
        await request(app).post('/mail').set('x-test-user', MANAGER).send({ to: 'outro@cliente.com', subject: 'S', text: 'x' }).expect(202);
        const res = await request(app).get('/mail/recipients?q=cli').set('x-test-user', SENDER).expect(200);
        expect(res.body.data).toEqual([{ address: 'ana@cliente.com', count: 1 }]);
    });

    it('HTML da tela chega limpo na fila', async () => {
        const res = await request(app).post('/mail').set('x-test-user', SENDER)
            .send({ to: 'a@x.com', subject: 'S', html: '<p>oi<img src=x onerror=alert(1)></p>', text: 'oi' }).expect(202);
        expect(mockStore.rows.get(res.body.data.id).body_html).toBe('<p>oi</p>');
    });

    it('multipart também escolhe a caixa', async () => {
        mockAccounts.senders.set(10, [box({ is_default: false })]);
        const res = await request(app).post('/mail').set('x-test-user', SENDER)
            .field('to', 'a@x.com').field('subject', 'S').field('text', 'x').field('account_id', '5')
            .attach('attachments', Buffer.from('pdf'), 'a.pdf').expect(202);
        expect(res.body.data.account_id).toBe(5);
    });
});
