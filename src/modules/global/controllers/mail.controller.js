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
const { respond } = require('../../../utils/respond');

const attachmentStorage = new MailAttachmentStorage();

const useCases = new MailQueueUseCases({
    repository: new MysqlMailQueueRepository(),
    attachments: attachmentStorage,
    // Só valida/monta na API — nunca envia daqui.
    mailService: new MailService({ config: mailConfig }),
    config: mailConfig,
});

const inboxUseCases = new MailInboxUseCases({
    repository: new MysqlMailInboxRepository(),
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
    mail.replies = await inboxUseCases.listForMail(mail.id);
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

module.exports = {
    getSettings, createMail, listMails, getMail, cancelMail,
    listInbox, getInbox, getInboxAttachment,
    useCases, inboxUseCases,
};
