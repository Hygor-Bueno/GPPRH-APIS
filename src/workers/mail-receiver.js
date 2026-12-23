/**
 * @fileoverview Worker do recebimento de e-mail (IMAP da Locaweb).
 *
 * A cada `MAIL_IMAP_POLL_SECONDS` (padrão 120s) abre a caixa em SOMENTE
 * LEITURA, copia as mensagens novas para `mail_inbox` e liga respostas e
 * devoluções aos envios da `mail_queue`
 * (`application/mail/mail-receiver.runner`). A caixa não é alterada.
 *
 * Depois da caixa do sistema, lê do mesmo jeito as caixas de colaborador
 * (`mail_accounts`) — `application/mail/mail-accounts-receiver.runner`.
 *
 * ─── Desligado por padrão ────────────────────────────────────────────────────
 * Só lê com `MAIL_IMAP_ENABLED=true` — flag própria, separada do envio. Ligue
 * apenas na caixa DEDICADA do sistema: tudo o que chega nela vira registro
 * visível para quem tem `MAIL_MANAGE`. As caixas de colaborador têm a flag
 * delas, `MAIL_IMAP_ACCOUNTS_ENABLED`, e o que chega só aparece para quem está
 * ligado à caixa. Uma flag não depende da outra. Com as duas ligadas, a caixa do
 * sistema que também estiver em Caixas segue a regra das caixas.
 *
 * ─── A trava ─────────────────────────────────────────────────────────────────
 * `GET_LOCK('mail_receiver')` por ciclo, numa conexão só dele (mesmo modelo do
 * `mail-sender`). App PM2 com `instances: 1`.
 *
 * Uso: `node src/workers/mail-receiver.js`
 *
 * @module workers/mail-receiver
 */

'use strict';

require('dotenv').config();

const { poolGlobal } = require('../config/mysql');
const { mailConfig, describeMailConfig, accountsReceivingBlockers } = require('../config/mail');
const { MailService } = require('../infra/mail/mail.service');
const { MailCredentialsCipher } = require('../infra/mail/mail-credentials.cipher');
const { MailImapClient } = require('../infra/mail/mail-imap.client');
const { MailReceiverRunner } = require('../modules/global/application/mail/mail-receiver.runner');
const { MailAccountsReceiverRunner } = require('../modules/global/application/mail/mail-accounts-receiver.runner');
const { MysqlMailInboxRepository } = require('../modules/global/infrastructure/mail/mysql-mail-inbox.repository');
const { MysqlMailAccountRepository } = require('../modules/global/infrastructure/mail/mysql-mail-account.repository');
const { MysqlMailQueueRepository } = require('../modules/global/infrastructure/mail/mysql-mail-queue.repository');
const { MailAttachmentStorage } = require('../modules/global/infrastructure/mail/mail-attachment.storage');

const LOCK_NAME = 'mail_receiver';
const TAG = '[mail:receiver]';
const imapConfig = mailConfig.imap;

let shuttingDown = false;
let timer = null;
let currentCycle = null;
let disabledLogged = false;

const repository = new MysqlMailInboxRepository();
const attachments = new MailAttachmentStorage();

/** O mesmo leitor para a caixa do sistema e para as de colaborador: só muda a configuração. */
const createRunner = (config) => new MailReceiverRunner({
    repository,
    attachments,
    createImap: () => new MailImapClient({ config }),
    config,
    limits: { maxBodyBytes: mailConfig.maxBodyBytes * 2 },
    shouldStop: () => shuttingDown,
});

const accountsRunner = new MailAccountsReceiverRunner({
    accounts: new MysqlMailAccountRepository(),
    queue: new MysqlMailQueueRepository(),
    inbox: repository,
    cipher: new MailCredentialsCipher(mailConfig.accountsKey),
    mailService: new MailService({ config: mailConfig }),
    createRunner: ({ address, password }, config) => createRunner({ ...config, user: address, password }),
    config: imapConfig,
    shouldStop: () => shuttingDown,
});

const systemOn = imapConfig.enabled && imapConfig.serverMissing.length === 0;
const accountsBlockers = accountsReceivingBlockers(mailConfig);
const accountsOn = accountsBlockers.length === 0;
/**
 * A regra de quem vê a caixa do sistema segue só a flag: ler essa caixa não usa
 * a chave das senhas, e uma chave inválida não pode reabrir as mensagens.
 */
const accountsRule = Boolean(imapConfig.accounts?.enabled);

async function runOnce() {
    if (!systemOn && !accountsOn) {
        if (!disabledLogged) {
            console.warn(`${TAG} recebimento desligado (MAIL_IMAP_ENABLED=false ou faltam variáveis: ${imapConfig.serverMissing.join(', ') || '-'}; `
                + `caixas de colaborador: ${accountsBlockers.join(', ')}). Nada será lido.`);
            disabledLogged = true;
        }
        return;
    }

    const conn = await poolGlobal.getConnection();
    try {
        const [[lock]] = await conn.query('SELECT GET_LOCK(?, 0) AS ok', [LOCK_NAME]);
        if (Number(lock.ok) !== 1) {
            console.warn(`${TAG} outro processo está lendo a caixa; pulando este ciclo.`);
            return;
        }
        try {
            // A caixa do sistema fora do ar não impede a leitura das outras.
            const systemId = systemOn ? await readSystemMailbox() : null;
            if (accountsOn) await accountsRunner.runCycle({ systemId });
        } finally {
            await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
        }
    } finally {
        conn.release();
    }
}

/** De onde vem o login da caixa do sistema — só vai para o log quando muda. */
let systemSource = null;
function noteSystemSource(source) {
    if (source === systemSource) return;
    systemSource = source;
    console.log(`${TAG} caixa do sistema: ${source}.`);
}

/**
 * A marcada em Caixas ou, sem nenhuma, a do .env. Banco fora do ar encerra o
 * ciclo (sem saber qual é, não se lê nenhuma).
 *
 * @returns {Promise<number|null>} id da caixa marcada no banco
 */
async function readSystemMailbox() {
    const account = await accountsRunner.systemAccount();
    if (account) {
        noteSystemSource(`#${account.id}, com a senha do banco`);
        await accountsRunner.readSystem(account);
        return account.id;
    }
    if (imapConfig.missing.length) {
        noteSystemSource(`nenhuma escolhida em Caixas, e faltam no .env: ${imapConfig.missing.join(', ')}`);
        return null;
    }
    noteSystemSource('login do .env (nenhuma escolhida em Caixas)');
    await readEnvMailbox();
    return null;
}

async function readEnvMailbox() {
    let config = imapConfig;
    try {
        if (accountsRule) config = await accountsRunner.systemMailboxConfig();
        const r = await createRunner(config).runCycle();
        if (r.baseline && config.firstRunDays) {
            console.log(`${TAG} ponto de partida anotado em ${config.stateKey}: os últimos ${config.firstRunDays} dias entram a partir do próximo ciclo.`);
        } else if (r.baseline) {
            console.log(`${TAG} ponto de partida anotado em ${imapConfig.mailbox}: só mensagens que chegarem daqui em diante serão copiadas.`);
        } else if (r.imported || r.duplicates) {
            console.log(`${TAG} ciclo: ${r.imported} nova(s) (${r.replies} resposta(s), ${r.bounces} devolução(ões)), ${r.duplicates} repetida(s)`
                + `${r.pending ? '; há mais na caixa, sigo no próximo ciclo' : ''}.`);
        }
    } catch (error) {
        // Anota o erro no estado (sem avançar o ponto) e deixa o próximo ciclo tentar.
        await repository.noteRun(config.stateKey ?? config.mailbox, error.message).catch(() => {});
        console.error(`${TAG} ciclo falhou:`, error.message);
    }
}

function scheduleNext() {
    if (shuttingDown) return;
    timer = setTimeout(async () => {
        currentCycle = runOnce()
            .catch((error) => console.error(`${TAG} ciclo falhou:`, error.message))
            .finally(() => { currentCycle = null; });
        await currentCycle;
        scheduleNext();
    }, imapConfig.pollMs);
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${TAG} ${signal} recebido; terminando a mensagem em andamento antes de sair.`);
    if (timer) clearTimeout(timer);
    if (currentCycle) await currentCycle;
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const summary = describeMailConfig(mailConfig).imap;
console.log(`${TAG} worker iniciado — ${summary.enabled ? 'LIGADO' : 'desligado'}, caixa ${summary.mailbox} a cada ${summary.pollSeconds}s, `
    + `IMAP ${summary.host || '-'}:${summary.port}, somente leitura; caixas de colaborador: `
    + `${summary.accountsEnabled ? `LIGADO (primeira leitura: últimos ${summary.accountsDays} dias)` : `desligado (${accountsBlockers.join(', ')})`}.`);

currentCycle = runOnce()
    .catch((error) => console.error(`${TAG} primeiro ciclo falhou:`, error.message))
    .finally(() => { currentCycle = null; });
currentCycle.then(scheduleNext);

module.exports = { runOnce, LOCK_NAME };
