/**
 * @fileoverview Adapter Oracle — implementa `OracleProfitabilityRepositoryPort` (ACPP).
 *
 * Delega para `repositories/oracle/acpp.oracle.queries.js`, com o tempo máximo
 * próprio da Lucratividade.
 *
 * Variável de ambiente (opcional):
 *   ACPP_PROFITABILITY_TIMEOUT_MS - tempo máximo da consulta de lucratividade
 *     da tela. Padrão 270000 (4,5 min): período longo aberto por produto passa
 *     dos 120 s das outras rotas. Fica abaixo do `Timeout` padrão do Apache
 *     (300 s), que vale nos dois saltos do proxy; o front espera um pouco mais
 *     que isto para mostrar a mensagem do servidor.
 *
 * @module modules/global/infrastructure/acpp/oracle-profitability.repository
 */

const { OracleProfitabilityRepositoryPort } = require('../../application/acpp/profitability/ports/oracle-profitability-repository.port');
const {
    sumProfitability,
} = require('../../repositories/oracle/acpp.oracle.queries');

const DEFAULT_TIMEOUT_MS = 270000;

function profitabilityTimeoutMs() {
    const n = parseInt(process.env.ACPP_PROFITABILITY_TIMEOUT_MS, 10);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

class OracleProfitabilityRepository extends OracleProfitabilityRepositoryPort {
    async sumProfitability(params, { signal } = {}) {
        return sumProfitability(params, { timeoutMs: profitabilityTimeoutMs(), signal });
    }
}

module.exports = { OracleProfitabilityRepository, profitabilityTimeoutMs };
