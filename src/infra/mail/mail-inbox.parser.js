'use strict';

/**
 * @fileoverview Mensagem bruta (RFC 822) → registro do `mail_inbox`.
 *
 * Usa o `mailparser` (mesma família do nodemailer) e entrega um objeto plano,
 * já classificado pelas regras de `domain/mail/mail-inbox.rules`.
 *
 * Tudo aqui é CONTEÚDO DE FORA, não confiável: o HTML é guardado como veio e
 * só é exibido isolado (iframe com sandbox e sem carregar nada externo — ver o
 * front); nada daqui é interpretado pelo servidor além do texto dos
 * cabeçalhos.
 *
 * @module infra/mail/mail-inbox.parser
 */

const { simpleParser } = require('mailparser');

const rules = require('../../modules/global/domain/mail/mail-inbox.rules');

/** Partes de um aviso de entrega que são relatório, não anexo de verdade. */
const REPORT_PARTS = new Set(['message/delivery-status', 'message/rfc822', 'text/rfc822-headers', 'message/rfc822-headers', 'message/global-delivery-status', 'message/global-headers']);

/** Corta texto em bytes UTF-8 sem partir caractere. */
function clip(text, maxBytes) {
    if (typeof text !== 'string' || !text) return null;
    const buffer = Buffer.from(text, 'utf8');
    if (buffer.length <= maxBytes) return text;
    return buffer.subarray(0, maxBytes).toString('utf8').replace(/�+$/, '');
}

/**
 * Texto de um HTML, só para a prévia da lista e para busca — nunca para
 * exibir como HTML. Mensagem só com HTML (comum no Outlook) ficaria sem prévia.
 */
function htmlToPlain(html) {
    return html
        .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n\n')
        .trim();
}

/** `{ value: [{address, name}] }` do mailparser → lista de endereços. */
function addresses(field) {
    const groups = Array.isArray(field) ? field : field ? [field] : [];
    const out = [];
    for (const group of groups) {
        for (const item of group?.value ?? []) {
            if (item?.address) out.push(String(item.address).toLowerCase());
            // Grupo ("Equipe: a@x, b@y;") vem aninhado.
            for (const inner of item?.group ?? []) {
                if (inner?.address) out.push(String(inner.address).toLowerCase());
            }
        }
    }
    return [...new Set(out)].slice(0, 200);
}

function headerText(headers, name) {
    const value = headers?.get?.(name);
    if (value == null) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && 'value' in value) return String(value.value);
    return String(value);
}

/**
 * @param {Buffer|string} source mensagem bruta
 * @param {{maxBodyBytes?: number}} [options]
 * @returns {Promise<{
 *   messageId: string|null, inReplyTo: string|null, threadIds: string[],
 *   fromAddress: string|null, fromName: string|null, to: string[], cc: string[], replyTo: string|null,
 *   subject: string, date: Date|null, text: string|null, html: string|null,
 *   kind: 'reply'|'bounce'|'auto_reply'|'message',
 *   bounce: ({originalMessageId: string|null, recipients: string[], status: string|null, diagnostic: string|null})|null,
 *   attachments: {filename: string, contentType: string, size: number, content: Buffer, inline: boolean, cid: string|null}[]
 * }>}
 */
async function parseInboundMessage(source, { maxBodyBytes = 1024 * 1024 } = {}) {
    const parsed = await simpleParser(source, {
        // Não transforma nada em HTML nem cria links: guardamos o que veio.
        skipHtmlToText: false,
        skipTextToHtml: true,
        skipTextLinks: true,
        skipImageLinks: true,
    });

    const contentType = parsed.headers?.get?.('content-type');
    const fromList = parsed.from?.value ?? [];
    const from = fromList[0] ?? null;
    const subject = String(parsed.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
    const threadIds = rules.threadIds({ inReplyTo: parsed.inReplyTo, references: parsed.references });

    const kind = rules.classify({
        fromAddress: from?.address ?? null,
        subject,
        contentType: contentType?.value ?? null,
        reportType: contentType?.params?.['report-type'] ?? null,
        autoSubmitted: headerText(parsed.headers, 'auto-submitted'),
        autoReplyHeader: Boolean(parsed.headers?.has?.('x-autoreply') || parsed.headers?.has?.('x-autorespond')),
        threadIds,
    });

    const reportTexts = [];
    const attachments = [];
    for (const part of parsed.attachments ?? []) {
        const type = String(part.contentType ?? 'application/octet-stream').toLowerCase();
        // No aviso de entrega, relatório e cópia do original não são anexo de ninguém.
        if (kind === 'bounce' && REPORT_PARTS.has(type)) {
            if (Buffer.isBuffer(part.content)) reportTexts.push(part.content.toString('utf8'));
            continue;
        }
        if (!Buffer.isBuffer(part.content) || !part.content.length) continue;
        attachments.push({
            filename: String(part.filename || `anexo-${attachments.length + 1}`).replace(/[\r\n\\/]+/g, '_').slice(0, 200),
            contentType: type,
            size: part.content.length,
            content: part.content,
            inline: part.contentDisposition === 'inline' || Boolean(part.related),
            cid: part.cid ? String(part.cid).slice(0, 200) : null,
        });
    }

    let bounce = null;
    if (kind === 'bounce') {
        // O corpo BRUTO depois do cabeçalho do aviso: relatório e cabeçalhos do
        // original vêm em texto puro (7bit) nos avisos que os servidores
        // geram, então o primeiro "Message-ID:" ali é o do nosso e-mail —
        // independe de como o mailparser decidiu montar as partes.
        const raw = Buffer.isBuffer(source) ? source.toString('utf8') : String(source);
        const headerEnd = raw.search(/\r?\n\r?\n/);
        const rawBody = headerEnd >= 0 ? raw.slice(headerEnd) : '';
        bounce = rules.extractBounce([...reportTexts, rawBody.slice(0, 512 * 1024), parsed.text ?? '']);
    }

    return {
        messageId: rules.normalizeMessageId(parsed.messageId),
        inReplyTo: rules.messageIdList(parsed.inReplyTo)[0] ?? null,
        threadIds,
        fromAddress: from?.address ? String(from.address).toLowerCase() : null,
        fromName: from?.name ? String(from.name).replace(/[\r\n]+/g, ' ').slice(0, 200) : null,
        to: addresses(parsed.to),
        cc: addresses(parsed.cc),
        replyTo: addresses(parsed.replyTo)[0] ?? null,
        subject,
        date: parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : null,
        text: clip(parsed.text || (typeof parsed.html === 'string' ? htmlToPlain(parsed.html) : null), maxBodyBytes),
        html: clip(typeof parsed.html === 'string' ? parsed.html : null, maxBodyBytes),
        kind,
        bounce,
        attachments,
    };
}

module.exports = { parseInboundMessage };
