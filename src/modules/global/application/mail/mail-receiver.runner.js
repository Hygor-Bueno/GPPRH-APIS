'use strict';

/**
 * @fileoverview Um ciclo do recebimento: lê as mensagens novas da caixa e
 * grava em `mail_inbox`, ligando respostas e devoluções aos nossos envios.
 *
 * ─── Só daqui para frente ────────────────────────────────────────────────────
 * Na primeira vez (ou se o servidor trocar o UIDVALIDITY da pasta, o que
 * invalida todos os UIDs) o worker só ANOTA onde a caixa está e não importa
 * nada: ligar o recebimento não despeja o histórico da caixa no banco.
 *
 * Exceção: com `config.firstRunDays` (caixas de colaborador), o primeiro ponto
 * fica antes das mensagens dos últimos N dias, e elas entram nos ciclos
 * seguintes. Vale só na primeira vez; troca de UIDVALIDITY nunca reimporta.
 *
 * ─── Sem perder, sem duplicar ────────────────────────────────────────────────
 * O ponto de parada (`last_uid`) é salvo depois de CADA mensagem. Se o worker
 * morrer no meio, a próxima rodada recomeça da mensagem seguinte à última
 * salva; se ela já tinha sido gravada, a chave única (caixa, UIDVALIDITY,
 * UID) ignora a repetição. Mensagem que não dá para ler (MIME quebrado) é
 * gravada só com o que deu e o motivo — nunca trava a fila das seguintes.
 * Erro de banco interrompe o ciclo SEM avançar o ponto: tenta de novo depois.
 *
 * @module modules/global/application/mail/mail-receiver.runner
 */

const rules = require('../../domain/mail/mail-inbox.rules');
const { parseInboundMessage } = require('../../../../infra/mail/mail-inbox.parser');

/** Anexos por mensagem guardados no `_files` — o resto fica listado como não guardado. */
const MAX_ATTACHMENTS_PER_MESSAGE = 20;

class MailReceiverRunner {
    /**
     * @param {object} deps
     * @param {import('../../infrastructure/mail/mysql-mail-inbox.repository').MysqlMailInboxRepository} deps.repository
     * @param {{save: Function}} deps.attachments storage de anexos (FileService, módulo MAIL)
     * @param {() => import('../../../../infra/mail/mail-imap.client').MailImapClient} deps.createImap
     * @param {ReturnType<import('../../../../config/mail').loadMailConfig>['imap'] & {
     *   accountId?: number, mailboxKey?: string, stateKey?: string, firstRunDays?: number}} deps.config
     *   `accountId`: caixa de colaborador (ausente = a do sistema). `mailboxKey`:
     *   como a caixa é gravada — todas têm a pasta INBOX, e o UID só é único
     *   dentro de cada uma. `stateKey`: onde o ponto de leitura é guardado, se
     *   não for a própria `mailboxKey`.
     * @param {{maxBodyBytes: number}} deps.limits
     * @param {{log: Function, warn: Function}} [deps.logger]
     * @param {() => boolean} [deps.shouldStop]
     * @param {typeof parseInboundMessage} [deps.parse]
     */
    constructor({ repository, attachments, createImap, config, limits, logger = console, shouldStop = () => false, parse = parseInboundMessage }) {
        this.repository = repository;
        this.attachments = attachments;
        this.createImap = createImap;
        this.config = config;
        this.limits = limits;
        this.logger = logger;
        this.shouldStop = shouldStop;
        this.parse = parse;
    }

    /**
     * @returns {Promise<{baseline: boolean, imported: number, replies: number, bounces: number, duplicates: number, pending: boolean}>}
     */
    async runCycle() {
        const mailbox = this.config.mailboxKey ?? this.config.mailbox;
        const stateKey = this.config.stateKey ?? mailbox;
        const result = { baseline: false, imported: 0, replies: 0, bounces: 0, duplicates: 0, pending: false };
        const imap = this.createImap();

        try {
            await imap.connect();
            const box = await imap.openReadOnly(this.config.mailbox);
            const state = await this.repository.getState(stateKey);

            if (!state || state.uidValidity !== box.uidValidity) {
                const lastUid = state ? currentPoint(box) : await this.startingPoint(imap, box);
                await this.repository.saveState(stateKey, { uidValidity: box.uidValidity, lastUid });
                if (state) {
                    this.logger.warn(`[mail:receiver] UIDVALIDITY de ${stateKey} mudou (${state.uidValidity} → ${box.uidValidity}); `
                        + 'recomeçando do ponto atual da caixa, sem reimportar.');
                }
                result.baseline = true;
                return result;
            }

            const uids = await imap.listUidsAfter(state.lastUid, this.config.batch);
            result.pending = uids.length === this.config.batch;
            let lastUid = state.lastUid;

            for (const uid of uids) {
                if (this.shouldStop()) break;
                const outcome = await this.processOne(imap, mailbox, box.uidValidity, uid);
                lastUid = uid;
                await this.repository.saveState(stateKey, { uidValidity: box.uidValidity, lastUid });
                if (outcome === 'duplicate') result.duplicates += 1;
                else if (outcome) {
                    result.imported += 1;
                    if (outcome === 'reply') result.replies += 1;
                    if (outcome === 'bounce') result.bounces += 1;
                }
            }
            if (!uids.length) await this.repository.noteRun(stateKey, null);
            return result;
        } finally {
            await imap.close();
        }
    }

    /** Primeiro ponto da caixa: o atual ou, com `firstRunDays`, antes das mensagens recentes. */
    async startingPoint(imap, box) {
        const days = this.config.firstRunDays;
        if (!days) return currentPoint(box);
        const firstUid = await imap.firstUidSince(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
        return firstUid === null ? currentPoint(box) : Math.max(0, firstUid - 1);
    }

    /**
     * @returns {Promise<'reply'|'bounce'|'auto_reply'|'message'|'duplicate'|null>} null = sumiu da caixa entre a busca e a leitura
     */
    async processOne(imap, mailbox, uidValidity, uid) {
        if (await this.repository.exists(mailbox, uidValidity, uid)) return 'duplicate';
        const fetched = await imap.fetchMessage(uid, this.config.maxMessageBytes);
        if (!fetched) return null;

        const truncated = !fetched.source;
        let parsed;
        let parseError = null;
        try {
            const source = fetched.source ?? await headersOnly(imap, uid);
            parsed = await this.parse(source, { maxBodyBytes: this.limits.maxBodyBytes });
        } catch (error) {
            parseError = `Não foi possível ler a mensagem: ${String(error?.message ?? error).slice(0, 300)}`;
            parsed = emptyParsed();
        }
        if (truncated) {
            parsed.text = null;
            parsed.html = null;
            parsed.attachments = [];
        }

        const candidates = parsed.kind === 'bounce'
            ? [parsed.bounce?.originalMessageId, ...parsed.threadIds].filter(Boolean)
            : parsed.threadIds;
        const related = await this.repository.findRelatedMail([...new Set(candidates)]);

        // "RE:" de uma conversa que não é nossa é só uma mensagem.
        const kind = parsed.kind === 'reply' && !related ? 'message' : parsed.kind;

        const attachments = await this.storeAttachments(parsed.attachments, related?.requestedBy ?? this.config.filesUserId);

        const id = await this.repository.insert({
            accountId: this.config.accountId ?? null,
            mailbox,
            uidValidity,
            uid,
            messageId: parsed.messageId,
            inReplyTo: parsed.inReplyTo,
            threadIds: parsed.threadIds,
            kind,
            relatedMailId: related?.id ?? null,
            fromAddress: parsed.fromAddress,
            fromName: parsed.fromName,
            to: parsed.to,
            cc: parsed.cc,
            replyTo: parsed.replyTo,
            subject: parsed.subject,
            sentAt: parsed.date,
            receivedAt: fetched.internalDate,
            size: fetched.size,
            truncated,
            text: parsed.text,
            html: parsed.html,
            attachments,
            bounce: parsed.bounce ? {
                original_message_id: parsed.bounce.originalMessageId,
                recipients: parsed.bounce.recipients,
                status: parsed.bounce.status,
                diagnostic: parsed.bounce.diagnostic,
            } : null,
            parseError: parseError ?? (truncated ? `Mensagem de ${Math.round(fetched.size / 1024 / 1024)} MB, acima do teto: guardado só o cabeçalho.` : null),
        });
        if (id === null) return 'duplicate';

        if (related && kind === 'reply') await this.repository.markReplied(related.id, fetched.internalDate);
        if (related && kind === 'bounce') await this.repository.markBounced(related.id, rules.bounceMessage(parsed.bounce));
        return kind;
    }

    /**
     * Cada anexo vai ao `FileService` (as mesmas validações de tipo, conteúdo
     * e tamanho do resto do sistema). Recusado não derruba a mensagem: fica na
     * lista com o motivo, para quem abrir saber que existia.
     */
    async storeAttachments(list, ownerId) {
        const out = [];
        for (const [index, item] of list.entries()) {
            const base = {
                file_id: null,
                filename: item.filename,
                size: item.size,
                content_type: item.contentType,
                inline: Boolean(item.inline),
                cid: item.cid ?? null,
            };
            if (index >= MAX_ATTACHMENTS_PER_MESSAGE) {
                out.push({ ...base, skipped: `Acima de ${MAX_ATTACHMENTS_PER_MESSAGE} anexos por mensagem.` });
                continue;
            }
            if (!ownerId) {
                out.push({ ...base, skipped: 'Mensagem sem envio relacionado e MAIL_IMAP_FILES_USER_ID não configurado.' });
                continue;
            }
            try {
                const saved = await this.attachments.save({
                    buffer: item.content,
                    originalname: item.filename,
                    mimetype: item.contentType,
                    size: item.size,
                }, ownerId);
                out.push({ ...base, file_id: saved.file_id, size: saved.size });
            } catch (error) {
                out.push({ ...base, skipped: String(error?.message ?? 'Arquivo recusado.').slice(0, 200) });
            }
        }
        return out;
    }
}

/** Último UID que a caixa já deu: daqui para a frente é tudo novo. */
const currentPoint = (box) => Math.max(0, box.uidNext - 1);

/** Mensagem acima do teto: só o cabeçalho, para lista e vínculo. */
async function headersOnly(imap, uid) {
    const headers = await imap.fetchHeaders(uid);
    if (!headers) throw new Error('cabeçalho indisponível');
    return Buffer.concat([Buffer.isBuffer(headers) ? headers : Buffer.from(String(headers)), Buffer.from('\r\n\r\n')]);
}

function emptyParsed() {
    return {
        messageId: null, inReplyTo: null, threadIds: [], fromAddress: null, fromName: null,
        to: [], cc: [], replyTo: null, subject: '', date: null, text: null, html: null,
        kind: 'message', bounce: null, attachments: [],
    };
}

module.exports = { MailReceiverRunner, MAX_ATTACHMENTS_PER_MESSAGE };
