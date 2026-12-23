/**
 * @fileoverview Envio de e-mail por SMTP (Locaweb), via nodemailer.
 *
 * É a peça de baixo nível: monta e entrega UMA mensagem. Não tem fila, não
 * tenta de novo e não grava nada. Quem envia em produção é o worker da fila
 * (Fase 2) — **nunca** chamar `send` dentro de uma requisição da API, que roda
 * em cluster de 2 e não pode ficar presa esperando o SMTP.
 *
 * ─── Travas ───────────────────────────────────────────────────────────────────
 * - `MAIL_ENABLED` desligado → `MAIL_DISABLED`, nada sai.
 * - `MAIL_REDIRECT_TO` preenchido → tudo vai só para esse endereço.
 * - Anexo só como conteúdo em memória (`content`). `path` e `href` são
 *   recusados, e o nodemailer roda com `disableFileAccess`/`disableUrlAccess`:
 *   um dado vindo de fora nunca pode fazer o servidor ler um arquivo do disco
 *   ou buscar uma URL e mandar por e-mail.
 * - Assunto com quebra de linha é recusado (injeção de cabeçalho).
 * - Limite de destinatários e de tamanho total dos anexos (`config/mail`).
 *
 * @module infra/mail/mail.service
 */

'use strict';

const crypto = require('crypto');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const { mailConfig: defaultConfig } = require('../../config/mail');
const { MailError, invalidMail, classifyMailError } = require('./mail.errors');

const MAX_SUBJECT_LENGTH = 255;

/** Message-ID como vai no cabeçalho: `<algo@dominio>`, sem espaço nem quebra. */
const MESSAGE_ID_PATTERN = /^<[^<>\s@]{1,250}@[^<>\s]{1,250}>$/;
/** References longas viram cabeçalho gigante; as mais recentes bastam. */
const MAX_REFERENCES = 20;

// Pragmático, não RFC 5322: um @, nada de espaço, ponto no domínio. Recusa o
// que é claramente lixo; o resto quem julga é o servidor SMTP.
const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;

/** @param {string} address @returns {boolean} */
function isValidEmail(address) {
    return typeof address === 'string' && address.length <= 254 && EMAIL_PATTERN.test(address);
}

/**
 * Aceita string (um endereço ou vários separados por vírgula/ponto e vírgula)
 * ou array de strings. Devolve a lista limpa, sem repetidos (sem diferenciar
 * maiúsculas).
 *
 * @param {string|string[]|undefined|null} value
 * @param {string} field nome do campo, para a mensagem de erro
 * @returns {string[]}
 */
function normalizeAddresses(value, field) {
    if (value === undefined || value === null || value === '') return [];

    const raw = Array.isArray(value) ? value : String(value).split(/[,;]/);
    const seen = new Set();
    const result = [];

    for (const item of raw) {
        if (typeof item !== 'string') throw invalidMail(`Endereço inválido em "${field}".`, { field });
        const address = item.trim();
        if (!address) continue;
        if (!isValidEmail(address)) {
            throw invalidMail(`Endereço de e-mail inválido em "${field}": ${address}`, { field, address });
        }
        const key = address.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            result.push(address);
        }
    }

    return result;
}

/** @param {unknown} content @returns {number} */
function byteLength(content) {
    if (Buffer.isBuffer(content)) return content.length;
    if (content instanceof Uint8Array) return content.byteLength;
    if (typeof content === 'string') return Buffer.byteLength(content);
    return -1;
}

/**
 * @param {Array<{filename: string, content: Buffer|string, contentType?: string}>|undefined} attachments
 * @param {number} maxBytes
 */
function normalizeAttachments(attachments, maxBytes) {
    if (attachments === undefined || attachments === null) return [];
    if (!Array.isArray(attachments)) throw invalidMail('"attachments" precisa ser uma lista.');

    let total = 0;
    const result = attachments.map((attachment, index) => {
        if (!attachment || typeof attachment !== 'object') {
            throw invalidMail(`Anexo ${index + 1} inválido.`);
        }
        if ('path' in attachment || 'href' in attachment) {
            throw invalidMail('Anexo precisa vir como conteúdo, não como caminho ou URL.');
        }

        const filename = String(attachment.filename ?? '').trim();
        if (!filename || /[\r\n]/.test(filename)) {
            throw invalidMail(`Anexo ${index + 1} sem nome de arquivo válido.`);
        }

        const size = byteLength(attachment.content);
        if (size < 0) throw invalidMail(`Anexo "${filename}" sem conteúdo.`);
        total += size;

        const normalized = { filename, content: attachment.content };
        if (attachment.contentType) normalized.contentType = String(attachment.contentType);
        // Imagem embutida no corpo (logo da assinatura): `<img src="cid:...">`.
        if (attachment.cid !== undefined) {
            const cid = String(attachment.cid);
            if (!/^[A-Za-z0-9._@-]{1,100}$/.test(cid)) throw invalidMail(`Anexo "${filename}" com identificador inválido.`);
            normalized.cid = cid;
        }
        return normalized;
    });

    if (total > maxBytes) {
        const limitMb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
        throw invalidMail(`Os anexos passam do limite de ${limitMb} MB.`, { totalBytes: total, maxBytes });
    }

    return result;
}

class MailService {
    /**
     * @param {object} [deps]
     * @param {ReturnType<import('../../config/mail').loadMailConfig>} [deps.config]
     * @param {(options: object, defaults?: object) => {sendMail: Function, verify: Function, close?: Function}} [deps.createTransport]
     */
    constructor({ config = defaultConfig, createTransport = nodemailer.createTransport } = {}) {
        this.config = config;
        this._createTransport = createTransport;
        this._transport = null;
    }

    /**
     * Recusa o envio se o módulo está desligado ou falta variável. Com `account`
     * o login vem do banco: só o endereço do servidor precisa estar no .env.
     */
    _assertReady(account = null) {
        if (!this.config.enabled) {
            throw new MailError('O envio de e-mail está desligado (MAIL_ENABLED).', {
                code: 'MAIL_DISABLED', statusCode: 503,
            });
        }
        const missing = account ? this.config.serverMissing : this.config.missing;
        if (missing.length > 0) {
            // Só os NOMES das variáveis — nunca valores.
            throw new MailError(`Configuração de e-mail incompleta: ${missing.join(', ')}.`, {
                code: 'MAIL_CONFIG_MISSING', statusCode: 503, details: { missing },
            });
        }
    }

    /** Opções do nodemailer para um login (o do sistema ou o de uma caixa). */
    _transportOptions(user, pass) {
        const { host, port, secure, timeoutMs, verifyTls } = this.config;
        return {
            host,
            port,
            secure,
            auth: { user, pass },
            connectionTimeout: timeoutMs,
            greetingTimeout: timeoutMs,
            socketTimeout: timeoutMs,
            tls: { minVersion: 'TLSv1.2', rejectUnauthorized: verifyTls },
            disableFileAccess: true,
            disableUrlAccess: true,
        };
    }

    /** Transporte com o login do .env (nenhuma caixa do sistema marcada no banco), criado uma vez só. */
    _getTransport() {
        if (!this._transport) {
            this._transport = this._createTransport(this._transportOptions(this.config.user, this.config.password));
        }
        return this._transport;
    }

    /**
     * Transporte de uma caixa do banco (de colaborador ou a do sistema): aberto para UM envio e
     * fechado em seguida — a senha não fica guardada em memória entre envios.
     *
     * @param {{address: string, password: string}} account
     */
    _accountTransport(account) {
        return this._createTransport(this._transportOptions(account.address, account.password));
    }

    /**
     * Login numa caixa de colaborador, sem enviar nada ("Testar conexão").
     *
     * @param {{address: string, password: string}} account
     */
    async verifyAccount(account) {
        const transport = this._accountTransport(account);
        try {
            await transport.verify();
        } catch (err) {
            throw classifyMailError(err);
        } finally {
            if (typeof transport.close === 'function') transport.close();
        }
        return { ok: true };
    }

    /**
     * Abre conexão e faz login no SMTP, sem enviar nada.
     *
     * @returns {Promise<{ok: true, host: string, port: number, secure: boolean}>}
     */
    async verify() {
        this._assertReady();
        try {
            await this._getTransport().verify();
        } catch (err) {
            throw classifyMailError(err);
        }
        const { host, port, secure } = this.config;
        return { ok: true, host, port, secure };
    }

    /**
     * Valida e monta a mensagem final, sem enviar. Separado do `send` para o
     * teste (e a fila, na Fase 2) conseguir validar antes de gravar.
     *
     * @param {object} message
     * @param {string|string[]} message.to
     * @param {string|string[]} [message.cc]
     * @param {string|string[]} [message.bcc]
     * @param {string} message.subject
     * @param {string} [message.html]
     * @param {string} [message.text]
     * @param {string} [message.replyTo]
     * @param {Array<{filename: string, content: Buffer|string, contentType?: string}>} [message.attachments]
     * @param {{applyRedirect?: boolean}} [options] `false` = só validar/normalizar,
     *   sem o desvio do modo de teste (a fila guarda o pedido original; o
     *   desvio é aplicado na hora do envio).
     * @returns {{mail: object, redirected: boolean, originalRecipients: {to: string[], cc: string[], bcc: string[]}}}
     */
    buildMessage(message, { applyRedirect = true } = {}) {
        if (!message || typeof message !== 'object') throw invalidMail('Mensagem inválida.');

        const to = normalizeAddresses(message.to, 'to');
        const cc = normalizeAddresses(message.cc, 'cc');
        const bcc = normalizeAddresses(message.bcc, 'bcc');

        if (to.length === 0) throw invalidMail('Informe ao menos um destinatário em "to".');

        const totalRecipients = to.length + cc.length + bcc.length;
        if (totalRecipients > this.config.maxRecipients) {
            throw invalidMail(`Máximo de ${this.config.maxRecipients} destinatários por e-mail.`, {
                totalRecipients, maxRecipients: this.config.maxRecipients,
            });
        }

        const subject = String(message.subject ?? '').trim();
        if (!subject) throw invalidMail('Informe o assunto.');
        if (/[\r\n]/.test(subject)) throw invalidMail('O assunto não pode ter quebra de linha.');
        if (subject.length > MAX_SUBJECT_LENGTH) {
            throw invalidMail(`O assunto passa de ${MAX_SUBJECT_LENGTH} caracteres.`);
        }

        const html = typeof message.html === 'string' && message.html.trim() ? message.html : undefined;
        const text = typeof message.text === 'string' && message.text.trim() ? message.text : undefined;
        if (!html && !text) throw invalidMail('Informe o corpo do e-mail (html ou text).');

        const replyToList = normalizeAddresses(message.replyTo || this.config.replyTo, 'replyTo');
        const attachments = normalizeAttachments(message.attachments, this.config.maxAttachmentBytes);

        const { from, fromName, redirectTo } = this.config;
        const mail = {
            from: fromName ? { name: fromName, address: from } : from,
            to,
            subject,
        };
        if (cc.length) mail.cc = cc;
        if (bcc.length) mail.bcc = bcc;
        if (html) mail.html = html;
        if (text) mail.text = text;
        if (replyToList.length) mail.replyTo = replyToList;
        if (attachments.length) mail.attachments = attachments;

        // Resposta: encadeia na conversa de quem recebe. Id fora do formato é
        // descartado (nunca quebra o envio nem injeta cabeçalho).
        const inReplyTo = typeof message.inReplyTo === 'string' && MESSAGE_ID_PATTERN.test(message.inReplyTo)
            ? message.inReplyTo : null;
        const references = (Array.isArray(message.references) ? message.references : String(message.references ?? '').split(/\s+/))
            .filter((id) => typeof id === 'string' && MESSAGE_ID_PATTERN.test(id))
            .slice(-MAX_REFERENCES);
        if (inReplyTo) mail.inReplyTo = inReplyTo;
        if (references.length) mail.references = references;

        const originalRecipients = { to, cc, bcc };
        const redirected = applyRedirect && Boolean(redirectTo);

        if (redirected) {
            // Modo de teste: ninguém além de `redirectTo` recebe. Cópia oculta
            // também sai — ela é justamente a que não se vê no e-mail.
            const all = [...to, ...cc, ...bcc];
            mail.to = [redirectTo];
            delete mail.cc;
            delete mail.bcc;
            mail.subject = `[TESTE para ${all.join(', ')}] ${subject}`.slice(0, 998);
            mail.headers = { 'X-Original-To': all.join(', ') };
        }

        return { mail, redirected, originalRecipients };
    }

    /**
     * Envia uma mensagem. Lança `MailError` (com `retryable`) se falhar.
     *
     * @param {Parameters<MailService['buildMessage']>[0]} message
     * @param {object} [options]
     * @param {{address: string, password: string, fromName?: string}} [options.account]
     *   caixa do banco: login e remetente dela. Sem = login do .env.
     * @param {boolean} [options.keepCopy] devolve também a mensagem crua (com Cco)
     *   para gravar em "Enviados" — mesmo Message-ID e data do que saiu.
     * @returns {Promise<{messageId: string|null, accepted: string[], rejected: string[],
     *   response: string|null, redirected: boolean, copy: Buffer|null}>}
     */
    async send(message, { account = null, keepCopy = false } = {}) {
        this._assertReady(account);
        const { mail, redirected } = this.buildMessage(message);

        if (account) {
            const fromName = String(account.fromName ?? '').replace(/[\r\n]+/g, ' ').trim();
            mail.from = fromName ? { name: fromName, address: account.address } : account.address;
        }
        // Message-ID e data definidos aqui: a cópia de "Enviados" sai idêntica
        // ao que foi entregue, e o vínculo das respostas (Fase 4) usa este id.
        const fromAddress = typeof mail.from === 'string' ? mail.from : mail.from.address;
        // `MAIL_FROM` pode vir como "Nome <a@b>": pega só o domínio.
        const domain = String(fromAddress).match(/@([A-Za-z0-9.-]+)/)?.[1] || 'gipp.local';
        mail.messageId = `<${crypto.randomUUID()}@${domain}>`;
        mail.date = new Date();

        const transport = account ? this._accountTransport(account) : this._getTransport();
        let info;
        try {
            info = await transport.sendMail(mail);
        } catch (err) {
            throw classifyMailError(err);
        } finally {
            if (account && typeof transport.close === 'function') transport.close();
        }

        let copy = null;
        if (keepCopy) {
            // Falha aqui não desfaz o envio (que já saiu): só fica sem cópia.
            try {
                const node = new MailComposer({ ...mail, disableFileAccess: true, disableUrlAccess: true }).compile();
                node.keepBcc = true;
                copy = await node.build();
            } catch {
                copy = null;
            }
        }

        const toText = (list) => (list ?? []).map((item) => (typeof item === 'string' ? item : item?.address)).filter(Boolean);

        return {
            messageId: info?.messageId ?? null,
            accepted: toText(info?.accepted),
            rejected: toText(info?.rejected),
            response: info?.response ?? null,
            redirected,
            copy,
        };
    }

    /** Fecha conexões abertas (útil em script e no desligamento do worker). */
    close() {
        if (this._transport && typeof this._transport.close === 'function') this._transport.close();
        this._transport = null;
    }
}

module.exports = { MailService, isValidEmail, normalizeAddresses };
