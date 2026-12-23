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
 * Caixa de colaborador (Fase 5): login e remetente DELA, assinatura Peg Pese
 * e cópia na pasta Enviados (falha na cópia não desfaz o envio). Senha
 * recusada marca a caixa como inválida e SEGURA o e-mail na fila sem gastar
 * tentativa — repetir senha errada bloqueia a caixa na Locaweb.
 *
 * E-mail sem caixa sai pela do SISTEMA: a marcada em `mail_accounts` (mesmas
 * regras de senha recusada, mas sem assinatura nem cópia em Enviados) ou, sem
 * nenhuma marcada, o login do .env. Consultada a cada e-mail: trocar a caixa ou
 * a senha na tela vale sem reiniciar o worker.
 *
 * @module modules/global/application/mail/mail-sender.runner
 */

const { classifyMailError } = require('../../../../infra/mail/mail.errors');
const { applySignature } = require('../../../../infra/mail/mail-signature');
const { shouldRetry, backoffMinutes } = require('../../domain/mail/mail-retry.rules');
const { MSG_INVALID, MSG_HELD_INVALID } = require('./mail-account.use-cases');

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
     * @param {import('../../infrastructure/mail/mysql-mail-account.repository').MysqlMailAccountRepository} [deps.accounts]
     * @param {import('../../../../infra/mail/mail-credentials.cipher').MailCredentialsCipher} [deps.cipher]
     * @param {(account: {address: string, password: string}) => import('../../../../infra/mail/mail-imap.client').MailImapClient} [deps.createImap]
     */
    constructor({
        repository, attachments, mailService, config, logger = console, shouldStop = () => false,
        accounts = null, cipher = null, createImap = null,
    }) {
        this.repository = repository;
        this.attachments = attachments;
        this.mailService = mailService;
        this.config = config;
        this.logger = logger;
        this.shouldStop = shouldStop;
        this.accounts = accounts;
        this.cipher = cipher;
        this.createImap = createImap;
        this._throttleLogged = false;
    }

    /**
     * Um ciclo completo. Chamar só com a trava da fila.
     *
     * @returns {Promise<{interrupted: number, sent: number, retried: number, failed: number, throttled: boolean}>}
     */
    async runCycle() {
        const summary = { interrupted: 0, sent: 0, retried: 0, failed: 0, held: 0, throttled: false };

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
     * @returns {Promise<'sent'|'retried'|'failed'|'held'|null>} `null` = outro pegou antes
     */
    async sendOne(id) {
        const claimed = await this.repository.claim(id, 'Enviando...');
        if (!claimed) return null;

        const row = await this.repository.findById(id);

        // Senha decifrada só agora, só para este envio.
        let account = null;
        const system = row.account_id || !this.accounts ? null : await this.accounts.findSystem();
        if (row.account_id || system) {
            account = await this.openAccount(id, row.account_id ?? system.id, row.from_address ?? system?.address);
            if (!account) return 'held';
        } else if (this.config.missing.length) {
            await this.repository.hold(id, {
                message: 'Parado: nenhuma caixa do sistema escolhida. Sai assim que a TI escolher uma em "Caixas de e-mail".',
                errorCode: 'MAIL_CONFIG_MISSING',
                errorDetail: `sem is_system; faltam ${this.config.missing.join(', ')}`,
                delayMinutes: 30,
            });
            return 'held';
        }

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
                inReplyTo: row.in_reply_to || undefined,
                references: row.reply_references || undefined,
                attachments,
            };
            if (account && row.signature && this.config.signature?.enabled) {
                const signed = applySignature({ html: message.html, text: message.text }, row.signature, this.config.signature);
                message.html = signed.html;
                message.text = signed.text;
                message.attachments = [...attachments, ...signed.attachments];
            }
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
            const keepCopy = Boolean(!system && account?.save_to_sent && this.createImap);
            const fromName = system ? system.display_name : row.from_name;
            const result = await this.mailService.send(message, account
                ? { account: { address: account.address, password: account.password, fromName }, keepCopy }
                : {});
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
            this.logger.log(`[mail:sender] #${id} enviado${result.redirected ? ' (modo de teste)' : ''}${account ? ` por ${account.address}` : ''}.`);
            if (system) await this.accounts.markUsed(system.id).catch(() => {});
            else if (account) await this.afterAccountSend(id, account, result, keepCopy);
            return 'sent';
        } catch (raw) {
            const error = classifyMailError(raw);
            if (account && error.code === 'MAIL_AUTH_FAILED') {
                await this.holdForAccount(id, account, technicalDetail(error));
                return 'held';
            }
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

/**
 * Envio por caixa do banco. Fora do corpo principal para o caminho do login do
 * .env continuar igual ao da Fase 2.
 */
Object.assign(MailSenderRunner.prototype, {
    /**
     * Carrega a caixa e decifra a senha. Fora do ar ou senha ilegível: segura
     * o e-mail (sem gastar tentativa) e devolve `null`.
     */
    async openAccount(id, accountId, address) {
        const account = this.accounts ? await this.accounts.findSecret(accountId) : null;
        if (!account || account.status !== 'active' || !account.password_enc) {
            const disabled = account?.status === 'disabled';
            await this.repository.hold(id, {
                message: disabled
                    ? `Parado: a caixa ${address} está desativada.`
                    : `Parado: a caixa ${address} está sem senha válida. Sai assim que a TI corrigir.`,
                errorCode: disabled ? 'MAIL_ACCOUNT_DISABLED' : 'MAIL_ACCOUNT_INVALID',
                errorDetail: account ? `status=${account.status}` : 'caixa não encontrada',
                delayMinutes: 30,
            });
            return null;
        }
        try {
            return { ...account, password: this.cipher.decrypt(account.password_enc, account.address) };
        } catch (error) {
            // Chave ausente/trocada é problema do servidor, não da caixa: não marca inválida.
            await this.repository.hold(id, {
                message: `Parado: ${error.message}`,
                errorCode: error.code || 'MAIL_ACCOUNT_PASSWORD_UNREADABLE',
                errorDetail: error.code || 'decrypt',
                // A caixa continua "ativa": sem espera, o mesmo e-mail voltaria no mesmo ciclo.
                delayMinutes: 30,
            });
            this.logger.error(`[mail:sender] #${id} parado: senha da caixa #${account.id} ilegível (${error.code}).`);
            return null;
        }
    },

    /** Senha recusada: caixa inválida, este e os outros e-mails dela parados. */
    async holdForAccount(id, account, detail) {
        await this.accounts.markInvalid(account.id, MSG_INVALID(account.address));
        await this.repository.hold(id, {
            message: MSG_HELD_INVALID(account.address),
            errorCode: 'MAIL_ACCOUNT_INVALID',
            errorDetail: detail,
        });
        await this.repository.noteHeld(account.id, { message: MSG_HELD_INVALID(account.address), errorCode: 'MAIL_ACCOUNT_INVALID' });
        this.logger.error(`[mail:sender] caixa ${account.address} com senha recusada — e-mails dela parados até a TI atualizar.`);
    },

    /**
     * Depois de enviado: cópia em Enviados (se pedida) e "última vez usada".
     * Nada aqui desfaz o envio — falha vira só um aviso no e-mail.
     */
    async afterAccountSend(id, account, result, keepCopy) {
        let folder = null;
        if (!keepCopy) {
            await this.repository.setSentCopy(id, 'skipped', result.redirected ? `Enviado em MODO DE TESTE para ${this.config.redirectTo}.` : 'Enviado.');
        } else if (!result.copy) {
            await this.repository.setSentCopy(id, 'failed', 'Enviado. A cópia em Enviados não pôde ser montada.');
        } else {
            const imap = this.createImap({ address: account.address, password: account.password });
            try {
                await imap.connect();
                folder = await imap.findSentFolder(account.sent_folder);
                if (!folder) throw new Error('pasta de enviados não encontrada');
                await imap.appendSent(folder, result.copy);
                await this.repository.setSentCopy(id, 'saved', `Enviado. Cópia em "${folder}".`);
            } catch (error) {
                const reason = String(error?.responseText || error?.message || 'erro').slice(0, 150);
                await this.repository.setSentCopy(id, 'failed', `Enviado. A cópia em Enviados não foi gravada (${reason}).`);
                this.logger.warn(`[mail:sender] #${id} enviado, mas sem cópia em Enviados de ${account.address}: ${reason}`);
            } finally {
                await imap.close().catch(() => {});
            }
        }
        await this.accounts.markUsed(account.id, folder).catch(() => {});
    },
});

module.exports = { MailSenderRunner, MSG_INTERRUPTED, MSG_TIMEOUT };
