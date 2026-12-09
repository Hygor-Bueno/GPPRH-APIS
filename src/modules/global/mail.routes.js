/**
 * @fileoverview Roteador do envio de e-mail — `/api/v1/global/mail`.
 *
 * Toda rota exige sessão (`authMiddleware`) e `MAIL_SEND` ou `MAIL_MANAGE`.
 * A API só enfileira; quem envia é o worker `mail-sender`. Detalhes:
 * `docs/mail.md`.
 *
 * | Rota                         | O quê                                          |
 * |------------------------------|------------------------------------------------|
 * | `GET  /mail/settings`        | ligado?, modo de teste?, limites, saldo da hora |
 * | `POST /mail`                 | enfileira (JSON ou multipart com `attachments`) |
 * | `GET  /mail`                 | lista (`status`, `mine`, `limit`)              |
 * | `GET  /mail/:id`             | detalhe com corpo                              |
 * | `POST /mail/:id/cancel`      | cancela o que ainda está na fila               |
 * | `GET  /mail/inbox`           | recebidos (`kind`, `linked`, `limit`)          |
 * | `GET  /mail/inbox/:id`       | recebido com corpo                             |
 * | `GET  /mail/inbox/:id/attachments/:i` | anexo recebido (download)            |
 *
 * @module modules/global/mail.routes
 */

const express = require('express');
const multer = require('multer');

const controller = require('./controllers/mail.controller');
const authMiddleware = require('../../middlewares/auth.middleware');
const { asyncHandler } = require('../../middlewares/async-handler.middleware');
const { validate } = require('../../middlewares/validate.middleware');
const { canAny } = require('../../middlewares/permission.middleware');
const { withUploadLimit } = require('../../utils/file/upload-limit');
const { AppError } = require('../../errors/app.error');
const { mailConfig } = require('../../config/mail');
const { CAN_USE } = require('./domain/mail/mail-access.rules');
const {
    mailCreateSchema, mailParamsSchema, mailListQuerySchema,
    mailInboxQuerySchema, mailInboxAttachmentParamsSchema,
} = require('../../schemas/mail.schema');

const router = express.Router();

/**
 * Anexos em memória: o teto de um e-mail inteiro é `MAIL_MAX_ATTACHMENTS_MB`
 * (10 MB por padrão), então não há arquivo grande o bastante para justificar
 * disco. Cada arquivo depois passa pelo `FileService`.
 */
const attachmentUpload = withUploadLimit(multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: mailConfig.maxAttachmentBytes, files: mailConfig.maxAttachmentFiles },
}), mailConfig.maxAttachmentBytes);

/** Só lê multipart quando é multipart — JSON segue pelo `express.json`. */
function optionalAttachments(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    return attachmentUpload.array('attachments', mailConfig.maxAttachmentFiles)(req, res, (error) => {
        if (error?.code === 'LIMIT_FILE_COUNT' || error?.code === 'LIMIT_UNEXPECTED_FILE') {
            return next(new AppError(`Máximo de ${mailConfig.maxAttachmentFiles} anexos, no campo "attachments".`, 400, {
                code: 'MAIL_INVALID',
            }));
        }
        return next(error);
    });
}

/**
 * @route GET /mail/settings
 * @access MAIL_SEND, MAIL_MANAGE
 */
router.get('/settings',
    authMiddleware, canAny(CAN_USE),
    asyncHandler(controller.getSettings));

/**
 * @route POST /mail
 * @description Enfileira um e-mail. Body: `to` (obrigatório), `cc`, `bcc`,
 * `reply_to`, `subject` (obrigatório), `html` e/ou `text` (um dos dois).
 * Multipart: anexos no campo `attachments`. Responde 202 com o e-mail `queued`.
 * @access MAIL_SEND, MAIL_MANAGE
 */
router.post('/',
    authMiddleware, canAny(CAN_USE), optionalAttachments, validate(mailCreateSchema),
    asyncHandler(controller.createMail));

/**
 * @route GET /mail
 * @access MAIL_SEND (os próprios), MAIL_MANAGE (todos)
 */
router.get('/',
    authMiddleware, canAny(CAN_USE), validate(mailListQuerySchema, 'query'),
    asyncHandler(controller.listMails));

// ─── Recebidos (Fase 4) ─────────────────────────────────────────────────────
// ANTES de `/:id`: senão "inbox" cairia no parâmetro e levaria 400.

/**
 * @route GET /mail/inbox
 * @access MAIL_SEND (o que responde a envio seu), MAIL_MANAGE (tudo)
 */
router.get('/inbox',
    authMiddleware, canAny(CAN_USE), validate(mailInboxQuerySchema, 'query'),
    asyncHandler(controller.listInbox));

/**
 * @route GET /mail/inbox/:id
 * @access MAIL_SEND (o que responde a envio seu), MAIL_MANAGE (tudo)
 */
router.get('/inbox/:id',
    authMiddleware, canAny(CAN_USE), validate(mailParamsSchema, 'params'),
    asyncHandler(controller.getInbox));

/**
 * @route GET /mail/inbox/:id/attachments/:index
 * @description Sempre download (`attachment`, `nosniff`, CSP sandbox).
 * @access MAIL_SEND (o que responde a envio seu), MAIL_MANAGE (tudo)
 */
router.get('/inbox/:id/attachments/:index',
    authMiddleware, canAny(CAN_USE), validate(mailInboxAttachmentParamsSchema, 'params'),
    asyncHandler(controller.getInboxAttachment));

/**
 * @route GET /mail/:id
 * @access MAIL_SEND (o próprio), MAIL_MANAGE (qualquer um)
 */
router.get('/:id',
    authMiddleware, canAny(CAN_USE), validate(mailParamsSchema, 'params'),
    asyncHandler(controller.getMail));

/**
 * @route POST /mail/:id/cancel
 * @access MAIL_SEND (o próprio), MAIL_MANAGE (qualquer um)
 */
router.post('/:id/cancel',
    authMiddleware, canAny(CAN_USE), validate(mailParamsSchema, 'params'),
    asyncHandler(controller.cancelMail));

module.exports = router;
