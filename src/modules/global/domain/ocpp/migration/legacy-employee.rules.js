/**
 * @fileoverview Regras PURAS do cadastro de colaboradores do GIPP ANTIGO
 * (`GIPP.rh_dados` + `GIPP.rh_documentos`) na migração TEMPORÁRIA dos B.O.s.
 *
 * Representante que não está no Protheus pode estar no cadastro antigo (ou nos
 * dois). A busca é a mesma do Protheus: CPF válido no texto do legado, senão o
 * nome completo igual — e só vale se der UMA pessoa (homônimo fica para
 * escolher). Achado no antigo, o caso de uso ainda procura a mesma pessoa no
 * Protheus (pelo CPF do cadastro antigo, depois pelo nome): se estiver lá, o
 * representante é o do Protheus.
 *
 * @module modules/global/domain/ocpp/migration/legacy-employee.rules
 */

const { normalize, haystackOf } = require('./text.rules');

const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');

/** Chaves de nome iguais às da busca do Protheus (`managerKey` e `normalize`). */
function nameKeys(name) {
    const keys = [haystackOf(String(name ?? '').replace(/\+/g, ' ')).trim(), normalize(name)];
    return [...new Set(keys.filter((k) => k.split(' ').filter(Boolean).length >= 2))];
}

function push(map, key, person) {
    if (!key) return;
    const list = map.get(key) ?? [];
    if (!list.some((p) => p.code === person.code)) list.push(person);
    map.set(key, list);
}

/**
 * Índice do cadastro antigo por CPF (só dígitos) e por nome.
 * @param {Array<{code: number, registration: string, name: string, cpf: ?string}>} people
 */
function legacyIndex(people) {
    const byCpf = new Map();
    const byName = new Map();
    for (const person of people) {
        const cpf = digitsOnly(person.cpf);
        if (cpf.length === 11) push(byCpf, cpf, person);
        nameKeys(person.name).forEach((key) => push(byName, key, person));
    }
    return { byCpf, byName };
}

/** Uma pessoa só (pelo `code`) — `null` se nenhuma ou mais de uma. */
function single(list) {
    const unique = [...new Map(list.map((p) => [p.code, p])).values()];
    return unique.length === 1 ? unique[0] : null;
}

/**
 * Representante no cadastro antigo: CPF (algum dos CPFs válidos do texto) →
 * nome completo igual. Na mesma ordem do Protheus; homônimo = `null`.
 * @param {{ cpfs: string[], name: string }} wanted - `name` já normalizado (`nameFromText`)
 * @param {{ byCpf: Map, byName: Map }} index
 */
function findLegacy({ cpfs, name }, index) {
    const viaCpf = single(cpfs.flatMap((cpf) => index.byCpf.get(cpf) ?? []));
    if (viaCpf) return viaCpf;
    return name ? single(index.byName.get(name) ?? []) : null;
}

module.exports = { legacyIndex, findLegacy, nameKeys, digitsOnly };
