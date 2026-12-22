/**
 * @fileoverview Adapter MySQL de `ocpp_police_reports`.
 *
 * @module modules/global/infrastructure/ocpp/mysql-ocpp-police-report.repository
 */

const { OcppPoliceReportRepositoryPort } = require('../../application/ocpp/ports/ocpp-police-report-repository.port');
const { query, execute, count } = require('./ocpp-mysql.helper');
const Q = require('../../repositories/mysql/ocpp-police-report.queries');

const toId = (value) => (value === null || value === undefined ? null : Number(value));

function shape(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        occurrence_id_fk: toId(row.occurrence_id_fk),
        occurrence_title: row.occurrence_title ?? null,
        occurrence_status: row.occurrence_status === null || row.occurrence_status === undefined
            ? null : Number(row.occurrence_status),
        nature_id_fk: toId(row.nature_id_fk),
        nature_title: row.nature_title ?? null,
        report_number: row.report_number,
        report_date: row.report_date,
        branch_code: row.branch_code,
        representative_branch_code: row.representative_branch_code,
        representative_mat: row.representative_mat,
        representative_legacy_code: row.representative_legacy_code,
        representative_legacy_name: row.representative_legacy_name,
        file_id_fk: toId(row.file_id_fk),
        file_name: row.file_name ?? null,
        file_type: row.file_type ?? null,
        created_by: toId(row.created_by),
        created_by_name: row.created_by_name ?? null,
        updated_by: toId(row.updated_by),
        updated_by_name: row.updated_by_name ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

/** Lista fechada: nada do corpo vira coluna. */
const UPDATABLE = [
    'nature_id_fk', 'report_number', 'report_date', 'branch_code', 'representative_branch_code',
    'representative_mat', 'representative_legacy_code', 'representative_legacy_name', 'file_id_fk', 'occurrence_id_fk',
];

class MysqlOcppPoliceReportRepository extends OcppPoliceReportRepositoryPort {
    async list(filters, page) {
        const listing = Q.sqlListReports(filters, page);
        const counting = Q.sqlCountReports(filters);
        const [rows, total] = await Promise.all([
            query(listing.sql, listing.params),
            count(counting.sql, counting.params),
        ]);
        return { rows: rows.map(shape), total };
    }

    async findById(id) {
        const rows = await query(Q.SQL_GET_REPORT, [id]);
        return shape(rows[0]);
    }

    async listByOccurrence(occurrenceId) {
        const rows = await query(Q.SQL_LIST_BY_OCCURRENCE, [occurrenceId]);
        return rows.map(shape);
    }

    async countSameNumber(reportNumber, excludeId = 0) {
        return count(Q.SQL_COUNT_SAME_NUMBER, [reportNumber, excludeId]);
    }

    async insert(r, createdBy) {
        const result = await execute(Q.SQL_INSERT_REPORT, [
            r.occurrence_id_fk, r.nature_id_fk, r.report_number, r.report_date, r.branch_code,
            r.representative_branch_code, r.representative_mat, r.file_id_fk, createdBy,
        ]);
        return Number(result.insertId);
    }

    async update(id, changes, updatedBy) {
        const columns = { updated_by: updatedBy };
        for (const key of UPDATABLE) if (key in changes) columns[key] = changes[key];
        await execute(Q.SQL_UPDATE_REPORT, [columns, id]);
    }
}

module.exports = { MysqlOcppPoliceReportRepository };
