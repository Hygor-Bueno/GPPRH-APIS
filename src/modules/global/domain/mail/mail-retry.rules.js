'use strict';

/**
 * @fileoverview Quando a fila tenta de novo um e-mail que falhou.
 *
 * Base: `MailError.retryable` (`infra/mail/mail.errors`), com UMA exceção a
 * mais aqui na fila: **timeout não é repetido**. O nodemailer marca timeout
 * de socket como `CONN` mesmo quando ele acontece depois do `DATA`, então não
 * dá para saber se o servidor já aceitou a mensagem — repetir pode entregar o
 * e-mail duas vezes. O envio vai para `failed` com uma mensagem pedindo para
 * conferir com o destinatário antes de reenviar.
 *
 * Espera entre tentativas: 1 min, 5 min, 15 min, depois 30 min.
 *
 * @module modules/global/domain/mail/mail-retry.rules
 */

const BACKOFF_MINUTES = Object.freeze([1, 5, 15, 30]);

/**
 * @param {{retryable?: boolean, code?: string}} error
 * @param {number} attempts tentativas já feitas, contando a que falhou
 * @param {number} maxAttempts
 * @returns {boolean}
 */
function shouldRetry(error, attempts, maxAttempts) {
    if (!error?.retryable) return false;
    if (error.code === 'MAIL_TIMEOUT') return false;
    return attempts < maxAttempts;
}

/**
 * Minutos até a próxima tentativa, depois de `attempts` tentativas.
 *
 * @param {number} attempts
 * @returns {number}
 */
function backoffMinutes(attempts) {
    const index = Math.max(0, Math.min(BACKOFF_MINUTES.length - 1, attempts - 1));
    return BACKOFF_MINUTES[index];
}

module.exports = { shouldRetry, backoffMinutes, BACKOFF_MINUTES };
