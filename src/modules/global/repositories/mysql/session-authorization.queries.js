/**
 * @fileoverview Queries SQL puras — autorização da sessão (GIPP-001).
 *
 * Papéis, permissões e aplicações do usuário, UMA LINHA POR ITEM. Antes a
 * sessão vinha das colunas `GROUP_CONCAT` da `sp_get_user_authorization` e do
 * `sqlGetUserById`, e o `group_concat_max_len` do MySQL (1.024 bytes) cortava a
 * lista em silêncio: o `lucas_silva` (102 permissões, 1.997 bytes) e o `dev_ti`
 * (66, 1.275 bytes) entravam sem tudo o que vinha depois de `GAPP_VIEW_INSURANCE`
 * na ordem alfabética. Por linhas não existe corte.
 *
 * Regras (revisão do DBA, `05-banco.md`):
 * - nada de `GROUP_CONCAT` nem de `SET group_concat_max_len`;
 * - `DISTINCT` nas três listas: a mesma permissão vem de vários papéis;
 * - `JOIN _roles` também nas permissões, como a procedure faz: um vínculo
 *   órfão em `_user_roles` não pode dar permissão;
 * - código e nome exatamente como estão no banco (sem `TRIM`/`UPPER`); o
 *   `ORDER BY` só deixa o resultado determinístico, a ordem não tem significado;
 * - aplicações sem JOIN com `_application` e sem filtro de data, igual à
 *   procedure (comportamento de hoje mantido);
 * - parâmetro único `?` = id numérico do usuário, nunca o GUID do AD.
 *
 * @module modules/global/repositories/mysql/session-authorization.queries
 */

/** Permissões do usuário. Parâmetros: [user_id] */
const SQL_FIND_USER_PERMISSION_CODES = `
    SELECT DISTINCT p.code
      FROM _user_roles ur
      JOIN _roles            r  ON r.id       = ur.role_id
      JOIN _role_permissions rp ON rp.role_id = r.id
      JOIN _permissions      p  ON p.id       = rp.permission_id
     WHERE ur.user_id = ?
     ORDER BY p.code
`;

/** Papéis do usuário. Parâmetros: [user_id] */
const SQL_FIND_USER_ROLE_NAMES = `
    SELECT DISTINCT r.name
      FROM _user_roles ur
      JOIN _roles r ON r.id = ur.role_id
     WHERE ur.user_id = ?
     ORDER BY r.name
`;

/** Aplicações do usuário. Parâmetros: [user_id] */
const SQL_FIND_USER_APPLICATION_IDS = `
    SELECT DISTINCT acc.application_id
      FROM _application_access acc
     WHERE acc.user_id = ?
     ORDER BY acc.application_id
`;

/** Status (`ad_status`) do usuário, lido na renovação. Parâmetros: [id] */
const SQL_FIND_USER_STATUS = `
    SELECT u.ad_status
      FROM _user u
     WHERE u.id = ?
     LIMIT 1
`;

module.exports = {
    SQL_FIND_USER_PERMISSION_CODES,
    SQL_FIND_USER_ROLE_NAMES,
    SQL_FIND_USER_APPLICATION_IDS,
    SQL_FIND_USER_STATUS,
};
