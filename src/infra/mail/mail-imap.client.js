'use strict';

/**
 * @fileoverview IMAP (`imapflow`) da Locaweb.
 *
 * Recebimento (Fase 4): SOMENTE LEITURA. A pasta é aberta com `EXAMINE`
 * (`readOnly: true`): o servidor não deixa marcar como lida, mover nem apagar
 * nada nesta sessão — o sistema só copia.
 *
 * Envio por caixa de colaborador (Fase 5): a única escrita é `appendSent`,
 * a cópia do e-mail enviado na pasta de enviados da própria caixa.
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
     * O menor UID entre as mensagens que chegaram desde `date` (o IMAP compara
     * só o dia). `null` = nenhuma.
     *
     * @param {Date} date
     * @returns {Promise<number|null>}
     */
    async firstUidSince(date) {
        const found = await this.client.search({ since: date }, { uid: true });
        // `false` é busca que falhou, não "nenhuma": tratar como vazia pularia
        // o histórico para sempre.
        if (!Array.isArray(found)) throw new Error('a busca por data na caixa falhou');
        return found.length ? found.reduce((min, uid) => Math.min(min, Number(uid)), Infinity) : null;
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

    /**
     * Pasta de enviados da caixa (Fase 5). O servidor marca com `\Sent`
     * (RFC 6154); sem a marca, procura pelo nome ("Sent", "Enviados", "Itens
     * Enviados"). Nunca cria pasta.
     *
     * @param {string|null} [preferred] caminho já descoberto antes
     * @returns {Promise<string|null>}
     */
    async findSentFolder(preferred = null) {
        const folders = await this.client.list();
        if (preferred && folders.some((f) => f.path === preferred)) return preferred;
        const special = folders.find((f) => f.specialUse === '\\Sent');
        if (special) return special.path;
        const byName = folders.find((f) => /^(sent( items| messages| mail)?|enviad[ao]s|itens enviados|mensagens enviadas)$/i.test(f.name));
        return byName?.path ?? null;
    }

    /**
     * Grava a cópia do que foi enviado (já marcada como lida). É a ÚNICA
     * escrita que o sistema faz numa caixa, e só na pasta de enviados.
     *
     * @param {string} folder
     * @param {Buffer} raw mensagem completa, como saiu
     * @param {Date} [date]
     */
    async appendSent(folder, raw, date = new Date()) {
        const result = await this.client.append(folder, raw, ['\\Seen'], date);
        if (result === false) throw new Error('o servidor recusou a gravação na pasta');
        return result;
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
