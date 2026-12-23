'use strict';

/**
 * @fileoverview Casos de uso dos e-mails RECEBIDOS, no lado da API (só
 * leitura). Quem grava é o worker `mail-receiver`.
 *
 * ─── Quem vê ─────────────────────────────────────────────────────────────────
 * Caixa do SISTEMA:
 * - `MAIL_MANAGE` / dono: tudo o que chegou na caixa.
 * - `MAIL_SEND`: só o que se refere a um envio SEU (resposta, devolução,
 *   resposta automática). Mensagem solta na caixa não é de ninguém em
 *   particular — fica para quem administra.
 * Caixa de COLABORADOR (`account_id`): só quem está ligado a ela, sem exceção
 * para `MAIL_MANAGE` nem dono (decisão de 23/12/2026, LGPD: é a correspondência
 * da pessoa). Desligou da caixa, deixou de ver.
 * Caixa do sistema cadastrada TAMBÉM em Caixas: vale a regra da caixa de
 * colaborador, e quem enviou pelo sistema continua vendo a resposta ao envio seu.
 * Fora do alcance responde 404, como na fila (não confirma que existe).
 *
 * ─── Conteúdo de fora ────────────────────────────────────────────────────────
 * O HTML recebido sai como veio; quem exibe (o front) o isola. O anexo sai
 * por rota própria, sempre como download (`Content-Disposition: attachment`
 * e `nosniff`) — nunca aberto na origem do sistema.
 *
 * @module modules/global/application/mail/mail-inbox.use-cases
 */

const { AppError } = require('../../../../errors/app.error');
const { canManageAll } = require('../../domain/mail/mail-access.rules');
const { KINDS } = require('../../domain/mail/mail-inbox.rules');

const notFound = () => new AppError('Mensagem não encontrada.', 404, { code: 'MAIL_INBOX_NOT_FOUND' });

/** Tipos que o navegador pode receber com o tipo real (o front só baixa ou mostra no visualizador). */
const SAFE_DOWNLOAD_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv']);

/** Teto de uma consulta: a tela pede mais, em passos, para ver as antigas. */
const MAX_LIST = 500;

function canSeeInbox(user, row) {
    if (row.account_id != null) return row.viewer_linked === true || row.viewer_requested === true;
    return canManageAll(user) || (row.related_requested_by != null && Number(row.related_requested_by) === Number(user?.id));
}

/**
 * O que a tela vê de uma mensagem recebida.
 *
 * @param {object} row
 * @param {{withBody?: boolean}} [options]
 */
function toPublicInbox(row, { withBody = false } = {}) {
    const view = {
        id: row.id,
        // Caixa de colaborador em que chegou; null = caixa do sistema.
        account: row.account_id == null ? null : {
            id: row.account_id, address: row.account_address ?? null, display_name: row.account_name ?? null,
        },
        kind: row.kind,
        related_mail_id: row.related_mail_id,
        related_subject: row.related_subject ?? null,
        from_address: row.from_address,
        from_name: row.from_name,
        to: row.to_addresses,
        cc: row.cc_addresses,
        subject: row.subject,
        received_at: row.received_at,
        sent_at: row.sent_at,
        size: row.size,
        truncated: row.truncated,
        note: row.parse_error ?? null,
        bounce: row.bounce,
        // Índice = posição na lista; é o que a rota do anexo recebe.
        attachments: (row.attachments || []).map((a, index) => ({
            index,
            filename: a.filename,
            size: a.size,
            content_type: a.content_type,
            inline: Boolean(a.inline),
            // O HTML cita a imagem embutida por `cid:` (logo da assinatura);
            // a tela troca pela imagem guardada. Só texto simples passa.
            cid: typeof a.cid === 'string' && /^[\x21-\x7e]{1,200}$/.test(a.cid) ? a.cid : null,
            available: Boolean(a.file_id),
            skipped: a.skipped ?? null,
        })),
    };
    if (withBody) {
        view.reply_to = row.reply_to ?? null;
        view.message_id = row.message_id ?? null;
        view.text = row.body_text ?? null;
        view.html = row.body_html ?? null;
    }
    return view;
}

class MailInboxUseCases {
    /**
     * @param {object} deps
     * @param {import('../../infrastructure/mail/mysql-mail-inbox.repository').MysqlMailInboxRepository} deps.repository
     * @param {{load: Function}} deps.attachments
     * @param {{listLimit: number}} deps.config
     */
    constructor({ repository, attachments, config }) {
        this.repository = repository;
        this.attachments = attachments;
        this.config = config;
    }

    /**
     * @param {{id: number, permissions?: string[]}} user
     * @param {{kind?: string, linked?: string|boolean, limit?: string|number}} [filter]
     */
    async list(user, filter = {}) {
        const kind = filter.kind ? String(filter.kind) : null;
        if (kind && !KINDS.includes(kind)) {
            throw new AppError(`Tipo inválido. Use: ${KINDS.join(', ')}.`, 400, { code: 'MAIL_INBOX_INVALID_KIND' });
        }
        const linkedOnly = filter.linked === true || filter.linked === '1' || filter.linked === 'true';
        const requested = Number(filter.limit);
        const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_LIST) : this.config.listLimit;

        const rows = await this.repository.list({
            userId: user.id,
            manageAll: canManageAll(user),
            kind,
            linkedOnly,
            limit,
        });
        return rows.map((row) => toPublicInbox(row));
    }

    async get(id, user) {
        const row = await this.repository.findById(id, user.id);
        if (!row || !canSeeInbox(user, row)) throw notFound();
        return toPublicInbox(row, { withBody: true });
    }

    /**
     * Mensagens ligadas a um envio — para o detalhe em "Envios". Quem chama
     * já conferiu que a pessoa enxerga o envio; a resposta que chegou na caixa
     * de um colaborador continua só dele.
     */
    async listForMail(mailId, user) {
        return this.repository.listForMail(mailId, user.id);
    }

    /**
     * @returns {Promise<{filename: string, contentType: string, content: Buffer}>}
     */
    async attachment(id, index, user) {
        const row = await this.repository.findById(id, user.id);
        if (!row || !canSeeInbox(user, row)) throw notFound();
        const item = (row.attachments || [])[index];
        if (!item) throw new AppError('Anexo não encontrado.', 404, { code: 'MAIL_INBOX_ATTACHMENT_NOT_FOUND' });
        if (!item.file_id) {
            throw new AppError(item.skipped ? `Este anexo não foi guardado: ${item.skipped}` : 'Este anexo não foi guardado.', 409, {
                code: 'MAIL_INBOX_ATTACHMENT_SKIPPED',
            });
        }
        const loaded = await this.attachments.load({ file_id: item.file_id, filename: item.filename, content_type: item.content_type });
        const type = String(item.content_type || '').toLowerCase();
        return {
            filename: item.filename,
            contentType: SAFE_DOWNLOAD_TYPES.has(type) ? type : 'application/octet-stream',
            content: loaded.content,
        };
    }
}

module.exports = { MailInboxUseCases, toPublicInbox, canSeeInbox, MAX_LIST };
