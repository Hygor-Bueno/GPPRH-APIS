/**
 * @fileoverview Adapter MySQL da migração TEMPORÁRIA dos documentos
 * complementares dos B.O.s. Migrar = comentário (atualização) na ocorrência
 * com o PDF anexado, e baixa na linha — tudo numa transação.
 *
 * @module modules/global/infrastructure/ocpp/migration/mysql-document-migration.repository
 */

const { query, execute, transaction, count } = require('../ocpp-mysql.helper');
const Q = require('../../../repositories/mysql/ocpp-migration/ocpp-document-migration.queries');
/** Histórico da ocorrência e mídias — o mesmo SQL do OCPP. */
const CQ = require('../../../repositories/mysql/ocpp-occurrence.queries');
const { UpdateType } = require('../../../domain/ocpp/ocpp.enums');

const PATCHABLE = ['description', 'override_occurrence_id', 'legacy_code'];

const toId = (v) => (v === null || v === undefined ? null : Number(v));

function shapeRow(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        file_id_fk: Number(row.file_id_fk),
        legacy_code: toId(row.legacy_code),
        override_occurrence_id: toId(row.override_occurrence_id),
        police_report_id_fk: toId(row.police_report_id_fk),
        occurrence_id_fk: toId(row.occurrence_id_fk),
        occurrence_status: toId(row.occurrence_status),
        update_id_fk: toId(row.update_id_fk),
    };
}

const affected = (result) => Number(result.affectedRows ?? 0);

class MysqlDocumentMigrationRepository {
    /** @returns {Promise<boolean>} `false` = o mesmo PDF já estava na lista. */
    async insertRow({ file_id_fk, file_name, legacy_code, description }, importedBy) {
        return affected(await execute(Q.SQL_INSERT_ROW, [file_id_fk, file_name, legacy_code, description, importedBy])) === 1;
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

    async saveResolution(id, r, status, issues) {
        await execute(Q.SQL_SET_RESOLVED, [r.police_report_id_fk, r.occurrence_id_fk, status, issues[0] ?? null, issues.length ? issues.join(',') : null, id]);
    }

    /** B.O.s do legado pelos códigos (situação na migração dos B.O.s + ocorrência ligada). */
    async reportsByCodes(codes) {
        if (!codes.length) return [];
        return (await query(Q.SQL_REPORTS_BY_CODES, [codes])).map((r) => ({
            legacy_code: Number(r.legacy_code), status: r.status, police_report_id_fk: toId(r.police_report_id_fk),
            occurrence_id_fk: toId(r.occurrence_id_fk), report_number: r.report_number ?? null,
        }));
    }

    async existingOccurrences(ids) {
        return ids.length ? (await query(Q.SQL_OCCURRENCES_EXIST, [ids])).map((r) => Number(r.id)) : [];
    }

    async validatedIds(ids, limit) {
        const withIds = Array.isArray(ids) && ids.length > 0;
        return (await query(Q.sqlValidatedIds(withIds), withIds ? [ids, limit] : [limit])).map((r) => Number(r.id));
    }

    async claim(id) {
        return affected(await execute(Q.SQL_CLAIM, [id])) === 1;
    }

    /**
     * Comentário na ocorrência com o PDF e baixa na linha.
     * @param {object} row @param {number} userId
     * @param {{ text: string, actionAt: string }} comment
     */
    async migrate(row, userId, { text, actionAt }) {
        return transaction(async (conn) => {
            const [occurrence] = await query(Q.SQL_LOCK_OCCURRENCE, [row.occurrence_id_fk], conn);
            if (!occurrence) throw new Error('A ocorrência não existe mais.');
            const created = await execute(CQ.SQL_INSERT_UPDATE, [row.occurrence_id_fk, UpdateType.Update, actionAt, text, userId], conn);
            const updateId = Number(created.insertId);
            await execute(CQ.SQL_INSERT_MEDIA, [[[updateId, row.file_id_fk, 0, userId]]], conn);
            if (affected(await execute(Q.SQL_MARK_MIGRATED, [updateId, userId, row.id], conn)) !== 1) {
                throw new Error('Linha saiu de "processando" durante a migração.');
            }
            return updateId;
        });
    }

    async markError(id, message) {
        await execute(Q.SQL_MARK_ERROR, [String(message).slice(0, 255), id]);
    }

    async retry() {
        return affected(await execute(Q.SQL_RETRY));
    }

    async ignore(id) {
        return affected(await execute(Q.SQL_IGNORE, [id])) === 1;
    }

    async restore(id) {
        return affected(await execute(Q.SQL_RESTORE, [id])) === 1;
    }

    async patch(id, changes) {
        const set = Object.fromEntries(Object.entries(changes).filter(([k]) => PATCHABLE.includes(k)));
        if (Object.keys(set).length === 0) return false;
        return affected(await execute(Q.SQL_PATCH_ROW, [set, id])) === 1;
    }
}

module.exports = { MysqlDocumentMigrationRepository };
