/**
 * @fileoverview Regras puras do OCPP — sem I/O, testáveis sem banco.
 *
 * Datas: tudo é hora local sem fuso (o container roda em America/Sao_Paulo e o
 * MySQL grava DATETIME local). Entrada aceita `AAAA-MM-DD`, `AAAA-MM-DDTHH:mm`
 * ou `AAAA-MM-DD HH:mm[:ss]`; saída para o banco é `AAAA-MM-DD HH:mm:ss`.
 *
 * @module modules/global/domain/ocpp/ocpp.rules
 */

const { AppError } = require('../../../../errors/app.error');
const { OcppErrorCode, OccurrenceStatus, PENDING_REASON_MAX, DEFAULT_LIMIT, MAX_LIMIT, UPDATE_EDIT_WINDOW_MINUTES, MAX_UPDATE_MEDIA, UpdateType } = require('./ocpp.enums');

const DATE_TIME_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/** Folga para relógio de estação um pouco adiantado. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');

/**
 * Valida e normaliza data/hora local.
 * @param {string} value
 * @param {string} field - nome do campo, para a mensagem.
 * @returns {{ db: string, date: Date }} `db` = `AAAA-MM-DD HH:mm:ss`.
 */
function parseLocalDateTime(value, field) {
    const match = DATE_TIME_INPUT.exec(String(value ?? '').trim());
    if (!match) {
        throw new AppError(`O campo '${field}' deve estar no formato AAAA-MM-DD ou AAAA-MM-DDTHH:mm.`, 400, {
            code: OcppErrorCode.InvalidDate,
        });
    }
    const [, y, mo, d, h = '00', mi = '00', s = '00'] = match;
    const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    // `new Date` "conserta" 31/02 para 03/03 — aqui isso é data inválida.
    if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d)
        || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) {
        throw new AppError(`O campo '${field}' tem uma data inexistente.`, 400, { code: OcppErrorCode.InvalidDate });
    }
    return { db: `${y}-${mo}-${d} ${h}:${mi}:${s}`, date };
}

/**
 * Data/hora do fato não pode estar no futuro.
 * @returns {string} valor para o banco.
 */
function pastDateTime(value, field, now = new Date()) {
    const { db, date } = parseLocalDateTime(value, field);
    if (date.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
        throw new AppError(`O campo '${field}' não pode estar no futuro.`, 400, { code: OcppErrorCode.DateInFuture });
    }
    return db;
}

/** `Date` → `AAAA-MM-DD HH:mm:ss` local. */
function toDbDateTime(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Filial/matrícula do Protheus: texto, sem espaço, zeros à esquerda preservados. */
function protheusCode(value) {
    if (value === undefined || value === null) return null;
    const code = String(value).trim();
    return code === '' ? null : code;
}

/** Texto opcional: vazio vira `null`. */
function optionalText(value) {
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text === '' ? null : text;
}

/** `0`/`1` a partir de booleano, número ou texto (`'1'`, `'true'`). */
function toFlag(value) {
    return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

/** Página e limite saneados (limite com teto). */
function pagination(filters = {}) {
    const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(filters.limit, 10) || DEFAULT_LIMIT));
    return { page, limit, offset: (page - 1) * limit };
}

/** Ocorrência finalizada não recebe atualização nova nem correção. */
function assertOccurrenceOpen(occurrence) {
    if (Number(occurrence.status) === OccurrenceStatus.CLOSED) {
        throw new AppError('A ocorrência está finalizada. Reabra-a antes de alterá-la.', 409, {
            code: OcppErrorCode.OccurrenceClosed,
        });
    }
}

/**
 * Ação do histórico só se corrige até `UPDATE_EDIT_WINDOW_MINUTES` depois de
 * gravada. Depois disso fica como está — o histórico vira registro.
 * @param {{created_at: string}} update - `created_at` local (`AAAA-MM-DDTHH:mm:ss`).
 * @throws {AppError} 409 `OCPP_UPDATE_EDIT_EXPIRED`
 */
function assertUpdateEditable(update, now = new Date()) {
    const { date } = parseLocalDateTime(update.created_at, 'created_at');
    const limit = date.getTime() + UPDATE_EDIT_WINDOW_MINUTES * 60 * 1000;
    if (now.getTime() > limit) {
        throw new AppError(`Esta ação só podia ser corrigida até ${UPDATE_EDIT_WINDOW_MINUTES} minutos depois de registrada.`, 409, {
            code: OcppErrorCode.UpdateEditExpired,
        });
    }
}

/** Situação do filtro da lista: 0, 1 ou 2; qualquer outra coisa = sem filtro. */
function statusFilter(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Object.values(OccurrenceStatus).includes(n) ? n : null;
}

/**
 * Decide a troca de situação, o texto do histórico e o `pending_reason`.
 *
 * - Pendente: exige o que está pendente; não vale para finalizada (reabrir antes).
 *   Pendente → pendente com outro texto atualiza o que está pendente.
 * - Saindo de pendente: só para em andamento ("resolver pendência"); finalizar
 *   direto é recusado.
 * - Em andamento ↔ finalizada como antes (reabrir exige motivo).
 *
 * @param {{status: number, pending_reason?: ?string}} occurrence
 * @param {number} nextStatus
 * @param {?string} reason
 * @returns {?{ status: number, pending_reason: ?string, description: string }} `null` = nada a fazer.
 * @throws {AppError} 400 `OCPP_PENDING_REASON_REQUIRED` · 409 `OCPP_OCCURRENCE_CLOSED` · 409 `OCPP_OCCURRENCE_PENDING`
 */
function planStatusChange(occurrence, nextStatus, reason) {
    const current = Number(occurrence.status);
    const next = statusFilter(nextStatus) ?? OccurrenceStatus.IN_PROGRESS;
    const why = optionalText(reason);
    if (next === OccurrenceStatus.PENDING) return planPending(occurrence, why);
    if (current === OccurrenceStatus.PENDING) return planResolvePending(next, why);
    if (current === next) return null;
    return { ...planOpenClose(next, why), pending_reason: null };
}

function planPending(occurrence, why) {
    if (Number(occurrence.status) === OccurrenceStatus.CLOSED) {
        throw new AppError('A ocorrência está finalizada. Reabra-a antes de marcar como pendente.', 409, { code: OcppErrorCode.OccurrenceClosed });
    }
    if (!why || why.length > PENDING_REASON_MAX) {
        throw new AppError(`Descreva o que está pendente (até ${PENDING_REASON_MAX} caracteres).`, 400, { code: OcppErrorCode.PendingReasonRequired });
    }
    if (Number(occurrence.status) !== OccurrenceStatus.PENDING) {
        return { status: OccurrenceStatus.PENDING, pending_reason: why, description: `Ocorrência marcada como pendente: ${why}` };
    }
    if (why === occurrence.pending_reason) return null;
    return { status: OccurrenceStatus.PENDING, pending_reason: why, description: `Pendência alterada: ${why}` };
}

function planResolvePending(next, why) {
    if (next === OccurrenceStatus.CLOSED) {
        throw new AppError('A ocorrência está pendente. Resolva a pendência antes de finalizar.', 409, { code: OcppErrorCode.OccurrencePending });
    }
    return { status: OccurrenceStatus.IN_PROGRESS, pending_reason: null, description: why ? `Pendência resolvida: ${why}` : 'Pendência resolvida.' };
}

/** Em andamento ↔ finalizada. */
function planOpenClose(next, why) {
    if (next === OccurrenceStatus.IN_PROGRESS) {
        if (!why) {
            throw new AppError('Informe o motivo para reabrir a ocorrência.', 400, {
                code: OcppErrorCode.ReopenReasonRequired,
            });
        }
        return { status: next, description: `Ocorrência reaberta: ${why}` };
    }
    return { status: next, description: why ? `Ocorrência finalizada: ${why}` : 'Ocorrência finalizada.' };
}

/**
 * Decide a troca do indicativo "gerou processo" e o texto do histórico.
 * @returns {?{ value: number, description: string }} `null` = nada a fazer.
 */
function planCriminalProceedingsChange(occurrence, value) {
    const next = toFlag(value);
    if (Number(occurrence.resulted_in_criminal_proceedings) === next) return null;
    return { value: next, description: next ? 'Ocorrência gerou processo.' : 'Marcação "gerou processo" retirada da ocorrência.' };
}

/**
 * Tipo da linha do histórico: 0 = atualização, 1 = ação. Multipart chega texto.
 * @param {*} value
 * @param {boolean} required - no lançamento é obrigatório; na correção, `undefined` = não mexe.
 * @returns {number|undefined}
 * @throws {AppError} 400 ausente ou fora de 0/1
 */
function parseUpdateType(value, required) {
    if ((value === undefined || value === '') && !required) return undefined;
    const type = Number(value);
    if (!Object.values(UpdateType).includes(type) || value === null || value === '') {
        throw new AppError('Informe se o registro é uma ação ou uma atualização.', 400, { code: OcppErrorCode.UpdateTypeInvalid, field: 'update_type' });
    }
    return type;
}

/**
 * Tipo do anexo pelos primeiros bytes (o nome e o Content-Type vêm do cliente).
 * O `FileService` revalida tudo depois; isto só decide o que cada rota aceita
 * ANTES de gravar, para não deixar arquivo recusado em `_files`.
 * Vídeo só MP4: caixa `ftyp` com marca de MP4 — HEIC e MOV também têm
 * `ftyp`, mas com outra marca, e ficam de fora.
 * @param {Buffer} head - ao menos 12 bytes iniciais.
 * @returns {'pdf'|'image'|'video'|null}
 */
function sniffAttachment(head) {
    if (!head || head.length < 4) return null;
    if (isMp4(head)) return 'video';
    if (head.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    if (head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) return 'image';
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47) return 'image';
    if (head.length >= 12 && head.slice(0, 4).toString('latin1') === 'RIFF' && head.slice(8, 12).toString('latin1') === 'WEBP') {
        return 'image';
    }
    return null;
}

const MP4_BRANDS = new Set(['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash', 'MSNV']);

function isMp4(head) {
    return head.length >= 12 && head.slice(4, 8).toString('latin1') === 'ftyp' && MP4_BRANDS.has(head.slice(8, 12).toString('latin1'));
}

/**
 * Ids de mídia a remover — do multipart vêm como campo repetido (array) ou
 * texto separado por vírgula. Não-número é ignorado.
 * @returns {number[]}
 */
function parseIdList(value) {
    const parts = Array.isArray(value) ? value : String(value ?? '').split(',');
    return [...new Set(parts.map((v) => Number(String(v).trim())).filter((n) => Number.isInteger(n) && n > 0))];
}

/**
 * Confere a troca de mídias de uma ação: o que se remove precisa ser dela e o
 * total final não passa de `MAX_UPDATE_MEDIA`.
 * @param {{id: number}[]} current - mídias atuais da ação.
 * @param {number[]} removeIds
 * @param {number} addCount - arquivos novos.
 * @returns {number} quantas mídias a ação terá depois.
 * @throws {AppError} 404 mídia de outra ação · 400 acima do limite
 */
function planMediaChange(current, removeIds, addCount) {
    const own = new Set(current.map((m) => m.id));
    if (removeIds.some((id) => !own.has(id))) {
        throw new AppError('Mídia não encontrada nesta atualização.', 404, { code: OcppErrorCode.UpdateMediaNotFound });
    }
    const total = current.length - removeIds.length + addCount;
    if (total > MAX_UPDATE_MEDIA) {
        throw new AppError(`Cada atualização aceita até ${MAX_UPDATE_MEDIA} arquivos.`, 400, { code: OcppErrorCode.UpdateMediaLimit });
    }
    return total;
}

module.exports = {
    parseLocalDateTime,
    pastDateTime,
    toDbDateTime,
    protheusCode,
    optionalText,
    toFlag,
    statusFilter,
    pagination,
    assertOccurrenceOpen,
    assertUpdateEditable,
    planStatusChange,
    planCriminalProceedingsChange,
    sniffAttachment,
    parseIdList,
    planMediaChange,
    parseUpdateType,
};
