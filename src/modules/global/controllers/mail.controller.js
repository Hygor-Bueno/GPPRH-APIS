'use strict';

/**
 * @fileoverview Controller do envio de e-mail (`/global/mail`).
 *
 * A API só enfileira, lista, mostra e cancela; quem envia é o worker
 * `mail-sender` (`src/workers/mail-sender.js`). Por isso `POST /mail`
 * responde **202** com o e-mail `queued` — a tela acompanha por
 * `GET /mail/:id`.
 *
 * @module modules/global/controllers/mail.controller
 */

const { mailConfig } = require('../../../config/mail');
const { MailService } = require('../../../infra/mail/mail.service');
const { MailQueueUseCases } = require('../application/mail/mail-queue.use-cases');
const { MysqlMailQueueRepository } = require('../infrastructure/mail/mysql-mail-queue.repository');
const { MailAttachmentStorage } = require('../infrastructure/mail/mail-attachment.storage');
const { MailInboxUseCases } = require('../application/mail/mail-inbox.use-cases');
const { MysqlMailInboxRepository } = require('../infrastructure/mail/mysql-mail-inbox.repository');
const { MailAccountUseCases } = require('../application/mail/mail-account.use-cases');
const { MysqlMailAccountRepository } = require('../infrastructure/mail/mysql-mail-account.repository');
const { MailCredentialsCipher } = require('../../../infra/mail/mail-credentials.cipher');
const { MailImapClient } = require('../../../infra/mail/mail-imap.client');
const { ProtheusJobTitleRepository } = require('../infrastructure/mail/protheus-job-title.repository');
const { respond } = require('../../../utils/respond');

const attachmentStorage = new MailAttachmentStorage();
const queueRepository = new MysqlMailQueueRepository();
// Só valida/monta e testa login na API — nunca envia daqui.
const mailService = new MailService({ config: mailConfig });

/** "Testar conexão": tempo curto, a requisição não pode ficar presa. */
const TEST_TIMEOUT_MS = 15_000;

const accountUseCases = new MailAccountUseCases({
    repository: new MysqlMailAccountRepository(),
    queue: queueRepository,
    cipher: new MailCredentialsCipher(mailConfig.accountsKey),
    mailService: new MailService({ config: { ...mailConfig, timeoutMs: TEST_TIMEOUT_MS } }),
    createImap: ({ address, password }) => new MailImapClient({
        config: { ...mailConfig.imap, user: address, password, timeoutMs: TEST_TIMEOUT_MS },
    }),
    config: mailConfig,
    jobTitles: new ProtheusJobTitleRepository(),
});

const inboxRepository = new MysqlMailInboxRepository();

const useCases = new MailQueueUseCases({
    inbox: inboxRepository,
    repository: queueRepository,
    attachments: attachmentStorage,
    mailService,
    config: mailConfig,
    senders: accountUseCases,
});

const inboxUseCases = new MailInboxUseCases({
    repository: inboxRepository,
    attachments: attachmentStorage,
    config: mailConfig,
});

/**
 * Lista em multipart chega como `to[]` repetido ou texto; em JSON, como array.
 * Os dois viram o que o `MailService` aceita (string ou array).
 */
function field(body, name) {
    const value = body?.[name] ?? body?.[`${name}[]`];
    return value === undefined || value === null ? undefined : value;
}

/** GET /mail/settings — ligado?, modo de teste?, limites e saldo da hora. */
async function getSettings(req, res) {
    return respond.ok(res, await useCases.getSettings(req.user));
}

/** GET /mail/recipients?q= — sugestões para o "Para" (só dos próprios envios). */
async function suggestRecipients(req, res) {
    return respond.ok(res, await useCases.recipientSuggestions(req.user, req.query.q));
}

/** GET /mail/senders/:id/signature — a própria assinatura numa caixa sua. */
async function senderSignature(req, res) {
    return respond.ok(res, await accountUseCases.ownSignaturePreview(req.user, Number(req.params.id)));
}

/**
 * POST /mail — JSON ou multipart (anexos no campo `attachments`).
 * 202 com o e-mail na fila.
 */
async function createMail(req, res) {
    const body = req.body || {};
    const mail = await useCases.enqueue({
        to: field(body, 'to'),
        cc: field(body, 'cc'),
        bcc: field(body, 'bcc'),
        reply_to: body.reply_to,
        subject: body.subject,
        html: body.html,
        text: body.text,
        account_id: body.account_id,
        reply_inbox_id: body.reply_inbox_id,
    }, req.user, req.files || []);
    return res.status(202).json({ error: false, data: mail, message: 'E-mail na fila de envio.' });
}

/** GET /mail — os próprios; com MAIL_MANAGE, todos (`?mine=1` filtra). */
async function listMails(req, res) {
    return respond.ok(res, await useCases.list(req.user, {
        status: req.query.status,
        mine: req.query.mine,
        limit: req.query.limit,
    }));
}

/**
 * GET /mail/:id — detalhe com corpo e o que chegou de volta (respostas,
 * devoluções). `get` já barrou quem não enxerga o envio.
 */
async function getMail(req, res) {
    const mail = await useCases.get(Number(req.params.id), req.user);
    mail.replies = await inboxUseCases.listForMail(mail.id, req.user);
    return respond.ok(res, mail);
}

/** GET /mail/inbox — recebidos (`kind`, `linked`, `limit`). */
async function listInbox(req, res) {
    return respond.ok(res, await inboxUseCases.list(req.user, {
        kind: req.query.kind,
        linked: req.query.linked,
        limit: req.query.limit,
    }));
}

/** GET /mail/inbox/:id — mensagem recebida com corpo. */
async function getInbox(req, res) {
    return respond.ok(res, await inboxUseCases.get(Number(req.params.id), req.user));
}

/**
 * GET /mail/inbox/:id/attachments/:index — sempre como download: anexo
 * recebido é conteúdo de fora e não pode abrir na origem do sistema.
 */
async function getInboxAttachment(req, res) {
    const file = await inboxUseCases.attachment(Number(req.params.id), Number(req.params.index), req.user);
    const ascii = file.filename.replace(/[^\x20-\x7E]+/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', file.content.length);
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    return res.end(file.content);
}

/** POST /mail/:id/cancel — só o que ainda está na fila. */
async function cancelMail(req, res) {
    return respond.ok(res, await useCases.cancel(Number(req.params.id), req.user));
}

// ─── Caixas de e-mail (Fase 5) — MAIL_ACCOUNTS_MANAGE ─────────────────────────

/** GET /mail/accounts */
async function listAccounts(req, res) {
    return respond.ok(res, await accountUseCases.list());
}

/** GET /mail/accounts/:id — com as pessoas ligadas. */
async function getAccount(req, res) {
    return respond.ok(res, await accountUseCases.get(Number(req.params.id)));
}

/** POST /mail/accounts — a senha entra aqui e nunca mais sai. */
async function createAccount(req, res) {
    return respond.created(res, await accountUseCases.create(req.body, req.user));
}

/** PATCH /mail/accounts/:id — `password` opcional (troca). */
async function updateAccount(req, res) {
    return respond.ok(res, await accountUseCases.update(Number(req.params.id), req.body, req.user));
}

/** POST /mail/accounts/:id/activate | /deactivate */
async function activateAccount(req, res) {
    return respond.ok(res, await accountUseCases.setActive(Number(req.params.id), true, req.user));
}

async function deactivateAccount(req, res) {
    return respond.ok(res, await accountUseCases.setActive(Number(req.params.id), false, req.user));
}

/** POST /mail/accounts/:id/system — passa a ser a caixa do sistema (testa o login antes). */
async function setSystemAccount(req, res) {
    return respond.ok(res, await accountUseCases.setSystem(Number(req.params.id), req.user));
}

/** POST /mail/accounts/:id/test — login no SMTP e no IMAP, sem enviar. */
async function testAccount(req, res) {
    return respond.ok(res, await accountUseCases.test(Number(req.params.id)));
}

/** GET /mail/accounts/users?q= — busca de pessoas para ligar. */
async function searchAccountUsers(req, res) {
    return respond.ok(res, await accountUseCases.searchUsers(req.query.q));
}

/** GET /mail/accounts/users/:userId/job-title — cargo sugerido (função no Protheus). */
async function suggestJobTitle(req, res) {
    return respond.ok(res, await accountUseCases.jobTitleSuggestion(Number(req.params.userId)));
}

/** PUT /mail/accounts/:id/users/:userId — liga ou atualiza (padrão, cargo, ramal). */
async function linkAccountUser(req, res) {
    return respond.ok(res, await accountUseCases.linkUser(Number(req.params.id), Number(req.params.userId), req.body, req.user));
}

/** DELETE /mail/accounts/:id/users/:userId */
async function unlinkAccountUser(req, res) {
    return respond.ok(res, await accountUseCases.unlinkUser(Number(req.params.id), Number(req.params.userId), req.user));
}

/** GET /mail/accounts/:id/users/:userId/signature — prévia da assinatura. */
async function previewAccountSignature(req, res) {
    return respond.ok(res, await accountUseCases.signaturePreview(Number(req.params.id), Number(req.params.userId)));
}

module.exports = {
    getSettings, createMail, listMails, getMail, cancelMail,
    listInbox, getInbox, getInboxAttachment,
    listAccounts, getAccount, createAccount, updateAccount, activateAccount, deactivateAccount, setSystemAccount, testAccount,
    searchAccountUsers, suggestJobTitle, linkAccountUser, suggestRecipients, senderSignature, unlinkAccountUser, previewAccountSignature,
    useCases, inboxUseCases, accountUseCases,
};
