/**
 * Smoke test do envio de e-mail (SMTP da Locaweb) — manda NO MÁXIMO um e-mail.
 *
 * Responde, antes de qualquer deploy:
 *   1. o servidor alcança o SMTP nas portas 465 e 587? (só abre e fecha o socket)
 *   2. o login com MAIL_USER / MAIL_PASSWORD é aceito? (`verify`, não envia nada)
 *   3. um e-mail de teste sai e chega? (só com `--to=`)
 *
 * Usa o MESMO `MailService` que a fila vai usar, sem HTTP e sem banco.
 * Força `MAIL_ENABLED=true` só dentro deste processo: rodar o script já é a
 * decisão explícita de enviar. O `.env` do servidor pode (e deve) continuar
 * com `MAIL_ENABLED=false` até a Fase 2.
 *
 * Nunca imprime a senha — só se ela está definida.
 *
 * Uso: ver `scripts/mail-smoke.sh` (imagem descartável, o container de
 * produção não é tocado). Direto, com Node na máquina:
 *
 *   node scripts/mail-smoke.js                       # rede + login, não envia
 *   node scripts/mail-smoke.js --to=voce@empresa.com # rede + login + 1 e-mail
 *   node scripts/mail-smoke.js --imap                # rede + login + login IMAP
 *
 * `--imap` (passo 4): login no IMAP e a pasta aberta em SOMENTE LEITURA —
 * mostra quantas mensagens há e sai. Não lê, não marca como lida, não move.
 */

'use strict';

require('dotenv').config();

const net = require('net');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const { loadMailConfig, describeMailConfig } = require(path.join(SRC, 'config/mail'));
const { MailService, isValidEmail } = require(path.join(SRC, 'infra/mail/mail.service'));
const { MailImapClient } = require(path.join(SRC, 'infra/mail/mail-imap.client'));

const PORTS_TO_PROBE = [465, 587];
const PROBE_TIMEOUT_MS = 10000;

function parseArgs(argv) {
    const args = {};
    for (const arg of argv) {
        const match = /^--([^=]+)(?:=(.*))?$/.exec(arg);
        if (match) args[match[1]] = match[2] ?? true;
    }
    return args;
}

/** Abre e fecha um socket TCP. Não fala SMTP, não autentica. */
function probePort(host, port) {
    return new Promise((resolve) => {
        const started = Date.now();
        const socket = net.connect({ host, port });
        const done = (result) => {
            socket.destroy();
            resolve({ port, ms: Date.now() - started, ...result });
        };
        socket.setTimeout(PROBE_TIMEOUT_MS, () => done({ ok: false, error: 'TIMEOUT' }));
        socket.once('connect', () => done({ ok: true }));
        socket.once('error', (err) => done({ ok: false, error: err.code || err.message }));
    });
}

function line(label, value) {
    console.log(`${label.padEnd(26)} ${value}`);
}

function printMailError(err) {
    line('  código', err.code ?? '-');
    line('  repetível', String(err.retryable ?? '-'));
    line('  código SMTP', err.smtpCode ?? '-');
    line('  mensagem', err.message);
    if (err.details) {
        line('  nodemailer', err.details.nodemailerCode ?? '-');
        line('  comando', err.details.command ?? '-');
        line('  resposta do servidor', err.details.response ?? '-');
    }
}

/**
 * Login no IMAP e abertura da pasta em SOMENTE LEITURA (EXAMINE). Não baixa
 * mensagem, não marca como lida, não move. Independe de MAIL_IMAP_ENABLED:
 * serve justamente para validar antes de ligar.
 */
async function checkImap(imapConfig) {
    console.log(`\n=== 4. Login no IMAP ${imapConfig.host}:${imapConfig.port} (somente leitura) ===`);
    if (imapConfig.missing.length > 0) {
        line('IMAP', `ABORTADO: faltam ${imapConfig.missing.join(', ')}`);
        return false;
    }
    const probe = await probePort(imapConfig.host, imapConfig.port);
    line(`porta ${probe.port}`, probe.ok ? `OK (${probe.ms} ms)` : `FALHOU: ${probe.error} (${probe.ms} ms)`);
    if (!probe.ok) return false;

    const client = new MailImapClient({ config: imapConfig });
    const started = Date.now();
    try {
        await client.connect();
        line('login', `OK (${Date.now() - started} ms)`);
        const box = await client.openReadOnly(imapConfig.mailbox);
        line('pasta', `${imapConfig.mailbox} aberta só para leitura`);
        line('mensagens na pasta', String(box.exists));
        line('próximo UID', String(box.uidNext));
        line('UIDVALIDITY', box.uidValidity);
        console.log('\nAo ligar MAIL_IMAP_ENABLED, só o que chegar DEPOIS disso é copiado (o histórico não).');
        return true;
    } catch (err) {
        line('IMAP', 'FALHOU');
        line('  código', err.code ?? err.serverResponseCode ?? '-');
        line('  mensagem', err.responseText ?? err.message);
        return false;
    } finally {
        await client.close();
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const to = typeof args.to === 'string' ? args.to.trim() : '';

    if (args.to !== undefined && !isValidEmail(to)) {
        console.log('ABORTADO: --to precisa ser um e-mail válido.');
        process.exitCode = 2;
        return;
    }

    const config = loadMailConfig({ ...process.env, MAIL_ENABLED: 'true' });

    console.log('=== Configuração (sem senha) ===');
    const described = describeMailConfig(config);
    for (const [key, value] of Object.entries(described)) {
        if (key === 'imap') continue;
        line(key, Array.isArray(value) ? value.join(', ') || '-' : String(value));
    }
    if (args.imap) {
        console.log('\n=== Recebimento — IMAP (sem senha) ===');
        for (const [key, value] of Object.entries(described.imap)) {
            line(key, Array.isArray(value) ? value.join(', ') || '-' : String(value));
        }
    }

    if (config.missing.length > 0) {
        console.log(`\nABORTADO: faltam no .env: ${config.missing.join(', ')}`);
        process.exitCode = 2;
        return;
    }

    console.log('\n=== 1. Rede (só abre e fecha a conexão) ===');
    const probes = await Promise.all(PORTS_TO_PROBE.map((port) => probePort(config.host, port)));
    for (const probe of probes) {
        line(`porta ${probe.port}`, probe.ok ? `OK (${probe.ms} ms)` : `FALHOU: ${probe.error} (${probe.ms} ms)`);
    }
    const configuredProbe = probes.find((probe) => probe.port === config.port);
    if (configuredProbe && !configuredProbe.ok) {
        console.log(`\nABORTADO: a porta configurada (${config.port}) não abriu. Verifique firewall/saída do servidor.`);
        process.exitCode = 1;
        return;
    }

    const service = new MailService({ config });

    try {
        console.log('\n=== 2. Login no SMTP (verify — não envia nada) ===');
        let started = Date.now();
        try {
            await service.verify();
            line('login', `OK (${Date.now() - started} ms)`);
        } catch (err) {
            line('login', 'FALHOU');
            printMailError(err);
            process.exitCode = 1;
            return;
        }

        if (args.imap) {
            const ok = await checkImap(config.imap);
            if (!ok) {
                process.exitCode = 1;
                return;
            }
        }

        if (!to) {
            console.log('\nSem --to: nenhum e-mail enviado. Rede e login validados.');
            return;
        }

        console.log(`\n=== 3. Envio de 1 e-mail de teste para ${to} ===`);
        if (config.redirectTo) line('atenção', `MAIL_REDIRECT_TO ativo — vai para ${config.redirectTo}`);

        const now = new Date();
        const stamp = now.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
        started = Date.now();
        try {
            const result = await service.send({
                to,
                subject: `Teste de envio — GIPP (${stamp})`,
                text: [
                    'Este é um e-mail de teste do sistema GIPP.',
                    '',
                    `Enviado em: ${stamp}`,
                    `Servidor: ${os.hostname()}`,
                    `SMTP: ${config.host}:${config.port} (secure=${config.secure})`,
                    '',
                    'Se chegou na caixa de entrada (e não no spam), a Fase 1 está validada.',
                ].join('\n'),
                html: [
                    '<p>Este é um e-mail de teste do sistema <strong>GIPP</strong>.</p>',
                    `<p>Enviado em: ${stamp}<br>Servidor: ${os.hostname()}<br>`,
                    `SMTP: ${config.host}:${config.port} (secure=${config.secure})</p>`,
                    '<p>Se chegou na caixa de entrada (e não no spam), a Fase 1 está validada.</p>',
                ].join(''),
            });
            line('envio', `OK (${Date.now() - started} ms)`);
            line('messageId', result.messageId ?? '-');
            line('aceitos', result.accepted.join(', ') || '-');
            line('recusados', result.rejected.join(', ') || '-');
            line('resposta do servidor', result.response ?? '-');
            line('redirecionado', String(result.redirected));
            if (result.rejected.length > 0) process.exitCode = 1;
        } catch (err) {
            line('envio', 'FALHOU');
            printMailError(err);
            process.exitCode = 1;
        }
    } finally {
        service.close();
    }
}

main().catch((err) => {
    console.error('ABORTADO: erro inesperado:', err?.message ?? err);
    process.exitCode = 1;
});
