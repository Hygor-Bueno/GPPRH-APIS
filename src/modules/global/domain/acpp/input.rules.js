'use strict';

/**
 * @fileoverview Regras de entrada e de formatação comuns do ACPP.
 *
 * Funções puras. As mensagens de erro são escritas para quem vai corrigir a
 * chamada — a tela ou o assistente virtual — e dizem o que fazer.
 *
 * @module modules/global/domain/acpp/input.rules
 */

const { AppError } = require('../../../../errors/app.error');
const { MIN_VALUE_FOR_PCT } = require('./acpp.constants');

/** Erro de parâmetro (400) com código próprio do módulo. */
function paramError(message, details = null) {
    return new AppError(message, 400, { code: 'ACPP_INVALID_PARAM', details });
}

/**
 * Lista de códigos inteiros a partir de `"1,2,3"`, `[1,2]`, `5` ou `"5"`.
 * Vazio → `null` (filtro não informado).
 * @param {*} value
 * @param {string} name - nome do parâmetro, para a mensagem
 * @returns {number[]|null}
 * @throws {AppError} 400 se algum item não for inteiro
 */
function parseIdList(value, name) {
    if (value === undefined || value === null || value === '') return null;
    const parts = Array.isArray(value)
        ? value
        : String(value).replace(/;/g, ',').split(',').map(s => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const ids = parts.map(p => (typeof p === 'number' ? p : /^-?\d+$/.test(String(p).trim()) ? Number(p) : NaN));
    if (ids.some(n => !Number.isSafeInteger(n))) {
        throw paramError(`${name} deve ser uma lista de códigos numéricos separados por vírgula (use as buscas para achar o código).`);
    }
    return [...new Set(ids)];
}

/** Arredonda para `d` casas; `null`/`undefined`/NaN → `null`. */
function round(x, d = 2) {
    if (x === null || x === undefined || Number.isNaN(Number(x))) return null;
    const f = 10 ** d;
    const n = Number(x);
    return Math.round((n + Math.sign(n) * Number.EPSILON) * f) / f;
}

/** a / b × 100, ou `null` quando |b| é pequeno demais para dar % confiável. */
function pct(a, b) {
    return Math.abs(b) >= MIN_VALUE_FOR_PCT ? (a / b) * 100 : null;
}

/** Número a partir do que veio do banco (`null` → 0). */
function num(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

/** Maiúsculas e sem acento — comparação "como o Consinco". */
function removeAccents(s) {
    return String(s || '').toUpperCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

/** Colapsa espaços e quebras de linha. */
function squish(s) {
    return String(s ?? '').split(/\s+/).filter(Boolean).join(' ');
}

/** "JOAO DA SILVA" → "Joao Da Silva" (equivalente ao `str.title()` do Python). */
function titleCase(s) {
    return squish(s).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Padrão LIKE igual à Pesquisa de Produtos do Consinco:
 * com `%` ou `_` usa o que foi digitado; sem curinga = "contém", e espaços viram `%`.
 * Maiúsculas/minúsculas e acentos não importam.
 */
function descriptionPattern(q) {
    const t = removeAccents(String(q || '').trim());
    if (t.includes('%') || t.includes('_')) return t;
    return `%${t.replace(/ /g, '%')}%`;
}

/** `true` se todas as palavras de `query` aparecem em `text` (sem acento). */
function containsAllWords(text, query) {
    const hay = removeAccents(text);
    return removeAccents(query).split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

/** Inteiro entre `min` e `max`; vazio → `fallback`. */
function clampInt(value, fallback, min, max) {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(n, min), max);
}

module.exports = {
    paramError,
    parseIdList,
    round,
    pct,
    num,
    removeAccents,
    squish,
    titleCase,
    descriptionPattern,
    containsAllWords,
    clampInt,
};
