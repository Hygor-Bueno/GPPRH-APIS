'use strict';

/**
 * @fileoverview Cache das respostas das pastas do BIPP, em memória do processo
 * (`api-bipp` é um processo só).
 *
 * A chave já carrega a VERSÃO da carga (`generated_at` do manifesto): quando o
 * ETL publica a carga nova, as chaves mudam e as respostas velhas param de ser
 * pedidas, sem precisar de prazo de validade.
 *
 * - Descarte das versões que não são a vigente (achado P2 do
 *   `09-performance.md` do ACPP; corrigido pelo A4 do `11-revisao.md`): quem
 *   chama informa `{ scope, version, current }`, em que `version` é a do
 *   manifesto que o pedido leu e `current()` relê a versão do manifesto que o
 *   serviço está servindo AGORA. O cache guarda a versão VIGENTE de cada
 *   `scope`. Pedido com outra versão → `current()` decide:
 *     - é a do manifesto atual → passa a ser a vigente (carga nova OU volta do
 *       `_prev` para uma versão mais antiga) e as entradas das outras versões
 *       do `scope` saem na hora;
 *     - não é → pedido atrasado (leu o manifesto antes da troca): é atendido,
 *       mas não entra no cache nem derruba a vigente.
 *   A data não decide nada: depois de uma volta para versão mais antiga, o
 *   cache e a deduplicação voltam a valer já no primeiro pedido. `current()`
 *   só roda quando a versão difere da vigente (troca de carga), não a cada
 *   pedido; se falhar, o pedido é atendido sem cache. Quem já esperava por uma
 *   entrada descartada recebe a resposta normalmente. Sem `scope`, `version`
 *   ou `current`, nada muda.
 *
 * - Pedidos iguais simultâneos viram UMA consulta (guarda a promessa).
 * - Consulta que falhou não fica no cache.
 * - Limite por quantidade de entradas; sai a usada há mais tempo (o `Map`
 *   mantém a ordem de inserção e cada acerto reinsere a chave no fim).
 * - Opcional (pivô do ACPP, D17): limite por PESO (`weigh` + `maxWeight`), por
 *   exemplo linhas guardadas em vez de entradas. Sai a usada há mais tempo até
 *   caber; uma entrada que sozinha passa do limite é devolvida a quem pediu,
 *   mas não fica guardada. Sem `weigh`, o comportamento é o de antes (GAPP).
 * - `peek(key)`: o que está guardado, sem calcular (para "a versão antiga ainda
 *   está aqui?").
 * - Cancelamento (decisão H1): a consulta compartilhada roda com um sinal
 *   PRÓPRIO, que só é abortado quando TODOS os pedidos que esperam por ela
 *   desistiram (conexões fechadas). Quem desiste sozinho não derruba a
 *   consulta dos outros — no pivô, trocar a ordem ou digitar no filtro
 *   enquanto o nível materializa não recomeça a consulta. Pedido que chega
 *   depois que todos desistiram (a consulta já foi cancelada) refaz uma vez.
 *   Pedido sem sinal (fora de uma requisição) nunca desiste.
 *
 * @module modules/bipp/infrastructure/sheet-cache
 */

const { isCancelled } = require('./query-gate');
const { currentSignal, requestAborted, runWithSignal } = require('./request-signal');

const DEFAULT_MAX_ENTRIES = 500;

/**
 * @param {Object} [options]
 * @param {number} [options.maxEntries=500]
 * @param {number} [options.maxWeight=Infinity] - só com `weigh`
 * @param {((value: any) => number)|null} [options.weigh] - peso de um valor já resolvido
 */
function createSheetCache({ maxEntries = DEFAULT_MAX_ENTRIES, maxWeight = Infinity, weigh = null } = {}) {
    /** @type {Map<string, { promise: Promise<any>, weight: number, waiters: number, shared: AbortController, settled: boolean, scope?: string, version?: string }>} */
    const entries = new Map();
    let totalWeight = 0;
    /** scope → versão vigente (a do manifesto servido, confirmada por `current()`). */
    const vigente = new Map();

    function touch(key, entry) {
        entries.delete(key);
        entries.set(key, entry);
    }

    function remove(key) {
        const entry = entries.get(key);
        if (!entry) return;
        entries.delete(key);
        totalWeight -= entry.weight;
    }

    /** Tira as usadas há mais tempo até caber; `keep` (a recém-chegada) sai por último. */
    function shrink(keep) {
        for (const [key, entry] of entries) {
            if (totalWeight <= maxWeight) return;
            if (key !== keep && entry.weight > 0) remove(key);
        }
        if (totalWeight > maxWeight) remove(keep);
    }

    /**
     * O pedido atual passa a esperar por `entry`. Quando o cliente dele desiste,
     * sai da conta; o último a sair cancela a consulta compartilhada.
     */
    function attach(entry) {
        if (entry.settled) return; // já respondeu: não há o que cancelar
        entry.waiters += 1;
        const own = currentSignal();
        if (!own) return; // sem requisição: nunca desiste
        const leave = () => {
            entry.waiters -= 1;
            if (entry.waiters === 0) entry.shared.abort();
        };
        if (own.aborted) {
            leave();
            return;
        }
        own.addEventListener('abort', leave, { once: true });
        entry.promise.then(
            () => own.removeEventListener('abort', leave),
            () => own.removeEventListener('abort', leave),
        );
    }

    /** A versão passa a ser a vigente do `scope`; as entradas das outras saem. */
    function promote(scope, version) {
        vigente.set(scope, version);
        for (const [key, entry] of entries) {
            if (entry.scope === scope && entry.version !== version) remove(key);
        }
    }

    /**
     * Decide se o pedido usa o cache, SEM esperar nada no caso comum (versão já
     * vigente): `true` = usa; `null` = versão diferente da vigente, precisa
     * confirmar com o manifesto atual (`confirm`).
     */
    function admit(scope, version, current) {
        if (!scope || typeof version !== 'string' || typeof current !== 'function') return true;
        const known = vigente.get(scope);
        if (known === version) return true;
        if (known === undefined) {
            promote(scope, version); // primeira versão vista: é a que acabou de ser lida
            return true;
        }
        return null;
    }

    /**
     * Versão diferente da vigente: é a do manifesto servido agora (carga nova
     * ou volta do `_prev`) → vira a vigente; senão é pedido atrasado → `false`
     * (atende sem guardar). Falha ao reler o manifesto → `false`.
     */
    async function confirm(scope, version, current) {
        let served;
        try {
            served = await current();
        } catch {
            return false;
        }
        if (served !== version) return false; // leu o manifesto antes da troca
        if (vigente.get(scope) !== version) promote(scope, version);
        return true;
    }

    async function wrap(key, fn, options = {}, retried = false) {
        const { scope = null, version = null, current = null } = options;
        if (!retried && admit(scope, version, current) === null && !(await confirm(scope, version, current))) return fn();
        const hit = entries.get(key);
        if (hit) {
            touch(key, hit);
            attach(hit);
            try {
                return await hit.promise;
            } catch (error) {
                if (retried || !isCancelled(error) || requestAborted()) throw error;
                if (entries.get(key) === hit) remove(key);
                return wrap(key, fn, options, true);
            }
        }

        const shared = new AbortController();
        const entry = {
            promise: Promise.resolve().then(() => runWithSignal(shared.signal, fn)),
            weight: 0,
            waiters: 0,
            shared,
            settled: false,
            scope,
            version,
        };
        entry.promise.then(() => { entry.settled = true; }, () => { entry.settled = true; });
        attach(entry);
        entries.set(key, entry);
        if (entries.size > maxEntries) remove(entries.keys().next().value);
        try {
            const value = await entry.promise;
            if (weigh && entries.get(key) === entry) {
                entry.weight = Math.max(0, Number(weigh(value)) || 0);
                totalWeight += entry.weight;
                shrink(key);
            }
            return value;
        } catch (error) {
            if (entries.get(key) === entry) remove(key);
            throw error;
        }
    }

    /** Promessa guardada para `key` (marca como usada), ou `undefined`. Nunca calcula. */
    function peek(key) {
        const entry = entries.get(key);
        if (!entry) return undefined;
        touch(key, entry);
        attach(entry);
        return entry.promise;
    }

    return {
        /** @param {{ scope?: string, version?: string, current?: () => Promise<string|null> }} [options] - descarte das versões que não são a vigente */
        wrap: (key, fn, options) => wrap(key, fn, options || {}),
        peek,
        clear: () => { entries.clear(); vigente.clear(); totalWeight = 0; },
        size: () => entries.size,
        weight: () => totalWeight,
    };
}

module.exports = { createSheetCache, DEFAULT_MAX_ENTRIES };
