/**
 * @fileoverview Adapter MySQL da migração TEMPORÁRIA dos B.O.s do legado.
 * O B.O. é gravado com as colunas do cadastro mais as do representante do
 * GIPP antigo (`SQL_INSERT_MIGRATED_REPORT`), numa transação com a baixa da linha. Equivalências: `ocpp_migration_map`
 * (mesmo SQL da migração das ocorrências).
 *
 * @module modules/global/infrastructure/ocpp/migration/mysql-police-report-migration.repository
 */

const { query, execute, transaction, count } = require('../ocpp-mysql.helper');
const Q = require('../../../repositories/mysql/ocpp-migration/ocpp-police-report-migration.queries');
const MAPS = require('../../../repositories/mysql/ocpp-migration/ocpp-occurrence-migration.queries');

const PATCHABLE = ['override_number', 'override_date', 'override_branch_code', 'override_nature_id', 'without_file'];

const toId = (v) => (v === null || v === undefined ? null : Number(v));

function shapeRow(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        legacy_code: Number(row.legacy_code),
        override_nature_id: toId(row.override_nature_id),
        file_id_fk: toId(row.file_id_fk),
        nature_id_fk: toId(row.nature_id_fk),
        police_report_id_fk: toId(row.police_report_id_fk),
        representative_legacy_code: toId(row.representative_legacy_code),
        without_file: Boolean(Number(row.without_file ?? 0)),
    };
}

const affected = (result) => Number(result.affectedRows ?? 0);

class MysqlPoliceReportMigrationRepository {
    /** @returns {Promise<number>} códigos novos copiados de `GIPP.gbo`. */
    async loadLegacy(userId) {
        return affected(await execute(Q.SQL_LOAD_LEGACY, [userId]));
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

    async findByCode(code) {
        const row = (await query(Q.SQL_FIND_BY_CODE, [code]))[0];
        return row ? { id: Number(row.id), status: row.status } : null;
    }

    async rowsToValidate(ids) {
        const withIds = Array.isArray(ids) && ids.length > 0;
        return (await query(Q.sqlRowsToValidate(withIds), withIds ? [ids] : [])).map(shapeRow);
    }

    async saveResolution(id, r, status, issues) {
        await execute(Q.SQL_SET_RESOLVED, [
            r.report_number, r.report_date, r.branch_code, r.branch_candidates ?? null, r.nature_id_fk, r.nature_candidates ?? null,
            status, issues[0] ?? null, issues.length ? issues.join(',') : null, id,
        ]);
    }

    /** @param {?{branch_code, registration, name}} employee - `null` limpa. */
    /**
     * @param {?{branch_code: ?string, registration: ?string, name: ?string}} employee - filial/matrícula NULL = fora do Protheus
     * @param {?string} source - `cpf|list|name|manual|legacy|not_found`
     * @param {?number} legacyCode - `codigo` do GIPP antigo (achado por lá)
     */
    async setRepresentative(id, employee, source, legacyCode = null) {
        const values = employee
            ? [employee.branch_code ?? null, employee.registration ?? null, employee.name?.slice(0, 150) ?? null, source, legacyCode]
            : [null, null, null, null, null];
        return affected(await execute(Q.SQL_SET_REPRESENTATIVE, [...values, id])) === 1;
    }

    /** Desfaz o representante achado pela lista para este colaborador; devolve os ids. */
    async clearListRepresentative(branchCode, registration) {
        const ids = (await query(Q.SQL_LIST_REPRESENTATIVE_IDS, [branchCode, registration])).map((r) => Number(r.id));
        if (ids.length) await execute(Q.SQL_CLEAR_REPRESENTATIVE, [ids]);
        return ids;
    }

    async setFile(id, fileId, fileName) {
        return affected(await execute(Q.SQL_SET_FILE, [fileId, String(fileName).slice(0, 255), id])) === 1;
    }

    async validatedIds(ids, limit) {
        const withIds = Array.isArray(ids) && ids.length > 0;
        return (await query(Q.sqlValidatedIds(withIds), withIds ? [ids, limit] : [limit])).map((r) => Number(r.id));
    }

    async claim(id) {
        return affected(await execute(Q.SQL_CLAIM, [id])) === 1;
    }

    /** B.O. avulso (sem ocorrência) + baixa da linha, na mesma transação. */
    async migrate(row, userId) {
        return transaction(async (conn) => {
            const legacyOnly = !row.representative_mat && row.representative_source === 'legacy';
            const created = await execute(Q.SQL_INSERT_MIGRATED_REPORT, [
                null, row.nature_id_fk, row.report_number, row.report_date, row.branch_code,
                row.representative_branch_code ?? null, row.representative_mat ?? null,
                legacyOnly ? row.representative_legacy_code : null, legacyOnly ? row.representative_name?.slice(0, 100) ?? null : null,
                row.file_id_fk ?? null, userId,
            ], conn);
            const reportId = Number(created.insertId);
            const done = await execute(Q.SQL_MARK_MIGRATED, [reportId, userId, row.id], conn);
            if (affected(done) !== 1) throw new Error('Linha saiu de "processando" durante a migração.');
            return reportId;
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
        if (Object.keys(set).length === 0) return true;
        return affected(await execute(Q.SQL_PATCH_ROW, [set, id])) === 1;
    }

    async unmapped(kind) {
        return (await query(Q.SQL_UNMAPPED[kind])).map((r) => ({ raw: r.raw, total: Number(r.total) }));
    }

    async listMaps() {
        return query(MAPS.SQL_LIST_MAPS);
    }

    async upsertMap(kind, sourceKey, target, userId) {
        await execute(MAPS.SQL_UPSERT_MAP, [kind, sourceKey, target, userId]);
    }

    async deleteMap(kind, sourceKey) {
        await execute(MAPS.SQL_DELETE_MAP, [kind, sourceKey]);
    }
}

module.exports = { MysqlPoliceReportMigrationRepository };
