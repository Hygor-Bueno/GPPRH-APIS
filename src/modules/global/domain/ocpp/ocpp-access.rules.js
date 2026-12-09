/**
 * @fileoverview Permissões do OCPP.
 *
 * Três grupos independentes: ocorrências, B.O.s e naturezas. Alguém pode
 * lançar B.O. sem enxergar ocorrência nenhuma. O acesso é geral (sem filtro
 * por filial).
 *
 * | Código                   | Alcance                                                    |
 * |--------------------------|------------------------------------------------------------|
 * | `OCPP_VIEW_OCCURRENCE`   | consultar ocorrências, atualizações e naturezas; ver os     |
 * |                          | B.O.s vinculados a uma ocorrência e abrir o PDF deles       |
 * | `OCPP_CREATE_OCCURRENCE` | registrar ocorrência nova e lançar atualização (ação)       |
 * | `OCPP_UPDATE_OCCURRENCE` | editar ocorrência, finalizar/reabrir, marcar processo,      |
 * |                          | corrigir atualização                                        |
 * | `OCPP_BO_VIEW`           | consultar B.O.s e abrir os PDFs                             |
 * | `OCPP_BO_CREATE`         | lançar B.O.                                                 |
 * | `OCPP_BO_UPDATE`         | editar B.O. e vincular/desvincular de ocorrência            |
 * | `OCPP_NATURE_VIEW`       | consultar naturezas                                         |
 * | `OCPP_NATURE_CREATE`     | cadastrar natureza                                          |
 * | `OCPP_NATURE_UPDATE`     | editar e ativar/desativar natureza                          |
 *
 * Vincular B.O. a ocorrência (no lançamento ou depois) exige também
 * `OCPP_CREATE_OCCURRENCE`.
 *
 * A lista de naturezas também é lida por quem trabalha com ocorrências: é ela
 * que alimenta o filtro e o seletor da tela de ocorrência.
 *
 * `SYSTEM_OWNER` mantém o bypass, aqui e no `permission.middleware`.
 * Seed: `repositories/mysql/ocpp-permissions.sql`.
 *
 * @module modules/global/domain/ocpp/ocpp-access.rules
 */

const OCPP_VIEW_OCCURRENCE = 'OCPP_VIEW_OCCURRENCE';
const OCPP_CREATE_OCCURRENCE = 'OCPP_CREATE_OCCURRENCE';
const OCPP_UPDATE_OCCURRENCE = 'OCPP_UPDATE_OCCURRENCE';
const OCPP_BO_VIEW = 'OCPP_BO_VIEW';
const OCPP_BO_CREATE = 'OCPP_BO_CREATE';
const OCPP_BO_UPDATE = 'OCPP_BO_UPDATE';
const OCPP_NATURE_VIEW = 'OCPP_NATURE_VIEW';
const OCPP_NATURE_CREATE = 'OCPP_NATURE_CREATE';
const OCPP_NATURE_UPDATE = 'OCPP_NATURE_UPDATE';

const MASTER_PERMISSION = 'SYSTEM_OWNER';

/** Quem consulta ocorrências e naturezas. Quem lança ou atualiza também consulta. */
const CAN_VIEW_OCCURRENCES = Object.freeze([OCPP_VIEW_OCCURRENCE, OCPP_CREATE_OCCURRENCE, OCPP_UPDATE_OCCURRENCE]);
/** Ocorrência nova e lançamento de atualização (ação). */
const CAN_CREATE_OCCURRENCES = Object.freeze([OCPP_CREATE_OCCURRENCE]);
/** Edição, situação, processo e correção de atualização. */
const CAN_UPDATE_OCCURRENCES = Object.freeze([OCPP_UPDATE_OCCURRENCE]);

/** Quem consulta B.O.s. Quem lança ou atualiza também consulta. */
const CAN_VIEW_POLICE_REPORTS = Object.freeze([OCPP_BO_VIEW, OCPP_BO_CREATE, OCPP_BO_UPDATE]);
const CAN_CREATE_POLICE_REPORTS = Object.freeze([OCPP_BO_CREATE]);
const CAN_UPDATE_POLICE_REPORTS = Object.freeze([OCPP_BO_UPDATE]);

/** Vínculo B.O. ↔ ocorrência pelo PATCH: as duas, juntas (usar com `canAll`). */
const CAN_LINK_POLICE_REPORT = Object.freeze([OCPP_BO_UPDATE, OCPP_CREATE_OCCURRENCE]);
/** O que, além da permissão de B.O., é preciso para informar `occurrence_id`. */
const CAN_CHOOSE_OCCURRENCE = Object.freeze([OCPP_CREATE_OCCURRENCE]);

/** Ler naturezas: quem cuida delas e quem trabalha com ocorrências (filtro e seletor). */
const CAN_VIEW_NATURES = Object.freeze([
    OCPP_NATURE_VIEW, OCPP_NATURE_CREATE, OCPP_NATURE_UPDATE, ...CAN_VIEW_OCCURRENCES,
]);
const CAN_CREATE_NATURES = Object.freeze([OCPP_NATURE_CREATE]);
const CAN_UPDATE_NATURES = Object.freeze([OCPP_NATURE_UPDATE]);

/** PDF do B.O.: pela tela de B.O.s, ou pelo detalhe da ocorrência a que está vinculado. */
const CAN_OPEN_POLICE_REPORT_FILE = Object.freeze([...CAN_VIEW_POLICE_REPORTS, ...CAN_VIEW_OCCURRENCES]);

const ALL_PERMISSIONS = Object.freeze([
    OCPP_VIEW_OCCURRENCE, OCPP_CREATE_OCCURRENCE, OCPP_UPDATE_OCCURRENCE,
    OCPP_BO_VIEW, OCPP_BO_CREATE, OCPP_BO_UPDATE,
    OCPP_NATURE_VIEW, OCPP_NATURE_CREATE, OCPP_NATURE_UPDATE,
]);

/**
 * O usuário tem alguma das permissões? Mesma regra do `canAny`, para as
 * checagens que só o caso de uso sabe fazer (dependem do registro).
 * @param {{permissions?: string[]}} user
 * @param {readonly string[]} required
 */
function hasAny(user, required) {
    const permissions = user?.permissions || [];
    if (permissions.includes(MASTER_PERMISSION)) return true;
    return required.some(p => permissions.includes(p));
}

module.exports = {
    OCPP_VIEW_OCCURRENCE,
    OCPP_CREATE_OCCURRENCE,
    OCPP_UPDATE_OCCURRENCE,
    OCPP_BO_VIEW,
    OCPP_BO_CREATE,
    OCPP_BO_UPDATE,
    OCPP_NATURE_VIEW,
    OCPP_NATURE_CREATE,
    OCPP_NATURE_UPDATE,
    CAN_VIEW_OCCURRENCES,
    CAN_CREATE_OCCURRENCES,
    CAN_UPDATE_OCCURRENCES,
    CAN_VIEW_POLICE_REPORTS,
    CAN_CREATE_POLICE_REPORTS,
    CAN_UPDATE_POLICE_REPORTS,
    CAN_LINK_POLICE_REPORT,
    CAN_CHOOSE_OCCURRENCE,
    CAN_VIEW_NATURES,
    CAN_CREATE_NATURES,
    CAN_UPDATE_NATURES,
    CAN_OPEN_POLICE_REPORT_FILE,
    ALL_PERMISSIONS,
    hasAny,
};
