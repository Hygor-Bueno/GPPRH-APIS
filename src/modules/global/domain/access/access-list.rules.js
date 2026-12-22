/**
 * @fileoverview Monta as listas em texto da Gestão de Acessos. Puro.
 *
 * `GET /access/users[/:id]` e `GET /access/roles[/:id]` devolvem papéis e
 * permissões como texto separado por vírgula (`null` quando vazio), que o
 * front parte com `split(',')`. Antes o texto vinha de `GROUP_CONCAT`, que
 * corta em 1.024 bytes sem erro — e a trava "conta de dono só outro dono
 * altera" lia a lista cortada do alvo. Agora as linhas vêm do banco uma a uma
 * e o texto é montado aqui, no mesmo formato, completo (GIPP-001).
 *
 * @module modules/global/domain/access/access-list.rules
 */

const SEPARATOR = ',';

/**
 * @param {string[]} values
 * @returns {string|null} texto separado por vírgula, ou `null` se vazio (como o `GROUP_CONCAT`).
 */
function listAsText(values) {
    return values.length ? values.join(SEPARATOR) : null;
}

/**
 * Agrupa pares (chave, valor) em texto por chave, na ordem em que chegam.
 * Valor repetido na mesma chave entra uma vez só.
 *
 * @param {object[]} pairs - linhas da consulta de pares.
 * @param {string} keyField - coluna da chave (ex.: `user_id`, `role_id`).
 * @param {string} valueField - coluna do valor (ex.: `name`, `code`).
 * @returns {Map<number, string>} chave numérica → texto
 */
function groupAsText(pairs, keyField, valueField) {
    /** @type {Map<number, string[]>} */
    const grouped = new Map();
    for (const pair of pairs) {
        const key = Number(pair[keyField]);
        const values = grouped.get(key) ?? [];
        if (!values.includes(pair[valueField])) values.push(pair[valueField]);
        grouped.set(key, values);
    }
    const texts = new Map();
    for (const [key, values] of grouped) texts.set(key, listAsText(values));
    return texts;
}

/**
 * Acrescenta a lista em texto a cada linha, pela chave.
 *
 * @param {object[]} rows - linhas principais (usuários ou papéis).
 * @param {Map<number, string>} texts - resultado de `groupAsText`.
 * @param {string} field - nome do campo a preencher (`roles` ou `permissions`).
 * @param {string} [idField='id'] - coluna da linha que casa com a chave.
 * @returns {object[]} novas linhas; quem não tem par recebe `null`.
 */
function attachListText(rows, texts, field, idField = 'id') {
    return rows.map(row => ({ ...row, [field]: texts.get(Number(row[idField])) ?? null }));
}

module.exports = {
    listAsText,
    groupAsText,
    attachListText,
};
