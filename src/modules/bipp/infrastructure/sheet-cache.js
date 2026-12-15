'use strict';

/**
 * @fileoverview Cache das respostas das pastas do BIPP, em memória do processo
 * (`api-bipp` é um processo só).
 *
 * A chave já carrega a VERSÃO da carga (`generated_at` do manifesto): quando o
 * ETL publica a carga nova, as chaves mudam e as respostas velhas param de ser
 * pedidas — saem pelo limite de tamanho, sem precisar de prazo de validade.
 *
 * - Pedidos iguais simultâneos viram UMA consulta (guarda a promessa).
 * - Consulta que falhou não fica no cache.
 * - Limite por quantidade de entradas; sai a usada há mais tempo (o `Map`
 *   mantém a ordem de inserção e cada acerto reinsere a chave no fim).
 *
 * @module modules/bipp/infrastructure/sheet-cache
 */

const DEFAULT_MAX_ENTRIES = 500;

function createSheetCache({ maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    const entries = new Map();

    async function wrap(key, fn) {
        if (entries.has(key)) {
            const hit = entries.get(key);
            entries.delete(key);
            entries.set(key, hit);
            return hit;
        }
        const promise = Promise.resolve().then(fn);
        entries.set(key, promise);
        if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        try {
            return await promise;
        } catch (error) {
            if (entries.get(key) === promise) entries.delete(key);
            throw error;
        }
    }

    return { wrap, clear: () => entries.clear(), size: () => entries.size };
}

module.exports = { createSheetCache, DEFAULT_MAX_ENTRIES };
