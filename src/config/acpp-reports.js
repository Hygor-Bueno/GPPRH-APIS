/**
 * @fileoverview Configuração da fila de relatórios do ACPP (análise de
 * Lucratividade em Excel + PDF), lida do ambiente.
 *
 * Centralizada para que o worker e a API não leiam `process.env` direto — é o
 * que permite injetar outra configuração no teste.
 *
 * @module config/acpp-reports
 */

require('dotenv').config();
const path = require('path');

/** @param {string} name @param {number} fallback @returns {number} */
function numberFromEnv(name, fallback) {
    const parsed = Number(process.env[name]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const acppReportsConfig = {
    // Onde a planilha e o PDF de cada análise ficam gravados. O padrão cai em
    // `./storage`, que no compose é bind mount do host — sobrevive a rebuild.
    // Nada é apagado automaticamente (decisão de 2026-12-08).
    reportsDir: process.env.ACPP_REPORTS_DIR?.trim()
        ? path.resolve(process.env.ACPP_REPORTS_DIR.trim())
        : path.resolve(__dirname, '..', '..', 'storage', 'acpp', 'reports'),

    // De quanto em quanto tempo o worker olha a fila.
    pollMs: numberFromEnv('ACPP_REPORT_POLL_SECONDS', 5) * 1000,

    // De quanto em quanto tempo, durante uma análise, o worker confere se
    // alguém pediu para cancelar.
    cancelCheckMs: numberFromEnv('ACPP_REPORT_CANCEL_CHECK_SECONDS', 3) * 1000,

    // Teto de cada consulta ao Consinco (o Python usava 30 min no SQLcl).
    queryTimeoutMs: numberFromEnv('ACPP_REPORT_QUERY_TIMEOUT_MINUTES', 30) * 60 * 1000,

    // Análises na fila ou rodando ao mesmo tempo por pessoa.
    maxActivePerUser: numberFromEnv('ACPP_REPORT_MAX_ACTIVE_PER_USER', 3),

    // Quantas análises a lista "Análises geradas" mostra.
    listLimit: numberFromEnv('ACPP_REPORT_LIST_LIMIT', 60),
};

module.exports = { acppReportsConfig };
