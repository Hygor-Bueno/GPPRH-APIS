/**
 * @fileoverview Adapter MySQL da migração TEMPORÁRIA das planilhas de
 * ocorrências. A gravação da ocorrência usa o MESMO SQL do cadastro
 * (`ocpp-occurrence.queries`), numa transação com a baixa da linha: ou a
 * ocorrência nasce com o histórico e a linha vira `migrated`, ou nada muda.
 *
 * @module modules/global/infrastructure/ocpp/migration/mysql-occurrence-migration.repository
 */

const { query, execute, transaction, count } = require('../ocpp-mysql.helper');
const Q = require('../../../repositories/mysql/ocpp-migration/ocpp-occurrence-migration.queries');
const OQ = require('../../../repositories/mysql/ocpp-occurrence.queries');
const { UpdateType } = require('../../../domain/ocpp/ocpp.enums');

const PATCHABLE = ['raw_date', 'raw_title', 'override_branch_code', 'override_nature_id', 'allow_duplicate'];

const toId = (v) => (v === null || v === undefined ? null : Number(v));

function shapeRow(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        row_no: Number(row.row_no),
        override_nature_id: toId(row.override_nature_id),
        allow_duplicate: Boolean(Number(row.allow_duplicate)),
        nature_id_fk: toId(row.nature_id_fk),
        occurrence_id_fk: toId(row.occurrence_id_fk),
    };
}

class MysqlOccurrenceMigrationRepository {
    /** @returns {Promise<number>} linhas novas (as já importadas são ignoradas). */
    async insertRows(rows, importedBy) {
        if (rows.length === 0) return 0;
        const values = rows.map((r) => [
            r.file_hash, r.file_name, r.sheet_name, r.row_no, r.raw_date, r.raw_store, r.raw_nature,
            r.raw_title, r.raw_description, r.raw_actions, importedBy,
        ]);
        const result = await execute(Q.SQL_INSERT_ROWS, [values]);
        return Number(result.affectedRows ?? 0);
    }

    async summary() {
        return (await query(Q.SQL_SUMMARY)).map((r) => ({ status: r.status, issue_code: r.issue_code, total: Number(r.total) }));
    }

    async list(filters, page) {
        const sql = Q.sqlListRows(filters, page);
        const [rows, total] = await Promise.all([query(sql.list, sql.listParams), count(sql.count, sql.countParams)]);
        return { rows: rows.map(shapeRow), total };
    }

    async findById(id) {
        return shapeRow((await query(Q.SQL_GET_ROW, [id]))[0]);
    }

    async rowsToValidate(ids) {
        const withIds = Array.isArray(ids) && ids.length > 0;
        return (await query(Q.sqlRowsToValidate(withIds), withIds ? [ids] : [])).map(shapeRow);
    }

    async saveResolution(id, { occurred_at, branch_code, nature_id_fk, branch_candidates, nature_candidates }, status, issues) {
        await execute(Q.SQL_SET_RESOLVED, [
            occurred_at, branch_code, nature_id_fk, branch_candidates ?? null, nature_candidates ?? null, status, issues[0] ?? null, issues.length ? issues.join(',') : null, id,
        ]);
    }

    async duplicateSources() {
        const [rows, existing] = await Promise.all([query(Q.SQL_DUPLICATE_SOURCES), query(Q.SQL_EXISTING_OCCURRENCES)]);
        return { rows: rows.map((r) => ({ ...r, id: Number(r.id) })), existing };
    }

    async validatedIds(ids, limit) {
        const withIds = Array.isArray(ids) && ids.length > 0;
        const rows = await query(Q.sqlValidatedIds(withIds), withIds ? [ids, limit] : [limit]);
        return rows.map((r) => Number(r.id));
    }

    /** @returns {Promise<boolean>} `false` se outra instância pegou antes. */
    async claim(id) {
        return Number((await execute(Q.SQL_CLAIM, [id])).affectedRows) === 1;
    }

    /**
     * Ocorrência (em andamento) + linha de origem no histórico + "Ações" como
     * registro do tipo ação, todos com a data da ocorrência; e a baixa da linha.
     */
    async migrate(row, { description, actions, originNote }, userId) {
        return transaction(async (conn) => {
            const date = `${row.occurred_at} 00:00:00`;
            const created = await execute(OQ.SQL_INSERT_OCCURRENCE, [
                date, row.branch_code, row.nature_id_fk, row.raw_title.trim(), description, userId,
            ], conn);
            const occurrenceId = Number(created.insertId);
            await execute(OQ.SQL_INSERT_UPDATE, [occurrenceId, UpdateType.Update, date, originNote, userId], conn);
            if (actions) await execute(OQ.SQL_INSERT_UPDATE, [occurrenceId, UpdateType.Action, date, actions, userId], conn);
            const done = await execute(Q.SQL_MARK_MIGRATED, [occurrenceId, userId, row.id], conn);
            if (Number(done.affectedRows) !== 1) throw new Error('Linha saiu de "processando" durante a migração.');
            return occurrenceId;
        });
    }

    /** Linhas migradas com a data atual da ocorrência (revisão do ano). */
    async migratedDates() {
        return (await query(Q.SQL_MIGRATED_DATES)).map((r) => ({
            ...r, occurrence_id_fk: toId(r.occurrence_id_fk), migrated_by: toId(r.migrated_by),
        }));
    }

    /**
     * Acerta a data de uma ocorrência migrada (e das linhas de histórico que
     * a migração criou) e registra no histórico. Recusa se a data mudou desde
     * a revisão (alguém editou) — devolve `false`.
     * @param {{ id, occurrence_id_fk, migrated_by, from: string, to: string, note: string, noteAt: string }} fix
     */
    async fixMigratedDate(fix, userId) {
        return transaction(async (conn) => {
            const [current] = await query(Q.SQL_LOCK_OCCURRENCE_DATE, [fix.occurrence_id_fk], conn);
            if (!current || current.occurred_on !== fix.from) return false;
            await execute(Q.SQL_FIX_OCCURRENCE_DATE, [fix.to, userId, fix.occurrence_id_fk, fix.from], conn);
            await execute(Q.SQL_FIX_MIGRATION_UPDATES, [fix.to, fix.occurrence_id_fk, fix.migrated_by, fix.from], conn);
            await execute(OQ.SQL_INSERT_UPDATE, [fix.occurrence_id_fk, UpdateType.Update, fix.noteAt, fix.note, userId], conn);
            await execute(Q.SQL_FIX_MIGRATION_ROW_DATE, [fix.to, fix.id], conn);
            return true;
        });
    }

    async markError(id, message) {
        await execute(Q.SQL_MARK_ERROR, [String(message).slice(0, 255), id]);
    }

    async retry() {
        return Number((await execute(Q.SQL_RETRY)).affectedRows ?? 0);
    }

    async ignore(id) {
        return Number((await execute(Q.SQL_IGNORE, [id])).affectedRows) === 1;
    }

    async restore(id) {
        return Number((await execute(Q.SQL_RESTORE, [id])).affectedRows) === 1;
    }

    /** Só os campos da lista fechada; volta a linha para `pending`. */
    async patch(id, changes) {
        const set = Object.fromEntries(Object.entries(changes).filter(([k]) => PATCHABLE.includes(k)));
        if (Object.keys(set).length === 0) return false;
        return Number((await execute(Q.SQL_PATCH_ROW, [set, id])).affectedRows) === 1;
    }

    /** `[{ raw, total }]` dos textos que travam linhas em revisão. */
    async unmapped(kind) {
        return (await query(Q.SQL_UNMAPPED[kind])).map((r) => ({ raw: r.raw, total: Number(r.total) }));
    }

    async listMaps() {
        return query(Q.SQL_LIST_MAPS);
    }

    async upsertMap(kind, sourceKey, target, userId) {
        await execute(Q.SQL_UPSERT_MAP, [kind, sourceKey, target, userId]);
    }

    async deleteMap(kind, sourceKey) {
        await execute(Q.SQL_DELETE_MAP, [kind, sourceKey]);
    }
}

module.exports = { MysqlOccurrenceMigrationRepository };
