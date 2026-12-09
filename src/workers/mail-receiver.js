/**
 * @fileoverview Worker do recebimento de e-mail (IMAP da Locaweb).
 *
 * A cada `MAIL_IMAP_POLL_SECONDS` (padrão 120s) abre a caixa em SOMENTE
 * LEITURA, copia as mensagens novas para `mail_inbox` e liga respostas e
 * devoluções aos envios da `mail_queue`
 * (`application/mail/mail-receiver.runner`). A caixa não é alterada.
 *
 * ─── Desligado por padrão ────────────────────────────────────────────────────
 * Só lê com `MAIL_IMAP_ENABLED=true` — flag própria, separada do envio. Ligue
 * apenas na caixa DEDICADA do sistema: tudo o que chega nela vira registro
 * visível para quem tem `MAIL_MANAGE`.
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
const { mailConfig, describeMailConfig } = require('../config/mail');
const { MailImapClient } = require('../infra/mail/mail-imap.client');
const { MailReceiverRunner } = require('../modules/global/application/mail/mail-receiver.runner');
const { MysqlMailInboxRepository } = require('../modules/global/infrastructure/mail/mysql-mail-inbox.repository');
const { MailAttachmentStorage } = require('../modules/global/infrastructure/mail/mail-attachment.storage');

const LOCK_NAME = 'mail_receiver';
const TAG = '[mail:receiver]';
const imapConfig = mailConfig.imap;

let shuttingDown = false;
let timer = null;
let currentCycle = null;
let disabledLogged = false;

const repository = new MysqlMailInboxRepository();

const runner = new MailReceiverRunner({
    repository,
    attachments: new MailAttachmentStorage(),
    createImap: () => new MailImapClient({ config: imapConfig }),
    config: imapConfig,
    limits: { maxBodyBytes: mailConfig.maxBodyBytes * 2 },
    shouldStop: () => shuttingDown,
});

async function runOnce() {
    if (!imapConfig.enabled || imapConfig.missing.length > 0) {
        if (!disabledLogged) {
            console.warn(`${TAG} recebimento desligado (MAIL_IMAP_ENABLED=false ou faltam variáveis: ${imapConfig.missing.join(', ') || '-'}). Nada será lido.`);
            disabledLogged = true;
        }
        return;
    }
    disabledLogged = false;

    const conn = await poolGlobal.getConnection();
    try {
        const [[lock]] = await conn.query('SELECT GET_LOCK(?, 0) AS ok', [LOCK_NAME]);
        if (Number(lock.ok) !== 1) {
            console.warn(`${TAG} outro processo está lendo a caixa; pulando este ciclo.`);
            return;
        }
        try {
            const r = await runner.runCycle();
            if (r.baseline) {
                console.log(`${TAG} ponto de partida anotado em ${imapConfig.mailbox}: só mensagens que chegarem daqui em diante serão copiadas.`);
            } else if (r.imported || r.duplicates) {
                console.log(`${TAG} ciclo: ${r.imported} nova(s) (${r.replies} resposta(s), ${r.bounces} devolução(ões)), ${r.duplicates} repetida(s)`
                    + `${r.pending ? '; há mais na caixa, sigo no próximo ciclo' : ''}.`);
            }
        } catch (error) {
            // Anota o erro no estado (sem avançar o ponto) e deixa o próximo ciclo tentar.
            await repository.noteRun(imapConfig.mailbox, error.message).catch(() => {});
            throw error;
        } finally {
            await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
        }
    } finally {
        conn.release();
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
    + `IMAP ${summary.host || '-'}:${summary.port}, somente leitura.`);

currentCycle = runOnce()
    .catch((error) => console.error(`${TAG} primeiro ciclo falhou:`, error.message))
    .finally(() => { currentCycle = null; });
currentCycle.then(scheduleNext);

module.exports = { runOnce, LOCK_NAME };
