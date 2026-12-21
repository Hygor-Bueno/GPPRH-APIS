/**
 * @fileoverview Período da planilha lido do NOME da aba e do arquivo — para
 * acertar o ANO das datas (migração TEMPORÁRIA das planilhas).
 *
 * Data digitada sem ano ("29/12") o Excel completa com o ano em que foi
 * digitada: a aba "Ocorrências Lojas 12-2025" chega com 29/12/2026. O
 * cabeçalho diz o período: aba "12-2025" ou "Dezembro 2025"; arquivo
 * "01.12.25 até 31.12.2025". Data fora do período cujo dia/mês cabe nele
 * troca só o ano; o resto fica como veio.
 *
 * @module modules/global/domain/ocpp/migration/sheet-period.rules
 */

const { haystackOf } = require('./text.rules');

const pad = (n) => String(n).padStart(2, '0');
const fullYear = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));
/** Ano plausível de planilha de ocorrências (evita ler "Loja 03-04" como março/2004). */
const plausible = (year) => year >= 2010 && year <= 2099;
const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function iso(year, month, day) {
    const d = new Date(Date.UTC(year, month - 1, day));
    const ok = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
    return ok ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** Mês inteiro. */
function monthPeriod(year, month) {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { start: `${year}-${pad(month)}-01`, end: `${year}-${pad(month)}-${pad(last)}` };
}

/** "01.12.25 até 31.12.2025" — duas datas ou mais: da menor à maior. */
function rangeOf(text) {
    const dates = [...String(text).matchAll(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/g)]
        .map((m) => (plausible(fullYear(m[3])) ? iso(fullYear(m[3]), Number(m[2]), Number(m[1])) : null)).filter(Boolean).sort();
    return dates.length >= 2 ? { start: dates[0], end: dates[dates.length - 1] } : null;
}

/** "12-2025", "12.25", "12/2025" ou "Dezembro 2025" / "dez-25". */
function monthOf(text) {
    const numeric = /(?<!\d)(0?[1-9]|1[0-2])[-./ _](\d{4}|\d{2})(?![\d./-])/.exec(String(text));
    if (numeric && plausible(fullYear(numeric[2]))) return monthPeriod(fullYear(numeric[2]), Number(numeric[1]));
    const words = haystackOf(text);
    for (let i = 0; i < MONTHS.length; i++) {
        const m = new RegExp(`\\b(?:${MONTHS[i]}|${MONTHS[i].slice(0, 3)})\\b\\W*(\\d{4}|\\d{2})\\b`).exec(words);
        if (m && plausible(fullYear(m[1]))) return monthPeriod(fullYear(m[1]), i + 1);
    }
    return null;
}

/**
 * Período da linha: a aba vence o arquivo (cada aba costuma ser um mês).
 * @returns {?{start: string, end: string}}
 */
function sheetPeriod(fileName, sheetName) {
    const file = String(fileName ?? '').replace(/\.[a-z0-9]+$/i, '');
    return monthOf(sheetName ?? '') ?? rangeOf(sheetName ?? '') ?? rangeOf(file) ?? monthOf(file);
}

/**
 * Data no período do cabeçalho: dentro dele, fica; fora, se o mesmo dia/mês
 * cabe num ano do período, vira esse ano; senão, fica como veio.
 * @param {?string} date - `AAAA-MM-DD`
 */
function dateInPeriod(date, period) {
    if (!date || !period || (date >= period.start && date <= period.end)) return date;
    const [, month, day] = date.split('-').map(Number);
    for (let year = Number(period.start.slice(0, 4)); year <= Number(period.end.slice(0, 4)); year++) {
        const candidate = iso(year, month, day);
        if (candidate && candidate >= period.start && candidate <= period.end) return candidate;
    }
    return date;
}

module.exports = { sheetPeriod, dateInPeriod };
