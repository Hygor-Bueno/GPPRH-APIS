/**
 * @fileoverview Constantes do OCPP (Ocorrências / Boletins de ocorrência).
 *
 * Tabelas no MySQL `global`: `ocpp_natures`, `ocpp_occurrences`,
 * `ocpp_occurrence_updates`, `ocpp_occurrence_update_media`, `ocpp_police_reports`. Filial e colaborador são
 * referência ao Protheus (VARCHAR com zeros à esquerda) — sem cópia de cadastro.
 *
 * @module modules/global/domain/ocpp/ocpp.enums
 */

/** Nome do módulo em `_files` — também o diretório em `storage/uploads/`. */
const STORAGE_MODULE = 'OCPP';

/**
 * `ocpp_occurrences.status` (TINYINT). Pendente = em andamento com algo a
 * resolver (ex.: B.O. feito na delegacia que ainda não chegou): continua
 * editável, guarda o que falta em `pending_reason` e só sai por "resolver
 * pendência" (volta a em andamento) — não finaliza direto.
 */
const OccurrenceStatus = Object.freeze({
    IN_PROGRESS: 0,
    CLOSED: 1,
    PENDING: 2,
});

/** Tamanho de `ocpp_occurrences.pending_reason`. */
const PENDING_REASON_MAX = 500;

/** Identificadores estáveis devolvidos em `code` — o front decide por eles, não pela mensagem. */
const OcppErrorCode = Object.freeze({
    NatureNotFound: 'OCPP_NATURE_NOT_FOUND',
    NatureTitleTaken: 'OCPP_NATURE_TITLE_TAKEN',
    NatureInactive: 'OCPP_NATURE_INACTIVE',
    OccurrenceNotFound: 'OCPP_OCCURRENCE_NOT_FOUND',
    OccurrenceClosed: 'OCPP_OCCURRENCE_CLOSED',
    ReopenReasonRequired: 'OCPP_REOPEN_REASON_REQUIRED',
    PendingReasonRequired: 'OCPP_PENDING_REASON_REQUIRED',
    OccurrencePending: 'OCPP_OCCURRENCE_PENDING',
    UpdateNotFound: 'OCPP_UPDATE_NOT_FOUND',
    UpdateEmpty: 'OCPP_UPDATE_EMPTY',
    UpdateEditExpired: 'OCPP_UPDATE_EDIT_EXPIRED',
    UpdateMediaLimit: 'OCPP_UPDATE_MEDIA_LIMIT',
    UpdateMediaNotFound: 'OCPP_UPDATE_MEDIA_NOT_FOUND',
    UpdateTypeInvalid: 'OCPP_UPDATE_TYPE_INVALID',
    PoliceReportNotFound: 'OCPP_POLICE_REPORT_NOT_FOUND',
    FileRequired: 'OCPP_FILE_REQUIRED',
    FileNotPdf: 'OCPP_FILE_NOT_PDF',
    FileTypeNotAllowed: 'OCPP_FILE_TYPE_NOT_ALLOWED',
    FileNotFound: 'OCPP_FILE_NOT_FOUND',
    BranchNotFound: 'OCPP_BRANCH_NOT_FOUND',
    EmployeeNotFound: 'OCPP_EMPLOYEE_NOT_FOUND',
    InvalidDate: 'OCPP_INVALID_DATE',
    DateInFuture: 'OCPP_DATE_IN_FUTURE',
    LinkForbidden: 'OCPP_LINK_FORBIDDEN',
    ProtheusError: 'OCPP_PROTHEUS_ERROR',
    MysqlError: 'OCPP_MYSQL_ERROR',
});

/** Aviso (não bloqueia) devolvido em `warnings` no lançamento/edição de B.O. */
const OcppWarning = Object.freeze({
    ReportNumberExists: 'REPORT_NUMBER_EXISTS',
});

/** Janela para corrigir uma ação do histórico, contada da gravação (`created_at`). */
const UPDATE_EDIT_WINDOW_MINUTES = 60;

/**
 * Tipo da linha do histórico (`ocpp_occurrence_updates.update_type`).
 * Linha gravada pelo sistema (finalizar, reabrir, gerou processo) é `Update`.
 */
const UpdateType = Object.freeze({
    Update: 0,
    Action: 1,
});

/** Mídias por ação do histórico (`ocpp_occurrence_update_media`). */
const MAX_UPDATE_MEDIA = 10;

/** O que uma ação do histórico aceita; o B.O. aceita só `pdf`. */
const UPDATE_MEDIA_KINDS = Object.freeze(['pdf', 'image', 'video']);

/** Paginação das listagens. */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

module.exports = {
    STORAGE_MODULE,
    OccurrenceStatus,
    PENDING_REASON_MAX,
    OcppErrorCode,
    OcppWarning,
    UPDATE_EDIT_WINDOW_MINUTES,
    UpdateType,
    MAX_UPDATE_MEDIA,
    UPDATE_MEDIA_KINDS,
    DEFAULT_LIMIT,
    MAX_LIMIT,
};
