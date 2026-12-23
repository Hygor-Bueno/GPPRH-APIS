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
 * Caixas por colaborador (Fase 5) — só `MAIL_ACCOUNTS_MANAGE` (TI):
 *
 * | Rota                                           | O quê                              |
 * |------------------------------------------------|------------------------------------|
 * | `GET    /mail/accounts`                         | lista (sem senha)                  |
 * | `POST   /mail/accounts`                         | cadastra (a senha entra cifrada)   |
 * | `GET    /mail/accounts/users?q=`                | busca pessoas para ligar           |
 * | `GET    /mail/accounts/users/:userId/job-title` | cargo sugerido (função no Protheus) |
 * | `GET    /mail/accounts/:id`                     | caixa + pessoas ligadas            |
 * | `PATCH  /mail/accounts/:id`                     | edita; `password` troca a senha    |
 * | `POST   /mail/accounts/:id/test`                | login SMTP + IMAP, sem enviar      |
 * | `POST   /mail/accounts/:id/activate` (deactivate) | liga/desliga a caixa             |
 * | `PUT    /mail/accounts/:id/users/:userId`       | liga pessoa (padrão, cargo, ramal) |
 * | `DELETE /mail/accounts/:id/users/:userId`       | desliga pessoa                     |
 * | `GET    /mail/accounts/:id/users/:userId/signature` | prévia da assinatura           |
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
const { CAN_USE, CAN_MANAGE_ACCOUNTS } = require('./domain/mail/mail-access.rules');
const {
    mailCreateSchema, mailParamsSchema, mailListQuerySchema,
    mailInboxQuerySchema, mailInboxAttachmentParamsSchema,
    mailAccountCreateSchema, mailAccountUpdateSchema, mailAccountUserParamsSchema,
    mailAccountLinkSchema, mailAccountUserSearchSchema, mailAccountUserIdParamsSchema, mailRecipientsQuerySchema,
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
 * @route GET /mail/recipients?q=
 * @description Sugestões para o "Para": endereços dos envios recentes da
 * própria pessoa, mais usados primeiro.
 * @access MAIL_SEND, MAIL_MANAGE
 */
router.get('/recipients',
    authMiddleware, canAny(CAN_USE), validate(mailRecipientsQuerySchema, 'query'),
    asyncHandler(controller.suggestRecipients));

/**
 * @route GET /mail/senders/:id/signature
 * @description Como a própria assinatura sai por uma caixa sua (prévia, logo
 * em `data:`). Caixa que não é da pessoa → 404.
 * @access MAIL_SEND, MAIL_MANAGE
 */
router.get('/senders/:id/signature',
    authMiddleware, canAny(CAN_USE), validate(mailParamsSchema, 'params'),
    asyncHandler(controller.senderSignature));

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

// ─── Caixas de e-mail (Fase 5) ──────────────────────────────────────────────
// Também ANTES de `/:id`; `/accounts/users` antes de `/accounts/:id`.

const manageAccounts = [authMiddleware, canAny(CAN_MANAGE_ACCOUNTS)];

router.get('/accounts', ...manageAccounts, asyncHandler(controller.listAccounts));

router.post('/accounts', ...manageAccounts, validate(mailAccountCreateSchema),
    asyncHandler(controller.createAccount));

router.get('/accounts/users', ...manageAccounts, validate(mailAccountUserSearchSchema, 'query'),
    asyncHandler(controller.searchAccountUsers));

/**
 * @route GET /mail/accounts/users/:userId/job-title
 * @description Cargo sugerido para a assinatura: função da pessoa no Protheus
 * (SRA → SRJ). Sem sugestão volta 200 com `job_title: null` e o motivo.
 */
router.get('/accounts/users/:userId/job-title', ...manageAccounts, validate(mailAccountUserIdParamsSchema, 'params'),
    asyncHandler(controller.suggestJobTitle));

router.get('/accounts/:id', ...manageAccounts, validate(mailParamsSchema, 'params'),
    asyncHandler(controller.getAccount));

router.patch('/accounts/:id', ...manageAccounts, validate(mailParamsSchema, 'params'), validate(mailAccountUpdateSchema),
    asyncHandler(controller.updateAccount));

/**
 * @route POST /mail/accounts/:id/test
 * @description Login no SMTP e no IMAP (até ~15 s cada), sem enviar. Senha
 * recusada marca a caixa como `invalid_credentials` na hora.
 */
router.post('/accounts/:id/test', ...manageAccounts, validate(mailParamsSchema, 'params'),
    asyncHandler(controller.testAccount));

router.post('/accounts/:id/activate', ...manageAccounts, validate(mailParamsSchema, 'params'),
    asyncHandler(controller.activateAccount));

router.post('/accounts/:id/deactivate', ...manageAccounts, validate(mailParamsSchema, 'params'),
    asyncHandler(controller.deactivateAccount));

/**
 * @route POST /mail/accounts/:id/system
 * @description Passa a caixa do sistema (e-mail de quem não tem caixa própria)
 * para esta. Testa o login antes (até ~30 s); recusado → 409 e nada muda.
 */
router.post('/accounts/:id/system', ...manageAccounts, validate(mailParamsSchema, 'params'),
    asyncHandler(controller.setSystemAccount));

router.put('/accounts/:id/users/:userId', ...manageAccounts, validate(mailAccountUserParamsSchema, 'params'),
    validate(mailAccountLinkSchema), asyncHandler(controller.linkAccountUser));

router.delete('/accounts/:id/users/:userId', ...manageAccounts, validate(mailAccountUserParamsSchema, 'params'),
    asyncHandler(controller.unlinkAccountUser));

router.get('/accounts/:id/users/:userId/signature', ...manageAccounts, validate(mailAccountUserParamsSchema, 'params'),
    asyncHandler(controller.previewAccountSignature));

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
