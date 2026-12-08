'use strict';

/**
 * @fileoverview Códigos de permissão do ACPP (Análise Comercial Peg Pese).
 *
 * Mesmo modelo do resto do sistema: `_permissions` ligadas a `_roles`,
 * avaliadas por `canAny` sobre `req.user.permissions`. `SYSTEM_OWNER` mantém o
 * bypass do middleware.
 *
 * | Código        | Alcance                                                            |
 * |---------------|--------------------------------------------------------------------|
 * | `ACPP_USE`    | consultar venda, lucratividade, preço/margem, concorrência, estoque |
 * | `ACPP_MANAGE` | administração do módulo (hoje equivale a `ACPP_USE`)                |
 *
 * Nesta primeira versão quem tem acesso vê todos os compradores, lojas e
 * fornecedores (decisão de 2026-12-08). Restringir o comprador aos próprios
 * dados exigirá o vínculo usuário ↔ `seqcomprador` — ver `docs/acpp.md`.
 *
 * Seed: `repositories/mysql/acpp-permissions.sql`.
 *
 * @module modules/global/domain/acpp/acpp-access.rules
 */

const ACPP_USE = 'ACPP_USE';
const ACPP_MANAGE = 'ACPP_MANAGE';

/** Quem pode LER (todas as rotas do módulo são de leitura). */
const CAN_READ = Object.freeze([ACPP_USE, ACPP_MANAGE]);

const ALL_PERMISSIONS = Object.freeze([ACPP_USE, ACPP_MANAGE]);

module.exports = { ACPP_USE, ACPP_MANAGE, CAN_READ, ALL_PERMISSIONS };
