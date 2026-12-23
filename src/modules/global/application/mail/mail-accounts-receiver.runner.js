'use strict';

/**
 * @fileoverview Um ciclo do recebimento das CAIXAS DE COLABORADOR: passa por
 * cada caixa ativa de `mail_accounts` e entrega a leitura ao mesmo
 * `MailReceiverRunner` da caixa do sistema.
 *
 * ─── Quais caixas ────────────────────────────────────────────────────────────
 * Só as ativas, com senha e com pelo menos uma pessoa ligada: sem ninguém
 * ligado, ninguém poderia ver a cópia — então não se copia.
 *
 * ─── A caixa do sistema cadastrada também aqui ───────────────────────────────
 * É lida uma vez só, pela leitura do sistema, mas com as regras de caixa de
 * colaborador (`systemMailboxConfig`): só os ligados veem, e entram os últimos
 * dias. Sem ninguém ligado ela continua sendo lida (é a do sistema), e só quem
 * enviou vê a resposta ao próprio envio, até a TI ligar alguém. As linhas seguem com a chave da caixa do sistema (nada duplica) e o
 * ponto de leitura é outro: desligar a flag volta ao ponto antigo sem reimportar
 * nem expor o que já foi copiado.
 *
 * ─── Caixa do sistema marcada no banco ───────────────────────────────────────
 * Com `mail_accounts.is_system`, o .env não é mais usado para ler: `readSystem`
 * lê a caixa marcada com a senha dela, mesmo sem ninguém ligado. As linhas são
 * gravadas como `sistema:<id>:<pasta>` (não `conta:`) para que quem enviou pelo
 * sistema continue vendo a resposta ao próprio envio; o ponto de leitura é o da
 * caixa (`conta:<id>:<pasta>`), então marcar ou desmarcar não importa de novo.
 *
 * ─── Uma caixa não derruba as outras ─────────────────────────────────────────
 * Erro numa caixa é registrado no estado dela e no log, e o ciclo segue.
 *
 * ─── Senha recusada ──────────────────────────────────────────────────────────
 * Insistir com senha errada bloqueia a caixa na Locaweb. Mas o IMAP também
 * recusa login quando está instável, e marcar a caixa como inválida para o
 * ENVIO dela. Por isso a recusa é confirmada uma vez no SMTP:
 * - SMTP também recusa → `invalid_credentials`, como no envio (a TI troca a
 *   senha e tudo volta);
 * - SMTP aceita ou não responde → só a LEITURA desta caixa espera uma hora.
 *
 * @module modules/global/application/mail/mail-accounts-receiver.runner
 */

const { classifyMailError } = require('../../../../infra/mail/mail.errors');
const { MSG_INVALID, MSG_HELD_INVALID } = require('./mail-account.use-cases');

/** Pausa da leitura quando o IMAP recusa o login e o SMTP não confirma. */
const PAUSE_MS = 60 * 60 * 1000;

/** Chave da caixa em `mail_inbox.mailbox` e `mail_inbox_state.mailbox`. */
const mailboxKey = (accountId, folder) => `conta:${accountId}:${folder}`;

class MailAccountsReceiverRunner {
    /**
     * @param {object} deps
     * @param {{listReceivable: Function, findOwnedByAddress: Function, findSystem: Function, findSecret: Function, markInvalid: Function}} deps.accounts
     * @param {{noteHeld: Function}} deps.queue repositório da fila (e-mails da caixa ficam parados)
     * @param {{noteRun: Function, assignMailbox: Function}} deps.inbox repositório dos recebidos
     * @param {{decrypt: Function}} deps.cipher
     * @param {{verifyAccount: Function}} deps.mailService confirma a senha no SMTP
     * @param {(account: {address: string, password: string}, config: object) => {runCycle: Function}} deps.createRunner
     * @param {ReturnType<import('../../../../config/mail').loadMailConfig>['imap']} deps.config
     * @param {{log: Function, warn: Function, error: Function}} [deps.logger]
     * @param {() => boolean} [deps.shouldStop]
     * @param {() => number} [deps.now]
     */
    constructor({
        accounts, queue, inbox, cipher, mailService, createRunner, config,
        logger = console, shouldStop = () => false, now = Date.now,
    }) {
        this.accounts = accounts;
        this.queue = queue;
        this.inbox = inbox;
        this.cipher = cipher;
        this.mailService = mailService;
        this.createRunner = createRunner;
        this.config = config;
        this.logger = logger;
        this.shouldStop = shouldStop;
        this.now = now;
        /** @type {Map<number, number>} caixa → até quando a leitura espera */
        this.pausedUntil = new Map();
    }

    /**
     * Configuração para ler a caixa do sistema com o login do .env. Se o endereço dela também está
     * em Caixas, vale a regra das caixas, mesmo sem ninguém ligado. Roda a cada
     * ciclo: o que entrou sem caixa (antes do cadastro, ou com a flag desligada)
     * passa para ela. Falha ao consultar interrompe a leitura (gravar sem dono deixaria
     * a mensagem visível a todo mundo com `MAIL_MANAGE`).
     */
    async systemMailboxConfig() {
        const address = String(this.config.user ?? '').trim().toLowerCase();
        const account = address ? await this.accounts.findOwnedByAddress(address) : null;
        if (!account) return this.config;

        const moved = await this.inbox.assignMailbox(this.config.mailbox, account.id);
        if (moved) {
            this.logger.log(`[mail:receiver] a caixa do sistema é também a caixa #${account.id}: ${moved} mensagem(ns) já copiada(s) `
                + 'passaram para ela, e só os ligados a ela veem.');
        }
        return {
            ...this.config,
            accountId: account.id,
            stateKey: mailboxKey(account.id, this.config.mailbox),
            firstRunDays: this.config.accounts.days,
            filesUserId: account.ownerId ?? this.config.filesUserId,
        };
    }

    /** A caixa do sistema marcada no banco; null = nenhuma (vale o .env). */
    async systemAccount() {
        return this.accounts.findSystem();
    }

    /**
     * Lê a caixa do sistema marcada no banco. Se ela é a mesma do .env, segue com
     * a chave antiga (`INBOX`): o que já foi copiado não entra de novo.
     *
     * @param {{id: number, address: string, ownerId: number|null}} system
     */
    async readSystem({ id, address, ownerId }) {
        if ((this.pausedUntil.get(id) ?? 0) > this.now()) return null;
        const { mailbox, user, filesUserId } = this.config;
        const sameAsEnv = address.toLowerCase() === String(user ?? '').trim().toLowerCase();
        // O que entrou sem caixa pelo .env fica com ela, e só os ligados veem.
        if (sameAsEnv) await this.inbox.assignMailbox(mailbox, id);
        return this.readOne(id, ownerId ?? filesUserId, sameAsEnv ? mailbox : `sistema:${id}:${mailbox}`);
    }

    /**
     * @param {{systemId?: number|null}} [options] caixa do sistema marcada no banco (já lida por `readSystem`)
     * @returns {Promise<{read: number, imported: number, failed: number}>}
     */
    async runCycle({ systemId = null } = {}) {
        const summary = { read: 0, imported: 0, failed: 0 };
        const systemAddress = String(this.config.user ?? '').toLowerCase();

        for (const { id, address, ownerId } of await this.accounts.listReceivable()) {
            if (this.shouldStop()) break;
            // Já lida pela leitura do sistema.
            if (id === systemId) continue;
            if (systemId === null && this.config.enabled && address.toLowerCase() === systemAddress) continue;
            if ((this.pausedUntil.get(id) ?? 0) > this.now()) continue;

            const result = await this.readOne(id, ownerId);
            if (!result) {
                summary.failed += 1;
                continue;
            }
            summary.read += 1;
            summary.imported += result.imported;
        }
        return summary;
    }

    /**
     * @param {string} [savedAs] como as mensagens são gravadas, se não for a chave da caixa
     * @returns {Promise<object|null>} resultado do ciclo da caixa; null = não deu para ler
     */
    async readOne(id, ownerId, savedAs) {
        const key = mailboxKey(id, this.config.mailbox);
        let credentials = null;
        try {
            const account = await this.accounts.findSecret(id);
            // Mudou entre a lista e a leitura (a TI desativou agora).
            if (!account?.password_enc || account.status !== 'active') return null;
            credentials = { address: account.address, password: this.cipher.decrypt(account.password_enc, account.address) };

            const result = await this.createRunner(credentials, {
                ...this.config,
                accountId: id,
                mailboxKey: savedAs ?? key,
                stateKey: key,
                firstRunDays: this.config.accounts.days,
                // Dono do anexo no `_files`; quem baixa é decidido pela mensagem.
                filesUserId: ownerId,
            }).runCycle();

            this.pausedUntil.delete(id);
            if (result.baseline) {
                this.logger.log(`[mail:receiver] caixa #${id}: ponto de partida anotado; as mensagens entram a partir do próximo ciclo.`);
            } else if (result.imported || result.duplicates) {
                this.logger.log(`[mail:receiver] caixa #${id}: ${result.imported} nova(s) (${result.replies} resposta(s), ${result.bounces} devolução(ões)), `
                    + `${result.duplicates} repetida(s)${result.pending ? '; há mais, sigo no próximo ciclo' : ''}.`);
            }
            return result;
        } catch (error) {
            const reason = String(error?.message ?? error).slice(0, 300);
            await this.inbox.noteRun(key, reason).catch(() => {});
            if (error?.authenticationFailed && credentials) await this.onLoginRefused(id, credentials);
            else this.logger.error(`[mail:receiver] caixa #${id}: ciclo falhou: ${reason}`);
            return null;
        }
    }

    async onLoginRefused(id, credentials) {
        try {
            await this.mailService.verifyAccount(credentials);
        } catch (raw) {
            if (classifyMailError(raw).code === 'MAIL_AUTH_FAILED') {
                await this.accounts.markInvalid(id, MSG_INVALID(credentials.address));
                await this.queue.noteHeld(id, { message: MSG_HELD_INVALID(credentials.address), errorCode: 'MAIL_ACCOUNT_INVALID' });
                this.logger.error(`[mail:receiver] caixa #${id}: senha recusada — leitura e envio parados até a TI atualizar.`);
                return;
            }
        }
        this.pausedUntil.set(id, this.now() + PAUSE_MS);
        this.logger.warn(`[mail:receiver] caixa #${id}: o IMAP recusou o login, mas o SMTP não confirma senha errada; tento de novo em 1 h.`);
    }
}

module.exports = { MailAccountsReceiverRunner, mailboxKey, PAUSE_MS };
