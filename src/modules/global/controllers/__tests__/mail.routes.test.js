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
                id, source: data.source, requested_by: data.requestedBy, requested_by_name: data.requestedByName,
                to_addresses: data.to, cc_addresses: data.cc, bcc_addresses: data.bcc, reply_to: data.replyTo,
                subject: data.subject, body_html: data.html ?? null, body_text: data.text ?? null,
                attachments: data.attachments, status: 'queued', attempts: 0, max_attempts: data.maxAttempts,
                message: data.message, error_code: null, error_detail: null, redirected_to: null,
                next_attempt_at: '2026-12-09T10:00:00', created_at: '2026-12-09T10:00:00', sent_at: null, finished_at: null,
            });
            return id;
        }
        async findById(id) { return mockStore.rows.get(id) ?? null; }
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

// Recebidos: linhas como o repositório devolve (já com o dono do envio ligado).
const mockInbox = { rows: [] };

jest.mock('../../infrastructure/mail/mysql-mail-inbox.repository', () => ({
    MysqlMailInboxRepository: class {
        async list({ userId, kind }) {
            return mockInbox.rows
                .filter((r) => userId === null || r.related_requested_by === userId)
                .filter((r) => !kind || r.kind === kind);
        }
        async findById(id) { return mockInbox.rows.find((r) => r.id === id) ?? null; }
        async listForMail(mailId) {
            return mockInbox.rows.filter((r) => r.related_mail_id === mailId)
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
            { file_id: 900, filename: 'nota.pdf', size: 10, content_type: 'application/pdf' },
            { file_id: 901, filename: 'pagina.html', size: 10, content_type: 'text/html' },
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
});

describe('/mail', () => {
    it('sem sessão → 401; sem permissão → 403', async () => {
        await request(app).get('/mail/settings').expect(401);
        await request(app).get('/mail/settings').set('x-test-user', NOBODY).expect(403);
    });

    it('GET /settings mostra ligado e limites', async () => {
        const res = await request(app).get('/mail/settings').set('x-test-user', SENDER).expect(200);
        expect(res.body.data).toMatchObject({ enabled: true, test_mode: false, max_attachment_files: 2 });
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

    it('detalhe do envio traz as respostas ligadas a ele', async () => {
        await request(app).post('/mail').set('x-test-user', SENDER).send({ to: 'a@x.com', subject: 'S', text: 'x' }).expect(202);
        const res = await request(app).get('/mail/1').set('x-test-user', SENDER).expect(200);
        expect(res.body.data.replies.map((r) => r.id)).toEqual([1]);
    });
});
