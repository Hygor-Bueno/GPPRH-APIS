'use strict';

/**
 * @fileoverview Função (cargo) do colaborador no Protheus, para sugerir o
 * cargo da assinatura (Fase 5). Só leitura, no pool `config/protheus`.
 *
 * @module modules/global/infrastructure/mail/protheus-job-title.repository
 */

const { sqlJobTitle } = require('../../../protheus/repositories/job-title.queries');

class ProtheusJobTitleRepository {
    /**
     * @param {{tableProtheus: string|null, registration: string|null, branchCode: string|null}} employee
     * @returns {Promise<{function_code: string|null, function_name: string|null}|null>}
     *   `null` = tabela fora da lista ou matrícula não encontrada
     */
    async findByEmployee({ tableProtheus, registration, branchCode }) {
        const query = sqlJobTitle(tableProtheus);
        if (!query || !registration) return null;
        // Carregado só na primeira consulta: o `config/protheus` abre o pool ao
        // ser importado, e quem só carrega o controller (testes) não precisa dele.
        const { poolPromise, sql } = require('../../../../config/protheus');
        const pool = await poolPromise;
        const result = await pool.request()
            // Texto, com os zeros à esquerda — nunca número.
            .input('registration', sql.VarChar(20), String(registration))
            .input('branch_code', sql.VarChar(10), branchCode ? String(branchCode) : null)
            .query(query.sql);
        return result.recordset?.[0] ?? null;
    }
}

module.exports = { ProtheusJobTitleRepository };
