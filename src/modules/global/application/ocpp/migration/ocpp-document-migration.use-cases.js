/**
 * @fileoverview Casos de uso da migração TEMPORÁRIA dos DOCUMENTOS
 * COMPLEMENTARES dos B.O.s. Acesso: só `SYSTEM_OWNER`.
 *
 * Fluxo: enviar PDFs ("1234 - Depoimento da testemunha.pdf" → código do B.O.
 * no legado + descrição) → validar (B.O. já migrado e ligado a uma ocorrência)
 * → revisar (descrição, código, ocorrência à mão, ignorar) → migrar em lotes
 * (= comentário na ocorrência com o PDF anexado, na data do B.O.).
 *
 * @module modules/global/application/ocpp/migration/ocpp-document-migration.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { pagination, toDbDateTime } = require('../../../domain/ocpp/ocpp.rules');
const { MigrationStatus } = require('../../../domain/ocpp/migration/occurrence-migration.rules');
const { DocumentIssue, DESCRIPTION_MAX, parseDocumentName, commentText, resolveDocument } = require('../../../domain/ocpp/migration/document-migration.rules');

const MAX_FILES = 20;
const DEFAULT_BATCH = 5;
const MAX_BATCH = 100;

const cleanIds = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []);

class OcppDocumentMigrationUseCases {
    /** @param {{ migrations, attachments, now?: () => Date }} deps */
    constructor({ migrations, attachments, now = () => new Date() }) {
        Object.assign(this, { migrations, attachments, now });
    }

    /**
     * Grava cada PDF (armazenamento do OCPP) e cria a linha com o código e a
     * descrição lidos do nome. O mesmo PDF de novo não duplica.
     * @returns {Promise<{ files: Array<{ name, code, result: 'ok'|'NO_CODE'|'DUPLICATE'|'REJECTED', message? }> }>}
     */
    async upload(files, actor) {
        if (!files?.length) throw new AppError('Envie ao menos um PDF.', 400, { code: 'OCPP_MIGRATION_NO_FILE' });
        if (files.length > MAX_FILES) throw new AppError(`Envie até ${MAX_FILES} PDFs por vez.`, 400, { code: 'OCPP_MIGRATION_TOO_MANY_FILES' });
        const report = [];
        for (const file of files) report.push(await this._uploadOne(file, actor));
        await this.validate({});
        return { files: report };
    }

    async _uploadOne(file, actor) {
        const name = file.originalname;
        const { code, description } = parseDocumentName(name);
        try {
            const saved = await this.attachments.save(file, actor.id, ['pdf']);
            const row = { file_id_fk: saved.fileId, file_name: (saved.fileName ?? name).slice(0, 255), legacy_code: code, description };
            const inserted = await this.migrations.insertRow(row, actor.id);
            return { name, code, result: !inserted ? 'DUPLICATE' : code ? 'ok' : 'NO_CODE' };
        } catch (error) {
            return { name, code, result: 'REJECTED', message: error.message };
        }
    }

    async summary() {
        return this.migrations.summary();
    }

    async list(filters = {}) {
        const page = pagination(filters);
        const { rows, total } = await this.migrations.list(filters, page);
        return { items: rows, total, page: page.page, limit: page.limit };
    }

    async get(id) {
        const row = await this.migrations.findById(Number(id));
        if (!row) throw new AppError('Linha de migração não encontrada.', 404, { code: 'OCPP_MIGRATION_ROW_NOT_FOUND' });
        return row;
    }

    /** PDF da linha, para conferir. */
    async file(id) {
        return this.attachments.resolve((await this.get(id)).file_id_fk);
    }

    /** (Re)valida o que não migrou — ou só `ids`. */
    async validate({ ids } = {}) {
        const rows = await this.migrations.rowsToValidate(cleanIds(ids));
        if (rows.length === 0) return { validated: 0, review: 0 };
        const ctx = await this._context(rows);
        const counts = { validated: 0, review: 0 };
        for (const row of rows) {
            const { resolved, issues } = resolveDocument(row, ctx);
            const status = issues.length ? MigrationStatus.Review : MigrationStatus.Validated;
            await this.migrations.saveResolution(row.id, resolved, status, issues);
            counts[issues.length ? 'review' : 'validated']++;
        }
        return counts;
    }

    async _context(rows) {
        const codes = [...new Set(rows.map((r) => r.legacy_code).filter(Boolean))];
        const overrides = [...new Set(rows.map((r) => r.override_occurrence_id).filter(Boolean))];
        const [reports, existing] = await Promise.all([this.migrations.reportsByCodes(codes), this.migrations.existingOccurrences(overrides)]);
        const byCode = new Map(reports.map((r) => [r.legacy_code, r]));
        const found = new Set(existing);
        return { reportByCode: (code) => byCode.get(code) ?? null, occurrenceExists: (id) => found.has(id) };
    }

    /** Comentários com PDF, na ordem do código (padrão 5; teto 100). Cada linha é uma transação. */
    async migrate({ ids, limit } = {}, actor) {
        const size = Math.min(MAX_BATCH, Math.max(1, Number(limit) || DEFAULT_BATCH));
        const candidates = await this.migrations.validatedIds(cleanIds(ids), size);
        const result = { migrated: [], failed: [] };
        for (const id of candidates) {
            if (!(await this.migrations.claim(id))) continue;
            const row = await this.migrations.findById(id);
            try {
                const updateId = await this.migrations.migrate(row, actor.id, { text: commentText(row), actionAt: this._actionAt(row) });
                result.migrated.push({ id, occurrence_id: row.occurrence_id_fk, update_id: updateId });
            } catch (error) {
                await this.migrations.markError(id, error.message);
                result.failed.push({ id, message: error.message });
            }
        }
        return result;
    }

    /** Data do comentário: a do B.O.; sem ela, agora. */
    _actionAt(row) {
        return row.report_date ? `${row.report_date} 00:00:00` : toDbDateTime(this.now());
    }

    async retry() {
        const reopened = await this.migrations.retry();
        return { reopened, ...(await this.validate({})) };
    }

    async ignore(id) {
        await this.get(id);
        if (!(await this.migrations.ignore(Number(id)))) {
            throw new AppError('Linha migrada ou em migração não pode ser ignorada.', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        return this.get(id);
    }

    async restore(id) {
        await this.get(id);
        await this.migrations.restore(Number(id));
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }

    /** Correção só desta linha: descrição, código do B.O. ou a ocorrência (vazio volta ao B.O.). Revalida. */
    async patch(id, input) {
        await this.get(id);
        const changes = {};
        if (input.description !== undefined) changes.description = String(input.description ?? '').trim().slice(0, DESCRIPTION_MAX) || null;
        if (input.legacy_code !== undefined) changes.legacy_code = Number(input.legacy_code) || null;
        if (input.occurrence_id !== undefined) changes.override_occurrence_id = Number(input.occurrence_id) || null;
        if (!(await this.migrations.patch(Number(id), changes))) {
            throw new AppError('Esta linha não pode ser corrigida (migrada ou em migração).', 409, { code: 'OCPP_MIGRATION_ROW_LOCKED' });
        }
        await this.validate({ ids: [Number(id)] });
        return this.get(id);
    }
}

module.exports = { OcppDocumentMigrationUseCases, DocumentIssue };
