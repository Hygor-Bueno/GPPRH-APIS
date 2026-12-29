/**
 * @fileoverview Filtro de grupo de trabalho nas consultas do GAPP.
 *
 * O grupo vem sempre do usuário autenticado (nunca da query string). O
 * SYSTEM_OWNER não tem grupo nenhum na prática: ele passa `null`, e o filtro
 * deixa de restringir — vê e edita o registro de qualquer grupo. Um `?` só,
 * então as listas de parâmetros não mudam.
 *
 * Só para consultas por chave (`WHERE x_id = ? AND ...`): nas listas, quem
 * monta as condições simplesmente não acrescenta o filtro quando é `null`.
 *
 * @module modules/global/repositories/mysql/gapp-group-scope
 */

'use strict';

/** `coluna` no grupo do parâmetro — ou em qualquer grupo quando ele é NULL. */
const groupMatch = column => `${column} <=> COALESCE(?, ${column})`;

module.exports = { groupMatch };
