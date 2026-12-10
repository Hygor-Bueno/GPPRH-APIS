/**
 * @fileoverview Schemas da migração TEMPORÁRIA das planilhas de ocorrências
 * (`/ocpp/migration/occurrences`). Sai junto com a migração.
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

const setMapSchema = {
    kind:       KIND,
    source_key: { type: 'string', required: true, maxLength: 255 },
    target:     { type: 'string', required: true, minLength: 1, maxLength: 20 },
};

const deleteMapSchema = {
    kind:       KIND,
    source_key: { type: 'string', required: true, maxLength: 255 },
};

module.exports = { listSchema, patchSchema, setMapSchema, deleteMapSchema };
