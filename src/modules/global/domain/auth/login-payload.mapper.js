/**
 * @fileoverview Monta o payload de sessão a partir do usuário (via stored
 * procedure `sp_get_user_authorization`) enriquecido com dados organizacionais
 * do Protheus (empresa, filial, centro de custo) e com as listas de
 * autorização carregadas por linhas (`SessionAuthorizationUseCases`).
 *
 * Também define o que vai no token (`toTokenClaims`): desde a GIPP-001 o token
 * não leva `roles`, `permissions` nem `application_ids`.
 *
 * @module modules/global/domain/auth/login-payload.mapper
 */

function nicknameFromName(name) {
    if (!name) return null;
    const parts = name.trim().split(/\s+/);
    return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]}` : parts[0];
}

/**
 * Campos que `sp_get_user_authorization` precisa devolver.
 *
 * A procedure lista as colunas explicitamente, então acrescentar uma coluna à
 * tabela `_user` não basta — é preciso alterá-la também. Quando isso é esquecido,
 * o campo chega `undefined` e some sem erro: `Boolean(undefined)` vira `false`.
 *
 * Foi o que aconteceu em 08/2026 com `must_change_password`: a troca de senha
 * obrigatória ficou inativa por completo — nem o `/me` nem o middleware barravam
 * —, porque ambos leem do token e o token foi carimbado com `false` na origem.
 *
 * `application_ids`, `roles` e `permissions` saíram daqui na GIPP-001: a
 * procedure ainda as devolve, mas com `GROUP_CONCAT`, que corta em 1.024 bytes
 * sem erro. Elas são IGNORADAS; as listas chegam completas pelo argumento
 * `lists`, lidas por linhas.
 */
const REQUIRED_AUTHORIZATION_FIELDS = [
    'id',
    'user',
    'ad_status',
    'must_change_password',
];

/**
 * Formato do token. `2` = as listas não estão no token; o servidor carrega
 * (`auth-session.service`). Token sem `authz_v` é do formato antigo (listas
 * no token) ou do portal `gpprh`, e segue o caminho de antes.
 */
const AUTHZ_FORMAT_VERSION = 2;

/** Claims que o `jsonwebtoken` controla; não podem ir no payload a assinar. */
const JWT_REGISTERED_CLAIMS = ['iat', 'exp', 'nbf', 'jti', 'aud', 'iss', 'sub'];

/** Listas de autorização da sessão: ficam fora do token. */
const SESSION_LIST_FIELDS = ['roles', 'permissions', 'application_ids'];

/**
 * @param {{roles: string[], permissions: string[], application_ids: number[]}} lists
 * @throws {Error} se alguma lista não vier como array — fecha na dúvida.
 */
function assertSessionLists(lists) {
    const missing = SESSION_LIST_FIELDS.filter(f => !Array.isArray(lists?.[f]));
    if (missing.length) {
        throw new Error(`Listas de autorização ausentes: ${missing.join(', ')}.`);
    }
}

/**
 * @param {object} user - Linha retornada por `sp_get_user_authorization`.
 * @param {object} [orgData] - Linha do Protheus (SRA020/CTT020/SYS_COMPANY), ou {} se não encontrado.
 * @param {{roles: string[], permissions: string[], application_ids: number[]}} lists -
 *   Listas completas, lidas por linhas (`SessionAuthorizationUseCases#loadLists`).
 * @throws {Error} Se a procedure não devolver algum campo esperado ou faltar alguma lista.
 */
function mapUserWithOrganization(user, orgData = {}, lists) {
    // Checar a presença da CHAVE, não o valor — `null` é resposta legítima,
    // ausência não é.
    const missing = REQUIRED_AUTHORIZATION_FIELDS.filter(f => !(f in user));
    if (missing.length) {
        throw new Error(
            `sp_get_user_authorization não devolveu: ${missing.join(', ')}. ` +
            `A procedure lista as colunas explicitamente — atualize-a ao acrescentar campos em _user.`
        );
    }
    assertSessionLists(lists);

    const name = user.name?.trim() ?? null;
    return {
        // USER
        id: user.id,
        username: user.user,
        name,
        nickname: nicknameFromName(name),
        registration: user.registration,
        status: user.ad_status,

        // Completas e exatamente como no banco (RN01). As colunas homônimas da
        // procedure (texto cortado pelo GROUP_CONCAT) não são lidas.
        roles: [...lists.roles],
        permissions: [...lists.permissions],
        application_ids: lists.application_ids.map(Number),

        // Ligada pelo reset da gestão de acessos. Enquanto verdadeira, o
        // `must-change-password.middleware` barra tudo que não seja /me,
        // /logout e /change-password — a tela de troca no front é conveniência,
        // não o que garante a regra.
        must_change_password: Boolean(user.must_change_password),

        // COMPANY
        company_code: orgData.M0_CODIGO?.trim() ?? null,
        company_name: orgData.M0_NOMECOM?.trim() ?? null,

        // BRANCH
        branch_code: orgData.M0_CODFIL?.trim() || user.branch_code,
        branch_name: orgData.M0_FILIAL?.trim() ?? null,

        // COST CENTER
        cost_center_code: orgData.CTT_CUSTO?.trim() ?? null,
        cost_center_description: orgData.CTT_DESC01?.trim() ?? null,
    };
}

/**
 * O que vai no token (access e refresh): a identidade e os dados de sempre,
 * SEM as três listas, mais `authz_v`. Única definição do conteúdo do token,
 * usada pelo login (`auth.controller#createSession`) e pela renovação
 * (`auth-session.service`).
 *
 * Por que sem as listas: com elas completas o token do maior usuário passa de
 * 3 KB, e os dois cookies juntos chegam perto do limite de cabeçalho dos dois
 * Apaches (RN05). Sem elas o token tem tamanho fixo, qualquer que seja o
 * volume de permissões.
 *
 * Claims registrados (`iat`, `exp`...) também saem: o `jsonwebtoken` recusa
 * assinar um payload que já tem `exp` quando recebe `expiresIn`.
 *
 * @param {object} sessionUser - Payload de sessão (`mapUserWithOrganization` ou o do refresh).
 * @returns {object}
 */
function toTokenClaims(sessionUser) {
    const claims = { ...sessionUser };
    for (const field of [...SESSION_LIST_FIELDS, ...JWT_REGISTERED_CLAIMS, 'authz_v']) {
        delete claims[field];
    }
    claims.authz_v = AUTHZ_FORMAT_VERSION;
    return claims;
}

module.exports = {
    nicknameFromName,
    mapUserWithOrganization,
    toTokenClaims,
    REQUIRED_AUTHORIZATION_FIELDS,
    AUTHZ_FORMAT_VERSION,
};
