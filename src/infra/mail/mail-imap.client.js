'use strict';

/**
 * @fileoverview Leitura da caixa por IMAP (`imapflow`), SOMENTE LEITURA.
 *
 * A pasta é aberta com `EXAMINE` (`readOnly: true`): o servidor não deixa
 * marcar como lida, mover nem apagar nada nesta sessão. A caixa continua
 * exatamente igual para quem usa o webmail — o sistema só copia.
 *
 * Uma conexão por ciclo do worker (abre, lê, fecha), como o SMTP do envio:
 * conexão IMAP parada cai sozinha e reconectar a cada 2 minutos é barato.
 *
 * @module infra/mail/mail-imap.client
 */

const { ImapFlow } = require('imapflow');

class MailImapClient {
    /**
     * @param {object} deps
     * @param {ReturnType<import('../../config/mail').loadMailConfig>['imap']} deps.config
     * @param {(options: object) => ImapFlow} [deps.createClient] injetável no teste
     */
    constructor({ config, createClient = (options) => new ImapFlow(options) }) {
        this.config = config;
        this.createClient = createClient;
        this.client = null;
    }

    async connect() {
        const { config } = this;
        this.client = this.createClient({
            host: config.host,
            port: config.port,
            secure: config.secure,
            auth: { user: config.user, pass: config.password },
            tls: { minVersion: 'TLSv1.2', rejectUnauthorized: config.verifyTls },
            connectionTimeout: config.timeoutMs,
            greetingTimeout: config.timeoutMs,
            socketTimeout: Math.max(config.timeoutMs * 4, 120_000),
            // O logger padrão do imapflow escreve cada comando — inclusive o LOGIN.
            logger: false,
            disableAutoIdle: true,
        });
        // Erro de socket fora de uma chamada não pode derrubar o processo.
        this.client.on?.('error', () => {});
        await this.client.connect();
    }

    /**
     * @param {string} mailbox
     * @returns {Promise<{uidValidity: string, uidNext: number, exists: number}>}
     */
    async openReadOnly(mailbox) {
        const box = await this.client.mailboxOpen(mailbox, { readOnly: true });
        return {
            uidValidity: String(box.uidValidity),
            uidNext: Number(box.uidNext),
            exists: Number(box.exists ?? 0),
        };
    }

    /**
     * UIDs maiores que `afterUid`, em ordem. `n:*` no IMAP sempre devolve a
     * última mensagem mesmo quando não há nada novo — por isso o filtro.
     *
     * @returns {Promise<number[]>}
     */
    async listUidsAfter(afterUid, limit) {
        const found = await this.client.search({ uid: `${afterUid + 1}:*` }, { uid: true });
        return (found || [])
            .map(Number)
            .filter((uid) => uid > afterUid)
            .sort((a, b) => a - b)
            .slice(0, limit);
    }

    /**
     * Tamanho e data de chegada; a mensagem inteira só se couber no teto.
     *
     * @returns {Promise<{uid: number, size: number, internalDate: Date|null, source: Buffer|null}|null>}
     */
    async fetchMessage(uid, maxBytes) {
        const meta = await this.client.fetchOne(String(uid), { uid: true, size: true, internalDate: true }, { uid: true });
        if (!meta) return null;
        const size = Number(meta.size ?? 0);
        let source = null;
        if (size <= maxBytes) {
            const full = await this.client.fetchOne(String(uid), { source: true }, { uid: true });
            source = full?.source ?? null;
        }
        const internalDate = meta.internalDate instanceof Date ? meta.internalDate : (meta.internalDate ? new Date(meta.internalDate) : null);
        return { uid, size, internalDate, source };
    }

    /** Só o cabeçalho (mensagem acima do teto): assunto e remetente para a lista. */
    async fetchHeaders(uid) {
        const msg = await this.client.fetchOne(String(uid), { headers: true }, { uid: true });
        return msg?.headers ?? null;
    }

    async close() {
        if (!this.client) return;
        const client = this.client;
        this.client = null;
        try {
            await client.logout();
        } catch {
            client.close?.();
        }
    }
}

module.exports = { MailImapClient };
