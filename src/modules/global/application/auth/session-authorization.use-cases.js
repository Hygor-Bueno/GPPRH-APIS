/**
 * @fileoverview Casos de uso — autorização da sessão (GIPP-001).
 *
 * Desde a GIPP-001 o token NÃO carrega `roles`, `permissions` nem
 * `application_ids` (só `authz_v: 2`, ver `login-payload.mapper#toTokenClaims`).
 * As listas completas vêm do banco por linhas, sem `GROUP_CONCAT`:
 *
 * - no login (`loadLists`, sempre do banco);
 * - na renovação (`loadLists` + `remember` do token novo);
 * - no primeiro uso de cada access token em cada instância do cluster
 *   (`listsForToken`, com cache em memória do processo).
 *
 * Cache por token, não por usuário: chave `${id}:${iat}`, validade até o `exp`
 * do próprio token (teto `JWT_EXPIRES_ACCESS_IN`; 60 s se não der para ler).
 * Assim a entrada reflete tudo o que mudou até a emissão do token e morre com
 * ele — a mudança de acesso vale no máximo na próxima renovação (RN14), nas
 * duas instâncias. Chave só por usuário deixaria um aparelho usar, depois de
 * renovar, uma lista carregada antes da renovação por outro aparelho.
 *
 * Diferente do cache do ACPP (`acpp-catalog.use-cases.js`), entrada vencida
 * NUNCA é servida: a validade aqui é o limite de revogação, não desempenho.
 * - Pedidos simultâneos do mesmo token fazem uma carga só.
 * - Falha não é guardada: a próxima requisição tenta de novo.
 * - Teto de entradas: passou, saem as vencidas e, se precisar, as mais antigas.
 * - Cada leitura recebe cópia dos arrays: um consumidor que altere
 *   `req.user.permissions` não contamina a sessão de outra requisição.
 *
 * @module modules/global/application/auth/session-authorization.use-cases
 */

const { parseTime } = require('../../../../utils/time-parser');

const DEFAULT_MAX_ENTRIES = 5000;
const FALLBACK_TTL_MS = 60 * 1000;

/** Valores do campo `momento` da linha de log da RN08. */
const LOAD_MOMENT = Object.freeze({
    LOGIN: 'login',
    RENEWAL: 'renovacao',
    REQUEST: 'requisicao',
});

/**
 * Linha de log da RN08. Nunca leva senha, token, cookie nem as listas — só
 * quem, quando (o log do container carimba a hora) e a causa técnica.
 *
 * @param {{momento: string, userId?: number, username?: string, error?: Error}} info
 */
function logLoadFailure({ momento, userId, username, error }) {
    const causa = [error?.code, error?.message].filter(Boolean).join(' ') || 'causa desconhecida';
    console.error('[auth] Falha ao carregar a autorização da sessão', {
        momento,
        user_id: userId ?? null,
        username: username ?? null,
        causa,
    });
}

/** @param {any} value @returns {number} id inteiro positivo */
function toUserId(value) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
        throw new Error('Id de usuário inválido para carregar a autorização da sessão.');
    }
    return id;
}

/**
 * Confere a forma do que veio do repositório. Fecha na dúvida (RNF05): lista
 * ausente nunca vira lista vazia em silêncio.
 * @returns {import('./ports/session-authorization-repository.port').SessionLists}
 */
function normalizeLists(lists) {
    if (!lists || !Array.isArray(lists.roles) || !Array.isArray(lists.permissions)
        || !Array.isArray(lists.application_ids)) {
        throw new Error('Listas de autorização incompletas.');
    }
    return {
        roles: [...lists.roles],
        permissions: [...lists.permissions],
        application_ids: lists.application_ids.map(Number),
    };
}

/** Cópia rasa dos três arrays. */
function copyLists(lists) {
    return {
        roles: [...lists.roles],
        permissions: [...lists.permissions],
        application_ids: [...lists.application_ids],
    };
}

/** @param {{id: number, iat: number}} token - payload de token JÁ verificado. */
function cacheKey(token) {
    const id = toUserId(token?.id);
    const iat = Number(token?.iat);
    if (!Number.isInteger(iat)) throw new Error('Token sem iat: não dá para identificar a sessão.');
    return `${id}:${iat}`;
}

class SessionAuthorizationUseCases {
    /**
     * @param {{
     *   repository: import('./ports/session-authorization-repository.port').SessionAuthorizationRepositoryPort,
     *   now?: () => number,
     *   maxEntries?: number,
     *   accessTtlMs?: number,
     * }} deps - `accessTtlMs` ausente = lido de `JWT_EXPIRES_ACCESS_IN` na hora.
     */
    constructor({ repository, now = Date.now, maxEntries = DEFAULT_MAX_ENTRIES, accessTtlMs }) {
        this.repository = repository;
        this.now = now;
        this.maxEntries = maxEntries;
        this.accessTtlMs = accessTtlMs;
        /** @type {Map<string, {lists: object, expiresAt: number}>} */
        this._cache = new Map();
        /** @type {Map<string, Promise<object>>} cargas em andamento, por chave */
        this._loading = new Map();
    }

    /**
     * Listas completas do usuário, sempre do banco (sem cache).
     * @param {number} userId
     * @returns {Promise<import('./ports/session-authorization-repository.port').SessionLists>}
     */
    async loadLists(userId) {
        return normalizeLists(await this.repository.findSessionLists(toUserId(userId)));
    }

    /**
     * `ad_status` atual do usuário, ou `null` se ele não existir.
     * @param {number} userId
     * @returns {Promise<string|null>}
     */
    async loadStatus(userId) {
        return this.repository.findStatus(toUserId(userId));
    }

    /**
     * Listas da sessão de um access token já verificado. Do cache se houver
     * entrada válida para este token; senão, carga do banco (uma só para
     * pedidos simultâneos).
     * @param {{id: number, iat: number, exp: number}} token
     */
    async listsForToken(token) {
        const key = cacheKey(token);
        const hit = this._cache.get(key);
        if (hit) {
            if (this.now() < hit.expiresAt) return copyLists(hit.lists);
            this._cache.delete(key);
        }
        return copyLists(await this._load(key, token));
    }

    /**
     * Guarda as listas de um token recém-emitido (renovação), para a
     * requisição seguinte não ir ao banco de novo.
     * @param {{id: number, iat: number, exp: number}} token
     * @param {import('./ports/session-authorization-repository.port').SessionLists} lists
     */
    remember(token, lists) {
        this._store(cacheKey(token), token, normalizeLists(lists));
    }

    /** @private Uma carga por chave por vez; quem chega junto espera a mesma. */
    _load(key, token) {
        const running = this._loading.get(key);
        if (running) return running;
        const promise = (async () => {
            try {
                const lists = await this.loadLists(token.id);
                this._store(key, token, lists);
                return lists;
            } finally {
                this._loading.delete(key);
            }
        })();
        this._loading.set(key, promise);
        return promise;
    }

    /** @private */
    _store(key, token, lists) {
        // Apagar antes de gravar põe a chave no fim da ordem de inserção,
        // que é o critério de "mais antiga" na limpeza.
        this._cache.delete(key);
        this._cache.set(key, { lists: copyLists(lists), expiresAt: this._expiresAt(token) });
        this._evict();
    }

    /** @private `min(exp do token, agora + validade do access token)`, em ms. */
    _expiresAt(token) {
        const cap = this.now() + this._ttlMs();
        const exp = Number(token?.exp);
        return Number.isFinite(exp) ? Math.min(exp * 1000, cap) : cap;
    }

    /** @private */
    _ttlMs() {
        if (this.accessTtlMs !== undefined) return this.accessTtlMs;
        return parseTime(process.env.JWT_EXPIRES_ACCESS_IN) || FALLBACK_TTL_MS;
    }

    /** @private Passou do teto: tira as vencidas e, se ainda precisar, as mais antigas. */
    _evict() {
        if (this._cache.size <= this.maxEntries) return;
        const now = this.now();
        for (const [key, entry] of this._cache) {
            if (entry.expiresAt <= now) this._cache.delete(key);
        }
        while (this._cache.size > this.maxEntries) {
            this._cache.delete(this._cache.keys().next().value);
        }
    }
}

module.exports = {
    SessionAuthorizationUseCases,
    LOAD_MOMENT,
    logLoadFailure,
};
