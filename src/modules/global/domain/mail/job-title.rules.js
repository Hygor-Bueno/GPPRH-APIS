'use strict';

/**
 * @fileoverview Cargo do Protheus → texto de assinatura.
 *
 * A função vem da folha em maiúsculas ("ANALISTA DE SISTEMAS PL",
 * "AUX ADMINISTRATIVO II"). Na assinatura fica melhor em caixa normal. A regra
 * é só de apresentação e a TI pode editar o resultado — ela não tenta adivinhar
 * abreviações ("AUX" continua "Aux").
 *
 * @module modules/global/domain/mail/job-title.rules
 */

/** Palavras que ficam em minúscula no meio do cargo. */
const CONNECTORS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'a', 'o', 'para']);

/** Nível em algarismo romano: continua em maiúscula ("II", "IV"). */
const ROMAN = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x)$/i;

/** Siglas comuns em cargo: continuam em maiúscula. */
const ACRONYMS = new Set(['ti', 'rh', 'dp', 'bi', 'sac', 'cpd', 'pcp', 'sesmt', 'cipa', 'ceo', 'cfo', 'cto', 'pl', 'jr', 'sr']);

/**
 * @param {string|null|undefined} raw
 * @returns {string|null}
 */
function formatJobTitle(raw) {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return text
        .toLocaleLowerCase('pt-BR')
        .split(' ')
        .map((word, index) => {
            const bare = word.replace(/[^\p{L}]/gu, '');
            if (ROMAN.test(bare) || ACRONYMS.has(bare)) return word.toLocaleUpperCase('pt-BR');
            if (index > 0 && CONNECTORS.has(word)) return word;
            return word.charAt(0).toLocaleUpperCase('pt-BR') + word.slice(1);
        })
        .join(' ')
        .slice(0, 100);
}

module.exports = { formatJobTitle };
