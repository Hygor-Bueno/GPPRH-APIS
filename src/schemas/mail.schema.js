/**
 * @fileoverview Schemas de validação das rotas de e-mail (`/global/mail`).
 *
 * Aqui só o formato básico. A validação de verdade (cada endereço, limites
 * de destinatários, corpo, anexos) é do `MailService.buildMessage`, chamado
 * pelo `MailQueueUseCases.enqueue` — o mesmo código que o worker usa.
 *
 * `to`, `cc` e `bcc` aceitam texto ("a@x.com, b@x.com") ou lista (JSON, ou
 * `to[]` repetido no multipart), por isso não entram aqui — a falta de
 * destinatário é recusada pelo `MailService` com `MAIL_INVALID`.
 *
 * @module schemas/mail.schema
 */

const mailCreateSchema = {
    subject:  { type: 'string', required: true, maxLength: 255 },
    html:     { type: 'string', required: false },
    text:     { type: 'string', required: false },
    reply_to: { type: 'string', required: false, maxLength: 254 },
};

const mailParamsSchema = {
    id: { type: 'string', required: true, pattern: /^\d{1,10}$/ },
};

const mailListQuerySchema = {
    status: { type: 'string', required: false, enum: ['queued', 'sending', 'sent', 'failed', 'cancelled', 'interrupted', 'bounced'] },
    mine:   { type: 'string', required: false, enum: ['0', '1', 'true', 'false'] },
    limit:  { type: 'string', required: false, pattern: /^\d{1,3}$/ },
};

const mailInboxQuerySchema = {
    kind:   { type: 'string', required: false, enum: ['reply', 'bounce', 'auto_reply', 'message'] },
    linked: { type: 'string', required: false, enum: ['0', '1', 'true', 'false'] },
    limit:  { type: 'string', required: false, pattern: /^\d{1,3}$/ },
};

const mailInboxAttachmentParamsSchema = {
    id:    { type: 'string', required: true, pattern: /^\d{1,10}$/ },
    index: { type: 'string', required: true, pattern: /^\d{1,2}$/ },
};

// ─── Caixas de e-mail (Fase 5) ──────────────────────────────────────────────
// `password` nunca sai em resposta; o resto da regra (endereço, tamanhos,
// cifra) é do `MailAccountUseCases`.

const mailAccountCreateSchema = {
    address:      { type: 'string', required: true, maxLength: 254 },
    display_name: { type: 'string', required: true, maxLength: 100 },
    password:     { type: 'string', required: true, maxLength: 200 },
    shared:       { type: 'boolean', required: false },
    phone:        { type: 'string', required: false, maxLength: 30 },
    save_to_sent: { type: 'boolean', required: false },
};

const mailAccountUpdateSchema = {
    address:      { type: 'string', required: false, maxLength: 254 },
    display_name: { type: 'string', required: false, maxLength: 100 },
    password:     { type: 'string', required: false, maxLength: 200 },
    shared:       { type: 'boolean', required: false },
    phone:        { type: 'string', required: false, maxLength: 30 },
    save_to_sent: { type: 'boolean', required: false },
};

const mailAccountUserParamsSchema = {
    id:     { type: 'string', required: true, pattern: /^\d{1,10}$/ },
    userId: { type: 'string', required: true, pattern: /^\d{1,10}$/ },
};

const mailRecipientsQuerySchema = {
    q: { type: 'string', required: false, maxLength: 254 },
};

const mailAccountUserIdParamsSchema = {
    userId: { type: 'string', required: true, pattern: /^\d{1,10}$/ },
};

const mailAccountLinkSchema = {
    is_default: { type: 'boolean', required: false },
    job_title:  { type: 'string', required: false, maxLength: 100 },
    phone:      { type: 'string', required: false, maxLength: 30 },
};

const mailAccountUserSearchSchema = {
    q: { type: 'string', required: true, maxLength: 60 },
};

module.exports = {
    mailCreateSchema, mailParamsSchema, mailListQuerySchema,
    mailInboxQuerySchema, mailInboxAttachmentParamsSchema,
    mailAccountCreateSchema, mailAccountUpdateSchema, mailAccountUserParamsSchema,
    mailAccountLinkSchema, mailAccountUserSearchSchema, mailAccountUserIdParamsSchema, mailRecipientsQuerySchema,
};
