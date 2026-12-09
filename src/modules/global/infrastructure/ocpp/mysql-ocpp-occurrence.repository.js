/**
 * @fileoverview Adapter MySQL de `ocpp_occurrences` + `ocpp_occurrence_updates`.
 *
 * @module modules/global/infrastructure/ocpp/mysql-ocpp-occurrence.repository
 */

const { OcppOccurrenceRepositoryPort } = require('../../application/ocpp/ports/ocpp-occurrence-repository.port');
const { query, execute, transaction, count } = require('./ocpp-mysql.helper');
const Q = require('../../repositories/mysql/ocpp-occurrence.queries');

const toId = (value) => (value === null || value === undefined ? null : Number(value));

function shapeOccurrence(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        occurred_at: row.occurred_at,
        branch_code: row.branch_code,
        nature_id_fk: Number(row.nature_id_fk),
        nature_title: row.nature_title,
        nature_insurance_covered: Boolean(row.nature_insurance_covered),
        nature_generates_bo: Boolean(row.nature_generates_bo),
        title: row.title,
        description: row.description,
        status: Number(row.status),
        resulted_in_criminal_proceedings: Boolean(row.resulted_in_criminal_proceedings),
        police_reports_count: Number(row.police_reports_count ?? 0),
        updates_count: Number(row.updates_count ?? 0),
        last_update_at: row.last_update_at ?? null,
        created_by: toId(row.created_by),
        created_by_name: row.created_by_name ?? null,
        updated_by: toId(row.updated_by),
        updated_by_name: row.updated_by_name ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

function shapeUpdate(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        occurrence_id_fk: Number(row.occurrence_id_fk),
        action_date: row.action_date,
        description: row.description,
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

/** Listas fechadas: nada do corpo vira coluna. */
const OCCURRENCE_UPDATABLE = ['occurred_at', 'branch_code', 'nature_id_fk', 'title', 'description'];
const UPDATE_UPDATABLE = ['action_date', 'description', 'file_id_fk'];

function pick(changes, keys, base) {
    const columns = { ...base };
    for (const key of keys) if (key in changes) columns[key] = changes[key];
    return columns;
}

class MysqlOcppOccurrenceRepository extends OcppOccurrenceRepositoryPort {
    async list(filters, page) {
        const listing = Q.sqlListOccurrences(filters, page);
        const counting = Q.sqlCountOccurrences(filters);
        const [rows, total] = await Promise.all([
            query(listing.sql, listing.params),
            count(counting.sql, counting.params),
        ]);
        return { rows: rows.map(shapeOccurrence), total };
    }

    async findById(id) {
        const rows = await query(Q.SQL_GET_OCCURRENCE, [id]);
        return shapeOccurrence(rows[0]);
    }

    async insert(o, createdBy) {
        const result = await execute(Q.SQL_INSERT_OCCURRENCE, [
            o.occurred_at, o.branch_code, o.nature_id_fk, o.title, o.description, createdBy,
        ]);
        return Number(result.insertId);
    }

    async update(id, changes, updatedBy) {
        await execute(Q.SQL_UPDATE_OCCURRENCE, [pick(changes, OCCURRENCE_UPDATABLE, { updated_by: updatedBy }), id]);
    }

    async changeStatus(change, userId) {
        return this._changeWithHistory(Q.SQL_SET_STATUS, change, userId);
    }

    async changeCriminalProceedings(change, userId) {
        return this._changeWithHistory(Q.SQL_SET_CRIMINAL_PROCEEDINGS, change, userId);
    }

    /** @private */
    async _changeWithHistory(sqlChange, { id, from, to, description, actionDate }, userId) {
        return transaction(async (conn) => {
            const result = await execute(sqlChange, [to, userId, id, from], conn);
            if (result.affectedRows !== 1) return false;
            await execute(Q.SQL_INSERT_UPDATE, [id, actionDate, description, null, userId], conn);
            return true;
        });
    }

    async listUpdates(occurrenceId) {
        const rows = await query(Q.SQL_LIST_UPDATES, [occurrenceId]);
        return rows.map(shapeUpdate);
    }

    async findUpdate(occurrenceId, updateId) {
        const rows = await query(Q.SQL_GET_UPDATE, [updateId, occurrenceId]);
        return shapeUpdate(rows[0]);
    }

    async insertUpdate(u, createdBy) {
        const result = await execute(Q.SQL_INSERT_UPDATE, [
            u.occurrence_id_fk, u.action_date, u.description, u.file_id_fk, createdBy,
        ]);
        return Number(result.insertId);
    }

    async updateUpdate(id, changes, updatedBy) {
        await execute(Q.SQL_UPDATE_UPDATE, [pick(changes, UPDATE_UPDATABLE, { updated_by: updatedBy }), id]);
    }
}

module.exports = { MysqlOcppOccurrenceRepository };
