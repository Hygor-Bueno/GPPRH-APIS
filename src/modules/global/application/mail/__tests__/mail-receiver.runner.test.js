/**
 * Ciclo do recebimento com IMAP, banco e arquivos falsos: ponto de partida,
 * ordem, vínculo com o envio, devolução, repetição e falhas.
 */

const { MailReceiverRunner, MAX_ATTACHMENTS_PER_MESSAGE } = require('../mail-receiver.runner');

const CONFIG = { mailbox: 'INBOX', batch: 50, maxMessageBytes: 1000, filesUserId: null };

function fakeImap({ uidValidity = '7', uidNext = 11, messages = {} } = {}) {
    return {
        calls: [],
        connect: jest.fn(async () => {}),
        openReadOnly: jest.fn(async () => ({ uidValidity, uidNext, exists: Object.keys(messages).length })),
        listUidsAfter: jest.fn(async (after, limit) => Object.keys(messages).map(Number).filter((u) => u > after).sort((a, b) => a - b).slice(0, limit)),
        fetchMessage: jest.fn(async (uid, max) => {
            const m = messages[uid];
            if (!m) return null;
            return { uid, size: m.size ?? 100, internalDate: new Date('2026-12-09T17:00:00Z'), source: (m.size ?? 100) <= max ? Buffer.from(`msg-${uid}`) : null };
        }),
        fetchHeaders: jest.fn(async (uid) => Buffer.from(`headers-${uid}`)),
        close: jest.fn(async () => {}),
    };
}

function fakeRepo({ state = { uidValidity: '7', lastUid: 10 }, related = {} } = {}) {
    const repo = {
        state,
        inserted: [],
        replied: [],
        bounced: [],
        getState: jest.fn(async () => repo.state),
        saveState: jest.fn(async (mailbox, s) => { repo.state = { uidValidity: s.uidValidity, lastUid: s.lastUid }; }),
        noteRun: jest.fn(async () => {}),
        exists: jest.fn(async (_mailbox, _validity, uid) => repo.inserted.some((r) => r.uid === uid)),
        insert: jest.fn(async (row) => {
            if (repo.inserted.some((r) => r.uid === row.uid)) return null;
            repo.inserted.push(row);
            return repo.inserted.length;
        }),
        findRelatedMail: jest.fn(async (ids) => ids.map((id) => related[id]).find(Boolean) ?? null),
        markReplied: jest.fn(async (id) => { repo.replied.push(id); }),
        markBounced: jest.fn(async (id, message) => { repo.bounced.push({ id, message }); return true; }),
    };
    return repo;
}

/** Parser falso: a "mensagem" `msg-<uid>` vira o que o teste pediu. */
function fakeParse(byUid) {
    return jest.fn(async (source) => {
        const text = source.toString();
        const uid = Number(text.split('-')[1]);
        const spec = byUid[uid];
        if (spec instanceof Error) throw spec;
        return {
            messageId: `<m${uid}@fora>`, inReplyTo: null, threadIds: [], fromAddress: 'a@fora.com', fromName: null,
            to: [], cc: [], replyTo: null, subject: `Assunto ${uid}`, date: null, text: 'oi', html: null,
            kind: 'message', bounce: null, attachments: [],
            ...spec,
        };
    });
}

function runner({ imap, repo, parse, storage, config = CONFIG, shouldStop }) {
    return new MailReceiverRunner({
        repository: repo,
        attachments: storage ?? { save: jest.fn(async (file, owner) => ({ file_id: 700, size: file.size, owner })) },
        createImap: () => imap,
        config,
        limits: { maxBodyBytes: 1000 },
        logger: { log: jest.fn(), warn: jest.fn() },
        parse,
        shouldStop,
    });
}

describe('MailReceiverRunner', () => {
    it('primeira vez: só anota o ponto atual da caixa — não importa o histórico', async () => {
        const imap = fakeImap({ uidNext: 501, messages: { 1: {}, 2: {} } });
        const repo = fakeRepo({ state: null });
        const r = await runner({ imap, repo, parse: fakeParse({}) }).runCycle();
        expect(r.baseline).toBe(true);
        expect(repo.state).toEqual({ uidValidity: '7', lastUid: 500 });
        expect(repo.insert).not.toHaveBeenCalled();
        expect(imap.close).toHaveBeenCalled();
    });

    it('UIDVALIDITY mudou: recomeça do ponto atual, sem reimportar, e avisa', async () => {
        const imap = fakeImap({ uidValidity: '8', uidNext: 21, messages: { 3: {} } });
        const repo = fakeRepo({ state: { uidValidity: '7', lastUid: 90 } });
        const r = await runner({ imap, repo, parse: fakeParse({}) }).runCycle();
        expect(r.baseline).toBe(true);
        expect(repo.state).toEqual({ uidValidity: '8', lastUid: 20 });
        expect(repo.insert).not.toHaveBeenCalled();
    });

    it('caixa de colaborador, primeira vez: parte de antes das mensagens recentes, com a chave da caixa', async () => {
        const config = { ...CONFIG, accountId: 5, mailboxKey: 'conta:5:INBOX', firstRunDays: 30 };
        const imap = fakeImap({ uidNext: 501, messages: { 480: {}, 490: {} } });
        imap.firstUidSince = jest.fn(async () => 480);
        const repo = fakeRepo({ state: null });
        const make = () => runner({ imap, repo, parse: fakeParse({}), config });

        expect((await make().runCycle()).baseline).toBe(true);
        expect(imap.openReadOnly).toHaveBeenCalledWith('INBOX');
        expect(repo.saveState).toHaveBeenCalledWith('conta:5:INBOX', { uidValidity: '7', lastUid: 479 });
        const days = (Date.now() - imap.firstUidSince.mock.calls[0][0].getTime()) / 86_400_000;
        expect(days).toBeCloseTo(30, 2);

        expect((await make().runCycle()).imported).toBe(2);
        expect(repo.inserted.map((r) => [r.accountId, r.mailbox, r.uid])).toEqual([[5, 'conta:5:INBOX', 480], [5, 'conta:5:INBOX', 490]]);
    });

    it('caixa do sistema que também é de colaborador: ponto de leitura próprio, linhas na chave de sempre, sem baixar repetida', async () => {
        const config = { ...CONFIG, accountId: 5, stateKey: 'conta:5:INBOX', firstRunDays: 30 };
        const imap = fakeImap({ uidNext: 501, messages: { 480: {}, 490: {} } });
        imap.firstUidSince = jest.fn(async () => 480);
        const repo = fakeRepo({ state: null });
        repo.inserted.push({ uid: 490 }); // já copiada pela leitura antiga
        const make = () => runner({ imap, repo, parse: fakeParse({}), config });

        await make().runCycle();
        expect(repo.getState).toHaveBeenCalledWith('conta:5:INBOX');
        expect(await make().runCycle()).toMatchObject({ imported: 1, duplicates: 1 });
        expect(repo.exists).toHaveBeenCalledWith('INBOX', '7', 490);
        expect(repo.inserted[1]).toMatchObject({ accountId: 5, mailbox: 'INBOX', uid: 480 });
        expect(imap.fetchMessage).toHaveBeenCalledTimes(1);
        expect(repo.saveState.mock.calls.every(([key]) => key === 'conta:5:INBOX')).toBe(true);
    });

    it('caixa de colaborador sem mensagem recente parte do ponto atual; UIDVALIDITY trocado não reimporta', async () => {
        const config = { ...CONFIG, accountId: 5, mailboxKey: 'conta:5:INBOX', firstRunDays: 30 };
        const imap = fakeImap({ uidNext: 501 });
        imap.firstUidSince = jest.fn(async () => null);
        const repo = fakeRepo({ state: null });
        await runner({ imap, repo, parse: fakeParse({}), config }).runCycle();
        expect(repo.state.lastUid).toBe(500);

        imap.firstUidSince.mockClear();
        const moved = fakeRepo({ state: { uidValidity: '6', lastUid: 3 } });
        await runner({ imap, repo: moved, parse: fakeParse({}), config }).runCycle();
        expect(imap.firstUidSince).not.toHaveBeenCalled();
        expect(moved.state.lastUid).toBe(500);
    });

    it('lê só as novas, em ordem, e salva o ponto depois de CADA uma', async () => {
        const imap = fakeImap({ messages: { 9: {}, 11: {}, 12: {} } });
        const repo = fakeRepo();
        const r = await runner({ imap, repo, parse: fakeParse({}) }).runCycle();
        expect(repo.inserted.map((row) => row.uid)).toEqual([11, 12]);
        expect(repo.saveState.mock.calls.map(([, s]) => s.lastUid)).toEqual([11, 12]);
        expect(r).toMatchObject({ imported: 2, replies: 0, bounces: 0 });
    });

    it('resposta a envio nosso: liga, marca "respondido"; anexo fica com quem enviou', async () => {
        const imap = fakeImap({ messages: { 11: {} } });
        const repo = fakeRepo({ related: { '<orig@nos>': { id: 5, requestedBy: 42, status: 'sent' } } });
        const storage = { save: jest.fn(async (file, owner) => ({ file_id: 700 + owner, size: file.size })) };
        const parse = fakeParse({ 11: {
            kind: 'reply', threadIds: ['<orig@nos>'],
            attachments: [{ filename: 'a.pdf', contentType: 'application/pdf', size: 3, content: Buffer.from('abc'), inline: false, cid: null }],
        } });
        const r = await runner({ imap, repo, parse, storage }).runCycle();
        expect(repo.inserted[0]).toMatchObject({ kind: 'reply', relatedMailId: 5 });
        expect(repo.inserted[0].attachments).toEqual([
            { file_id: 742, filename: 'a.pdf', size: 3, content_type: 'application/pdf', inline: false, cid: null },
        ]);
        expect(repo.replied).toEqual([5]);
        expect(r.replies).toBe(1);
    });

    it('"RE:" de conversa que não é nossa vira mensagem comum, sem marcar nada', async () => {
        const imap = fakeImap({ messages: { 11: {} } });
        const repo = fakeRepo();
        await runner({ imap, repo, parse: fakeParse({ 11: { kind: 'reply', threadIds: ['<outra@conversa>'] } }) }).runCycle();
        expect(repo.inserted[0]).toMatchObject({ kind: 'message', relatedMailId: null });
        expect(repo.replied).toEqual([]);
    });

    it('resposta automática liga ao envio mas NÃO marca respondido', async () => {
        const imap = fakeImap({ messages: { 11: {} } });
        const repo = fakeRepo({ related: { '<orig@nos>': { id: 5, requestedBy: 42, status: 'sent' } } });
        await runner({ imap, repo, parse: fakeParse({ 11: { kind: 'auto_reply', threadIds: ['<orig@nos>'] } }) }).runCycle();
        expect(repo.inserted[0]).toMatchObject({ kind: 'auto_reply', relatedMailId: 5 });
        expect(repo.replied).toEqual([]);
    });

    it('devolução: liga pelo Message-ID do original e marca o envio como devolvido', async () => {
        const imap = fakeImap({ messages: { 11: {} } });
        const repo = fakeRepo({ related: { '<orig@nos>': { id: 5, requestedBy: 42, status: 'sent' } } });
        const parse = fakeParse({ 11: {
            kind: 'bounce',
            bounce: { originalMessageId: '<orig@nos>', recipients: ['x@y.com'], status: '5.1.1', diagnostic: '550 não existe' },
        } });
        const r = await runner({ imap, repo, parse }).runCycle();
        expect(repo.inserted[0].bounce).toEqual({ original_message_id: '<orig@nos>', recipients: ['x@y.com'], status: '5.1.1', diagnostic: '550 não existe' });
        expect(repo.bounced).toEqual([{ id: 5, message: 'Devolvido para x@y.com: 550 não existe' }]);
        expect(r.bounces).toBe(1);
    });

    it('mensagem já gravada (worker morreu antes de salvar o ponto): não repete efeitos', async () => {
        const imap = fakeImap({ messages: { 11: {} } });
        const repo = fakeRepo({ related: { '<orig@nos>': { id: 5, requestedBy: 42 } } });
        repo.inserted.push({ uid: 11 });
        const r = await runner({ imap, repo, parse: fakeParse({ 11: { kind: 'reply', threadIds: ['<orig@nos>'] } }) }).runCycle();
        expect(r).toMatchObject({ imported: 0, duplicates: 1 });
        expect(repo.replied).toEqual([]);
        expect(repo.state.lastUid).toBe(11);
    });

    it('mensagem ilegível é gravada com o motivo e não trava as seguintes', async () => {
        const imap = fakeImap({ messages: { 11: {}, 12: {} } });
        const repo = fakeRepo();
        await runner({ imap, repo, parse: fakeParse({ 11: new Error('MIME quebrado') }) }).runCycle();
        expect(repo.inserted.map((row) => row.uid)).toEqual([11, 12]);
        expect(repo.inserted[0]).toMatchObject({ kind: 'message', parseError: expect.stringContaining('MIME quebrado') });
    });

    it('acima do teto: só o cabeçalho, sem corpo nem anexo, marcado como truncado', async () => {
        const imap = fakeImap({ messages: { 11: { size: 5000 } } });
        const repo = fakeRepo();
        const parse = jest.fn(async () => ({
            messageId: null, inReplyTo: null, threadIds: [], fromAddress: 'a@b', fromName: null, to: [], cc: [], replyTo: null,
            subject: 'Grande', date: null, text: 'x', html: '<p>x</p>', kind: 'message', bounce: null,
            attachments: [{ filename: 'f', contentType: 'x', size: 1, content: Buffer.from('a') }],
        }));
        await runner({ imap, repo, parse }).runCycle();
        expect(imap.fetchHeaders).toHaveBeenCalledWith(11);
        expect(repo.inserted[0]).toMatchObject({ truncated: true, text: null, html: null, attachments: [], subject: 'Grande' });
        expect(repo.inserted[0].parseError).toMatch(/acima do teto/);
    });

    it('anexo sem dono (mensagem solta sem MAIL_IMAP_FILES_USER_ID) ou recusado fica listado com o motivo', async () => {
        const imap = fakeImap({ messages: { 11: {}, 12: {} } });
        const repo = fakeRepo({ related: { '<orig@nos>': { id: 5, requestedBy: 42 } } });
        const storage = { save: jest.fn(async () => { throw new Error('Tipo de arquivo não permitido.'); }) };
        const file = { filename: 'v.exe', contentType: 'application/x-msdownload', size: 1, content: Buffer.from('a') };
        const parse = fakeParse({
            11: { attachments: [file] },
            12: { kind: 'reply', threadIds: ['<orig@nos>'], attachments: [file] },
        });
        await runner({ imap, repo, parse, storage }).runCycle();
        expect(repo.inserted[0].attachments[0]).toMatchObject({ file_id: null, skipped: expect.stringContaining('MAIL_IMAP_FILES_USER_ID') });
        expect(repo.inserted[1].attachments[0]).toMatchObject({ file_id: null, skipped: 'Tipo de arquivo não permitido.' });
        expect(storage.save).toHaveBeenCalledTimes(1);
    });

    it(`guarda até ${MAX_ATTACHMENTS_PER_MESSAGE} anexos por mensagem`, async () => {
        const imap = fakeImap({ messages: { 11: {} } });
        const repo = fakeRepo();
        const files = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 2 }, (_, i) => ({ filename: `f${i}`, contentType: 'text/plain', size: 1, content: Buffer.from('a') }));
        await runner({ imap, repo, parse: fakeParse({ 11: { attachments: files } }), config: { ...CONFIG, filesUserId: 1 } }).runCycle();
        const list = repo.inserted[0].attachments;
        expect(list.filter((a) => a.file_id)).toHaveLength(MAX_ATTACHMENTS_PER_MESSAGE);
        expect(list.filter((a) => a.skipped)).toHaveLength(2);
    });

    it('erro de banco interrompe SEM avançar o ponto e fecha a conexão IMAP', async () => {
        const imap = fakeImap({ messages: { 11: {}, 12: {} } });
        const repo = fakeRepo();
        repo.insert.mockRejectedValueOnce(new Error('MySQL fora'));
        await expect(runner({ imap, repo, parse: fakeParse({}) }).runCycle()).rejects.toThrow('MySQL fora');
        expect(repo.state.lastUid).toBe(10);
        expect(imap.close).toHaveBeenCalled();
    });

    it('lote cheio avisa que há mais; parada pedida (deploy) sai entre mensagens', async () => {
        const imap = fakeImap({ messages: { 11: {}, 12: {}, 13: {} } });
        const repo = fakeRepo();
        let calls = 0;
        const r = await runner({ imap, repo, parse: fakeParse({}), config: { ...CONFIG, batch: 3 }, shouldStop: () => calls++ >= 1 }).runCycle();
        expect(r.pending).toBe(true);
        expect(repo.inserted.map((row) => row.uid)).toEqual([11]);
        expect(repo.state.lastUid).toBe(11);
    });
});
