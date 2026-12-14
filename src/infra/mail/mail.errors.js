/**
 * @fileoverview Erros do envio de e-mail e a classificação das falhas do SMTP.
 *
 * A pergunta que a fila (Fase 2) precisa responder a cada falha é: **tentar
 * de novo resolve?** `classifyMailError` responde isso em `retryable`, a
 * partir do `code` e do `responseCode` que o nodemailer põe no erro.
 *
 * Regras:
 * - Senha errada (`EAUTH`) NÃO é repetível: insistir com a senha errada pode
 *   bloquear a caixa na Locaweb.
 * - Resposta 5xx do servidor é definitiva (o nodemailer marca `permanent`);
 *   4xx é temporária (caixa cheia, limite de envio por hora, greylisting).
 * - Falha de rede (conexão, DNS, socket) é repetível.
 * - Timeout é repetível, MAS o servidor pode ter aceitado a mensagem antes de
 *   a resposta chegar — repetir pode gerar e-mail duplicado. A fila decide
 *   quantas vezes aceita esse risco.
 * - Falha de TLS costuma ser configuração (`MAIL_SECURE` errado para a porta):
 *   não é repetível.
 * - O que não se reconhece NÃO é repetível: na dúvida, melhor falhar e alguém
 *   olhar do que mandar o mesmo e-mail várias vezes.
 *
 * Nenhuma mensagem aqui carrega senha. A `response` do servidor SMTP vai em
 * `details` (que o `error.middleware` não deixa sair para o cliente).
 *
 * @module infra/mail/mail.errors
 */

'use strict';

const { AppError } = require('../../errors/app.error');

class MailError extends AppError {
    /**
     * @param {string} message mensagem em português, sem segredo
     * @param {object} options
     * @param {string} options.code código estável (`MAIL_*`)
     * @param {number} [options.statusCode=502]
     * @param {boolean} [options.retryable=false]
     * @param {number|null} [options.smtpCode=null]
     * @param {object|null} [options.details=null]
     */
    constructor(message, { code, statusCode = 502, retryable = false, smtpCode = null, details = null }) {
        super(message, statusCode, { code, details });
        this.name = 'MailError';
        this.retryable = retryable;
        this.smtpCode = smtpCode;
    }
}

/** Erro de uso (dado inválido na mensagem) — 400, nunca repetível. */
function invalidMail(message, details = null) {
    return new MailError(message, { code: 'MAIL_INVALID', statusCode: 400, retryable: false, details });
}

const NETWORK_CODES = new Set(['ECONNECTION', 'ESOCKET', 'EDNS', 'EPROXY']);

/**
 * Traduz um erro do nodemailer num `MailError`.
 *
 * @param {Error & {code?: string, responseCode?: number, permanent?: boolean,
 *   response?: string, command?: string, rejected?: string[]}} err
 * @returns {MailError}
 */
function classifyMailError(err) {
    if (err instanceof MailError) return err;

    const code = err?.code;
    const smtpCode = Number.isFinite(err?.responseCode) ? err.responseCode : null;
    const details = {
        nodemailerCode: code ?? null,
        command: err?.command ?? null,
        response: err?.response ?? null,
        rejected: err?.rejected ?? null,
        message: err?.message ?? null,
    };
    const build = (message, extra) => new MailError(message, { smtpCode, details, ...extra });

    if (code === 'EAUTH' || code === 'ENOAUTH') {
        return build('O servidor de e-mail recusou o usuário ou a senha.', {
            code: 'MAIL_AUTH_FAILED', statusCode: 503, retryable: false,
        });
    }

    if (code === 'ETLS') {
        return build('Falha na conexão segura com o servidor de e-mail. Confira a porta e o MAIL_SECURE.', {
            code: 'MAIL_TLS_FAILED', statusCode: 503, retryable: false,
        });
    }

    if (code === 'EMESSAGE' && /larger than allowed/i.test(err?.message ?? '')) {
        return build('A mensagem é maior do que o servidor de e-mail aceita.', {
            code: 'MAIL_TOO_LARGE', statusCode: 400, retryable: false,
        });
    }

    // Com resposta do servidor, quem manda é o código SMTP.
    if (smtpCode !== null) {
        const permanent = err.permanent ?? (smtpCode >= 500 && smtpCode !== 503);

        if (code === 'EENVELOPE') {
            return build(permanent
                ? 'O servidor de e-mail recusou o remetente ou um destinatário.'
                : 'O servidor de e-mail adiou o envio para um destinatário. Tente mais tarde.', {
                code: 'MAIL_RECIPIENT_REJECTED', retryable: !permanent,
            });
        }

        return build(permanent
            ? 'O servidor de e-mail recusou a mensagem.'
            : 'O servidor de e-mail está temporariamente indisponível ou limitou o envio.', {
            code: permanent ? 'MAIL_REJECTED' : 'MAIL_TEMPORARY_FAILURE', retryable: !permanent,
        });
    }

    if (code === 'EENVELOPE') {
        // Sem resposta do servidor = o próprio nodemailer recusou o endereço.
        return build('Remetente ou destinatário inválido.', {
            code: 'MAIL_INVALID', statusCode: 400, retryable: false,
        });
    }

    if (code === 'ETIMEDOUT') {
        return build('O servidor de e-mail não respondeu a tempo.', {
            code: 'MAIL_TIMEOUT', statusCode: 504, retryable: true,
        });
    }

    if (NETWORK_CODES.has(code)) {
        return build('Não foi possível conectar ao servidor de e-mail.', {
            code: 'MAIL_CONNECTION_FAILED', statusCode: 503, retryable: true,
        });
    }

    return build('Falha ao enviar o e-mail.', { code: 'MAIL_SEND_FAILED', retryable: false });
}

module.exports = { MailError, invalidMail, classifyMailError };
