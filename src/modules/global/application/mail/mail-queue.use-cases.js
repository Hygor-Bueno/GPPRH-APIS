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
const { sanitizeMailHtml } = require('../../../../infra/mail/mail-html');
const { canSeeInbox } = require('./mail-inbox.use-cases');
const { accountsReceivingBlockers } = require('../../../../config/mail');
const { messageIdList, normalizeMessageId } = require('../../domain/mail/mail-inbox.rules');

/** Quantos envios recentes da pessoa entram nas sugestões de destinatário. */
const SUGGESTION_WINDOW = 300;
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
 * @param {{withBody?: boolean, restricted?: boolean}} [options] `restricted`: quem vê
 *   administra os envios, mas não usa a caixa — o corpo fica de fora
 */
function toPublic(row, { withBody = false, restricted = false } = {}) {
    const view = {
        id: row.id,
        source: row.source,
        // Caixa de colaborador (Fase 5); null = caixa do sistema.
        account_id: row.account_id ?? null,
        from_address: row.from_address ?? null,
        from_name: row.from_name ?? null,
        sent_copy: row.sent_copy ?? null,
        // Resposta a um recebido (mail_inbox.id); null = e-mail novo.
        reply_inbox_id: row.reply_inbox_id ?? null,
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
        view.html = restricted ? null : row.body_html;
        view.text = restricted ? null : row.body_text;
        view.body_restricted = restricted;
        view.smtp_message_id = row.smtp_message_id;
        view.accepted = row.accepted ?? [];
        view.rejected = row.rejected ?? [];
    }
    return view;
}

const notConfigured = (missing) => new MailError('O envio de e-mail não está configurado no servidor.', {
    code: 'MAIL_CONFIG_MISSING', statusCode: 503, details: { missing },
});

class MailQueueUseCases {
    /**
     * @param {object} deps
     * @param {import('../../infrastructure/mail/mysql-mail-queue.repository').MysqlMailQueueRepository} deps.repository
     * @param {import('../../infrastructure/mail/mail-attachment.storage').MailAttachmentStorage} deps.attachments
     * @param {import('../../../../infra/mail/mail.service').MailService} deps.mailService só para validar/montar
     * @param {ReturnType<import('../../../../config/mail').loadMailConfig>} deps.config
     * @param {import('./mail-account.use-cases').MailAccountUseCases} [deps.senders] caixas por
     *   colaborador (Fase 5). Sem = tudo pela caixa do sistema.
     */
    constructor({ repository, attachments, mailService, config, senders = null, inbox = null }) {
        this.repository = repository;
        /** `mail_inbox` (só leitura): para responder um recebido. */
        this.inbox = inbox;
        this.attachments = attachments;
        this.mailService = mailService;
        this.config = config;
        this.senders = senders;
    }

    /** O que a tela precisa saber antes de montar o formulário. */
    async getSettings(user) {
        const sentByUser = await this.repository.countUserLastHour(user.id);
        const manager = canManageAll(user);
        const system = await this.systemSender();
        // "Enviar como": caixas da pessoa (Fase 5). Vazio = só a do sistema.
        const senders = this.senders ? await this.senders.sendersFor(user) : [];
        return {
            enabled: this.config.enabled && this.config.serverMissing.length === 0 && (senders.length > 0 || system.ready),
            test_mode: Boolean(this.config.redirectTo),
            // Recebimento (Fase 4) ligado? A tela "Recebidos" avisa quando não está.
            inbox_enabled: Boolean(this.config.imap?.enabled && system.readable),
            // Idem para as caixas de colaborador (as da lista `senders`).
            inbox_accounts_enabled: accountsReceivingBlockers(this.config).length === 0,
            // Para onde vai no modo de teste — só quem administra vê.
            redirect_to: manager ? (this.config.redirectTo || null) : null,
            from: system.address,
            from_name: system.name,
            max_recipients: this.config.maxRecipients,
            max_attachment_files: this.config.maxAttachmentFiles,
            max_attachments_mb: this.config.maxAttachmentBytes / 1024 / 1024,
            max_body_kb: this.config.maxBodyBytes / 1024,
            user_max_per_hour: this.config.userMaxPerHour,
            user_remaining_this_hour: Math.max(0, this.config.userMaxPerHour - sentByUser),
            can_manage_all: manager,
            senders,
        };
    }

    /**
     * A caixa do sistema: a marcada em Caixas ou, sem nenhuma, a do .env.
     * Marcada e com a senha recusada NÃO volta para o .env (`ready` false).
     *
     * @returns {Promise<{address: string|null, name: string|null, ready: boolean, readable: boolean, inBank: boolean}>}
     */
    async systemSender() {
        const account = this.senders ? await this.senders.systemMailbox() : null;
        if (account) {
            const ready = account.status === 'active';
            return {
                address: account.address, name: account.display_name, inBank: true,
                ready, readable: ready && this.config.imap?.serverMissing?.length === 0,
            };
        }
        return {
            address: this.config.from || null, name: this.config.fromName || null, inBank: false,
            ready: this.config.missing.length === 0, readable: this.config.imap?.missing?.length === 0,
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
     * @param {number|string} [input.account_id] caixa de envio (Fase 5): ausente = a
     *   padrão da pessoa; 0 = a do sistema
     * @param {{id: number, name?: string}} user quem pede (sempre da sessão)
     * @param {Array<{buffer: Buffer, originalname: string, mimetype?: string, size?: number}>} [files] anexos do multer (memória)
     * @param {{source?: string}} [options]
     */
    /**
     * Destinatários para o "Para" sugerir: os endereços dos envios recentes da
     * própria pessoa (nunca os de outra), mais usados primeiro; com `q`, os que
     * contêm o termo, e os que começam por ele na frente.
     *
     * @returns {Promise<Array<{address: string, count: number}>>}
     */
    async recipientSuggestions(user, q, limit = 8) {
        const rows = await this.repository.recentRecipients(user.id, SUGGESTION_WINDOW);
        const stats = new Map();
        rows.forEach((row, index) => {
            for (const address of [...(row.to ?? []), ...(row.cc ?? []), ...(row.bcc ?? [])]) {
                const key = String(address).toLowerCase();
                const entry = stats.get(key) ?? { address: String(address), count: 0, last: index };
                entry.count += 1;
                stats.set(key, entry);
            }
        });
        const term = String(q ?? '').trim().toLowerCase();
        const starts = (e) => (term && e.address.toLowerCase().startsWith(term) ? 1 : 0);
        return [...stats.values()]
            .filter((e) => !term || e.address.toLowerCase().includes(term))
            .sort((a, b) => starts(b) - starts(a) || b.count - a.count || a.last - b.last)
            .slice(0, limit)
            .map(({ address, count }) => ({ address, count }));
    }

    /**
     * Responder um recebido: confere que a pessoa vê a mensagem (mesma regra
     * da tela de Recebidos; senão 404) e fotografa os cabeçalhos que encadeiam
     * a resposta na conversa (In-Reply-To + References).
     *
     * @returns {Promise<{inboxId: number, inReplyTo: string|null, references: string[]}|null>}
     */
    async replyThread(replyInboxId, user) {
        if (replyInboxId === undefined || replyInboxId === null || replyInboxId === '') return null;
        const id = Number(replyInboxId);
        const missing = () => new AppError('Mensagem a responder não encontrada.', 404, { code: 'MAIL_REPLY_NOT_FOUND' });
        if (!Number.isInteger(id) || id <= 0 || !this.inbox) throw missing();
        const row = await this.inbox.findById(id, user.id);
        if (!row || !canSeeInbox(user, row)) throw missing();
        const inReplyTo = normalizeMessageId(row.message_id);
        const references = messageIdList([...(row.thread_ids ?? []), inReplyTo ?? '']);
        return { inboxId: id, inReplyTo, references };
    }

    async enqueue(input, user, files = [], { source = 'API' } = {}) {
        if (!this.config.enabled) {
            throw new MailError('O envio de e-mail está desligado no servidor.', { code: 'MAIL_DISABLED', statusCode: 503 });
        }
        if (this.config.serverMissing.length > 0) throw notConfigured(this.config.serverMissing);
        if (!SOURCE_PATTERN.test(source)) throw new AppError('Origem do e-mail inválida.', 500, { code: 'MAIL_INVALID_SOURCE' });

        const fileList = Array.isArray(files) ? files : [];
        if (fileList.length > this.config.maxAttachmentFiles) {
            throw invalidMail(`Máximo de ${this.config.maxAttachmentFiles} anexos por e-mail.`);
        }

        const bodyBytes = Buffer.byteLength(String(input?.html ?? '')) + Buffer.byteLength(String(input?.text ?? ''));
        if (bodyBytes > this.config.maxBodyBytes) {
            throw invalidMail(`O corpo do e-mail passa de ${this.config.maxBodyBytes / 1024} KB.`);
        }

        // HTML escrito na tela passa pela lista fechada de tags (mail-html). O
        // de outro módulo é nosso e vai como está. Sobrou nada visível → vale
        // o texto puro (se veio).
        const html = source === 'API' && typeof input?.html === 'string'
            ? (sanitizeMailHtml(input.html) || undefined)
            : input?.html;

        // Mesma validação do envio (endereços, assunto, corpo, limites,
        // tamanho dos anexos) — recusa aqui, com 400, o que o worker recusaria.
        const { mail, originalRecipients } = this.mailService.buildMessage({
            to: input?.to,
            cc: input?.cc,
            bcc: input?.bcc,
            replyTo: input?.reply_to,
            subject: input?.subject,
            html,
            text: input?.text,
            attachments: fileList.map((file) => ({ filename: file.originalname, content: file.buffer, contentType: file.mimetype })),
        }, { applyRedirect: false });

        const thread = source === 'API' ? await this.replyThread(input?.reply_inbox_id, user) : null;

        // Remetente: a caixa escolhida/padrão da pessoa, ou a do sistema. Só a
        // tela (source API) escolhe caixa; outros módulos saem pelo sistema.
        const sender = this.senders && source === 'API' ? await this.senders.resolveSender(user, input?.account_id) : null;

        if (!sender) {
            const system = await this.systemSender();
            if (!system.ready && !system.inBank) throw notConfigured(this.config.missing);
            // De outro módulo entra na fila e espera a senha nova; da tela, avisa quem escreve.
            if (!system.ready && source === 'API') {
                throw new AppError(`A senha da caixa do sistema (${system.address}) foi recusada pela Locaweb. A TI precisa atualizar antes de enviar.`, 409, {
                    code: 'MAIL_ACCOUNT_INVALID',
                });
            }
        }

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
            accountId: sender?.accountId ?? null,
            fromAddress: sender?.fromAddress ?? null,
            fromName: sender?.fromName ?? null,
            // Dados da assinatura no momento do pedido (o worker monta o HTML).
            signature: sender?.signature ?? null,
            replyInboxId: thread?.inboxId ?? null,
            inReplyTo: thread?.inReplyTo ?? null,
            references: thread?.references ?? [],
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
        return toPublic(row, { withBody: true, restricted: await this.isBodyRestricted(row, user) });
    }

    /**
     * O corpo de uma resposta cita a mensagem que chegou. Se ela (ou o próprio
     * envio) é de uma caixa de colaborador, `MAIL_MANAGE` e dono veem o envio,
     * mas não o corpo: o conteúdo da caixa é só de quem está ligado a ela. Na
     * dúvida (mensagem original não encontrada), não mostra.
     */
    async isBodyRestricted(row, user) {
        if (Number(row.requested_by) === Number(user.id)) return false;
        if (row.account_id != null && !(await this.senders?.isLinked(row.account_id, user.id))) return true;
        if (row.reply_inbox_id == null) return false;
        const original = await this.inbox?.findById(row.reply_inbox_id, user.id);
        return !original || !canSeeInbox(user, original);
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
