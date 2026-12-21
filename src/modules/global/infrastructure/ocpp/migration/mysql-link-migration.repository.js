/**
 * @fileoverview Adapter MySQL da migração TEMPORÁRIA dos vínculos ocorrência ×
 * B.O. Migrar = preencher `ocpp_police_reports.occurrence_id_fk` e dar baixa na
 * linha, na mesma transação, com o B.O. e a ocorrência travados (`FOR UPDATE`).
 * Linha "Aguardando B.O.": em vez de vincular, a ocorrência fica pendente.
 * Linha marcada como comentário: o texto vira atualização da ocorrência.
 *
 * @module modules/global/infrastructure/ocpp/migration/mysql-link-migration.repository
 */

const { query, execute, transaction, count } = require('../ocpp-mysql.helper');
const Q = require('../../../repositories/mysql/ocpp-migration/ocpp-link-migration.queries');
const OQ = require('../../../repositories/mysql/ocpp-migration/ocpp-occurrence-migration.queries');
/** Histórico da ocorrência (`SQL_INSERT_UPDATE`) — o mesmo SQL do OCPP. */
const CQ = require('../../../repositories/mysql/ocpp-occurrence.queries');
const { UpdateType } = require('../../../domain/ocpp/ocpp.enums');
const { toDbDateTime } = require('../../../domain/ocpp/ocpp.rules');

const PATCHABLE = ['override_occurrence_id', 'override_police_report_id', 'raw_report_number', 'raw_date', 'as_update', 'manual_pending_reason'];
/** `ocpp_occurrences.status` finalizada. */
const CLOSED = 1;
/** `ocpp_occurrences.status` pendente. */
const PENDING = 2;

const toId = (v) => (v === null || v === undefined ? null : Number(v));

function shapeRow(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        row_no: Number(row.row_no),
        override_occurrence_id: toId(row.override_occurrence_id),
        override_police_report_id: toId(row.override_police_report_id),
        occurrence_id_fk: toId(row.occurrence_id_fk),
        police_report_id_fk: toId(row.police_report_id_fk),
        as_update: Boolean(Number(row.as_update ?? 0)),
    };
}

const shapeOccurrence = (o) => ({ ...o, id: Number(o.id), status: Number(o.status) });
const shapeReport = (r) => ({ ...r, id: Number(r.id), occurrence_id_fk: toId(r.occurrence_id_fk) });

class MysqlLinkMigrationRepository {
    /** @returns {Promise<number>} linhas novas. */
    async insertRows(rows, importedBy) {
        if (rows.length === 0) return 0;
        const values = rows.map((r) => [
            r.file_hash, r.file_name, r.sheet_name, r.row_no, r.raw_date, r.raw_store, r.raw_title, r.raw_nature,
            r.raw_description, r.raw_has_report, r.raw_report_number, importedBy,
        ]);
        return Number((await execute(Q.SQL_INSERT_ROWS, [values])).affectedRows ?? 0);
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
        await execute(Q.SQL_SET_RESOLVED, [
            r.occurrence_id_fk, r.police_report_id_fk, r.occurrence_candidates, r.police_report_candidates, r.pending_reason ?? null,
            status, issues[0] ?? null, issues.length ? issues.join(',') : null, id,
        ]);
    }

    /** Ocorrências e B.O.s do OCPP, para montar os índices da validação. */
    async indexes() {
        const [occurrences, reports] = await Promise.all([query(Q.SQL_OCCURRENCE_INDEX), query(Q.SQL_REPORT_INDEX)]);
        return { occurrences: occurrences.map(shapeOccurrence), reports: reports.map(shapeReport) };
    }

    async occurrencesByIds(ids) {
        return ids.length ? (await query(Q.SQL_OCCURRENCES_BY_IDS, [ids])).map(shapeOccurrence) : [];
    }

    async reportsByIds(ids) {
        return ids.length ? (await query(Q.SQL_REPORTS_BY_IDS, [ids])).map(shapeReport) : [];
    }

    async listMaps() {
        return query(OQ.SQL_LIST_MAPS);
    }

    async validatedIds(ids, limit) {
        const withIds = Array.isArray(ids) && ids.length > 0;
        return (await query(Q.sqlValidatedIds(withIds), withIds ? [ids, limit] : [limit])).map((r) => Number(r.id));
    }

    async claim(id) {
        return Number((await execute(Q.SQL_CLAIM, [id])).affectedRows) === 1;
    }

    /**
     * Vincula o B.O. à ocorrência e dá baixa na linha. Recusa (e nada muda) se,
     * desde a validação, o B.O. foi ligado a outra ocorrência ou a ocorrência
     * foi finalizada.
     */
    /** Busca da revisão (ocorrências). @param {{ date: ?string, search: ?string }} filters */
    async searchOccurrences(filters, limit) {
        const { sql, params } = Q.sqlSearchOccurrences(filters, limit);
        return (await query(sql, params)).map(shapeOccurrence);
    }

    /** Busca da revisão (B.O.s). @param {{ date: ?string, search: ?string }} filters */
    async searchReports(filters, limit) {
        const { sql, params } = Q.sqlSearchReports(filters, limit);
        return (await query(sql, params)).map(shapeReport);
    }

    /**
     * @param {object} row
     * @param {number} userId
     * @param {{ updateAt?: string }} [options] - `updateAt`: data da linha (`AAAA-MM-DD HH:MM:SS`) para a atualização
     */
    async migrate(row, userId, { updateAt } = {}) {
        if (row.as_update) return this._addUpdate(row, userId, updateAt);
        if (row.pending_reason) return this._markPending(row, userId);
        return transaction(async (conn) => {
            const [report] = await query(Q.SQL_LOCK_REPORT, [row.police_report_id_fk], conn);
            const [occurrence] = await query(Q.SQL_LOCK_OCCURRENCE, [row.occurrence_id_fk], conn);
            if (!report || !occurrence) throw new Error('B.O. ou ocorrência não existe mais.');
            const linked = toId(report.occurrence_id_fk);
            if (linked && linked !== row.occurrence_id_fk) throw new Error('O B.O. já está vinculado a outra ocorrência.');
            if (Number(occurrence.status) === CLOSED) throw new Error('A ocorrência foi finalizada. Reabra-a para vincular o B.O.');
            await execute(Q.SQL_LINK_REPORT, [row.occurrence_id_fk, userId, row.police_report_id_fk, row.occurrence_id_fk], conn);
            const done = await execute(Q.SQL_MARK_MIGRATED, [userId, row.id], conn);
            if (Number(done.affectedRows) !== 1) throw new Error('Linha saiu de "processando" durante a migração.');
        });
    }

    /**
     * Linha marcada "é comentário": o texto do "Nº do B.O." vira uma
     * ATUALIZAÇÃO da ocorrência (tipo atualização), na data da linha. Sem B.O.
     * @private
     */
    async _addUpdate(row, userId, updateAt) {
        return transaction(async (conn) => {
            const [occurrence] = await query(Q.SQL_LOCK_OCCURRENCE_EXISTS, [row.occurrence_id_fk], conn);
            if (!occurrence) throw new Error('A ocorrência não existe mais.');
            const text = String(row.raw_report_number ?? '').trim();
            if (!text) throw new Error('A linha não tem texto para a atualização.');
            await execute(CQ.SQL_INSERT_UPDATE, [row.occurrence_id_fk, UpdateType.Update, updateAt, text, userId], conn);
            const done = await execute(Q.SQL_MARK_MIGRATED, [userId, row.id], conn);
            if (Number(done.affectedRows) !== 1) throw new Error('Linha saiu de "processando" durante a migração.');
        });
    }

    /**
     * Linha "Aguardando B.O.": a ocorrência fica pendente (status 2) com o
     * texto da planilha, e o histórico ganha a linha de sistema — igual ao
     * "marcar pendente" da tela. Já pendente com o mesmo texto: nada muda.
     * @private
     */
    async _markPending(row, userId) {
        return transaction(async (conn) => {
            const [occurrence] = await query(Q.SQL_LOCK_OCCURRENCE_PENDING, [row.occurrence_id_fk], conn);
            if (!occurrence) throw new Error('A ocorrência não existe mais.');
            const status = Number(occurrence.status);
            if (status === CLOSED) throw new Error('A ocorrência foi finalizada. Reabra-a para marcar a pendência.');
            if (status !== PENDING || occurrence.pending_reason !== row.pending_reason) {
                await execute(Q.SQL_SET_OCCURRENCE_PENDING, [row.pending_reason, userId, row.occurrence_id_fk, status], conn);
                const note = status === PENDING ? `Pendência alterada: ${row.pending_reason}` : `Ocorrência marcada como pendente: ${row.pending_reason}`;
                await execute(CQ.SQL_INSERT_UPDATE, [row.occurrence_id_fk, UpdateType.Update, toDbDateTime(new Date()), note, userId], conn);
            }
            const done = await execute(Q.SQL_MARK_MIGRATED, [userId, row.id], conn);
            if (Number(done.affectedRows) !== 1) throw new Error('Linha saiu de "processando" durante a migração.');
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

    async patch(id, changes) {
        const set = Object.fromEntries(Object.entries(changes).filter(([k]) => PATCHABLE.includes(k)));
        if (Object.keys(set).length === 0) return false;
        return Number((await execute(Q.SQL_PATCH_ROW, [set, id])).affectedRows) === 1;
    }
}

module.exports = { MysqlLinkMigrationRepository };
