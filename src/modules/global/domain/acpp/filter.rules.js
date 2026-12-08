'use strict';

/**
 * @fileoverview Resolução dos filtros de loja e canal do ACPP.
 *
 * @module modules/global/domain/acpp/filter.rules
 */

const { paramError, parseIdList } = require('./input.rules');
const { CHANNEL_CGOS, CHANNELS, EXCLUDED_STORES } = require('./acpp.constants');

/**
 * Lojas válidas da análise: ativas no Consinco e fora da lista de exclusão.
 * @param {{code:number, name:string}[]} activeStores
 * @param {number[]} [excluded]
 */
function analysisStores(activeStores, excluded = EXCLUDED_STORES) {
    const out = new Set(excluded);
    return activeStores.filter(s => !out.has(s.code));
}

/**
 * Resolve o parâmetro `stores` contra as lojas válidas.
 * Vazio ou `all` = todas.
 *
 * @param {*} requested - `"1,2"`, `[1,2]`, `"all"` ou vazio
 * @param {{code:number, name:string}[]} validStores
 * @returns {{ids:number[], label:string}}
 * @throws {AppError} 400 listando as lojas válidas
 */
function resolveStores(requested, validStores) {
    const byCode = new Map(validStores.map(s => [s.code, s.name]));
    const isAll = requested === undefined || requested === null || requested === ''
        || (typeof requested === 'string' && requested.trim().toLowerCase() === 'all')
        || (Array.isArray(requested) && requested.length === 1 && String(requested[0]).toLowerCase() === 'all');

    if (isAll) {
        return { ids: [...byCode.keys()].sort((a, b) => a - b), label: 'Todas as lojas' };
    }
    const ids = parseIdList(requested, 'stores');
    const invalid = ids.filter(n => !byCode.has(n));
    if (invalid.length) {
        throw paramError(
            `Loja(s) ${invalid.join(', ')} não existem ou estão fora da análise. ` +
            `Lojas válidas: ${[...byCode.keys()].sort((a, b) => a - b).join(', ')}.`,
        );
    }
    const label = ids.length <= 4 ? ids.map(n => byCode.get(n)).join(', ') : `${ids.length} lojas`;
    return { ids, label };
}

/**
 * CGOs dos canais escolhidos, restritos aos CGOs do relatório.
 * Sem canal = todos os CGOs do relatório.
 *
 * @param {*} channels - `"pdv,b2b"`, `["ifood"]` ou vazio
 * @param {number[]} reportCgos
 * @returns {number[]}
 * @throws {AppError} 400 se o canal não existir ou não sobrar CGO
 */
function resolveChannelCgos(channels, reportCgos) {
    if (channels === undefined || channels === null || channels === '' || (Array.isArray(channels) && !channels.length)) {
        return [...reportCgos];
    }
    const list = (Array.isArray(channels) ? channels : String(channels).split(','))
        .map(c => String(c).trim().toLowerCase()).filter(Boolean);
    const invalid = list.filter(c => !CHANNEL_CGOS[c]);
    if (invalid.length) {
        throw paramError(`Canal inválido: ${invalid.join(', ')}. Use: ${CHANNELS.join(', ')}.`);
    }
    const allowed = new Set(reportCgos);
    const cgos = [...new Set(list.flatMap(c => CHANNEL_CGOS[c]))].filter(c => allowed.has(c));
    if (!cgos.length) {
        throw paramError('Nenhum CGO do relatório pertence aos canais escolhidos.');
    }
    return cgos;
}

module.exports = { analysisStores, resolveStores, resolveChannelCgos };
