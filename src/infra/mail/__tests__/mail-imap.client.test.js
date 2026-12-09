/**
 * Config do recebimento e o cliente IMAP com um ImapFlow falso: somente
 * leitura, sem log de comandos, filtro de UID e teto de tamanho.
 */

const { loadMailConfig, describeMailConfig } = require('../../../config/mail');
const { MailImapClient } = require('../mail-imap.client');

describe('config do recebimento (MAIL_IMAP_*)', () => {
    const base = { MAIL_HOST: 'email-ssl.com.br', MAIL_USER: 'sistema@x.com', MAIL_PASSWORD: 'segredo' };

    it('desligado por padrão, mesmo com o envio ligado', () => {
        const config = loadMailConfig({ ...base, MAIL_ENABLED: 'true' });
        expect(config.imap.enabled).toBe(false);
    });

    it('usa servidor, usuário e senha do envio; 993 com SSL; INBOX; 2 minutos', () => {
        const { imap } = loadMailConfig({ ...base, MAIL_IMAP_ENABLED: 'true' });
        expect(imap).toMatchObject({
            enabled: true, host: 'email-ssl.com.br', port: 993, secure: true,
            user: 'sistema@x.com', password: 'segredo', mailbox: 'INBOX', pollMs: 120_000, missing: [],
        });
    });

    it('variáveis próprias têm prioridade; 143 sobe com STARTTLS', () => {
        const { imap } = loadMailConfig({
            ...base, MAIL_IMAP_HOST: 'imap.x.com', MAIL_IMAP_PORT: '143', MAIL_IMAP_USER: 'outro@x.com',
            MAIL_IMAP_PASSWORD: 'outra', MAIL_IMAP_FILES_USER_ID: '12', MAIL_IMAP_BATCH: '9999',
        });
        expect(imap).toMatchObject({ host: 'imap.x.com', port: 143, secure: false, user: 'outro@x.com', password: 'outra', filesUserId: 12, batch: 500 });
    });

    it('aponta o que falta e nunca descreve a senha', () => {
        const config = loadMailConfig({ MAIL_IMAP_ENABLED: 'true' });
        expect(config.imap.missing).toHaveLength(3);
        const described = describeMailConfig(loadMailConfig({ ...base, MAIL_IMAP_ENABLED: 'true' }));
        expect(JSON.stringify(described)).not.toContain('segredo');
        expect(described.imap.passwordSet).toBe(true);
    });
});

function fakeFlow({ uids = [], size = 10, source = Buffer.from('x') } = {}) {
    const flow = {
        options: null,
        connect: jest.fn(async () => {}),
        on: jest.fn(),
        mailboxOpen: jest.fn(async () => ({ uidValidity: 123456789012n, uidNext: 50, exists: 3 })),
        search: jest.fn(async () => uids),
        fetchOne: jest.fn(async (uid, query) => (query.source ? { source } : { uid: Number(uid), size, internalDate: new Date('2026-12-09T10:00:00Z') })),
        logout: jest.fn(async () => {}),
        close: jest.fn(),
    };
    return flow;
}

describe('MailImapClient', () => {
    const config = loadMailConfig({ MAIL_HOST: 'h', MAIL_USER: 'u@x.com', MAIL_PASSWORD: 'p', MAIL_IMAP_ENABLED: 'true' }).imap;

    it('conecta sem logger (o padrão registraria o LOGIN) e com TLS verificado', async () => {
        const flow = fakeFlow();
        const client = new MailImapClient({ config, createClient: (options) => { flow.options = options; return flow; } });
        await client.connect();
        expect(flow.options).toMatchObject({ host: 'h', port: 993, secure: true, logger: false, auth: { user: 'u@x.com', pass: 'p' } });
        expect(flow.options.tls.rejectUnauthorized).toBe(true);
    });

    it('abre a pasta SOMENTE LEITURA e devolve UIDVALIDITY como texto (BigInt)', async () => {
        const flow = fakeFlow();
        const client = new MailImapClient({ config, createClient: () => flow });
        await client.connect();
        const box = await client.openReadOnly('INBOX');
        expect(flow.mailboxOpen).toHaveBeenCalledWith('INBOX', { readOnly: true });
        expect(box).toEqual({ uidValidity: '123456789012', uidNext: 50, exists: 3 });
    });

    it('UIDs: descarta o "n:*" que devolve a última mesmo sem nova, ordena e limita', async () => {
        const flow = fakeFlow({ uids: [10, 14, 12, 13] });
        const client = new MailImapClient({ config, createClient: () => flow });
        await client.connect();
        expect(await client.listUidsAfter(10, 2)).toEqual([12, 13]);
        expect(flow.search).toHaveBeenCalledWith({ uid: '11:*' }, { uid: true });
    });

    it('mensagem acima do teto não é baixada', async () => {
        const flow = fakeFlow({ size: 5000 });
        const client = new MailImapClient({ config, createClient: () => flow });
        await client.connect();
        const msg = await client.fetchMessage(7, 1000);
        expect(msg).toMatchObject({ uid: 7, size: 5000, source: null });
        expect(flow.fetchOne).toHaveBeenCalledTimes(1);
    });

    it('fecha com logout e, se falhar, derruba o socket', async () => {
        const flow = fakeFlow();
        flow.logout.mockRejectedValueOnce(new Error('caiu'));
        const client = new MailImapClient({ config, createClient: () => flow });
        await client.connect();
        await client.close();
        expect(flow.close).toHaveBeenCalled();
        await client.close(); // segunda vez não faz nada
        expect(flow.logout).toHaveBeenCalledTimes(1);
    });
});
