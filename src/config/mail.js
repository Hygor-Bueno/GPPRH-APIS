/**
 * @fileoverview Configuração do envio de e-mail (SMTP da Locaweb) lida do ambiente.
 *
 * Centralizada para que nenhum código leia `process.env` direto — é o que
 * permite injetar outra configuração no teste (`loadMailConfig(env)`).
 *
 * ─── Desligado por padrão ─────────────────────────────────────────────────────
 * `MAIL_ENABLED` precisa ser `true` de forma explícita. Esquecer a variável faz
 * o envio ser recusado com `MAIL_DISABLED`, em vez de o sistema mandar e-mail
 * para fora sem ninguém ter decidido isso.
 *
 * ─── Modo de teste ────────────────────────────────────────────────────────────
 * Com `MAIL_REDIRECT_TO` preenchida, TODO e-mail vai só para esse endereço (os
 * destinatários originais aparecem no assunto e no cabeçalho `X-Original-To`).
 * É o que permite testar com dados reais sem risco de atingir gente de fora.
 *
 * ─── Segredo ──────────────────────────────────────────────────────────────────
 * `MAIL_PASSWORD` só existe no `.env` do servidor. Nada aqui a registra em log;
 * `describeMailConfig` devolve só o que pode aparecer num log.
 *
 * Senha ou servidor trocado no `.env` vale ao recriar o container
 * (`docker compose up -d`) — `docker compose restart` NÃO relê o `env_file`.
 *
 * @module config/mail
 */

require('dotenv').config();

const DEFAULT_PORT = 465;
const DEFAULT_TIMEOUT_SECONDS = 30;
const DEFAULT_MAX_RECIPIENTS = 50;
const DEFAULT_MAX_ATTACHMENTS_MB = 10;
const DEFAULT_MAX_ATTACHMENT_FILES = 10;
const DEFAULT_MAX_BODY_KB = 512;
const DEFAULT_POLL_SECONDS = 10;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_MAX_PER_HOUR = 100;
const DEFAULT_USER_MAX_PER_HOUR = 30;
const DEFAULT_LIST_LIMIT = 100;
const DEFAULT_IMAP_PORT = 993;
const DEFAULT_IMAP_POLL_SECONDS = 120;
const DEFAULT_IMAP_BATCH = 50;
const DEFAULT_IMAP_MAX_MESSAGE_MB = 25;
const DEFAULT_IMAP_ACCOUNTS_DAYS = 30;
const DEFAULT_SIGNATURE_SITE = 'www.pegpese.com.br';
const DEFAULT_SIGNATURE_NOTICE = 'Esta mensagem pode conter informações confidenciais. Se você a recebeu por engano, avise o remetente e apague-a.';

/**
 * Variáveis do envio. Só `MAIL_HOST` é sempre obrigatória: usuário e senha da
 * caixa do sistema vêm do banco (`mail_accounts.is_system`), e os do .env valem
 * apenas enquanto nenhuma caixa estiver marcada lá.
 */
const REQUIRED_VARIABLES = ['MAIL_HOST', 'MAIL_USER', 'MAIL_PASSWORD'];
const SERVER_VARIABLES = ['MAIL_HOST'];

/** @param {string|undefined} value @param {number} fallback @returns {number} */
function positiveNumber(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Lê uma flag. Valor não reconhecido cai no `fallback` — um erro de digitação
 * não pode, por exemplo, desligar a verificação de TLS.
 *
 * @param {string|undefined} value @param {boolean} fallback @returns {boolean}
 */
function flag(value, fallback) {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (['false', '0', 'no', 'nao', 'não', 'off'].includes(normalized)) return false;
    if (['true', '1', 'yes', 'sim', 'on'].includes(normalized)) return true;
    return fallback;
}

/** @param {string|undefined} value @returns {string} */
function text(value) {
    return String(value ?? '').trim();
}

/**
 * Monta a configuração a partir de um objeto de ambiente.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {Readonly<{
 *   enabled: boolean, host: string, port: number, secure: boolean,
 *   user: string, password: string, from: string, fromName: string,
 *   replyTo: string, redirectTo: string, timeoutMs: number,
 *   maxRecipients: number, maxAttachmentBytes: number, verifyTls: boolean,
 *   maxAttachmentFiles: number, maxBodyBytes: number, pollMs: number,
 *   maxAttempts: number, maxPerHour: number, userMaxPerHour: number,
 *   listLimit: number, missing: string[]
 * }>}
 */
function loadMailConfig(env = process.env) {
    const port = positiveNumber(env.MAIL_PORT, DEFAULT_PORT);
    const user = text(env.MAIL_USER);

    return Object.freeze({
        enabled: flag(env.MAIL_ENABLED, false),

        host: text(env.MAIL_HOST),
        port,
        // 465 = SSL direto. Nas outras portas (587) o nodemailer sobe para TLS
        // com STARTTLS — `secure: false` NÃO quer dizer conexão sem criptografia.
        secure: flag(env.MAIL_SECURE, port === 465),

        user,
        password: String(env.MAIL_PASSWORD ?? ''),

        // A Locaweb só aceita remetente que seja a própria caixa autenticada
        // (ou um alias dela). O padrão é a própria conta.
        from: text(env.MAIL_FROM) || user,
        // Quebra de linha no nome viraria injeção de cabeçalho.
        fromName: text(env.MAIL_FROM_NAME).replace(/[\r\n]+/g, ' '),
        replyTo: text(env.MAIL_REPLY_TO),

        redirectTo: text(env.MAIL_REDIRECT_TO),

        timeoutMs: positiveNumber(env.MAIL_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS) * 1000,
        maxRecipients: Math.floor(positiveNumber(env.MAIL_MAX_RECIPIENTS, DEFAULT_MAX_RECIPIENTS)),
        maxAttachmentBytes: positiveNumber(env.MAIL_MAX_ATTACHMENTS_MB, DEFAULT_MAX_ATTACHMENTS_MB) * 1024 * 1024,

        // Padrão `true`. A Locaweb tem certificado válido; só desligue para
        // diagnosticar, nunca em produção.
        verifyTls: flag(env.MAIL_VERIFY_TLS, true),

        // ─── Fila (Fase 2) ───────────────────────────────────────────────────
        // Quantos arquivos por e-mail (o tamanho total é maxAttachmentBytes).
        maxAttachmentFiles: Math.floor(positiveNumber(env.MAIL_MAX_ATTACHMENT_FILES, DEFAULT_MAX_ATTACHMENT_FILES)),
        // Corpo (html + texto) — protege a tabela e o SMTP de colagem gigante.
        maxBodyBytes: positiveNumber(env.MAIL_MAX_BODY_KB, DEFAULT_MAX_BODY_KB) * 1024,
        // De quanto em quanto tempo o worker olha a fila.
        pollMs: positiveNumber(env.MAIL_QUEUE_POLL_SECONDS, DEFAULT_POLL_SECONDS) * 1000,
        // Tentativas por e-mail, só para falha temporária (ver mail-retry.rules).
        maxAttempts: Math.min(10, Math.floor(positiveNumber(env.MAIL_MAX_ATTEMPTS, DEFAULT_MAX_ATTEMPTS))),
        // Teto do SERVIDOR por hora (todas as pessoas). Ajuste ao limite do
        // plano da Locaweb; passou, a fila espera a hora seguinte.
        maxPerHour: Math.floor(positiveNumber(env.MAIL_MAX_PER_HOUR, DEFAULT_MAX_PER_HOUR)),
        // Teto por PESSOA por hora, conferido ao enfileirar.
        userMaxPerHour: Math.floor(positiveNumber(env.MAIL_USER_MAX_PER_HOUR, DEFAULT_USER_MAX_PER_HOUR)),
        // Quantos envios a lista da tela mostra.
        listLimit: Math.min(500, Math.floor(positiveNumber(env.MAIL_LIST_LIMIT, DEFAULT_LIST_LIMIT))),

        // Só NOMES de variáveis — nunca valores. `missing` = o que falta para
        // enviar com o login do .env; `serverMissing` = o que falta para enviar
        // por qualquer caixa.
        missing: REQUIRED_VARIABLES.filter((name) => !text(env[name])),
        serverMissing: SERVER_VARIABLES.filter((name) => !text(env[name])),

        imap: loadImapConfig(env),

        // ─── Caixas por colaborador (Fase 5) ─────────────────────────────────
        // Chave que cifra as senhas das caixas no banco. Sem ela, o cadastro de
        // caixa recusa senha e o envio por caixa fica parado (o da caixa do
        // sistema continua). Nunca vai para log.
        accountsKey: parseAccountsKey(env.MAIL_ACCOUNTS_KEY),

        // Assinatura dos e-mails enviados por caixa de colaborador.
        signature: Object.freeze({
            enabled: flag(env.MAIL_SIGNATURE_ENABLED, true),
            // Ausente = valor padrão; presente e vazio = sem site / sem aviso.
            site: env.MAIL_SIGNATURE_SITE === undefined ? DEFAULT_SIGNATURE_SITE : text(env.MAIL_SIGNATURE_SITE),
            notice: env.MAIL_SIGNATURE_NOTICE === undefined ? DEFAULT_SIGNATURE_NOTICE : text(env.MAIL_SIGNATURE_NOTICE),
        }),
    });
}

/**
 * `MAIL_ACCOUNTS_KEY`: 32 bytes em base64 (44 caracteres) ou hex (64).
 * Gerar: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
 *
 * @returns {Readonly<{key: Buffer|null, error: string|null}>} `error` só diz o
 *   que está errado, nunca o valor.
 */
function parseAccountsKey(value) {
    const raw = text(value);
    if (!raw) return Object.freeze({ key: null, error: 'MAIL_ACCOUNTS_KEY não definida' });
    let key = null;
    if (/^[0-9a-f]{64}$/i.test(raw)) key = Buffer.from(raw, 'hex');
    else if (/^[A-Za-z0-9+/]{43}=?$/.test(raw)) key = Buffer.from(raw, 'base64');
    if (!key || key.length !== 32) {
        return Object.freeze({ key: null, error: 'MAIL_ACCOUNTS_KEY inválida (precisa de 32 bytes em base64 ou hex)' });
    }
    return Object.freeze({ key, error: null });
}

/**
 * Recebimento por IMAP (Fase 4) — worker `mail-receiver`.
 *
 * Desligado por padrão e com flag PRÓPRIA (`MAIL_IMAP_ENABLED`): ligar o envio
 * não pode, por tabela, começar a copiar a caixa de alguém para o banco. Ligue
 * só na caixa dedicada do sistema — tudo o que chega nela vira registro em
 * `mail_inbox`, visível para quem tem `MAIL_MANAGE`.
 *
 * A caixa do sistema é a marcada em `mail_accounts.is_system`. Sem nenhuma
 * marcada, usuário e senha são os do envio, a não ser que `MAIL_IMAP_USER`/
 * `MAIL_IMAP_PASSWORD` digam outra coisa (é a mesma caixa).
 *
 * As caixas de COLABORADOR (`mail_accounts`) têm uma segunda flag própria,
 * `MAIL_IMAP_ACCOUNTS_ENABLED`: usam o mesmo servidor, mas o endereço e a senha
 * de cada caixa vêm do banco, e só quem está ligado à caixa vê o que chega nela.
 *
 * @param {NodeJS.ProcessEnv} env
 */
function loadImapConfig(env) {
    const port = positiveNumber(env.MAIL_IMAP_PORT, DEFAULT_IMAP_PORT);
    const host = text(env.MAIL_IMAP_HOST) || text(env.MAIL_HOST);
    const user = text(env.MAIL_IMAP_USER) || text(env.MAIL_USER);
    const password = String(env.MAIL_IMAP_PASSWORD ?? '') || String(env.MAIL_PASSWORD ?? '');
    const filesUserId = Math.floor(positiveNumber(env.MAIL_IMAP_FILES_USER_ID, 0));

    return Object.freeze({
        enabled: flag(env.MAIL_IMAP_ENABLED, false),
        host,
        port,
        // 993 = SSL direto; 143 sobe com STARTTLS.
        secure: flag(env.MAIL_IMAP_SECURE, port === 993),
        user,
        password,
        mailbox: text(env.MAIL_IMAP_MAILBOX) || 'INBOX',
        pollMs: positiveNumber(env.MAIL_IMAP_POLL_SECONDS, DEFAULT_IMAP_POLL_SECONDS) * 1000,
        // Mensagens por ciclo — o resto fica para o próximo, sem perder nada.
        batch: Math.min(500, Math.floor(positiveNumber(env.MAIL_IMAP_BATCH, DEFAULT_IMAP_BATCH))),
        // Acima disso só o cabeçalho é guardado (assunto, remetente), sem corpo nem anexo.
        maxMessageBytes: positiveNumber(env.MAIL_IMAP_MAX_MESSAGE_MB, DEFAULT_IMAP_MAX_MESSAGE_MB) * 1024 * 1024,
        // Dono dos anexos (`_files.created_by_fk`) de mensagem que não é resposta
        // a um envio nosso. Resposta usa quem enviou o original.
        filesUserId: filesUserId || null,
        timeoutMs: positiveNumber(env.MAIL_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS) * 1000,
        verifyTls: flag(env.MAIL_VERIFY_TLS, true),
        accounts: Object.freeze({
            enabled: flag(env.MAIL_IMAP_ACCOUNTS_ENABLED, false),
            // Na primeira leitura de cada caixa, quantos dias para trás importar.
            days: Math.min(365, Math.max(1, Math.floor(positiveNumber(env.MAIL_IMAP_ACCOUNTS_DAYS, DEFAULT_IMAP_ACCOUNTS_DAYS)))),
        }),
        missing: [
            !host && 'MAIL_IMAP_HOST (ou MAIL_HOST)',
            !user && 'MAIL_IMAP_USER (ou MAIL_USER)',
            !password && 'MAIL_IMAP_PASSWORD (ou MAIL_PASSWORD)',
        ].filter(Boolean),
        serverMissing: [!host && 'MAIL_IMAP_HOST (ou MAIL_HOST)'].filter(Boolean),
    });
}

/**
 * Por que as caixas de colaborador não são lidas — `[]` = são. Só nomes de
 * variáveis, nunca valores.
 *
 * @param {ReturnType<typeof loadMailConfig>} config
 * @returns {string[]}
 */
function accountsReceivingBlockers(config) {
    return [
        !config.imap?.accounts?.enabled && 'MAIL_IMAP_ACCOUNTS_ENABLED',
        !config.imap?.host && 'MAIL_IMAP_HOST (ou MAIL_HOST)',
        !config.accountsKey?.key && 'MAIL_ACCOUNTS_KEY',
    ].filter(Boolean);
}

/**
 * O que pode ir para um log: sem senha.
 *
 * @param {ReturnType<typeof loadMailConfig>} config
 */
function describeMailConfig(config) {
    return {
        enabled: config.enabled,
        host: config.host || null,
        port: config.port,
        secure: config.secure,
        user: config.user || null,
        from: config.from || null,
        redirectTo: config.redirectTo || null,
        timeoutSeconds: config.timeoutMs / 1000,
        maxRecipients: config.maxRecipients,
        maxAttachmentsMb: config.maxAttachmentBytes / 1024 / 1024,
        verifyTls: config.verifyTls,
        maxAttachmentFiles: config.maxAttachmentFiles,
        maxBodyKb: config.maxBodyBytes / 1024,
        pollSeconds: config.pollMs / 1000,
        maxAttempts: config.maxAttempts,
        maxPerHour: config.maxPerHour,
        userMaxPerHour: config.userMaxPerHour,
        passwordSet: Boolean(config.password),
        missing: config.missing,
        accountsKeySet: Boolean(config.accountsKey?.key),
        accountsKeyError: config.accountsKey?.error ?? null,
        signatureEnabled: config.signature?.enabled ?? false,
        signatureSite: config.signature?.site || null,
        signatureNotice: Boolean(config.signature?.notice),
        imap: {
            enabled: config.imap.enabled,
            host: config.imap.host || null,
            port: config.imap.port,
            secure: config.imap.secure,
            user: config.imap.user || null,
            mailbox: config.imap.mailbox,
            pollSeconds: config.imap.pollMs / 1000,
            batch: config.imap.batch,
            maxMessageMb: config.imap.maxMessageBytes / 1024 / 1024,
            filesUserId: config.imap.filesUserId,
            passwordSet: Boolean(config.imap.password),
            missing: config.imap.missing,
            accountsEnabled: accountsReceivingBlockers(config).length === 0,
            accountsDays: config.imap.accounts.days,
        },
    };
}

const mailConfig = loadMailConfig();

module.exports = { mailConfig, loadMailConfig, describeMailConfig, accountsReceivingBlockers, REQUIRED_VARIABLES };
