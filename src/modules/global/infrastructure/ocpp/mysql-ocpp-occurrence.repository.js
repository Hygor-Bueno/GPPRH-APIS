/**
 * @fileoverview Adapter MySQL de `ocpp_occurrences` + `ocpp_occurrence_updates`
 * + `ocpp_occurrence_update_media`.
 *
 * @module modules/global/infrastructure/ocpp/mysql-ocpp-occurrence.repository
 */

const { OcppOccurrenceRepositoryPort } = require('../../application/ocpp/ports/ocpp-occurrence-repository.port');
const { query, execute, transaction, count } = require('./ocpp-mysql.helper');
const Q = require('../../repositories/mysql/ocpp-occurrence.queries');
const { UpdateType } = require('../../domain/ocpp/ocpp.enums');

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
        pending_reason: row.pending_reason ?? null,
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
        update_type: Number(row.update_type ?? UpdateType.Update),
        action_date: row.action_date,
        description: row.description,
        media: [],
        created_by: toId(row.created_by),
        created_by_name: row.created_by_name ?? null,
        updated_by: toId(row.updated_by),
        updated_by_name: row.updated_by_name ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

function shapeMedia(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        update_id_fk: Number(row.update_id_fk),
        file_id_fk: Number(row.file_id_fk),
        file_name: row.file_name ?? null,
        file_type: row.file_type ?? null,
        file_size: toId(row.file_size),
    };
}

/** Pendura as mídias em cada ação (uma consulta para a lista toda). */
async function withMedia(updates) {
    if (updates.length === 0) return updates;
    const rows = await query(Q.SQL_LIST_MEDIA, [updates.map((u) => u.id)]);
    const byUpdate = new Map(updates.map((u) => [u.id, u]));
    for (const row of rows) byUpdate.get(Number(row.update_id_fk))?.media.push(shapeMedia(row));
    return updates;
}

/** Grava os vínculos em lote, a partir de `start` na ordem. */
async function insertMedia(conn, updateId, fileIds, start, createdBy) {
    if (fileIds.length === 0) return;
    const values = fileIds.map((fileId, i) => [updateId, fileId, start + i, createdBy]);
    await execute(Q.SQL_INSERT_MEDIA, [values], conn);
}

/** Listas fechadas: nada do corpo vira coluna. */
const OCCURRENCE_UPDATABLE = ['occurred_at', 'branch_code', 'nature_id_fk', 'title', 'description'];
const UPDATE_UPDATABLE = ['update_type', 'action_date', 'description'];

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

    /** `change.pendingReason`: o que está pendente (status 2) ou `null`. */
    async changeStatus(change, userId) {
        const { id, from, to, pendingReason } = change;
        return this._changeWithHistory(Q.SQL_SET_STATUS, [to, pendingReason ?? null, userId, id, from], change, userId);
    }

    async changeCriminalProceedings(change, userId) {
        const { id, from, to } = change;
        return this._changeWithHistory(Q.SQL_SET_CRIMINAL_PROCEEDINGS, [to, userId, id, from], change, userId);
    }

    /** @private */
    async _changeWithHistory(sqlChange, params, { id, description, actionDate }, userId) {
        return transaction(async (conn) => {
            const result = await execute(sqlChange, params, conn);
            if (result.affectedRows !== 1) return false;
            // Linha do sistema (finalizar, reabrir, gerou processo) é sempre atualização.
            await execute(Q.SQL_INSERT_UPDATE, [id, UpdateType.Update, actionDate, description, userId], conn);
            return true;
        });
    }

    async listUpdates(occurrenceId) {
        const rows = await query(Q.SQL_LIST_UPDATES, [occurrenceId]);
        return withMedia(rows.map(shapeUpdate));
    }

    async findUpdate(occurrenceId, updateId) {
        const rows = await query(Q.SQL_GET_UPDATE, [updateId, occurrenceId]);
        const update = shapeUpdate(rows[0]);
        return update ? (await withMedia([update]))[0] : null;
    }

    /** Ação + mídias numa transação: não existe ação gravada sem as mídias enviadas. */
    async insertUpdate(u, fileIds, createdBy) {
        return transaction(async (conn) => {
            const result = await execute(Q.SQL_INSERT_UPDATE, [u.occurrence_id_fk, u.update_type, u.action_date, u.description, createdBy], conn);
            const id = Number(result.insertId);
            await insertMedia(conn, id, fileIds, 0, createdBy);
            return id;
        });
    }

    /**
     * Correção numa transação: campos, mídias removidas (só o vínculo — o
     * arquivo fica em `_files`) e mídias novas, no fim da ordem.
     */
    async updateUpdate(id, changes, { addFileIds = [], removeMediaIds = [] }, updatedBy) {
        await transaction(async (conn) => {
            await execute(Q.SQL_UPDATE_UPDATE, [pick(changes, UPDATE_UPDATABLE, { updated_by: updatedBy }), id], conn);
            if (removeMediaIds.length) await execute(Q.SQL_DELETE_MEDIA, [id, removeMediaIds], conn);
            const [next] = await query(Q.SQL_NEXT_MEDIA_ORDER, [id], conn);
            await insertMedia(conn, id, addFileIds, Number(next?.total ?? 0), updatedBy);
        });
    }

    async findMedia(updateId, mediaId) {
        const rows = await query(Q.SQL_GET_MEDIA, [mediaId, updateId]);
        return shapeMedia(rows[0]);
    }
}

module.exports = { MysqlOcppOccurrenceRepository };
