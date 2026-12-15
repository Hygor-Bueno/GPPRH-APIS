/**
 * @fileoverview Palavras-chave da migração TEMPORÁRIA — as mesmas para os
 * B.O.s do legado e para as planilhas de ocorrências (natureza e loja).
 *
 * @module modules/global/domain/ocpp/migration/keyword-match.rules
 */

const { haystackOf, normalize } = require('./text.rules');

/** Termos de uma palavra-chave: "furto + tenta" → ['furto', 'tenta'] (TODOS precisam aparecer). */
const termsOf = (keyword) => String(keyword ?? '').split('+').map((t) => haystackOf(t).trim()).filter(Boolean);

/** Palavra-chave válida: cada termo com 3 caracteres ou mais. */
const isValidKeyword = (keyword) => termsOf(keyword).length > 0 && termsOf(keyword).every((t) => t.length >= 3);

/** Todo termo de `a` está dentro de um termo de `b`. */
const within = (a, b) => a.terms.every((t) => b.terms.some((u) => u.includes(t)));

/** `b` é mais específica que `a` e a cobre ("furto" ⊂ "furto + tenta"; "roubo" ⊂ "tentativa de roubo"). */
const coveredBy = (a, b) => within(a, b) && !within(b, a);

/**
 * Palavras-chave cadastradas encontradas no texto (sem acento, caixa nem
 * pontuação: "Av. Exemplo, 456" acha "AV EXEMPLO 456"). Uma palavra-chave
 * pode ter vários termos ligados por "+" — vale só se TODOS aparecem
 * ("furto + tenta + estabelecimento"). A mais específica tira da disputa a
 * que ela cobre ("furto" sai quando "furto + tenta" também bateu). Se ainda
 * sobram destinos diferentes, é ambígua e devolve os candidatos; com
 * `longestWins` (lojas), antes disso vence a mais longa.
 * @param {string} text
 * @param {Array<{keyword: string, target: string|number}>} keywords
 * @param {{ longestWins?: boolean }} [options]
 * @returns {?{ target?: string, ambiguous?: true, candidates?: string[] }} `null` se nenhuma bateu
 */
function matchKeywords(text, keywords, { longestWins = false } = {}) {
    const haystack = haystackOf(text);
    const hits = keywords
        .map((k) => ({ terms: termsOf(k.keyword), target: String(k.target) }))
        .map((k) => ({ ...k, size: k.terms.join('').length }))
        .filter((k) => k.terms.length && k.terms.every((t) => t.length >= 3 && haystack.includes(` ${t}`)));
    if (hits.length === 0) return null;
    const specific = hits.filter((h) => !hits.some((o) => coveredBy(h, o)));
    const targets = [...new Set(specific.map((h) => h.target))];
    if (targets.length === 1) return { target: targets[0] };
    if (longestWins) {
        const longest = Math.max(...specific.map((h) => h.size));
        const top = new Set(specific.filter((h) => h.size === longest).map((h) => h.target));
        if (top.size === 1) return { target: [...top][0] };
    }
    return { ambiguous: true, candidates: targets };
}

/**
 * Texto de natureza sem o que é igual em todo B.O. da mesma categoria: o
 * trecho "Espécie: Título II - Patrimônio (arts. 155 a 183)" até a próxima
 * "Natureza:", e qualquer faixa de artigos ("arts. 155 a 183"). Sem isso,
 * `155` casa em todo roubo (a faixa cita o 155) e a linha fica ambígua.
 */
function natureText(text) {
    return normalize(text)
        .replace(/especie\s*:.*?(?=natureza\s*:)/g, ' ')
        .replace(/\barts?\.?\s*\d+\s*a\s*\d+/g, ' ');
}

module.exports = { termsOf, isValidKeyword, matchKeywords, natureText };
