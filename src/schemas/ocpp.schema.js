/**
 * @fileoverview Schemas de validação das rotas do OCPP (Ocorrências / B.O.s).
 *
 * Formato do `validate.middleware` da casa: só a forma de cada campo. Regra que
 * depende de banco ou de outro campo (natureza ativa, data no futuro, filial
 * no Protheus, motivo para reabrir) fica no caso de uso / `domain/ocpp`.
 *
 * Multipart chega tudo como texto: `number` é convertido pelo middleware;
 * datas e códigos do Protheus continuam texto.
 *
 * @module schemas/ocpp.schema
 */

/** `AAAA-MM-DD`, `AAAA-MM-DDTHH:mm[:ss]` ou com espaço. A data em si é validada no domínio. */
const DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** Filial / matrícula do Protheus: texto com zeros à esquerda. */
const PROTHEUS_CODE_PATTERN = /^\s*[0-9A-Za-z]{1,10}\s*$/;

const FLAG = { type: 'number', enum: [0, 1] };
/** `ocpp_occurrences.status`: 0 em andamento, 1 finalizada, 2 pendente. */
const OCCURRENCE_STATUS = { type: 'number', enum: [0, 1, 2] };

// ─── Naturezas ───────────────────────────────────────────────────────────────

const listNatureQuerySchema = {
    active: { type: 'number', required: false, enum: [0, 1] },
    search: { type: 'string', required: false, maxLength: 100 },
};

const createNatureSchema = {
    title:             { type: 'string', required: true, minLength: 2, maxLength: 100 },
    description:       { type: 'string', required: true, minLength: 2, maxLength: 5000 },
    generates_bo:      { ...FLAG, required: false },
    insurance_covered: { ...FLAG, required: false },
};

const updateNatureSchema = {
    title:             { type: 'string', required: false, minLength: 2, maxLength: 100 },
    description:       { type: 'string', required: false, minLength: 2, maxLength: 5000 },
    generates_bo:      { ...FLAG, required: false },
    insurance_covered: { ...FLAG, required: false },
};

const natureActiveSchema = {
    active: { ...FLAG, required: true },
};

// ─── Ocorrências ─────────────────────────────────────────────────────────────

const PAGE = {
    page:  { type: 'number', required: false, min: 1 },
    limit: { type: 'number', required: false, min: 1, max: 100 },
};

const listOccurrenceQuerySchema = {
    ...PAGE,
    date_start: { type: 'string', required: false, pattern: DATE_PATTERN },
    date_end:   { type: 'string', required: false, pattern: DATE_PATTERN },
    branch_code: { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    nature_id:  { type: 'number', required: false, min: 1 },
    status:     { ...OCCURRENCE_STATUS, required: false },
    resulted_in_criminal_proceedings: { ...FLAG, required: false },
    search:     { type: 'string', required: false, maxLength: 100 },
};

const createOccurrenceSchema = {
    occurred_at: { type: 'string', required: true, pattern: DATE_TIME_PATTERN },
    branch_code: { type: 'string', required: true, pattern: PROTHEUS_CODE_PATTERN },
    nature_id:   { type: 'number', required: true, min: 1 },
    title:       { type: 'string', required: true, minLength: 3, maxLength: 250 },
    description: { type: 'string', required: false, maxLength: 20000 },
};

const updateOccurrenceSchema = {
    occurred_at: { type: 'string', required: false, pattern: DATE_TIME_PATTERN },
    branch_code: { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    nature_id:   { type: 'number', required: false, min: 1 },
    title:       { type: 'string', required: false, minLength: 3, maxLength: 250 },
    description: { type: 'string', required: false, maxLength: 20000 },
};

const occurrenceStatusSchema = {
    status: { ...OCCURRENCE_STATUS, required: true },
    reason: { type: 'string', required: false, minLength: 3, maxLength: 1000 },
};

const criminalProceedingsSchema = {
    value: { ...FLAG, required: true },
};

// ─── Atualizações da ocorrência (multipart; anexo no campo `file`) ───────────

const createOccurrenceUpdateSchema = {
    update_type: { ...FLAG, required: true }, // 0 = atualização, 1 = ação
    action_date: { type: 'string', required: true, pattern: DATE_TIME_PATTERN },
    description: { type: 'string', required: false, maxLength: 20000 },
};

const updateOccurrenceUpdateSchema = {
    update_type: { ...FLAG, required: false },
    action_date: { type: 'string', required: false, pattern: DATE_TIME_PATTERN },
    description: { type: 'string', required: false, maxLength: 20000 },
    // `remove_media_ids` (repetido ou "1,2") é normalizado no caso de uso.
};

// ─── Boletins de ocorrência (multipart; PDF no campo `file`) ─────────────────

const listPoliceReportQuerySchema = {
    ...PAGE,
    report_number: { type: 'string', required: false, maxLength: 50 },
    branch_code:   { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    representative_branch_code: { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    representative_mat:         { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    representative_name:        { type: 'string', required: false, minLength: 2, maxLength: 100 },
    date_start:    { type: 'string', required: false, pattern: DATE_PATTERN },
    date_end:      { type: 'string', required: false, pattern: DATE_PATTERN },
    occurrence_id: { type: 'number', required: false, min: 1 },
    nature_id:     { type: 'number', required: false, min: 1 },
    linked:        { ...FLAG, required: false },
};

const createPoliceReportSchema = {
    nature_id:     { type: 'number', required: true, min: 1 },
    report_number: { type: 'string', required: true, minLength: 1, maxLength: 50 },
    report_date:   { type: 'string', required: true, pattern: DATE_TIME_PATTERN },
    branch_code:   { type: 'string', required: true, pattern: PROTHEUS_CODE_PATTERN },
    representative_branch_code: { type: 'string', required: true, pattern: PROTHEUS_CODE_PATTERN },
    representative_mat:         { type: 'string', required: true, pattern: PROTHEUS_CODE_PATTERN },
    occurrence_id: { type: 'number', required: false, min: 1 },
};

const updatePoliceReportSchema = {
    nature_id:     { type: 'number', required: false, min: 1 },
    report_number: { type: 'string', required: false, minLength: 1, maxLength: 50 },
    report_date:   { type: 'string', required: false, pattern: DATE_TIME_PATTERN },
    branch_code:   { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    representative_branch_code: { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
    representative_mat:         { type: 'string', required: false, pattern: PROTHEUS_CODE_PATTERN },
};

/** `occurrence_id: null` desvincula — por isso não é `required`: o caso de uso trata o vazio. */
const policeReportOccurrenceSchema = {
    occurrence_id: { type: 'number', required: false, min: 1 },
};

module.exports = {
    DATE_TIME_PATTERN,
    DATE_PATTERN,
    PROTHEUS_CODE_PATTERN,
    PAGE,
    FLAG,
    listNatureQuerySchema,
    createNatureSchema,
    updateNatureSchema,
    natureActiveSchema,
    listOccurrenceQuerySchema,
    createOccurrenceSchema,
    updateOccurrenceSchema,
    occurrenceStatusSchema,
    criminalProceedingsSchema,
    createOccurrenceUpdateSchema,
    updateOccurrenceUpdateSchema,
    listPoliceReportQuerySchema,
    createPoliceReportSchema,
    updatePoliceReportSchema,
    policeReportOccurrenceSchema,
};
