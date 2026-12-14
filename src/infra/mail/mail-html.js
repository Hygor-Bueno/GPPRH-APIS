'use strict';

/**
 * @fileoverview Corpo em HTML escrito na tela → HTML seguro para guardar e
 * enviar.
 *
 * O editor da tela produz só formatação simples (negrito, itálico, sublinhado,
 * listas, link, citação). O navegador é de quem digita — o que chega aqui pode
 * ter qualquer coisa — então a lista é fechada no servidor: tag fora dela é
 * removida (o texto fica), atributo fora dela some, link só `http(s)`/`mailto`.
 * Sem `style`, `class`, imagem nem tabela: o visual do e-mail é da assinatura.
 *
 * Só para o que vem da tela (`source = API`). E-mail montado por outro módulo
 * do backend é HTML nosso e passa como está.
 *
 * @module infra/mail/mail-html
 */

const sanitizeHtml = require('sanitize-html');

const ALLOWED_TAGS = ['p', 'div', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'ul', 'ol', 'li', 'a', 'blockquote', 'hr'];

const OPTIONS = Object.freeze({
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ['href', 'target', 'rel'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    // Conteúdo de script/style some junto com a tag (não vira texto solto).
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'head'],
    transformTags: {
        // Link de e-mail abre fora; `noopener` para não dar acesso à janela.
        a: (tagName, attribs) => ({
            tagName,
            attribs: attribs.href ? { href: attribs.href, target: '_blank', rel: 'noopener noreferrer' } : {},
        }),
        strike: 's',
    },
    exclusiveFilter: (frame) => frame.tag === 'a' && !frame.attribs.href && !frame.text.trim(),
});

/**
 * @param {unknown} html
 * @returns {string} HTML limpo; `''` se não sobrou texto visível
 */
function sanitizeMailHtml(html) {
    if (typeof html !== 'string' || !html.trim()) return '';
    const clean = sanitizeHtml(html, OPTIONS).trim();
    return htmlHasText(clean) ? clean : '';
}

/** Há algo legível? (`<p><br></p>` do editor vazio não conta.) */
function htmlHasText(html) {
    return sanitizeHtml(String(html ?? ''), { allowedTags: [], allowedAttributes: {} })
        .replace(/&nbsp;|&#160;/gi, ' ')
        .trim().length > 0;
}

module.exports = { sanitizeMailHtml, htmlHasText, ALLOWED_TAGS };
