/**
 * @fileoverview Worker da fila de e-mail (SMTP da Locaweb).
 *
 * A API só enfileira (`POST /global/mail` grava em `mail_queue`); quem entrega
 * ao SMTP é este processo, UM e-mail por vez
 * (`application/mail/mail-sender.runner`). A cada `MAIL_QUEUE_POLL_SECONDS`
 * (padrão 10s) olha a fila.
 *
 * ─── Por que processo próprio ────────────────────────────────────────────────
 * O SMTP pode levar dezenas de segundos ou cair. Na API (cluster de 2)
 * prenderia um processo que atende tela e mandaria a fila duas vezes. App PM2
 * com `instances: 1` no container interno (`ecosystem.docker.config.js`).
 *
 * ─── A trava ─────────────────────────────────────────────────────────────────
 * `GET_LOCK('mail_sender')` POR CICLO (mesmo modelo do `repp-reminder`), numa
 * conexão só dele, liberada no fim do ciclo. Como o envio só acontece com a
 * trava, qualquer `sending` encontrado no começo de um ciclo é órfão de um
 * worker que morreu — e vira `interrupted` (nunca reenviado sozinho).
 *
 * ─── Desligar ────────────────────────────────────────────────────────────────
 * No SIGTERM (deploy), espera o e-mail em andamento terminar (o timeout do
 * SMTP é `MAIL_TIMEOUT_SECONDS`, e o `kill_timeout` do PM2 é maior) e só
 * então sai. Se o PM2 matar antes, o e-mail fica `sending` e vira
 * `interrupted` no próximo ciclo.
 *
 * Com `MAIL_ENABLED` desligado o worker sobe, avisa no log e não envia nada.
 *
 * Uso: `node src/workers/mail-sender.js`
 *
 * @module workers/mail-sender
 */

'use strict';

require('dotenv').config();

const { poolGlobal } = require('../config/mysql');
const { mailConfig, describeMailConfig } = require('../config/mail');
const { MailService } = require('../infra/mail/mail.service');
const { MailSenderRunner } = require('../modules/global/application/mail/mail-sender.runner');
const { MysqlMailQueueRepository } = require('../modules/global/infrastructure/mail/mysql-mail-queue.repository');
const { MailAttachmentStorage } = require('../modules/global/infrastructure/mail/mail-attachment.storage');

const LOCK_NAME = 'mail_sender';
const TAG = '[mail:sender]';

let shuttingDown = false;
let timer = null;
let currentCycle = null;
let disabledLogged = false;

const mailService = new MailService({ config: mailConfig });

const runner = new MailSenderRunner({
    repository: new MysqlMailQueueRepository(),
    attachments: new MailAttachmentStorage(),
    mailService,
    config: mailConfig,
    shouldStop: () => shuttingDown,
});

/** Um ciclo segurando a trava. A trava do MySQL pertence à sessão: mesma conexão do GET_LOCK ao RELEASE_LOCK. */
async function runOnce() {
    if (!mailConfig.enabled || mailConfig.missing.length > 0) {
        if (!disabledLogged) {
            console.warn(`${TAG} envio desligado (MAIL_ENABLED=false ou faltam variáveis: ${mailConfig.missing.join(', ') || '-'}). Nada será enviado.`);
            disabledLogged = true;
        }
        return;
    }
    disabledLogged = false;

    const conn = await poolGlobal.getConnection();
    try {
        const [[lock]] = await conn.query('SELECT GET_LOCK(?, 0) AS ok', [LOCK_NAME]);
        if (Number(lock.ok) !== 1) {
            console.warn(`${TAG} outro processo está com a fila; pulando este ciclo.`);
            return;
        }
        try {
            const { interrupted, sent, retried, failed } = await runner.runCycle();
            // Ciclo vazio é o normal: loga só quando algo aconteceu.
            if (sent || retried || failed || interrupted) {
                console.log(`${TAG} ciclo: ${sent} enviado(s), ${retried} reagendado(s), ${failed} com falha, ${interrupted} interrompido(s).`);
            }
        } finally {
            await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
        }
    } finally {
        conn.release();
    }
}

/** `setTimeout` encadeado: um ciclo lento nunca se sobrepõe ao próximo. */
function scheduleNext() {
    if (shuttingDown) return;
    timer = setTimeout(async () => {
        currentCycle = runOnce()
            // Nunca derruba o worker: MySQL ou SMTP fora do ar se resolve sozinho.
            .catch((error) => console.error(`${TAG} ciclo falhou:`, error.message))
            .finally(() => { currentCycle = null; });
        await currentCycle;
        scheduleNext();
    }, mailConfig.pollMs);
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${TAG} ${signal} recebido; terminando o e-mail em andamento antes de sair.`);
    if (timer) clearTimeout(timer);
    if (currentCycle) await currentCycle;
    mailService.close();
    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const summary = describeMailConfig(mailConfig);
console.log(`${TAG} worker iniciado — fila a cada ${summary.pollSeconds}s, SMTP ${summary.host || '-'}:${summary.port}, `
    + `teto ${summary.maxPerHour}/h${summary.redirectTo ? `, MODO DE TESTE → ${summary.redirectTo}` : ''}.`);

currentCycle = runOnce()
    .catch((error) => console.error(`${TAG} primeiro ciclo falhou:`, error.message))
    .finally(() => { currentCycle = null; });
currentCycle.then(scheduleNext);

module.exports = { runOnce, LOCK_NAME };
