// authHelper.js
const authService = require("../../infra/auth/jwt.service.js");
const { sharedSessionAuthorization } = require("../../modules/global/infrastructure/auth/session-authorization.shared");
const { LOAD_MOMENT, logLoadFailure } = require("../../modules/global/application/auth/session-authorization.use-cases");
const { toTokenClaims, AUTHZ_FORMAT_VERSION } = require("../../modules/global/domain/auth/login-payload.mapper");

const SESSION_EXPIRED_MESSAGE = "Sessão expirada. Faça login novamente.";

/*
 * GIPP-001: o token do módulo global (`authz_v: 2`) não carrega `roles`,
 * `permissions` nem `application_ids`. Elas vêm do banco por linhas, sem o
 * corte de 1.024 bytes do GROUP_CONCAT, com cache por token em cada instância
 * (`SessionAuthorizationUseCases`). O `req.user` sai igual ao de antes: as
 * três listas completas, como arrays.
 *
 * Falha ao carregar = "Sessão expirada" (401 no auth.middleware), nunca sessão
 * com lista parcial ou vazia. A causa vai para o log.
 *
 * Token sem `authz_v` (formato antigo, ainda vivo até expirar, ou o do portal
 * gpprh) segue exatamente o caminho de antes.
 */
async function authenticateFromCookies(cookies) {
    const accessToken = cookies.accessToken;
    const refreshToken = cookies.refreshToken;

    // 1️⃣ Nenhum token
    if (!accessToken && !refreshToken) {
        throw new Error("Autenticação necessária.");
    }

    // 2️⃣ Access token válido
    if (accessToken) {
        let user = null;
        try {
            user = authService.verifyAccessToken(accessToken);
        } catch (err) {
            if (err.name !== "TokenExpiredError") {
                throw new Error("Token de acesso inválido.");
            }
            // expirou → tenta refresh
        }

        if (user) {
            console.log(`✅ Access token válido para userId=${user.id}`);
            if (user.authz_v === AUTHZ_FORMAT_VERSION) {
                Object.assign(user, await listsForAccessToken(user));
            }
            return { user, newAccessToken: null };
        }
    }

    // 3️⃣ Refresh obrigatório
    if (!refreshToken) {
        throw new Error(SESSION_EXPIRED_MESSAGE);
    }

    try {
        const decoded = authService.verifyRefreshToken(refreshToken);

        // remove claims automáticas
        const { iat, exp, nbf, jti, aud, iss, ...payload } = decoded;

        // Sessões do módulo global carregam `status` (= ad_status) no token.
        // A cada refresh, revalida status, papéis, permissões e aplicações no
        // banco — assim um bloqueio feito em access/users se reflete no próximo
        // access token, em vez de só quando o refresh token expirar por completo.
        if (payload.status !== undefined) {
            return await renewGlobalSession(payload);
        }

        const newAccessToken = authService.generateAccessToken(payload);

        return { user: payload, newAccessToken };

    } catch {
        throw new Error(SESSION_EXPIRED_MESSAGE);
    }
}

/**
 * Listas do access token `authz_v: 2` já verificado: do cache desta instância
 * ou, no primeiro uso do token aqui, do banco.
 */
async function listsForAccessToken(user) {
    try {
        return await sharedSessionAuthorization().listsForToken({ id: user.id, iat: user.iat, exp: user.exp });
    } catch (error) {
        logLoadFailure({ momento: LOAD_MOMENT.REQUEST, userId: user.id, username: user.username, error });
        throw new Error(SESSION_EXPIRED_MESSAGE);
    }
}

/**
 * Renovação da sessão global. As listas do refresh token (formato antigo) são
 * descartadas e relidas; o access token novo sai sem elas, com `authz_v: 2`,
 * e as listas ficam no cache desta instância para o token novo.
 */
async function renewGlobalSession(refreshPayload) {
    const { roles, permissions, application_ids, authz_v, ...identity } = refreshPayload;
    const sessionAuthorization = sharedSessionAuthorization();

    let status;
    let lists;
    try {
        status = await sessionAuthorization.loadStatus(identity.id);
        if (status === null || status === undefined) {
            throw new Error("Usuário não encontrado em _user.");
        }
        lists = await sessionAuthorization.loadLists(identity.id);
    } catch (error) {
        logLoadFailure({ momento: LOAD_MOMENT.RENEWAL, userId: identity.id, username: identity.username, error });
        throw error;
    }

    identity.status = status;
    const user = { ...identity, ...lists };

    const newAccessToken = authService.generateAccessToken(toTokenClaims(user));
    const { iat, exp } = authService.verifyAccessToken(newAccessToken);
    sessionAuthorization.remember({ id: identity.id, iat, exp }, lists);

    return { user, newAccessToken };
}

module.exports = { authenticateFromCookies };
