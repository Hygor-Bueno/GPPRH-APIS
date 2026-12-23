/**
 * Fase 5 — caixas por colaborador: o worker enviando pela caixa (assinatura,
 * cópia em Enviados, senha recusada) e as regras da gestão/escolha da caixa.
 */

const crypto = require('crypto');
const { loadMailConfig } = require('../../../../../config/mail');
const { MailError } = require('../../../../../infra/mail/mail.errors');
const { MailCredentialsCipher } = require('../../../../../infra/mail/mail-credentials.cipher');
const { LOGO_CID } = require('../../../../../infra/mail/mail-signature');
const { MailSenderRunner } = require('../mail-sender.runner');
const { MailAccountUseCases } = require('../mail-account.use-cases');
const { formatJobTitle } = require('../../../domain/mail/job-title.rules');
const { sqlJobTitle } = require('../../../../protheus/repositories/job-title.queries');

const KEY = crypto.randomBytes(32).toString('hex');
const CONFIG = loadMailConfig({
    MAIL_ENABLED: 'true', MAIL_HOST: 'h.test', MAIL_USER: 's@x.com', MAIL_PASSWORD: 'p', MAIL_ACCOUNTS_KEY: KEY,
    MAIL_SIGNATURE_SITE: 'www.pegpese.test',
});
const cipher = new MailCredentialsCipher(CONFIG.accountsKey);
const silentLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

const SIGNATURE = { name: 'Ana', job_title: 'Analista', department: 'B.I.', email: 'bi@pegpese.test', phone: '3333' };

function account(overrides = {}) {
    return {
        id: 5, address: 'bi@pegpese.test', display_name: 'B.I.', shared: true, status: 'active',
        save_to_sent: true, sent_folder: null, has_password: true,
        password_enc: cipher.encrypt('senha-da-caixa', 'bi@pegpese.test'), ...overrides,
    };
}

function queuedRow(overrides = {}) {
    return {
        id: 1, account_id: 5, from_address: 'bi@pegpese.test', from_name: 'Ana · B.I.',
        to_addresses: ['a@x.com'], cc_addresses: [], bcc_addresses: [], reply_to: null,
        subject: 'Oi', body_html: '<p>oi</p>', body_text: null, attachments: [], signature: SIGNATURE,
        attempts: 1, max_attempts: 3, ...overrides,
    };
}

function setupRunner({ row = queuedRow(), acc = account(), sendError, copy = Buffer.from('raw'), imapError, sentFolder = 'INBOX.Sent', config = CONFIG, system = null } = {}) {
    const queue = [row.id];
    const repository = {
        interruptSending: jest.fn(async () => 0),
        sentLastHour: jest.fn(async () => 0),
        nextDueId: jest.fn(async () => (queue.length ? queue.shift() : null)),
        claim: jest.fn(async () => true),
        findById: jest.fn(async () => row),
        markSent: jest.fn(async () => {}),
        scheduleRetry: jest.fn(async () => {}),
        markFailed: jest.fn(async () => {}),
        hold: jest.fn(async () => {}),
        noteHeld: jest.fn(async () => {}),
        setSentCopy: jest.fn(async () => {}),
    };
    const accounts = {
        findSecret: jest.fn(async () => acc),
        findSystem: jest.fn(async () => system),
        markInvalid: jest.fn(async () => true),
        markUsed: jest.fn(async () => {}),
    };
    const mailService = {
        send: jest.fn(async () => {
            if (sendError) throw sendError;
            return { messageId: '<m@pegpese.test>', accepted: ['a@x.com'], rejected: [], response: '250', redirected: false, copy };
        }),
    };
    const imap = {
        connect: jest.fn(async () => { if (imapError) throw imapError; }),
        findSentFolder: jest.fn(async () => sentFolder),
        appendSent: jest.fn(async () => ({})),
        close: jest.fn(async () => {}),
    };
    const createImap = jest.fn(() => imap);
    const runner = new MailSenderRunner({
        repository, attachments: { load: jest.fn() }, mailService, config, logger: silentLogger,
        accounts, cipher, createImap,
    });
    return { runner, repository, accounts, mailService, imap, createImap };
}

describe('MailSenderRunner — caixa do colaborador', () => {
    it('envia com login da caixa, nome "Pessoa · Caixa" e assinatura com logo', async () => {
        const { runner, mailService } = setupRunner();
        await runner.runCycle();
        const [message, options] = mailService.send.mock.calls[0];
        expect(options).toEqual({
            account: { address: 'bi@pegpese.test', password: 'senha-da-caixa', fromName: 'Ana · B.I.' },
            keepCopy: true,
        });
        expect(message.html).toContain('<p>oi</p>');
        expect(message.html).toContain('Analista');
        expect(message.html).toContain('www.pegpese.test');
        expect(message.attachments).toContainEqual(expect.objectContaining({ cid: LOGO_CID }));
    });

    it('grava a cópia em Enviados com a mensagem crua e anota a pasta', async () => {
        const { runner, repository, imap, createImap, accounts } = setupRunner();
        const summary = await runner.runCycle();
        expect(summary.sent).toBe(1);
        expect(createImap).toHaveBeenCalledWith({ address: 'bi@pegpese.test', password: 'senha-da-caixa' });
        expect(imap.appendSent).toHaveBeenCalledWith('INBOX.Sent', Buffer.from('raw'));
        expect(repository.setSentCopy).toHaveBeenCalledWith(1, 'saved', expect.stringContaining('INBOX.Sent'));
        expect(accounts.markUsed).toHaveBeenCalledWith(5, 'INBOX.Sent');
        expect(imap.close).toHaveBeenCalled();
    });

    it('falha na cópia não desfaz o envio', async () => {
        const { runner, repository } = setupRunner({ imapError: new Error('IMAP fora') });
        const summary = await runner.runCycle();
        expect(summary.sent).toBe(1);
        expect(repository.markSent).toHaveBeenCalled();
        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(repository.setSentCopy).toHaveBeenCalledWith(1, 'failed', expect.stringContaining('IMAP fora'));
    });

    it('caixa sem "salvar em Enviados" não abre IMAP', async () => {
        const { runner, repository, createImap, mailService } = setupRunner({ acc: account({ save_to_sent: false }) });
        await runner.runCycle();
        expect(mailService.send.mock.calls[0][1].keepCopy).toBe(false);
        expect(createImap).not.toHaveBeenCalled();
        expect(repository.setSentCopy).toHaveBeenCalledWith(1, 'skipped', expect.any(String));
    });

    it('assinatura desligada no .env: sai sem assinatura', async () => {
        const config = loadMailConfig({ ...CONFIG_ENV(), MAIL_SIGNATURE_ENABLED: 'false' });
        const { runner, mailService } = setupRunner({ config });
        await runner.runCycle();
        expect(mailService.send.mock.calls[0][0].html).toBe('<p>oi</p>');
    });

    it('senha recusada: caixa inválida, e-mail parado SEM gastar tentativa', async () => {
        const sendError = new MailError('recusou', { code: 'MAIL_AUTH_FAILED', retryable: false });
        const { runner, repository, accounts } = setupRunner({ sendError });
        const summary = await runner.runCycle();
        expect(summary.held).toBe(1);
        expect(accounts.markInvalid).toHaveBeenCalledWith(5, expect.stringContaining('bi@pegpese.test'));
        expect(repository.hold).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_ACCOUNT_INVALID' }));
        expect(repository.noteHeld).toHaveBeenCalledWith(5, expect.objectContaining({ errorCode: 'MAIL_ACCOUNT_INVALID' }));
        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
    });

    it('outra falha segue a regra normal (sem marcar a caixa)', async () => {
        const sendError = new MailError('caiu', { code: 'MAIL_CONNECTION_FAILED', retryable: true });
        const { runner, repository, accounts } = setupRunner({ sendError });
        await runner.runCycle();
        expect(repository.scheduleRetry).toHaveBeenCalled();
        expect(accounts.markInvalid).not.toHaveBeenCalled();
    });

    it('caixa desativada ou sem senha: segura sem tentar enviar', async () => {
        for (const acc of [account({ status: 'disabled' }), account({ password_enc: null }), null]) {
            const { runner, repository, mailService } = setupRunner({ acc });
            await runner.runCycle();
            expect(mailService.send).not.toHaveBeenCalled();
            expect(repository.hold).toHaveBeenCalledWith(1, expect.objectContaining({ delayMinutes: 30 }));
        }
    });

    it('senha ilegível (chave trocada): segura, NÃO marca a caixa inválida', async () => {
        const other = new MailCredentialsCipher(loadMailConfig({ MAIL_ACCOUNTS_KEY: crypto.randomBytes(32).toString('hex') }).accountsKey);
        const acc = account({ password_enc: other.encrypt('x', 'bi@pegpese.test') });
        const { runner, repository, accounts, mailService } = setupRunner({ acc });
        await runner.runCycle();
        expect(mailService.send).not.toHaveBeenCalled();
        expect(accounts.markInvalid).not.toHaveBeenCalled();
        expect(repository.hold).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_ACCOUNT_PASSWORD_UNREADABLE', delayMinutes: 30 }));
    });

    it('e-mail sem caixa continua pela do sistema, sem assinatura', async () => {
        const { runner, mailService, accounts } = setupRunner({ row: queuedRow({ account_id: null, signature: null }) });
        await runner.runCycle();
        expect(accounts.findSecret).not.toHaveBeenCalled();
        expect(mailService.send.mock.calls[0][1]).toEqual({});
        expect(mailService.send.mock.calls[0][0].html).toBe('<p>oi</p>');
    });
});

describe('MailSenderRunner — caixa do sistema marcada no banco', () => {
    const SYSTEM = { id: 5, address: 'bi@pegpese.test', display_name: 'B.I.', status: 'active', ownerId: 20 };
    const row = () => queuedRow({ account_id: null, from_address: null, from_name: null, signature: null });
    const noLogin = () => loadMailConfig({ ...CONFIG_ENV(), MAIL_USER: '', MAIL_PASSWORD: '' });

    it('e-mail sem caixa sai com o login do banco, mesmo sem usuário e senha no .env', async () => {
        const { runner, mailService, accounts, createImap, repository } = setupRunner({ row: row(), system: SYSTEM, config: noLogin() });
        expect((await runner.runCycle()).sent).toBe(1);
        expect(mailService.send.mock.calls[0][1]).toEqual({
            account: { address: 'bi@pegpese.test', password: 'senha-da-caixa', fromName: 'B.I.' }, keepCopy: false,
        });
        expect(mailService.send.mock.calls[0][0].html).toBe('<p>oi</p>');
        // Envio de outra pessoa não vai para a pasta Enviados de quem usa a caixa.
        expect(createImap).not.toHaveBeenCalled();
        expect(repository.setSentCopy).not.toHaveBeenCalled();
        expect(accounts.markUsed).toHaveBeenCalledWith(5);
    });

    it('senha recusada: marca a caixa e segura o e-mail, sem tentar o login do .env', async () => {
        const sendError = new MailError('recusou', { code: 'MAIL_AUTH_FAILED', retryable: false });
        const { runner, repository, accounts, mailService } = setupRunner({ row: row(), system: SYSTEM, sendError });
        expect((await runner.runCycle()).held).toBe(1);
        expect(accounts.markInvalid).toHaveBeenCalledWith(5, expect.any(String));
        expect(repository.noteHeld).toHaveBeenCalledWith(5, expect.objectContaining({ errorCode: 'MAIL_ACCOUNT_INVALID' }));
        expect(repository.markFailed).not.toHaveBeenCalled();
        expect(mailService.send).toHaveBeenCalledTimes(1);
    });

    it('caixa parada: a mensagem diz qual é', async () => {
        const { runner, repository, mailService } = setupRunner({ row: row(), system: SYSTEM, acc: account({ status: 'invalid_credentials' }) });
        await runner.runCycle();
        expect(mailService.send).not.toHaveBeenCalled();
        expect(repository.hold).toHaveBeenCalledWith(1, expect.objectContaining({ message: expect.stringContaining('bi@pegpese.test') }));
    });

    it('nenhuma marcada e .env sem login: segura, não falha', async () => {
        const { runner, repository, mailService } = setupRunner({ row: row(), config: noLogin() });
        expect((await runner.runCycle()).held).toBe(1);
        expect(mailService.send).not.toHaveBeenCalled();
        expect(repository.hold).toHaveBeenCalledWith(1, expect.objectContaining({ errorCode: 'MAIL_CONFIG_MISSING', delayMinutes: 30 }));
    });

    it('quem tem caixa própria nem consulta a do sistema', async () => {
        const { runner, accounts } = setupRunner({ system: { ...SYSTEM, id: 9 } });
        await runner.runCycle();
        expect(accounts.findSystem).not.toHaveBeenCalled();
        expect(accounts.findSecret).toHaveBeenCalledWith(5);
    });
});

describe('MailAccountUseCases — caixa do sistema', () => {
    const TI = { id: 1, name: 'TI' };

    it('testa o login, marca e solta os e-mails parados', async () => {
        const { useCases, repository, queue, mailService } = setupUseCases();
        await useCases.setSystem(5, TI);
        expect(mailService.verifyAccount).toHaveBeenCalled();
        expect(repository.setSystem).toHaveBeenCalledWith(5, 1);
        expect(queue.releaseHeld).toHaveBeenLastCalledWith(5);
    });

    it.each([
        ['senha recusada', { verifyError: new MailError('x', { code: 'MAIL_AUTH_FAILED' }) }, 'MAIL_ACCOUNT_TEST_FAILED'],
        ['servidor fora', { verifyError: new MailError('x', { code: 'MAIL_CONNECTION_FAILED' }) }, 'MAIL_ACCOUNT_TEST_FAILED'],
        ['caixa desativada', { acc: account({ status: 'disabled' }) }, 'MAIL_ACCOUNT_DISABLED'],
        ['sem senha', { acc: account({ has_password: false, password_enc: null }) }, 'MAIL_ACCOUNT_NO_PASSWORD'],
    ])('%s: não marca', async (_label, options, code) => {
        const { useCases, repository } = setupUseCases(options);
        await expect(useCases.setSystem(5, TI)).rejects.toMatchObject({ statusCode: 409, code });
        expect(repository.setSystem).not.toHaveBeenCalled();
    });

    it('desativada por outra pessoa durante o teste: avisa que nada mudou', async () => {
        const { useCases } = setupUseCases({ systemSaved: false });
        await expect(useCases.setSystem(5, TI)).rejects.toMatchObject({ code: 'MAIL_ACCOUNT_NOT_ACTIVE' });
    });

    it('a do sistema não pode ser desativada; a lista diz qual é, sem senha nem cifra', async () => {
        const { useCases, repository } = setupUseCases({ acc: account({ is_system: true }) });
        await expect(useCases.setActive(5, false, TI)).rejects.toMatchObject({ code: 'MAIL_ACCOUNT_IS_SYSTEM' });
        expect(repository.setStatus).not.toHaveBeenCalled();
        const out = await useCases.setSystem(5, TI);
        expect(out.is_system).toBe(true);
        expect(JSON.stringify(out)).not.toMatch(/password_enc|v1:/);
        expect(repository.setSystem).not.toHaveBeenCalled();
    });
});

function CONFIG_ENV() {
    return { MAIL_ENABLED: 'true', MAIL_HOST: 'h.test', MAIL_USER: 's@x.com', MAIL_PASSWORD: 'p', MAIL_ACCOUNTS_KEY: KEY };
}

// ─── MailAccountUseCases ─────────────────────────────────────────────────────

function setupUseCases({ senders = [], acc = account(), verifyError, imapFolder = 'Enviados', system = null, systemSaved = true } = {}) {
    const repository = {
        sendersForUser: jest.fn(async () => senders),
        findUser: jest.fn(async (id) => ({ id, name: 'Ana Souza', login: 'ana', active: true })),
        findById: jest.fn(async () => acc),
        findSecret: jest.fn(async () => acc),
        existsAddress: jest.fn(async () => false),
        create: jest.fn(async () => 9),
        update: jest.fn(async () => {}),
        setPassword: jest.fn(async () => true),
        setStatus: jest.fn(async () => {}),
        markInvalid: jest.fn(async () => true),
        markVerified: jest.fn(async () => {}),
        listUsers: jest.fn(async () => []),
        findSystem: jest.fn(async () => system),
        setSystem: jest.fn(async () => systemSaved),
    };
    const queue = { noteHeld: jest.fn(async () => {}), releaseHeld: jest.fn(async () => 0) };
    const mailService = { verifyAccount: jest.fn(async () => { if (verifyError) throw verifyError; return { ok: true }; }) };
    const imap = { connect: jest.fn(async () => {}), findSentFolder: jest.fn(async () => imapFolder), close: jest.fn(async () => {}) };
    const useCases = new MailAccountUseCases({ repository, queue, cipher, mailService, createImap: () => imap, config: CONFIG });
    return { useCases, repository, queue, mailService, imap };
}

const sender = (overrides = {}) => ({
    id: 5, address: 'bi@pegpese.test', display_name: 'B.I.', shared: true, status: 'active',
    is_default: true, job_title: 'Analista', user_phone: 'r. 21', account_phone: '3333', ...overrides,
});

describe('MailAccountUseCases.resolveSender', () => {
    const USER = { id: 10, name: 'Ana' };

    it('sem escolha: a caixa padrão ativa, com nome "Pessoa · Caixa" e assinatura', async () => {
        const { useCases } = setupUseCases({ senders: [sender()] });
        const out = await useCases.resolveSender(USER, undefined);
        expect(out).toEqual({
            accountId: 5, fromAddress: 'bi@pegpese.test', fromName: 'Ana Souza · B.I.',
            signature: { name: 'Ana Souza', job_title: 'Analista', department: 'B.I.', email: 'bi@pegpese.test', whatsapp: null, phone: 'r. 21' },
        });
    });

    it('celular da pessoa vira WhatsApp e aparece junto com o telefone da caixa', async () => {
        const { useCases } = setupUseCases({ senders: [sender({ user_phone: '11 9 1234-5678' })] });
        expect((await useCases.resolveSender(USER, 5)).signature).toMatchObject({ whatsapp: '11 9 1234-5678', phone: '3333' });
    });

    it('telefone: ramal da pessoa vence o da caixa; caixa pessoal não mostra departamento', async () => {
        const { useCases } = setupUseCases({ senders: [sender({ shared: false, display_name: 'Ana Souza', user_phone: null })] });
        const out = await useCases.resolveSender(USER, 5);
        expect(out.fromName).toBe('Ana Souza');
        expect(out.signature).toMatchObject({ phone: '3333', department: null });
    });

    it('sem caixa ligada → 403, com ou sem escolha', async () => {
        const notLinked = { statusCode: 403, code: 'MAIL_ACCOUNT_NOT_LINKED' };
        await expect(setupUseCases().useCases.resolveSender(USER, undefined)).rejects.toMatchObject(notLinked);
        await expect(setupUseCases().useCases.resolveSender(USER, '0')).rejects.toMatchObject(notLinked);
        await expect(setupUseCases().useCases.resolveSender(USER, 5)).rejects.toMatchObject({ statusCode: 403 });
    });

    it('com caixa ligada, a do sistema não é opção', async () => {
        const { useCases } = setupUseCases({ senders: [sender()] });
        await expect(useCases.resolveSender(USER, '0')).rejects.toMatchObject({ statusCode: 403, code: 'MAIL_ACCOUNT_REQUIRED' });
    });

    it('padrão fora do ar: usa outra caixa dela que esteja no ar', async () => {
        const { useCases } = setupUseCases({
            senders: [sender({ status: 'invalid_credentials' }), sender({ id: 6, address: 'ana@pegpese.test', is_default: false, shared: false })],
        });
        expect((await useCases.resolveSender(USER, undefined)).accountId).toBe(6);
    });

    it('só caixa fora do ar: não envia (409), não cai na do sistema', async () => {
        const { useCases } = setupUseCases({ senders: [sender({ status: 'invalid_credentials' })] });
        await expect(useCases.resolveSender(USER, undefined)).rejects.toMatchObject({ statusCode: 409, code: 'MAIL_ACCOUNT_INVALID' });
    });

    it('caixa de outra pessoa → 403; caixa fora do ar → 409', async () => {
        const { useCases } = setupUseCases({ senders: [sender({ status: 'invalid_credentials' })] });
        await expect(useCases.resolveSender(USER, 99)).rejects.toMatchObject({ statusCode: 403, code: 'MAIL_ACCOUNT_FORBIDDEN' });
        await expect(useCases.resolveSender(USER, 5)).rejects.toMatchObject({ statusCode: 409, code: 'MAIL_ACCOUNT_INVALID' });
    });
});

describe('cargo do Protheus', () => {
    it('formata a função da folha para a assinatura', () => {
        expect(formatJobTitle('AUX ADMINISTRATIVO II')).toBe('Aux Administrativo II');
        expect(formatJobTitle('ANALISTA  DE SISTEMAS PL')).toBe('Analista de Sistemas PL');
        expect(formatJobTitle('COORDENADOR DE TI')).toBe('Coordenador de TI');
        expect(formatJobTitle('   ')).toBeNull();
    });

    it('tabela da empresa só da lista fixa: SRA020 → SRJ020; o resto não consulta', () => {
        const query = sqlJobTitle('sra020');
        expect(query.sql).toContain('TMPPRD12.dbo.SRA020');
        expect(query.sql).toContain('TMPPRD12.dbo.SRJ020');
        expect(query.sql).toContain('@registration');
        for (const bad of ['SRA040', 'SRA020; DROP TABLE x', '', null]) expect(sqlJobTitle(bad)).toBeNull();
    });

    function withEmployee(employee, findByEmployee) {
        const { useCases, repository } = setupUseCases();
        repository.findUser.mockResolvedValue({ id: 10, name: 'Ana', login: 'ana', active: true, ...employee });
        useCases.jobTitles = findByEmployee ? { findByEmployee: jest.fn(findByEmployee) } : null;
        useCases.logger = { error: jest.fn() };
        return useCases;
    }
    const EMPLOYEE = { registration: '002351', branch_code: '0202', table_protheus: 'SRA020' };

    it('sugere a função formatada e passa matrícula/filial como texto', async () => {
        const find = jest.fn(async () => ({ function_code: '0042', function_name: 'ANALISTA DE B.I.' }));
        const useCases = withEmployee(EMPLOYEE, find);
        expect(await useCases.jobTitleSuggestion(10)).toEqual({ job_title: 'Analista de B.I.', raw: 'ANALISTA DE B.I.', reason: null });
        expect(useCases.jobTitles.findByEmployee).toHaveBeenCalledWith({ tableProtheus: 'SRA020', registration: '002351', branchCode: '0202' });
    });

    it('sem matrícula, não achou ou Protheus fora: sem sugestão, com o motivo (nunca erro)', async () => {
        expect((await withEmployee({ registration: null, table_protheus: null }, async () => null).jobTitleSuggestion(10)).reason)
            .toMatch(/matrícula/);
        expect((await withEmployee(EMPLOYEE, async () => null).jobTitleSuggestion(10)).reason).toMatch(/não encontrada/);
        expect((await withEmployee(EMPLOYEE, async () => ({ function_name: null })).jobTitleSuggestion(10)).reason).toMatch(/Sem função/);
        const down = await withEmployee(EMPLOYEE, async () => { throw new Error('timeout'); }).jobTitleSuggestion(10);
        expect(down).toEqual({ job_title: null, raw: null, reason: expect.stringMatching(/Protheus/) });
    });
});

describe('MailAccountUseCases — gestão', () => {
    const TI = { id: 1, name: 'TI' };

    it('cadastro cifra a senha e a resposta não tem senha nem cifra', async () => {
        const { useCases, repository } = setupUseCases();
        const out = await useCases.create({ address: ' BI@PegPese.test ', display_name: 'B.I.', password: 'segredo', shared: true }, TI);
        const saved = repository.create.mock.calls[0][0];
        expect(saved.address).toBe('bi@pegpese.test');
        expect(saved.passwordEnc).toMatch(/^v1:/);
        expect(cipher.decrypt(saved.passwordEnc, 'bi@pegpese.test')).toBe('segredo');
        expect(JSON.stringify(out)).not.toMatch(/segredo|password_enc|v1:/);
    });

    it('endereço não muda depois de cadastrado', async () => {
        const { useCases } = setupUseCases();
        await expect(useCases.update(5, { address: 'outro@pegpese.test' }, TI)).rejects.toMatchObject({ code: 'MAIL_ACCOUNT_ADDRESS_LOCKED' });
    });

    it('trocar a senha solta os e-mails parados da caixa', async () => {
        const { useCases, repository, queue } = setupUseCases();
        await useCases.update(5, { password: 'nova' }, TI);
        expect(cipher.decrypt(repository.setPassword.mock.calls[0][1], 'bi@pegpese.test')).toBe('nova');
        expect(queue.releaseHeld).toHaveBeenCalledWith(5);
    });

    it('desativar avisa os da fila; ativar solta', async () => {
        const { useCases, queue, repository } = setupUseCases();
        await useCases.setActive(5, false, TI);
        expect(repository.setStatus).toHaveBeenCalledWith(5, 'disabled', expect.any(String), 1);
        expect(queue.noteHeld).toHaveBeenCalledWith(5, expect.objectContaining({ errorCode: 'MAIL_ACCOUNT_DISABLED' }));

        const again = setupUseCases({ acc: account({ status: 'disabled' }) });
        await again.useCases.setActive(5, true, TI);
        expect(again.repository.setStatus).toHaveBeenCalledWith(5, 'active', null, 1);
        expect(again.queue.releaseHeld).toHaveBeenCalledWith(5);
    });

    it('testar: login aceito acha a pasta de enviados e marca verificada', async () => {
        const { useCases, repository, mailService } = setupUseCases();
        const out = await useCases.test(5);
        expect(mailService.verifyAccount).toHaveBeenCalledWith({ address: 'bi@pegpese.test', password: 'senha-da-caixa' });
        expect(out.ok).toBe(true);
        expect(out.imap).toMatchObject({ ok: true, sent_folder: 'Enviados' });
        expect(repository.markVerified).toHaveBeenCalledWith(5, 'Enviados');
        expect(JSON.stringify(out)).not.toMatch(/senha-da-caixa|password_enc/);
    });

    it('testar: senha recusada marca a caixa inválida na hora', async () => {
        const verifyError = new MailError('recusou', { code: 'MAIL_AUTH_FAILED', retryable: false });
        const { useCases, repository, queue, imap } = setupUseCases({ verifyError });
        const out = await useCases.test(5);
        expect(out.ok).toBe(false);
        expect(repository.markInvalid).toHaveBeenCalledWith(5, expect.any(String));
        expect(queue.noteHeld).toHaveBeenCalled();
        expect(imap.connect).not.toHaveBeenCalled();
        expect(repository.markVerified).not.toHaveBeenCalled();
    });
});
