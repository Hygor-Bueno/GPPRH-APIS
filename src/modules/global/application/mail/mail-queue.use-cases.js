'use strict';

/**
 * @fileoverview Casos de uso da fila de e-mail no lado da API.
 *
 * A API só **enfileira**, lista, mostra e cancela. Quem entrega ao SMTP é o
 * worker `mail-sender` (`mail-sender.runner`), UM e-mail por vez — nunca
 * mandar e-mail dentro da requisição (cluster de 2, SMTP lento).
 *
 * Outros módulos que queiram mandar e-mail chamam `enqueue` com o próprio
 * `source` (ex.: `'ACPP'`), e não o `MailService` direto.
 *
 * Regras de visibilidade: `domain/mail/mail-access.rules`.
 *
 * @module modules/global/application/mail/mail-queue.use-cases
 */

const { AppError } = require('../../../../errors/app.error');
const { MailError, invalidMail } = require('../../../../infra/mail/mail.errors');
const { canManageAll, canSee } = require('../../domain/mail/mail-access.rules');

const STATUSES = Object.freeze(['queued', 'sending', 'sent', 'failed', 'cancelled', 'interrupted', 'bounced']);
const SOURCE_PATTERN = /^[A-Z][A-Z0-9_]{1,29}$/;

const notFound = () => new AppError('E-mail não encontrado.', 404, { code: 'MAIL_NOT_FOUND' });

/** Nome de quem pediu, para a lista ("enviado por"). */
function userName(user) {
    return String(user?.name || user?.username || `usuário ${user?.id}`).trim();
}

/**
 * O que a tela vê. `error_detail` (técnico) nunca sai; corpo só no detalhe.
 *
 * @param {object} row linha do repositório
 * @param {{withBody?: boolean}} [options]
 */
function toPublic(row, { withBody = false } = {}) {
    const view = {
        id: row.id,
        source: row.source,
        requested_by: row.requested_by,
        requested_by_name: row.requested_by_name,
        to: row.to_addresses,
        cc: row.cc_addresses,
        bcc: row.bcc_addresses,
        subject: row.subject,
        attachments: (row.attachments || []).map(({ filename, size, content_type }) => ({ filename, size, content_type })),
        status: row.status,
        attempts: row.attempts,
        max_attempts: row.max_attempts,
        message: row.message,
        error_code: row.error_code,
        redirected_to: row.redirected_to,
        next_attempt_at: row.status === 'queued' ? row.next_attempt_at : null,
        created_at: row.created_at,
        sent_at: row.sent_at,
        finished_at: row.finished_at,
        replied_at: row.replied_at ?? null,
        bounced_at: row.bounced_at ?? null,
        can_cancel: row.status === 'queued',
    };
    if (withBody) {
        view.reply_to = row.reply_to;
        view.html = row.body_html;
        view.text = row.body_text;
        view.smtp_message_id = row.smtp_message_id;
        view.accepted = row.accepted ?? [];
        view.rejected = row.rejected ?? [];
    }
    return view;
}

class MailQueueUseCases {
    /**
     * @param {object} deps
     * @param {import('../../infrastructure/mail/mysql-mail-queue.repository').MysqlMailQueueRepository} deps.repository
     * @param {import('../../infrastructure/mail/mail-attachment.storage').MailAttachmentStorage} deps.attachments
     * @param {import('../../../../infra/mail/mail.service').MailService} deps.mailService só para validar/montar
     * @param {ReturnType<import('../../../../config/mail').loadMailConfig>} deps.config
     */
    constructor({ repository, attachments, mailService, config }) {
        this.repository = repository;
        this.attachments = attachments;
        this.mailService = mailService;
        this.config = config;
    }

    /** O que a tela precisa saber antes de montar o formulário. */
    async getSettings(user) {
        const sentByUser = await this.repository.countUserLastHour(user.id);
        const manager = canManageAll(user);
        return {
            enabled: this.config.enabled && this.config.missing.length === 0,
            test_mode: Boolean(this.config.redirectTo),
            // Recebimento (Fase 4) ligado? A tela "Recebidos" avisa quando não está.
            inbox_enabled: Boolean(this.config.imap?.enabled && !this.config.imap?.missing?.length),
            // Para onde vai no modo de teste — só quem administra vê.
            redirect_to: manager ? (this.config.redirectTo || null) : null,
            from: this.config.from || null,
            from_name: this.config.fromName || null,
            max_recipients: this.config.maxRecipients,
            max_attachment_files: this.config.maxAttachmentFiles,
            max_attachments_mb: this.config.maxAttachmentBytes / 1024 / 1024,
            max_body_kb: this.config.maxBodyBytes / 1024,
            user_max_per_hour: this.config.userMaxPerHour,
            user_remaining_this_hour: Math.max(0, this.config.userMaxPerHour - sentByUser),
            can_manage_all: manager,
        };
    }

    /**
     * Valida, guarda os anexos e enfileira.
     *
     * @param {object} input
     * @param {string|string[]} input.to
     * @param {string|string[]} [input.cc]
     * @param {string|string[]} [input.bcc]
     * @param {string} [input.reply_to]
     * @param {string} input.subject
     * @param {string} [input.html]
     * @param {string} [input.text]
     * @param {{id: number, name?: string}} user quem pede (sempre da sessão)
     * @param {Array<{buffer: Buffer, originalname: string, mimetype?: string, size?: number}>} [files] anexos do multer (memória)
     * @param {{source?: string}} [options]
     */
    async enqueue(input, user, files = [], { source = 'API' } = {}) {
        if (!this.config.enabled) {
            throw new MailError('O envio de e-mail está desligado no servidor.', { code: 'MAIL_DISABLED', statusCode: 503 });
        }
        if (this.config.missing.length > 0) {
            throw new MailError('O envio de e-mail não está configurado no servidor.', {
                code: 'MAIL_CONFIG_MISSING', statusCode: 503, details: { missing: this.config.missing },
            });
        }
        if (!SOURCE_PATTERN.test(source)) throw new AppError('Origem do e-mail inválida.', 500, { code: 'MAIL_INVALID_SOURCE' });

        const fileList = Array.isArray(files) ? files : [];
        if (fileList.length > this.config.maxAttachmentFiles) {
            throw invalidMail(`Máximo de ${this.config.maxAttachmentFiles} anexos por e-mail.`);
        }

        const bodyBytes = Buffer.byteLength(String(input?.html ?? '')) + Buffer.byteLength(String(input?.text ?? ''));
        if (bodyBytes > this.config.maxBodyBytes) {
            throw invalidMail(`O corpo do e-mail passa de ${this.config.maxBodyBytes / 1024} KB.`);
        }

        // Mesma validação do envio (endereços, assunto, corpo, limites,
        // tamanho dos anexos) — recusa aqui, com 400, o que o worker recusaria.
        const { mail, originalRecipients } = this.mailService.buildMessage({
            to: input?.to,
            cc: input?.cc,
            bcc: input?.bcc,
            replyTo: input?.reply_to,
            subject: input?.subject,
            html: input?.html,
            text: input?.text,
            attachments: fileList.map((file) => ({ filename: file.originalname, content: file.buffer, contentType: file.mimetype })),
        }, { applyRedirect: false });

        const sentByUser = await this.repository.countUserLastHour(user.id);
        if (sentByUser >= this.config.userMaxPerHour) {
            throw new AppError(`Você já enviou ${sentByUser} e-mails na última hora. O limite é ${this.config.userMaxPerHour}.`, 429, {
                code: 'MAIL_USER_RATE_LIMIT',
            });
        }

        // Anexo vai para o `_files` antes da linha da fila: o worker só
        // conhece o anexo pelo `file_id`.
        const attachments = [];
        for (const file of fileList) {
            attachments.push(await this.attachments.save(file, user.id));
        }

        const replyTo = Array.isArray(mail.replyTo) ? mail.replyTo[0] : null;
        const id = await this.repository.create({
            source,
            requestedBy: user.id,
            requestedByName: userName(user),
            to: originalRecipients.to,
            cc: originalRecipients.cc,
            bcc: originalRecipients.bcc,
            // Só o que veio do pedido; o padrão do servidor o worker aplica.
            replyTo: input?.reply_to ? replyTo : null,
            subject: mail.subject,
            html: mail.html,
            text: mail.text,
            attachments,
            maxAttempts: this.config.maxAttempts,
            message: 'Na fila.',
        });

        return toPublic(await this.repository.findById(id));
    }

    /**
     * Lista os envios. Quem administra vê todos (`mine=1` restringe aos
     * próprios); os demais, só os próprios.
     *
     * @param {{id: number, permissions?: string[]}} user
     * @param {{status?: string, mine?: boolean|string, limit?: number}} [filter]
     */
    async list(user, filter = {}) {
        const status = filter.status ? String(filter.status) : null;
        if (status && !STATUSES.includes(status)) {
            throw new AppError(`Status inválido. Use: ${STATUSES.join(', ')}.`, 400, { code: 'MAIL_INVALID_STATUS' });
        }
        const onlyMine = !canManageAll(user) || filter.mine === true || filter.mine === '1' || filter.mine === 'true';
        const requested = Number(filter.limit);
        const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, this.config.listLimit) : this.config.listLimit;

        const rows = await this.repository.list({ userId: onlyMine ? user.id : null, status, limit });
        return rows.map((row) => toPublic(row));
    }

    /** Detalhe com corpo. Envio de outra pessoa responde 404, não 403. */
    async get(id, user) {
        const row = await this.repository.findById(id);
        if (!row || !canSee(user, row)) throw notFound();
        return toPublic(row, { withBody: true });
    }

    /** Cancela o que ainda não saiu (inclusive o que espera nova tentativa). */
    async cancel(id, user) {
        const row = await this.repository.findById(id);
        if (!row || !canSee(user, row)) throw notFound();

        if (row.status !== 'queued') {
            throw new AppError('Só dá para cancelar e-mail que ainda está na fila.', 409, {
                code: 'MAIL_NOT_CANCELLABLE', details: { status: row.status },
            });
        }

        const ok = await this.repository.cancel(id, `Cancelado por ${userName(user)}.`);
        if (!ok) {
            // O worker pegou entre a leitura e o UPDATE.
            throw new AppError('O e-mail começou a ser enviado e não pode mais ser cancelado.', 409, { code: 'MAIL_NOT_CANCELLABLE' });
        }
        return toPublic(await this.repository.findById(id));
    }
}

module.exports = { MailQueueUseCases, toPublic, STATUSES };
