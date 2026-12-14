'use strict';

/**
 * @fileoverview Regras do recebimento: o que é a mensagem que chegou e a qual
 * envio nosso ela se refere. Puro — sem IMAP, sem banco — para testar com
 * mensagens de exemplo.
 *
 * ─── Tipos ───────────────────────────────────────────────────────────────────
 * - `bounce`      aviso de não entrega ("endereço não existe", "caixa cheia").
 *                 Marca o envio original como `bounced`.
 * - `auto_reply`  resposta automática (férias, "recebemos seu e-mail"). Liga
 *                 ao envio, mas NÃO conta como resposta de uma pessoa.
 * - `reply`       resposta a um envio nosso (cabeçalho In-Reply-To/References
 *                 com o Message-ID que o SMTP nos devolveu).
 * - `message`     qualquer outra coisa que chegou na caixa.
 *
 * O vínculo é SÓ pelo Message-ID, nunca por assunto ou remetente: "RE: Folha"
 * de outra conversa não pode virar resposta ao nosso "Folha".
 *
 * @module modules/global/domain/mail/mail-inbox.rules
 */

const KINDS = Object.freeze(['reply', 'bounce', 'auto_reply', 'message']);

/** Remetentes de aviso de entrega (servidores, não pessoas). */
const DAEMON_SENDER = /^(mailer-daemon|postmaster|mail-daemon|mailerdaemon)@/i;

/** Assuntos de aviso de não entrega — inglês e português, os que a Locaweb e os grandes provedores usam. */
const BOUNCE_SUBJECT = /(undeliver|delivery (status notification|failure|has failed)|returned mail|mail delivery (failed|subsystem)|failure notice|n[ãa]o (foi )?entregue|falha (na|de) entrega|mensagem n[ãa]o entregue)/i;

/** Assuntos de resposta automática, para quando o remetente não manda o cabeçalho padrão. */
const AUTO_REPLY_SUBJECT = /^(auto(matic)? ?(reply|response)|resposta autom[áa]tica|out of (the )?office|fora do escrit[óo]rio|ausente|f[ée]rias)\b/i;

/**
 * "<abc@x>", "abc@x" ou com espaços → "<abc@x>". Vazio/lixo → null.
 * É a forma em que o nodemailer devolve `info.messageId` (e a que gravamos em
 * `mail_queue.smtp_message_id`).
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeMessageId(value) {
    const raw = String(value ?? '').trim().replace(/^<+/, '').replace(/>+$/, '').trim();
    if (!raw || /\s/.test(raw) || !raw.includes('@') || raw.length > 250) return null;
    return `<${raw}>`;
}

/**
 * Todos os Message-IDs de uma lista ("<a@x> <b@y>", array, string solta).
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function messageIdList(value) {
    const items = Array.isArray(value) ? value : [value];
    const out = [];
    for (const item of items) {
        const text = String(item ?? '');
        const matches = text.match(/<[^<>\s]+>/g) ?? (text.trim() ? [text.trim()] : []);
        for (const match of matches) {
            const id = normalizeMessageId(match);
            if (id && !out.includes(id)) out.push(id);
        }
    }
    return out;
}

/**
 * Os Message-IDs que podem ser de um envio nosso, do mais provável ao menos:
 * o In-Reply-To (resposta direta) e depois as References do mais recente para
 * o mais antigo (resposta de resposta).
 *
 * @param {{inReplyTo?: unknown, references?: unknown}} message
 * @returns {string[]}
 */
function threadIds({ inReplyTo, references }) {
    const ids = messageIdList(inReplyTo);
    for (const id of messageIdList(references).reverse()) {
        if (!ids.includes(id)) ids.push(id);
    }
    return ids.slice(0, 30);
}

/**
 * Lê o relatório de entrega (RFC 3464, `message/delivery-status`) e o que
 * mais vier no aviso: o Message-ID do e-mail original, para quem falhou e o
 * motivo que o servidor do destinatário deu.
 *
 * @param {string[]} texts partes do aviso, como texto (relatório, cabeçalhos do original, corpo)
 * @returns {{originalMessageId: string|null, recipients: string[], status: string|null, diagnostic: string|null}}
 */
function extractBounce(texts) {
    const all = texts.filter(Boolean).join('\n').replace(/\r\n?/g, '\n');

    // O Message-ID do ORIGINAL — o primeiro "Message-ID:" que aparece depois
    // do relatório. O do próprio aviso não vem nas partes que recebemos aqui.
    const idMatch = all.match(/^\s*message-id:\s*(<[^<>\s]+>)/im);

    const recipients = [];
    for (const m of all.matchAll(/^\s*(?:final|original)-recipient:\s*(?:rfc822;)?\s*<?([^\s<>;]+@[^\s<>;]+)>?/gim)) {
        const address = m[1].toLowerCase();
        if (!recipients.includes(address)) recipients.push(address);
    }

    const status = all.match(/^\s*status:\s*([245]\.\d{1,3}\.\d{1,3})/im)?.[1] ?? null;
    const diagnostic = all.match(/^\s*diagnostic-code:\s*(?:smtp;)?\s*(.+(?:\n[ \t].+)*)/im)?.[1]
        ?.replace(/\s+/g, ' ').trim().slice(0, 400) ?? null;

    return {
        originalMessageId: idMatch ? normalizeMessageId(idMatch[1]) : null,
        recipients,
        status,
        diagnostic,
    };
}

/**
 * @param {{
 *   fromAddress?: string|null, subject?: string|null, contentType?: string|null,
 *   reportType?: string|null, autoSubmitted?: string|null, autoReplyHeader?: boolean,
 *   threadIds?: string[]
 * }} message
 * @returns {'reply'|'bounce'|'auto_reply'|'message'}
 */
function classify(message) {
    const contentType = String(message.contentType ?? '').toLowerCase();
    const reportType = String(message.reportType ?? '').toLowerCase();
    const subject = String(message.subject ?? '');
    const from = String(message.fromAddress ?? '');

    if (contentType === 'multipart/report' && reportType === 'delivery-status') return 'bounce';
    if (DAEMON_SENDER.test(from) && BOUNCE_SUBJECT.test(subject)) return 'bounce';

    const autoSubmitted = String(message.autoSubmitted ?? '').trim().toLowerCase();
    if ((autoSubmitted && autoSubmitted !== 'no') || message.autoReplyHeader || AUTO_REPLY_SUBJECT.test(subject)) {
        return 'auto_reply';
    }

    if (message.threadIds?.length) return 'reply';
    return 'message';
}

/**
 * Frase da devolução para o envio original (vai em `mail_queue.message`).
 *
 * @param {{recipients: string[], status: string|null, diagnostic: string|null}} bounce
 * @returns {string}
 */
function bounceMessage(bounce) {
    const who = bounce.recipients.length ? ` para ${bounce.recipients.join(', ')}` : '';
    const why = bounce.diagnostic || (bounce.status ? `código ${bounce.status}` : 'motivo não informado pelo servidor');
    return `Devolvido${who}: ${why}`.slice(0, 500);
}

module.exports = {
    KINDS,
    normalizeMessageId,
    messageIdList,
    threadIds,
    extractBounce,
    classify,
    bounceMessage,
};
