'use strict';

/**
 * @fileoverview Cifra das senhas das caixas de e-mail (`mail_accounts`).
 *
 * A senha precisa VOLTAR (é ela que faz o login no SMTP/IMAP), então não dá
 * para usar hash como a do `_user`. Vai cifrada com AES-256-GCM:
 *
 * - chave de 32 bytes em `MAIL_ACCOUNTS_KEY` (.env do servidor) — nunca no
 *   banco, nunca em log. Uma cópia do banco sozinha não abre nada;
 * - IV aleatório por senha (12 bytes) e a etiqueta de autenticação (16):
 *   qualquer bit alterado na coluna faz a leitura falhar, em vez de devolver
 *   lixo;
 * - "dado associado" = o endereço da caixa: a cifra de uma caixa não serve
 *   colada na linha de outra. Trocar o endereço exige cadastrar a senha de novo.
 *
 * Formato gravado: `v1:<base64(iv | tag | cifra)>` (o prefixo permite trocar o
 * algoritmo no futuro sem confundir as linhas antigas).
 *
 * @module infra/mail/mail-credentials.cipher
 */

const crypto = require('crypto');
const { AppError } = require('../../errors/app.error');

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PASSWORD_LENGTH = 200;

const keyMissing = (reason) => new AppError(
    'As senhas das caixas de e-mail não podem ser lidas nem gravadas: a chave do servidor não está configurada. Fale com a TI.',
    503,
    { code: 'MAIL_ACCOUNTS_KEY_MISSING', details: reason },
);

const aad = (address) => Buffer.from(`mail_account:${String(address).trim().toLowerCase()}`);

class MailCredentialsCipher {
    /** @param {{key: Buffer|null, error: string|null}} accountsKey `mailConfig.accountsKey` */
    constructor(accountsKey) {
        this.key = accountsKey?.key ?? null;
        this.keyError = accountsKey?.error ?? 'MAIL_ACCOUNTS_KEY não definida';
    }

    get ready() {
        return Boolean(this.key);
    }

    /**
     * @param {string} password
     * @param {string} address endereço da caixa (vira dado associado)
     * @returns {string}
     */
    encrypt(password, address) {
        if (!this.key) throw keyMissing(this.keyError);
        const value = String(password ?? '');
        if (!value) throw new AppError('Informe a senha da caixa.', 400, { code: 'MAIL_ACCOUNT_PASSWORD_REQUIRED' });
        // 400 bytes cifrados cabem nos 600 de `password_enc` (base64 + iv + tag),
        // mesmo com acento (2-4 bytes por caractere).
        if (value.length > MAX_PASSWORD_LENGTH || Buffer.byteLength(value, 'utf8') > 400) {
            throw new AppError(`A senha passa de ${MAX_PASSWORD_LENGTH} caracteres.`, 400, { code: 'MAIL_ACCOUNT_PASSWORD_INVALID' });
        }
        const iv = crypto.randomBytes(IV_BYTES);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
        cipher.setAAD(aad(address));
        const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
        return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')}`;
    }

    /**
     * @param {string} stored valor de `password_enc`
     * @param {string} address
     * @returns {string}
     */
    decrypt(stored, address) {
        if (!this.key) throw keyMissing(this.keyError);
        const [version, payload] = String(stored ?? '').split(':');
        if (version !== VERSION || !payload) throw unreadable();
        const data = Buffer.from(payload, 'base64');
        if (data.length <= IV_BYTES + TAG_BYTES) throw unreadable();
        try {
            const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, data.subarray(0, IV_BYTES));
            decipher.setAAD(aad(address));
            decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
            return Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
        } catch {
            throw unreadable();
        }
    }
}

/** Chave trocada, coluna mexida ou endereço alterado: recadastrar a senha. */
function unreadable() {
    return new AppError('A senha gravada desta caixa não pôde ser lida (chave trocada ou cadastro alterado). Cadastre a senha de novo.', 409, {
        code: 'MAIL_ACCOUNT_PASSWORD_UNREADABLE',
    });
}

module.exports = { MailCredentialsCipher, MAX_PASSWORD_LENGTH };
