'use strict';

/**
 * @fileoverview Assinatura Peg Pese dos e-mails enviados por caixa de
 * colaborador (Fase 5). Modelo definido pelo Hygor em 23/12/2026; prévia em
 * `docs/mail-assinatura/assinatura-previa.html`.
 *
 * Montada pelo WORKER na hora do envio, com os dados guardados no pedido
 * (`mail_queue.signature`) — ninguém edita a própria. Regras de HTML de
 * e-mail: só tabela + estilo inline (o Outlook ignora <style>, flex e grid),
 * fonte de sistema, e as imagens EMBUTIDAS na mensagem (`cid:`), nunca link
 * para imagem de fora (Gmail/Outlook bloqueiam por padrão).
 *
 * @module infra/mail/mail-signature
 */

const fs = require('fs');
const path = require('path');

const ASSETS = path.join(__dirname, 'assets');

/** Imagens do modelo: 13 KB no total. Os ícones têm 3x o tamanho exibido. */
const IMAGES = Object.freeze({
    logo: 'logo-pegpese-assinatura.png',
    faixa: 'assinatura-faixa.png',
    whatsapp: 'assinatura-whatsapp.png',
    telefone: 'assinatura-telefone.png',
    email: 'assinatura-email.png',
    redes: 'assinatura-redes.png',
    linkedin: 'assinatura-linkedin.png',
    endereco: 'assinatura-endereco.png',
    site: 'assinatura-site.png',
});
const imageCid = (key) => `${key}-pegpese@gipp`;
const LOGO_CID = imageCid('logo');

/** Rodapé do modelo, igual para todo mundo. */
const COMPANY = Object.freeze({
    social: 'pegpese',
    linkedin: 'company/pegpesehortifruti',
    address: 'Av. Interlagos Nº5.220 - São Paulo - SP',
});

const BRAND = Object.freeze({
    name: '#4D6E22',
    subtitle: '#5F8F1F',
    text: '#6B7150',
    band: '#2B3C12',
    divider: '#C4C8B8',
    faint: '#767676',
});

// O modelo usa Montserrat, que não vem instalada e não dá para embutir. A Century
// Gothic (vem com o Office) é a mais parecida e vai primeiro: com uma fonte que
// não existe na frente, o Outlook cai na Times New Roman.
const FONT = "font-family:'Century Gothic',Montserrat,Arial,Helvetica,sans-serif;";

const imageCache = new Map();
/** Cada arquivo é lido uma vez. */
function imageContent(key) {
    if (!imageCache.has(key)) imageCache.set(key, fs.readFileSync(path.join(ASSETS, IMAGES[key])));
    return imageCache.get(key);
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const bareSite = (site) => String(site ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');

const NAME_PARTICLES = new Set(['da', 'das', 'de', 'do', 'dos', 'e']);

/** Nome do cadastro todo em maiúsculas → "Ana Maria dos Santos". Já em caixa normal, não muda. */
function displayName(value) {
    const name = oneLine(value, 150);
    if (name !== name.toLocaleUpperCase('pt-BR')) return name;
    return name.toLocaleLowerCase('pt-BR').split(/\s+/)
        .map((word, index) => (index > 0 && NAME_PARTICLES.has(word)
            ? word
            : word.replace(/(^|[-'])(\p{L})/gu, (_match, before, letter) => before + letter.toLocaleUpperCase('pt-BR'))))
        .join(' ');
}

/** Celular brasileiro (com DDD): é o número que aparece com o ícone do WhatsApp. */
function isMobile(phone) {
    return /^(55)?0?[1-9]{2}9\d{8}$/.test(String(phone ?? '').replace(/\D/g, ''));
}

/**
 * @typedef {object} SignatureData dados guardados no pedido
 * @property {string} name
 * @property {string|null} [job_title]
 * @property {string|null} [department]
 * @property {string} email
 * @property {string|null} [whatsapp] celular (pedidos antigos na fila não têm)
 * @property {string|null} [phone]
 */

/**
 * @param {SignatureData} data
 * @param {{site?: string, notice?: string, imageSrc?: (key: string) => string}} [options]
 *   `imageSrc`: `cid:` no envio (padrão); `data:` na prévia da tela.
 * @returns {{html: string, text: string, images: string[]}} `images`: as que o HTML usa
 */
function renderSignature(data, { site = '', notice = '', imageSrc = (key) => `cid:${imageCid(key)}` } = {}) {
    const name = displayName(data.name);
    const email = oneLine(data.email, 254);
    const whatsapp = oneLine(data.whatsapp, 30);
    const phone = oneLine(data.phone, 30);
    const web = bareSite(site);
    const subtitle = [data.job_title, data.department].map((v) => oneLine(v, 100)).filter(Boolean);
    const images = [];

    const img = (key, width, height, alt = '') => {
        images.push(key);
        return `<img src="${esc(imageSrc(key))}" width="${width}" height="${height}" alt="${esc(alt)}" `
            + `style="display:block;border:0;outline:none;width:${width}px;height:${height}px;">`;
    };
    const table = (rows) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">${rows}</table>`;
    const link = (href, label) => `<a href="${esc(href)}" style="color:${BRAND.text};text-decoration:none;">${esc(label)}</a>`;
    /** Uma linha "ícone + texto" (tabela própria: a largura do ícone varia). */
    const line = (icon, content, size, height) => table(`<tr><td valign="middle" style="padding:0;">${icon}</td>`
        + `<td valign="middle" style="${FONT}font-size:${size}px;line-height:${height}px;color:${BRAND.text};padding:0 0 0 4px;white-space:nowrap;">${content}</td></tr>`);

    const contacts = [
        whatsapp && line(img('whatsapp', 14, 14, 'WhatsApp:'), link(`https://wa.me/${whatsappNumber(whatsapp)}`, whatsapp), 13, 17),
        phone && line(img('telefone', 14, 14, 'Telefone:'), link(`tel:${phone.replace(/[^\d+]/g, '')}`, phone), 13, 17),
        email && line(img('email', 14, 14, 'E-mail:'), link(`mailto:${email}`, email), 13, 17),
    ].filter(Boolean).join('');

    const company = [
        line(img('redes', 48, 14, 'Facebook, Instagram e Twitter:'), esc(COMPANY.social), 12, 17),
        line(img('linkedin', 14, 14, 'LinkedIn:'), esc(COMPANY.linkedin), 12, 17),
        line(img('endereco', 14, 14, 'Endereço:'), esc(COMPANY.address), 12, 17),
    ].join('');

    const html = [
        '<table role="presentation" width="531" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="border-collapse:collapse;margin-top:16px;width:531px;table-layout:fixed;background-color:#ffffff;">',
        '<tr>',
        // A cor de fundo continua a faixa quando o conteúdo passa da altura dela.
        `<td rowspan="2" width="37" valign="top" bgcolor="${BRAND.band}" style="width:37px;padding:0;background-color:${BRAND.band};">${img('faixa', 37, 186)}</td>`,
        `<td width="140" valign="top" style="width:130px;padding:16px 0 0 10px;">${img('logo', 109, 99, 'Peg Pese Hortifruti')}</td>`,
        '<td width="354" valign="top" style="width:354px;padding:15px 0 0 0;">',
        `<div style="${FONT}font-size:20px;line-height:26px;font-weight:bold;color:${BRAND.name};">${esc(name)}</div>`,
        subtitle.length
            ? `<div style="${FONT}font-size:13px;line-height:17px;color:${BRAND.subtitle};">${subtitle.map(esc).join(' &middot; ')}</div>`
            : '',
        `<div style="font-size:0;line-height:0;height:9px;">&nbsp;</div>${contacts}`,
        '</td>',
        '</tr>',
        '<tr><td colspan="2" valign="bottom" style="padding:10px 0 4px 10px;">',
        '<table role="presentation" width="484" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:484px;"><tr>',
        `<td valign="top" style="padding:0;">${company}</td>`,
        web
            ? `<td valign="top" align="right" style="padding:0 28px 0 0;">${table(`<tr><td valign="top" style="padding:1px 5px 0 0;">${img('site', 14, 14, 'Site:')}</td>`
                + `<td valign="top" height="30" style="${FONT}height:30px;font-size:12px;line-height:17px;border-left:1px solid ${BRAND.divider};padding:0 0 0 5px;white-space:nowrap;">${link(`https://${web}`, web)}</td></tr>`)}</td>`
            : '',
        '</tr></table>',
        '</td></tr>',
        notice
            ? `<tr><td colspan="3" style="${FONT}font-size:10px;line-height:14px;color:${BRAND.faint};padding:10px 0 0 0;">${esc(notice)}</td></tr>`
            : '',
        '</table>',
    ].join('');

    const text = [
        '-- ',
        name,
        subtitle.join(' · '),
        'Peg Pese Hortifruti',
        whatsapp && `WhatsApp: ${whatsapp}`,
        phone && `Tel.: ${phone}`,
        email && `E-mail: ${email}`,
        COMPANY.address,
        web,
        notice && `\n${notice}`,
    ].filter(Boolean).join('\n');

    return { html, text, images };
}

/** Número no formato do `wa.me`: só dígitos, com o código do país. */
function whatsappNumber(phone) {
    const digits = String(phone).replace(/\D/g, '');
    return digits.length > 11 && digits.startsWith('55') ? digits : `55${digits.replace(/^0/, '')}`;
}

/** Texto puro → HTML de e-mail (escapado, quebras de linha preservadas). */
function textToHtml(text) {
    return `<div style="${FONT}font-size:14px;line-height:21px;color:#222222;">${esc(text).replace(/\r?\n/g, '<br>')}</div>`;
}

/**
 * Acrescenta a assinatura ao corpo. Corpo só em texto ganha também uma versão
 * HTML (a assinatura tem imagens); corpo em HTML recebe a assinatura antes do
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
        attachments: signature.images.map((key) => ({
            filename: IMAGES[key],
            content: imageContent(key),
            contentType: 'image/png',
            cid: imageCid(key),
        })),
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

/** Prévia para a tela: imagens em `data:` (a tela não tem o `cid:`). */
function previewSignature(data, options = {}) {
    return renderSignature(data, { ...options, imageSrc: (key) => `data:image/png;base64,${imageContent(key).toString('base64')}` });
}

module.exports = { renderSignature, applySignature, senderDisplayName, previewSignature, textToHtml, isMobile, LOGO_CID };
