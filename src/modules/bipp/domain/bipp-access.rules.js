'use strict';

/**
 * @fileoverview Regras de acesso do BIPP (BI Peg Pese — substituto do Qlik).
 *
 * Mesmo modelo do resto do sistema: `_permissions` ligadas a `_roles`,
 * avaliadas sobre `req.user.permissions`. `SYSTEM_OWNER` mantém o bypass.
 *
 * ─── Espaços (decisão de 2026-12-15) ─────────────────────────────────────────
 * Cada espaço é uma permissão central `BIPP_SPACE_<CODE>`; entrar no espaço é
 * ganhar essa permissão por um papel, na gestão de acessos de sempre. Não há
 * tabela de membros do BIPP: dois lugares de concessão discordam (foi o que
 * derrubou o `miepp_users` em 15/09/2026). O espaço decide QUAIS APPS a pessoa
 * vê — não recorta dado dentro do app.
 *
 * | Código              | Vê                                                 |
 * |---------------------|----------------------------------------------------|
 * | `BIPP_SPACE_<CODE>` | os apps ativos do espaço, se o espaço estiver ativo |
 * | `BIPP_USE`          | todos os apps ativos (leitor geral)                |
 * | `BIPP_MANAGE`       | tudo, inclusive inativo, e administra espaços/apps |
 *
 * Como toda permissão da casa, vai dentro do token: muda no próximo login.
 *
 * Seeds: `repositories/mysql/bipp-permissions.sql` e `bipp-spaces.sql`.
 *
 * @module modules/bipp/domain/bipp-access.rules
 */

const MASTER_PERMISSION = 'SYSTEM_OWNER';
const BIPP_USE = 'BIPP_USE';
const BIPP_MANAGE = 'BIPP_MANAGE';

/** Prefixo da permissão de cada espaço: `BIPP_SPACE_ATIVOS`. */
const SPACE_PERMISSION_PREFIX = 'BIPP_SPACE_';

/** Código de espaço aceito: maiúsculas, números e `_` (vira parte da permissão). */
const SPACE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,29}$/;

/** Quem administra espaços e apps. */
const CAN_ADMINISTER = Object.freeze([BIPP_MANAGE]);

function spacePermission(spaceCode) {
    return `${SPACE_PERMISSION_PREFIX}${spaceCode}`;
}

/**
 * A pessoa pode abrir o app?
 *
 * @param {string[]} permissions - `req.user.permissions`
 * @param {{status: string, space: ?{status: string, permission_code: string}}} app
 */
function canSeeApp(permissions = [], app) {
    if (!app) return false;
    if (permissions.includes(MASTER_PERMISSION) || permissions.includes(BIPP_MANAGE)) return true;
    if (app.status !== 'active') return false;
    if (permissions.includes(BIPP_USE)) return true;
    return Boolean(app.space)
        && app.space.status === 'active'
        && permissions.includes(app.space.permission_code);
}

module.exports = {
    BIPP_USE,
    BIPP_MANAGE,
    SPACE_PERMISSION_PREFIX,
    SPACE_CODE_PATTERN,
    CAN_ADMINISTER,
    spacePermission,
    canSeeApp,
};
