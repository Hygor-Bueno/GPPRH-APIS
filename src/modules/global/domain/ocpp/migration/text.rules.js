/**
 * @fileoverview Normalização de texto da migração TEMPORÁRIA (planilhas de
 * ocorrências e B.O.s do legado). Sem dependências: as outras regras da
 * migração usam este módulo, nunca o contrário.
 *
 * @module modules/global/domain/ocpp/migration/text.rules
 */

/**
 * Sem acento, minúsculo, espaços simples, sem pontuação nas pontas. Traço
 * longo/meia-risca (– — −, que o Word e o Excel trocam sozinhos) vira hífen, e
 * hífen e barra ficam sempre com um espaço de cada lado: "Furto-Outros",
 * "Furto - Outros" e "Furto – Outros" dão a mesma chave.
 */
function normalize(value) {
    return String(value ?? '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/\s*([-/])\s*/g, ' $1 ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s\-.,;:]+|[\s\-.,;:]+$/g, '');
}

/** Texto como palheiro de busca: sem pontuação, com espaço nas pontas (procura por início de palavra). */
const haystackOf = (text) => ` ${normalize(text).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;

module.exports = { normalize, haystackOf };
