'use strict';

/**
 * Assinatura de e-mail Peg Pese — rascunho para aprovação do visual.
 * Depois vira `src/infra/mail/mail-signature.js` no backend, montada na hora
 * do envio com os dados do cadastro (ninguém edita a própria).
 *
 * Regras de HTML de e-mail: só tabela + estilo inline (o Outlook ignora CSS de
 * <style> e flex/grid), fonte de sistema, logo embutido (cid:) com largura e
 * altura fixas, nada de imagem externa.
 */

const BRAND = Object.freeze({
    green: '#78B848',      // "PEG" / folha
    greenDark: '#4F7A3C',  // "PESE" — contraste 5:1 no branco
    orange: '#D9573A',     // mão de cima
    text: '#333333',
    muted: '#666666',
    faint: '#8A8A8A',
});

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FONT = 'font-family:Arial,Helvetica,sans-serif;';

function contactRow(label, content) {
    return `<tr><td style="${FONT}font-size:13px;line-height:20px;color:${BRAND.text};padding:0;">`
        + `<span style="color:${BRAND.orange};font-weight:bold;">${label}</span>&nbsp;&nbsp;${content}</td></tr>`;
}

/**
 * @param {object} d
 * @param {string} d.name
 * @param {string} [d.role]        cargo
 * @param {string} [d.department]  departamento (na caixa compartilhada, o nome da caixa)
 * @param {string} d.email
 * @param {string} [d.phone]
 * @param {string} [d.site]
 * @param {string} [d.notice]      aviso de confidencialidade
 * @param {string} d.logoSrc       `cid:logo-pegpese` no envio; data: URI na prévia
 * @returns {{html: string, text: string}}
 */
function renderSignature(d) {
    const subtitle = [d.role, d.department].filter(Boolean).map(esc).join(' &middot; ');
    const link = (href, label) => `<a href="${esc(href)}" style="color:${BRAND.text};text-decoration:none;">${esc(label)}</a>`;
    const rows = [
        d.phone && contactRow('T', link(`tel:${String(d.phone).replace(/[^\d+]/g, '')}`, d.phone)),
        contactRow('E', link(`mailto:${d.email}`, d.email)),
        d.site && contactRow('W', link(`https://${String(d.site).replace(/^https?:\/\//, '')}`, String(d.site).replace(/^https?:\/\//, ''))),
    ].filter(Boolean).join('');

    const html = `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:16px;">
  <tr>
    <td valign="middle" style="padding:0 8px 0 0;">
      <img src="${esc(d.logoSrc)}" width="104" height="98" alt="Peg Pese Hortifruti" style="display:block;border:0;outline:none;width:104px;height:98px;">
    </td>
    <td valign="middle" style="border-left:3px solid ${BRAND.green};padding:2px 0 2px 16px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
        <tr><td style="${FONT}font-size:16px;line-height:21px;font-weight:bold;color:${BRAND.greenDark};padding:0;">${esc(d.name)}</td></tr>
        ${subtitle ? `<tr><td style="${FONT}font-size:13px;line-height:18px;color:${BRAND.muted};padding:0 0 8px 0;">${subtitle}</td></tr>` : ''}
        ${rows}
      </table>
    </td>
  </tr>
  ${d.notice ? `<tr><td colspan="2" style="${FONT}font-size:11px;line-height:15px;color:${BRAND.faint};padding:14px 0 0 0;max-width:520px;">${esc(d.notice)}</td></tr>` : ''}
</table>`.trim();

    const text = [
        '-- ',
        d.name,
        [d.role, d.department].filter(Boolean).join(' · '),
        'Peg Pese Hortifruti',
        d.phone && `Tel.: ${d.phone}`,
        `E-mail: ${d.email}`,
        d.site && String(d.site).replace(/^https?:\/\//, ''),
        d.notice && `\n${d.notice}`,
    ].filter(Boolean).join('\n');

    return { html, text };
}

/** Nome que aparece no "De:" — na caixa do departamento, a pessoa + a caixa. */
function displayName({ personName, accountName, shared }) {
    return shared ? `${personName} · ${accountName}` : personName;
}

module.exports = { renderSignature, displayName, BRAND };
