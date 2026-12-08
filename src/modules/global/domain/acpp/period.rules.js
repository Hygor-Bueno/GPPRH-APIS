'use strict';

/**
 * @fileoverview Datas e períodos do ACPP.
 *
 * Datas circulam como texto `AAAA-MM-DD` (compara em ordem alfabética =
 * cronológica e vai direto para o `TO_DATE` do Oracle). "Hoje" é sempre o dia
 * em São Paulo: o container roda em UTC e, depois das 21h, já seria amanhã.
 *
 * @module modules/global/domain/acpp/period.rules
 */

const { paramError } = require('./input.rules');
const { TIME_ZONE } = require('./acpp.constants');

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86400000;

/**
 * Data e hora locais (São Paulo) de um instante.
 * @param {Date} [now]
 * @returns {{date: string, time: string}} `{date:'2026-12-08', time:'14:05'}`
 */
function localClock(now = new Date()) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
            timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        }).formatToParts(now).map(p => [p.type, p.value]),
    );
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function _toUtcMs(iso) {
    const [, y, m, d] = ISO_DATE.exec(iso);
    return Date.UTC(Number(y), Number(m) - 1, Number(d));
}

/**
 * Valida e normaliza uma data `AAAA-MM-DD` (aceita `AAAA-MM-DDTHH:MM...`, usa só a data).
 * @throws {AppError} 400 se não for data real
 */
function parseIsoDate(value, label) {
    const s = String(value ?? '').trim().slice(0, 10);
    const m = ISO_DATE.exec(s);
    if (m) {
        const dt = new Date(_toUtcMs(s));
        if (dt.getUTCFullYear() === Number(m[1]) && dt.getUTCMonth() + 1 === Number(m[2]) && dt.getUTCDate() === Number(m[3])) {
            return s;
        }
    }
    throw paramError(`${label} inválida: "${value ?? ''}". Use o formato AAAA-MM-DD.`);
}

/** Dias corridos de `a` até `b` (b − a). */
function daysBetween(a, b) {
    return Math.round((_toUtcMs(b) - _toUtcMs(a)) / DAY_MS);
}

/** `2026-11-01` → `01/11/2026`. */
function formatBr(iso) {
    const [, y, m, d] = ISO_DATE.exec(iso);
    return `${d}/${m}/${y}`;
}

/**
 * Valida um período fechado [start, end].
 * @param {{start:*, end:*, label:string, today:string, maxDays:number}} p
 * @returns {{start:string, end:string}}
 * @throws {AppError} 400 com a correção esperada
 */
function validatePeriod({ start, end, label, today, maxDays }) {
    const s = parseIsoDate(start, `Data inicial do ${label}`);
    const e = parseIsoDate(end, `Data final do ${label}`);
    if (e < s) {
        throw paramError(`No ${label} a data final (${e}) é anterior à inicial (${s}).`);
    }
    if (e > today) {
        throw paramError(`O ${label} termina em ${e}, depois de hoje (${today}). Datas futuras não têm venda.`);
    }
    const days = daysBetween(s, e) + 1;
    if (days > maxDays) {
        throw paramError(`O ${label} tem ${days} dias; o máximo é ${maxDays}.`);
    }
    return { start: s, end: e };
}

/** `true` se os dois períodos têm algum dia em comum. */
function overlaps(a, b) {
    return !(b.end < a.start || a.end < b.start);
}

/** `true` se `day` está dentro do período. */
function contains(period, day) {
    return !!period && period.start <= day && day <= period.end;
}

/**
 * Rótulo do período; se ele inclui hoje, avisa que o dia é parcial.
 * @param {{start:string,end:string}} period
 * @param {{date:string,time:string}|null} partialToday
 */
function periodLabel(period, partialToday = null) {
    const base = `${formatBr(period.start)} a ${formatBr(period.end)}`;
    return partialToday && contains(period, partialToday.date)
        ? `${base} (hoje parcial, até ${partialToday.time})`
        : base;
}

module.exports = {
    localClock,
    parseIsoDate,
    daysBetween,
    formatBr,
    validatePeriod,
    overlaps,
    contains,
    periodLabel,
};
