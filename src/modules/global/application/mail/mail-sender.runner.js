'use strict';

/**
 * @fileoverview Execução da fila de e-mail — roda SÓ no worker `mail-sender`.
 *
 * Um ciclo (`runCycle`), sempre com a trava da fila na mão:
 *   1. `sending` que sobrou vira `interrupted` — como o envio só acontece com
 *      a trava, um `sending` visto aqui é de um worker que morreu no meio.
 *      **Nunca** é reenviado automaticamente: pode ter saído.
 *   2. Enquanto houver e-mail vencido e o teto por hora permitir: pega UM
 *      (`claim` atômico), lê os anexos, entrega ao SMTP e grava o resultado.
 *
 * Falha: `domain/mail/mail-retry.rules` decide se volta para a fila (com
 * espera crescente) ou vai para `failed`.
 *
 * @module modules/global/application/mail/mail-sender.runner
 */

const { classifyMailError } = require('../../../../infra/mail/mail.errors');
const { shouldRetry, backoffMinutes } = require('../../domain/mail/mail-retry.rules');

const MSG_INTERRUPTED = 'O envio foi interrompido no meio (reinício do servidor). Pode ter saído: confira com o destinatário antes de reenviar.';
const MSG_TIMEOUT = 'O servidor de e-mail não respondeu a tempo. O e-mail PODE ter saído: confira com o destinatário antes de reenviar.';

/** Texto técnico para `error_detail` (não vai para a tela). */
function technicalDetail(error) {
    const parts = [
        error?.code,
        error?.smtpCode ? `SMTP ${error.smtpCode}` : null,
        error?.details?.nodemailerCode,
        error?.details?.command ? `cmd=${error.details.command}` : null,
        error?.details?.response,
        error?.details?.message ?? error?.message,
    ].filter(Boolean);
    return parts.join(' | ');
}

/** "às 14:35" no fuso do container (America/Sao_Paulo). */
function clock(minutesFromNow, now = new Date()) {
    const at = new Date(now.getTime() + minutesFromNow * 60000);
    return at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
}

class MailSenderRunner {
    /**
     * @param {object} deps
     * @param {import('../../infrastructure/mail/mysql-mail-queue.repository').MysqlMailQueueRepository} deps.repository
     * @param {import('../../infrastructure/mail/mail-attachment.storage').MailAttachmentStorage} deps.attachments
     * @param {import('../../../../infra/mail/mail.service').MailService} deps.mailService
     * @param {ReturnType<import('../../../../config/mail').loadMailConfig>} deps.config
     * @param {{log: Function, warn: Function, error: Function}} [deps.logger]
     * @param {() => boolean} [deps.shouldStop] o worker pede para parar entre um e-mail e outro
     */
    constructor({ repository, attachments, mailService, config, logger = console, shouldStop = () => false }) {
        this.repository = repository;
        this.attachments = attachments;
        this.mailService = mailService;
        this.config = config;
        this.logger = logger;
        this.shouldStop = shouldStop;
        this._throttleLogged = false;
    }

    /**
     * Um ciclo completo. Chamar só com a trava da fila.
     *
     * @returns {Promise<{interrupted: number, sent: number, retried: number, failed: number, throttled: boolean}>}
     */
    async runCycle() {
        const summary = { interrupted: 0, sent: 0, retried: 0, failed: 0, throttled: false };

        summary.interrupted = await this.repository.interruptSending(MSG_INTERRUPTED);
        if (summary.interrupted) {
            this.logger.warn(`[mail:sender] ${summary.interrupted} envio(s) interrompido(s) por reinício — marcados para conferência.`);
        }

        while (!this.shouldStop()) {
            const sentLastHour = await this.repository.sentLastHour();
            if (sentLastHour >= this.config.maxPerHour) {
                summary.throttled = true;
                if (!this._throttleLogged) {
                    this.logger.warn(`[mail:sender] teto de ${this.config.maxPerHour} e-mails/hora atingido; a fila espera.`);
                    this._throttleLogged = true;
                }
                break;
            }
            this._throttleLogged = false;

            const id = await this.repository.nextDueId();
            if (id === null) break;

            const outcome = await this.sendOne(id);
            if (outcome) summary[outcome] += 1;
        }

        return summary;
    }

    /**
     * Pega e entrega UM e-mail.
     *
     * @param {number} id
     * @returns {Promise<'sent'|'retried'|'failed'|null>} `null` = outro pegou antes
     */
    async sendOne(id) {
        const claimed = await this.repository.claim(id, 'Enviando...');
        if (!claimed) return null;

        const row = await this.repository.findById(id);

        let message;
        try {
            const attachments = [];
            for (const attachment of row.attachments || []) {
                attachments.push(await this.attachments.load(attachment));
            }
            message = {
                to: row.to_addresses,
                cc: row.cc_addresses,
                bcc: row.bcc_addresses,
                replyTo: row.reply_to || undefined,
                subject: row.subject,
                html: row.body_html || undefined,
                text: row.body_text || undefined,
                attachments,
            };
        } catch (error) {
            // Anexo sumido não volta sozinho: falha definitiva.
            await this.repository.markFailed(id, {
                message: error.message || 'Não foi possível ler os anexos.',
                errorCode: error.code || 'MAIL_ATTACHMENT_ERROR',
                errorDetail: technicalDetail(error),
            });
            this.logger.error(`[mail:sender] #${id} falhou ao ler anexos: ${error.message}`);
            return 'failed';
        }

        try {
            const result = await this.mailService.send(message);
            const rejected = result.rejected.length ? ` Recusados pelo servidor: ${result.rejected.join(', ')}.` : '';
            await this.repository.markSent(id, {
                message: (result.redirected
                    ? `Enviado em MODO DE TESTE para ${this.config.redirectTo}.`
                    : 'Enviado.') + rejected,
                messageId: result.messageId,
                response: result.response,
                accepted: result.accepted,
                rejected: result.rejected,
                redirectedTo: result.redirected ? this.config.redirectTo : null,
            });
            this.logger.log(`[mail:sender] #${id} enviado${result.redirected ? ' (modo de teste)' : ''}.`);
            return 'sent';
        } catch (raw) {
            const error = classifyMailError(raw);
            const attempts = Number(row.attempts) || 1;
            const maxAttempts = Number(row.max_attempts) || this.config.maxAttempts;
            const errorDetail = technicalDetail(error);

            if (shouldRetry(error, attempts, maxAttempts)) {
                const delay = backoffMinutes(attempts);
                await this.repository.scheduleRetry(id, {
                    message: `Tentativa ${attempts} de ${maxAttempts} falhou: ${error.message} Nova tentativa às ${clock(delay)}.`,
                    errorCode: error.code,
                    errorDetail,
                    delayMinutes: delay,
                });
                this.logger.warn(`[mail:sender] #${id} tentativa ${attempts}/${maxAttempts} falhou (${error.code}); de novo em ${delay} min.`);
                return 'retried';
            }

            await this.repository.markFailed(id, {
                message: error.code === 'MAIL_TIMEOUT' ? MSG_TIMEOUT : error.message,
                errorCode: error.code,
                errorDetail,
            });
            this.logger.error(`[mail:sender] #${id} falhou (${error.code}): ${errorDetail}`);
            return 'failed';
        }
    }
}

module.exports = { MailSenderRunner, MSG_INTERRUPTED, MSG_TIMEOUT };
