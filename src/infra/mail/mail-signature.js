'use strict';

/**
 * @fileoverview Assinatura Peg Pese dos e-mails enviados por caixa de
 * colaborador (Fase 5). Visual aprovado em 09/12/2026:
 * `docs/mail-assinatura/assinatura-previa.html`.
 *
 * Montada pelo WORKER na hora do envio, com os dados guardados no pedido
 * (`mail_queue.signature`) — ninguém edita a própria. Regras de HTML de
 * e-mail: só tabela + estilo inline (o Outlook ignora <style>, flex e grid),
 * fonte de sistema, e o logo EMBUTIDO na mensagem (`cid:`), nunca link para
 * imagem de fora (Gmail/Outlook bloqueiam por padrão).
 *
 * @module infra/mail/mail-signature
 */

const fs = require('fs');
const path = require('path');

const LOGO_CID = 'logo-pegpese@gipp';
const LOGO_FILE = path.join(__dirname, 'assets', 'logo-pegpese-assinatura.png');

const BRAND = Object.freeze({
    green: '#78B848',
    greenDark: '#4F7A3C',
    orange: '#D9573A',
    text: '#333333',
    muted: '#666666',
    faint: '#8A8A8A',
});

const FONT = 'font-family:Arial,Helvetica,sans-serif;';

let logoCache = null;
/** Lido uma vez (6,5 KB). */
function logoContent() {
    if (!logoCache) logoCache = fs.readFileSync(LOGO_FILE);
    return logoCache;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const bareSite = (site) => String(site ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');

function contactRow(label, content) {
    return `<tr><td style="${FONT}font-size:13px;line-height:20px;color:${BRAND.text};padding:0;">`
        + `<span style="color:${BRAND.orange};font-weight:bold;">${label}</span>&nbsp;&nbsp;${content}</td></tr>`;
}

/**
 * @typedef {object} SignatureData dados guardados no pedido
 * @property {string} name
 * @property {string|null} [job_title]
 * @property {string|null} [department]
 * @property {string} email
 * @property {string|null} [phone]
 */

/**
 * @param {SignatureData} data
 * @param {{site?: string, notice?: string, logoSrc?: string}} [options]
 *   `logoSrc`: `cid:` no envio (padrão); `data:` na prévia da tela.
 * @returns {{html: string, text: string}}
 */
function renderSignature(data, { site = '', notice = '', logoSrc = `cid:${LOGO_CID}` } = {}) {
    const name = oneLine(data.name, 150);
    const email = oneLine(data.email, 254);
    const phone = oneLine(data.phone, 30);
    const web = bareSite(site);
    const subtitle = [data.job_title, data.department].map((v) => oneLine(v, 100)).filter(Boolean);
    const link = (href, label) => `<a href="${esc(href)}" style="color:${BRAND.text};text-decoration:none;">${esc(label)}</a>`;

    const rows = [
        phone && contactRow('T', link(`tel:${phone.replace(/[^\d+]/g, '')}`, phone)),
        email && contactRow('E', link(`mailto:${email}`, email)),
        web && contactRow('W', link(`https://${web}`, web)),
    ].filter(Boolean).join('');

    const html = [
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:16px;">',
        '<tr>',
        '<td valign="middle" style="padding:0 8px 0 0;">',
        `<img src="${esc(logoSrc)}" width="104" height="98" alt="Peg Pese Hortifruti" style="display:block;border:0;outline:none;width:104px;height:98px;">`,
        '</td>',
        `<td valign="middle" style="border-left:3px solid ${BRAND.green};padding:2px 0 2px 16px;">`,
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">',
        `<tr><td style="${FONT}font-size:16px;line-height:21px;font-weight:bold;color:${BRAND.greenDark};padding:0;">${esc(name)}</td></tr>`,
        subtitle.length
            ? `<tr><td style="${FONT}font-size:13px;line-height:18px;color:${BRAND.muted};padding:0 0 8px 0;">${subtitle.map(esc).join(' &middot; ')}</td></tr>`
            : '',
        rows,
        '</table>',
        '</td>',
        '</tr>',
        notice
            ? `<tr><td colspan="2" style="${FONT}font-size:11px;line-height:15px;color:${BRAND.faint};padding:14px 0 0 0;max-width:520px;">${esc(notice)}</td></tr>`
            : '',
        '</table>',
    ].join('');

    const text = [
        '-- ',
        name,
        subtitle.join(' · '),
        'Peg Pese Hortifruti',
        phone && `Tel.: ${phone}`,
        email && `E-mail: ${email}`,
        web,
        notice && `\n${notice}`,
    ].filter(Boolean).join('\n');

    return { html, text };
}

/** Texto puro → HTML de e-mail (escapado, quebras de linha preservadas). */
function textToHtml(text) {
    return `<div style="${FONT}font-size:14px;line-height:21px;color:#222222;">${esc(text).replace(/\r?\n/g, '<br>')}</div>`;
}

/**
 * Acrescenta a assinatura ao corpo. Corpo só em texto ganha também uma versão
 * HTML (a assinatura tem logo); corpo em HTML recebe a assinatura antes do
 * `</body>`, se houver, senão no fim.
 *
 * @param {{html?: string, text?: string}} body
 * @param {SignatureData} data
 * @param {{site?: string, notice?: string}} options
 * @returns {{html: string, text: string|undefined, attachments: Array<object>}}
 */
function applySignature(body, data, options = {}) {
    const signature = renderSignature(data, options);
    const baseHtml = body.html ? String(body.html) : textToHtml(body.text ?? '');
    const html = /<\/body>/i.test(baseHtml)
        ? baseHtml.replace(/<\/body>/i, `${signature.html}</body>`)
        : `${baseHtml}${signature.html}`;
    const text = body.text ? `${body.text}\n\n${signature.text}` : undefined;
    return {
        html,
        text,
        attachments: [{
            filename: 'logo-pegpese.png',
            content: logoContent(),
            contentType: 'image/png',
            cid: LOGO_CID,
        }],
    };
}

/**
 * Nome no "De:". Caixa compartilhada: a pessoa + a caixa ("Fulano · Suporte
 * TI Peg Pese"); pessoal: o nome cadastrado da caixa.
 */
function senderDisplayName({ personName, accountName, shared }) {
    const account = oneLine(accountName, 100);
    const person = oneLine(personName, 100);
    return (shared && person ? `${person} · ${account}` : account || person).slice(0, 200);
}

/** Prévia para a tela: logo em `data:` (a tela não tem o `cid:`). */
function previewSignature(data, options = {}) {
    return renderSignature(data, { ...options, logoSrc: `data:image/png;base64,${logoContent().toString('base64')}` });
}

module.exports = { renderSignature, applySignature, senderDisplayName, previewSignature, textToHtml, LOGO_CID, BRAND };
