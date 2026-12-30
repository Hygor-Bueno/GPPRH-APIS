/**
 * @fileoverview Cargo do colaborador (SRJ) no Protheus — implementa `JobTitleRepositoryPort`.
 *
 * O GIPP não expõe a função do colaborador, só o centro de custo. A leitura é no
 * pool `config/protheus`, o mesmo que já consulta a SRJ para a assinatura de e-mail.
 *
 * @module modules/gipp/infrastructure/protheus-job-title.repository
 */

const { JobTitleRepositoryPort } = require('../application/ports/job-title-repository.port');
const { sqlJobTitlesByCompany } = require('../../protheus/repositories/job-title.queries');

/** Abaixo do teto de 2100 parâmetros por consulta do SQL Server. */
const CHUNK_SIZE = 1000;

class ProtheusJobTitleRepository extends JobTitleRepositoryPort {
    async findByEmployees(employees) {
        const byCompany = new Map();
        for (const { company_code: company, registration } of employees) {
            if (!company || !registration) continue;
            if (!byCompany.has(company)) byCompany.set(company, new Set());
            byCompany.get(company).add(registration);
        }

        const found = await Promise.all(
            [...byCompany].map(([company, registrations]) => this._findInCompany(company, [...registrations])),
        );
        return new Map(found.flat());
    }

    /** Falha em uma empresa não derruba as outras: o cargo é complemento da requisição. */
    async _findInCompany(company, registrations) {
        const entries = [];
        try {
            // Carregado só no uso: `config/protheus` abre o pool ao ser importado.
            const { poolPromise, sql } = require('../../../config/protheus');
            const pool = await poolPromise;

            for (let start = 0; start < registrations.length; start += CHUNK_SIZE) {
                const chunk = registrations.slice(start, start + CHUNK_SIZE);
                const query = sqlJobTitlesByCompany(company, chunk.length);
                if (!query) return entries;

                const request = pool.request();
                chunk.forEach((registration, i) => request.input(`reg${i}`, sql.VarChar(20), registration));
                const { recordset } = await request.query(query.sql);
                for (const row of recordset) {
                    if (row.function_name) entries.push([`${row.branch_code}|${row.registration}`, row.function_name]);
                }
            }
        } catch (error) {
            console.error(`[gipp] cargo do Protheus (empresa ${company}):`, error?.message);
        }
        return entries;
    }
}

module.exports = { ProtheusJobTitleRepository };
