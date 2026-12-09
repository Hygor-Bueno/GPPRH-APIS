'use strict';

/**
 * @fileoverview Permissões do envio de e-mail e quem enxerga o quê.
 *
 * | Código        | Alcance                                                  |
 * |---------------|----------------------------------------------------------|
 * | `MAIL_SEND`   | enviar e acompanhar/cancelar os PRÓPRIOS envios          |
 * | `MAIL_MANAGE` | ver e cancelar os envios de TODOS (inclui `MAIL_SEND`)   |
 *
 * `SYSTEM_OWNER` mantém o bypass do `canAny` e conta como `MAIL_MANAGE`.
 * Seed: `repositories/mysql/mail-permissions.sql`.
 *
 * @module modules/global/domain/mail/mail-access.rules
 */

const MAIL_SEND = 'MAIL_SEND';
const MAIL_MANAGE = 'MAIL_MANAGE';
/** Cadastro das caixas por colaborador e suas senhas (TI) — Fase 5. */
const MAIL_ACCOUNTS_MANAGE = 'MAIL_ACCOUNTS_MANAGE';
const SYSTEM_OWNER = 'SYSTEM_OWNER';

/** Quem pode usar o módulo (todas as rotas). */
const CAN_USE = Object.freeze([MAIL_SEND, MAIL_MANAGE]);

/** Gestão das caixas. Não herda de MAIL_MANAGE: senha de caixa é da TI. */
const CAN_MANAGE_ACCOUNTS = Object.freeze([MAIL_ACCOUNTS_MANAGE]);

/** @param {{permissions?: string[]}|undefined} user */
function canManageAll(user) {
    const permissions = user?.permissions || [];
    return permissions.includes(MAIL_MANAGE) || permissions.includes(SYSTEM_OWNER);
}

/**
 * Quem pediu sempre vê o próprio envio; o resto, só quem administra.
 *
 * @param {{id?: number, permissions?: string[]}|undefined} user
 * @param {{requested_by: number}} row
 */
function canSee(user, row) {
    return canManageAll(user) || Number(row?.requested_by) === Number(user?.id);
}

module.exports = { MAIL_SEND, MAIL_MANAGE, MAIL_ACCOUNTS_MANAGE, CAN_USE, CAN_MANAGE_ACCOUNTS, canManageAll, canSee };
