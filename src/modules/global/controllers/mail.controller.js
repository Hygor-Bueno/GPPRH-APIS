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
const { respond } = require('../../../utils/respond');

const useCases = new MailQueueUseCases({
    repository: new MysqlMailQueueRepository(),
    attachments: new MailAttachmentStorage(),
    // Só valida/monta na API — nunca envia daqui.
    mailService: new MailService({ config: mailConfig }),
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

/** GET /mail/:id — detalhe com corpo. */
async function getMail(req, res) {
    return respond.ok(res, await useCases.get(Number(req.params.id), req.user));
}

/** POST /mail/:id/cancel — só o que ainda está na fila. */
async function cancelMail(req, res) {
    return respond.ok(res, await useCases.cancel(Number(req.params.id), req.user));
}

module.exports = { getSettings, createMail, listMails, getMail, cancelMail, useCases };
