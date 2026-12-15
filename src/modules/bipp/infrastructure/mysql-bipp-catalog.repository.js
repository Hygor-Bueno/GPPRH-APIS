'use strict';

/**
 * @fileoverview Adapter MySQL do catálogo do BIPP (`bipp_spaces`, `bipp_apps`,
 * banco global). DDL: `repositories/mysql/bipp-spaces.sql`.
 *
 * A lista de apps é consultada em TODA requisição de dado (para saber se a
 * pessoa vê o app), então fica em cache por `CACHE_TTL_MS`. O processo é único
 * (`api-bipp` sem cluster), então a escrita pela administração invalida o
 * cache na hora; mudança feita direto no banco vale em até 60s.
 *
 * Nenhuma mensagem crua do MySQL sai daqui: o `AppError` leva o detalhe e o
 * `error.middleware` decide o que a tela vê.
 *
 * @module modules/bipp/infrastructure/mysql-bipp-catalog.repository
 */

const { poolGlobal } = require('../../../config/mysql');
const { AppError } = require('../../../errors/app.error');
const Q = require('../repositories/mysql/bipp-catalog.queries');

const CACHE_TTL_MS = 60_000;

let appsCache = null; // { at: number, apps: Object[] }

async function query(sql, params = []) {
    try {
        const [rows] = await poolGlobal.query(sql, params);
        return rows;
    } catch (error) {
        throw new AppError('Erro ao acessar o catálogo do BIPP.', 500, { code: 'BIPP_CATALOG_DB_ERROR', details: error.message });
    }
}

function mapApp(row) {
    return {
        id: row.id,
        code: row.code,
        name: row.name,
        description: row.description,
        dataset: row.dataset,
        status: row.status,
        sort_order: row.sort_order,
        space: row.space_id ? {
            id: row.space_id,
            code: row.space_code,
            name: row.space_name,
            permission_code: row.space_permission,
            status: row.space_status,
        } : null,
    };
}

class MysqlBippCatalogRepository {
    /** Todos os apps com o espaço de cada um (cache de 60s). */
    async listApps() {
        if (appsCache && Date.now() - appsCache.at < CACHE_TTL_MS) return appsCache.apps;
        const apps = (await query(Q.SQL_LIST_APPS)).map(mapApp);
        appsCache = { at: Date.now(), apps };
        return apps;
    }

    async findApp(code) {
        return (await this.listApps()).find(a => a.code === code) || null;
    }

    invalidate() {
        appsCache = null;
    }

    async listSpaces() {
        return query(Q.SQL_LIST_SPACES);
    }

    async listSpaceRoles() {
        return query(Q.SQL_LIST_SPACE_ROLES);
    }

    async findSpace(id) {
        const [row] = await query(Q.SQL_FIND_SPACE, [id]);
        return row || null;
    }

    /**
     * Cria a permissão do espaço e o espaço, na MESMA transação: nunca fica
     * espaço sem permissão (ninguém conseguiria entrar) nem o contrário.
     * Código repetido → 409.
     */
    async createSpace({ code, name, description, permissionCode, permissionDescription }) {
        const conn = await poolGlobal.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query(Q.SQL_UPSERT_PERMISSION, [permissionCode, permissionDescription]);
            const [result] = await conn.query(Q.SQL_INSERT_SPACE, [code, name, description ?? null, permissionCode]);
            await conn.commit();
            this.invalidate();
            return Number(result.insertId);
        } catch (error) {
            await conn.rollback().catch(() => {});
            if (error.code === 'ER_DUP_ENTRY') {
                throw new AppError(`Já existe um espaço com o código ${code}.`, 409, { code: 'BIPP_SPACE_DUPLICATE' });
            }
            throw new AppError('Erro ao criar o espaço.', 500, { code: 'BIPP_CATALOG_DB_ERROR', details: error.message });
        } finally {
            conn.release();
        }
    }

    async updateSpace(id, { name, description, status }) {
        const result = await query(Q.SQL_UPDATE_SPACE, [name ?? null, description ?? null, status ?? null, id]);
        this.invalidate();
        return result.affectedRows > 0;
    }

    /** `spaceId`: undefined = não mexe; null = tira do espaço; número = move. */
    async updateApp(code, { name, description, status, spaceId }) {
        const spaceGiven = spaceId !== undefined;
        const result = await query(Q.SQL_UPDATE_APP, [
            name ?? null, description ?? null, status ?? null, spaceGiven ? 1 : 0, spaceGiven ? spaceId : null, code,
        ]);
        this.invalidate();
        return result.affectedRows > 0;
    }
}

module.exports = { MysqlBippCatalogRepository, CACHE_TTL_MS };
