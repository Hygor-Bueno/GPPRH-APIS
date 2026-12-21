/**
 * @fileoverview Schemas das migrações TEMPORÁRIAS do OCPP (`/ocpp/migration`):
 * planilhas de ocorrências e B.O.s do legado. Sai junto com a migração.
 *
 * @module schemas/ocpp-migration.schema
 */

const KIND = { type: 'string', required: true, enum: ['branch', 'nature'] };
const STATUS = ['pending', 'validated', 'review', 'processing', 'migrated', 'error', 'ignored'];

const listSchema = {
    status:     { type: 'string', required: false, enum: STATUS },
    issue_code: { type: 'string', required: false, maxLength: 50 },
    file_name:  { type: 'string', required: false, maxLength: 255 },
    search:     { type: 'string', required: false, maxLength: 100 },
    page:       { type: 'number', required: false, min: 1 },
    limit:      { type: 'number', required: false, min: 1, max: 100 },
};

const patchSchema = {
    date:            { type: 'string', required: false, maxLength: 50 },
    title:           { type: 'string', required: false, maxLength: 500 },
    branch_code:     { type: 'string', required: false, maxLength: 10 },
    nature_id:       { type: 'number', required: false, min: 1 },
};

/** Correção de uma linha da planilha de vínculos (ocorrência × B.O.). Vazio volta à busca automática. */
/** Correção de um documento complementar (só desta linha). */
const documentPatchSchema = {
    description:   { type: 'string', required: false, maxLength: 500 },
    legacy_code:   { type: 'number', required: false, min: 1 },
    occurrence_id: { type: 'number', required: false, min: 0 },
};

/** Busca da revisão dos vínculos. */
const linkSearchSchema = {
    date:   { type: 'string', required: false, maxLength: 10 },
    search: { type: 'string', required: false, maxLength: 100 },
};

const linkPatchSchema = {
    occurrence_id:    { type: 'number', required: false, min: 1 },
    police_report_id: { type: 'number', required: false, min: 1 },
    report_number:    { type: 'string', required: false, maxLength: 100 },
    date:             { type: 'string', required: false, maxLength: 50 },
    /** O "Nº do B.O." é um comentário: migra como atualização da ocorrência. */
    as_update:        { type: 'boolean', required: false },
    /** Pendência marcada à mão (motivo; vazio desmarca): migra deixando a ocorrência pendente. */
    pending_reason:   { type: 'string', required: false, maxLength: 500 },
};

const setMapSchema = {
    kind:       KIND,
    source_key: { type: 'string', required: true, maxLength: 255 },
    target:     { type: 'string', required: true, minLength: 1, maxLength: 20 },
};

const deleteMapSchema = {
    kind:       KIND,
    source_key: { type: 'string', required: true, maxLength: 255 },
};

// ─── B.O.s do legado ─────────────────────────────────────────────────────────

const REPORT_KIND = { type: 'string', required: true, enum: ['victim', 'nature', 'nature_keyword', 'victim_keyword'] };

const reportPatchSchema = {
    number:      { type: 'string', required: false, maxLength: 50 },
    date:        { type: 'string', required: false, pattern: /^\d{4}-\d{2}-\d{2}$/ },
    branch_code: { type: 'string', required: false, maxLength: 10 },
    nature_id:   { type: 'number', required: false, min: 1 },
    /** Registro sem B.O. em arquivo: migra sem PDF. */
    without_file: { type: 'boolean', required: false },
};

/** Um dos três: Protheus (`branch_code` + `registration`), GIPP antigo (`legacy_code`) ou `not_found` — conferido no caso de uso. */
const representativeSchema = {
    branch_code:  { type: 'string', required: false, maxLength: 10 },
    registration: { type: 'string', required: false, maxLength: 10 },
    legacy_code:  { type: 'number', required: false, min: 1 },
    not_found:    { type: 'boolean', required: false },
};

const keywordPreviewSchema = {
    kind:    { type: 'string', required: true, enum: ['nature_keyword', 'victim_keyword'] },
    keyword: { type: 'string', required: true, minLength: 3, maxLength: 255 },
    /** Natureza que a palavra-chave teria: com ela a prévia conta os conflitos. */
    target:  { type: 'string', required: false, maxLength: 20 },
};

/** Busca de colaboradores da migração (ativos e demitidos). */
const migrationEmployeesSchema = {
    search:      { type: 'string', required: false, maxLength: 100 },
    branch_code: { type: 'string', required: false, maxLength: 10 },
    situation:   { type: 'string', required: false, enum: ['all', 'active', 'dismissed'] },
    page:        { type: 'string', required: false, maxLength: 6 },
    limit:       { type: 'string', required: false, maxLength: 3 },
};

/** Busca no cadastro do GIPP antigo (`rh_dados`). */
const legacyEmployeesSchema = {
    search: { type: 'string', required: false, maxLength: 100 },
    page:   { type: 'string', required: false, maxLength: 6 },
    limit:  { type: 'string', required: false, maxLength: 3 },
};

/** Tirar um nome da lista de gestores (os nomes entram pelo body de `POST /managers`, conferidos no caso de uso). */
const managerDeleteSchema = {
    name: { type: 'string', required: true, minLength: 3, maxLength: 255 },
};

const setReportMapSchema = { ...setMapSchema, kind: REPORT_KIND, source_key: { type: 'string', required: true, maxLength: 255 } };
const deleteReportMapSchema = { ...deleteMapSchema, kind: REPORT_KIND };

module.exports = {
    listSchema, patchSchema, linkPatchSchema, linkSearchSchema, documentPatchSchema, setMapSchema, deleteMapSchema,
    reportPatchSchema, representativeSchema, setReportMapSchema, deleteReportMapSchema, keywordPreviewSchema, managerDeleteSchema, migrationEmployeesSchema, legacyEmployeesSchema,
};
