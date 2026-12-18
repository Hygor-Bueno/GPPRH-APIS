/**
 * @fileoverview SQL do cadastro de colaboradores do GIPP ANTIGO
 * (`GIPP.rh_dados` + `GIPP.rh_documentos`), só leitura, para achar o
 * representante dos B.O.s migrados que não está no Protheus. TEMPORÁRIO: sai
 * junto com a migração. Nunca lê a foto (`foto`, mediumblob) nem devolve o CPF
 * para a tela — o CPF só serve para casar com o texto do legado e com o Protheus.
 *
 * @module modules/global/repositories/mysql/ocpp-migration/ocpp-legacy-employee.queries
 */

const LEGACY_COLUMNS = `
    d.codigo AS code, d.matricula AS registration, d.nome AS name, d.data_admissao AS admitted, d.tipo AS type, doc.cpf AS cpf`;

const LEGACY_FROM = `
      FROM GIPP.rh_dados d
      LEFT JOIN GIPP.rh_documentos doc ON doc.dados_codigo = d.codigo`;

/** Todos (nome e CPF), para o índice da validação. */
const SQL_LEGACY_ALL = `SELECT ${LEGACY_COLUMNS} ${LEGACY_FROM}`;

/** Um colaborador pelo `codigo`. */
const SQL_LEGACY_BY_CODE = `SELECT ${LEGACY_COLUMNS} ${LEGACY_FROM} WHERE d.codigo = ? LIMIT 1`;

/** Busca da tela: nome (contém) ou matrícula (igual). */
function sqlLegacySearch(search, { limit, offset }) {
    const where = search ? 'WHERE d.nome LIKE ? OR CAST(d.matricula AS CHAR) = ?' : '';
    const params = search ? [`%${search}%`, search.replace(/^0+(?=\d)/, '')] : [];
    return {
        list: `SELECT ${LEGACY_COLUMNS} ${LEGACY_FROM} ${where} ORDER BY d.nome LIMIT ? OFFSET ?`,
        listParams: [...params, limit, offset],
        count: `SELECT COUNT(*) AS total ${LEGACY_FROM} ${where}`,
        countParams: params,
    };
}

module.exports = { SQL_LEGACY_ALL, SQL_LEGACY_BY_CODE, sqlLegacySearch };
