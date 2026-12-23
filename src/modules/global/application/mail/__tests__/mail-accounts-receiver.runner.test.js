/**
 * Recebimento das caixas de colaborador: quais caixas, com qual configuração,
 * isolamento de falhas e senha recusada.
 */

const { MailAccountsReceiverRunner, PAUSE_MS } = require('../mail-accounts-receiver.runner');
const { MailError } = require('../../../../../infra/mail/mail.errors');

const CONFIG = { enabled: true, user: 'sistema@x.com', mailbox: 'INBOX', batch: 50, filesUserId: 1, accounts: { enabled: true, days: 30 } };
const OK = { baseline: false, imported: 2, replies: 1, bounces: 0, duplicates: 0, pending: false };
const authError = () => Object.assign(new Error('Command failed'), { authenticationFailed: true });

function setup({ boxes = [{ id: 5, address: 'bi@x.com', ownerId: 20 }], cycles = {}, smtp, config = CONFIG, secret = {}, owned = null } = {}) {
    const clock = { now: 1_000_000 };
    const deps = {
        accounts: {
            listReceivable: jest.fn(async () => boxes),
            findSecret: jest.fn(async (id) => ({
                id, address: boxes.find((b) => b.id === id).address, status: 'active', password_enc: `cifra-${id}`, ...secret,
            })),
            markInvalid: jest.fn(async () => true),
            findOwnedByAddress: jest.fn(async () => owned),
        },
        queue: { noteHeld: jest.fn(async () => {}) },
        inbox: { noteRun: jest.fn(async () => {}), assignMailbox: jest.fn(async () => 22) },
        cipher: { decrypt: jest.fn((enc) => `senha-de-${enc}`) },
        mailService: { verifyAccount: jest.fn(async () => { if (smtp) throw smtp; }) },
        createRunner: jest.fn(({ address }) => ({ runCycle: jest.fn(async () => {
            const outcome = cycles[address] ?? OK;
            if (outcome instanceof Error) throw outcome;
            return outcome;
        }) })),
        logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
        config,
        now: () => clock.now,
    };
    return { runner: new MailAccountsReceiverRunner(deps), deps, clock };
}

describe('MailAccountsReceiverRunner', () => {
    it('lê cada caixa com a senha dela, a chave dela e o dono dos anexos dela', async () => {
        const { runner, deps } = setup({ boxes: [{ id: 5, address: 'bi@x.com', ownerId: 20 }, { id: 6, address: 'ti@x.com', ownerId: 30 }] });
        expect(await runner.runCycle()).toEqual({ read: 2, imported: 4, failed: 0 });
        expect(deps.createRunner.mock.calls[0]).toEqual([
            { address: 'bi@x.com', password: 'senha-de-cifra-5' },
            expect.objectContaining({ accountId: 5, mailboxKey: 'conta:5:INBOX', mailbox: 'INBOX', firstRunDays: 30, filesUserId: 20 }),
        ]);
        expect(deps.createRunner.mock.calls[1][1]).toMatchObject({ accountId: 6, mailboxKey: 'conta:6:INBOX', filesUserId: 30 });
    });

    it('a senha nunca vai para o log', async () => {
        const { runner, deps } = setup({ cycles: { 'bi@x.com': new Error('caiu') } });
        await runner.runCycle();
        expect(JSON.stringify(Object.values(deps.logger).flatMap((fn) => fn.mock.calls))).not.toContain('senha-de');
    });

    it('caixa do sistema cadastrada também como caixa não é lida duas vezes', async () => {
        const boxes = [{ id: 5, address: 'Sistema@x.com', ownerId: 20 }];
        const { runner, deps } = setup({ boxes });
        await runner.runCycle();
        await runner.runCycle();
        expect(deps.createRunner).not.toHaveBeenCalled();

        // Com a leitura do sistema desligada, ela é lida como caixa.
        const off = setup({ boxes, config: { ...CONFIG, enabled: false } });
        await off.runner.runCycle();
        expect(off.deps.createRunner).toHaveBeenCalledTimes(1);
    });

    it('caixa do sistema marcada no banco: senha do banco, visível a quem enviou, sem reimportar', async () => {
        const boxes = [{ id: 5, address: 'novo@x.com', ownerId: 20 }, { id: 6, address: 'sistema@x.com', ownerId: 30 }];
        const { runner, deps } = setup({ boxes });
        await runner.readSystem({ id: 5, address: 'novo@x.com', ownerId: null });
        expect(deps.createRunner.mock.calls[0]).toEqual([
            { address: 'novo@x.com', password: 'senha-de-cifra-5' },
            // Gravada fora de `conta:` (quem enviou vê a resposta); ponto de leitura é o da caixa.
            expect.objectContaining({ accountId: 5, mailboxKey: 'sistema:5:INBOX', stateKey: 'conta:5:INBOX', filesUserId: 1 }),
        ]);
        expect(deps.inbox.assignMailbox).not.toHaveBeenCalled();

        // Ela não é lida de novo, e a do .env passa a ser uma caixa como as outras.
        await runner.runCycle({ systemId: 5 });
        expect(deps.createRunner).toHaveBeenCalledTimes(2);
        expect(deps.createRunner.mock.calls[1][1]).toMatchObject({ accountId: 6, mailboxKey: 'conta:6:INBOX', stateKey: 'conta:6:INBOX' });
    });

    it('a mesma caixa do .env marcada no banco: mantém a chave antiga, nada entra duas vezes', async () => {
        const { runner, deps } = setup({ boxes: [{ id: 5, address: 'sistema@x.com', ownerId: 20 }] });
        await runner.readSystem({ id: 5, address: 'Sistema@x.com', ownerId: 20 });
        expect(deps.inbox.assignMailbox).toHaveBeenCalledWith('INBOX', 5);
        expect(deps.createRunner.mock.calls[0][1]).toMatchObject({ mailboxKey: 'INBOX', stateKey: 'conta:5:INBOX', filesUserId: 20 });
    });

    it('senha da caixa do sistema recusada: marca, não insiste e as outras seguem', async () => {
        const boxes = [{ id: 5, address: 'novo@x.com', ownerId: 20 }, { id: 6, address: 'ti@x.com', ownerId: 30 }];
        const { runner, deps } = setup({ boxes, cycles: { 'novo@x.com': authError() }, smtp: new MailError('recusou', { code: 'MAIL_AUTH_FAILED' }) });
        expect(await runner.readSystem(boxes[0])).toBeNull();
        expect(deps.accounts.markInvalid).toHaveBeenCalledWith(5, expect.any(String));
        expect(await runner.runCycle({ systemId: 5 })).toMatchObject({ read: 1, failed: 0 });
    });

    it('caixa do sistema também cadastrada em Caixas: passa a ser de quem está ligado', async () => {
        const { runner, deps } = setup({ owned: { id: 5, ownerId: 20 }, config: { ...CONFIG, user: 'Sistema@x.com' } });
        expect(await runner.systemMailboxConfig()).toMatchObject({
            mailbox: 'INBOX', accountId: 5, stateKey: 'conta:5:INBOX', firstRunDays: 30, filesUserId: 20,
        });
        expect(deps.accounts.findOwnedByAddress).toHaveBeenCalledWith('sistema@x.com');
        // A cada ciclo: o que entrou sem caixa no intervalo também passa para ela.
        await runner.systemMailboxConfig();
        expect(deps.inbox.assignMailbox).toHaveBeenCalledTimes(2);
        expect(deps.inbox.assignMailbox).toHaveBeenCalledWith('INBOX', 5);
    });

    it('caixa do sistema em Caixas sem ninguém ligado: continua com caixa, nunca volta a ficar sem dono', async () => {
        const { runner } = setup({ owned: { id: 5, ownerId: null } });
        expect(await runner.systemMailboxConfig()).toMatchObject({ accountId: 5, stateKey: 'conta:5:INBOX', filesUserId: 1 });
    });

    it('caixa do sistema sem dono em Caixas é lida como sempre; se a consulta falhar, não lê', async () => {
        const { runner, deps } = setup();
        expect(await runner.systemMailboxConfig()).toBe(CONFIG);
        expect(deps.inbox.assignMailbox).not.toHaveBeenCalled();
        deps.accounts.findOwnedByAddress.mockRejectedValueOnce(new Error('banco fora'));
        await expect(runner.systemMailboxConfig()).rejects.toThrow('banco fora');
    });

    it('falha numa caixa é anotada e não impede as outras', async () => {
        const { runner, deps } = setup({
            boxes: [{ id: 5, address: 'bi@x.com', ownerId: 20 }, { id: 6, address: 'ti@x.com', ownerId: 30 }],
            cycles: { 'bi@x.com': new Error('Failed to establish connection in required time') },
        });
        expect(await runner.runCycle()).toEqual({ read: 1, imported: 2, failed: 1 });
        expect(deps.inbox.noteRun).toHaveBeenCalledWith('conta:5:INBOX', expect.stringContaining('Failed to establish'));
        expect(deps.mailService.verifyAccount).not.toHaveBeenCalled();
        expect(deps.accounts.markInvalid).not.toHaveBeenCalled();
    });

    it('senha ilegível (chave trocada) não marca a caixa inválida nem abre conexão', async () => {
        const { runner, deps } = setup();
        deps.cipher.decrypt.mockImplementation(() => { throw new Error('não pôde ser lida'); });
        expect((await runner.runCycle()).failed).toBe(1);
        expect(deps.createRunner).not.toHaveBeenCalled();
        expect(deps.accounts.markInvalid).not.toHaveBeenCalled();
    });

    it('senha recusada no IMAP e no SMTP: caixa inválida e e-mails dela parados', async () => {
        const { runner, deps } = setup({ cycles: { 'bi@x.com': authError() }, smtp: new MailError('recusou', { code: 'MAIL_AUTH_FAILED' }) });
        await runner.runCycle();
        expect(deps.accounts.markInvalid).toHaveBeenCalledWith(5, expect.stringContaining('bi@x.com'));
        expect(deps.queue.noteHeld).toHaveBeenCalledWith(5, expect.objectContaining({ errorCode: 'MAIL_ACCOUNT_INVALID' }));
    });

    it.each([['aceita', undefined], ['não responde', new MailError('fora', { code: 'MAIL_TIMEOUT' })]])(
        'IMAP recusa mas o SMTP %s: não mexe no envio; só a leitura espera 1 hora', async (_label, smtp) => {
            const { runner, deps, clock } = setup({ cycles: { 'bi@x.com': authError() }, smtp });
            await runner.runCycle();
            expect(deps.accounts.markInvalid).not.toHaveBeenCalled();
            await runner.runCycle();
            expect(deps.createRunner).toHaveBeenCalledTimes(1);
            clock.now += PAUSE_MS + 1;
            await runner.runCycle();
            expect(deps.createRunner).toHaveBeenCalledTimes(2);
        },
    );

    it('caixa desativada entre a lista e a leitura não é aberta; parada pedida sai entre caixas', async () => {
        const off = setup({ secret: { status: 'disabled' } });
        await off.runner.runCycle();
        expect(off.deps.createRunner).not.toHaveBeenCalled();

        const stop = setup();
        stop.runner.shouldStop = () => true;
        expect(await stop.runner.runCycle()).toEqual({ read: 0, imported: 0, failed: 0 });
    });
});
