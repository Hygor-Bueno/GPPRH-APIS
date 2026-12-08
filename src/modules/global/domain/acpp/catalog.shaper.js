'use strict';

/**
 * @fileoverview Cadastros do ACPP (lojas, produtos, categorias, compradores,
 * fornecedores): linhas do Oracle → formato da API, e as buscas feitas em memória.
 *
 * @module modules/global/domain/acpp/catalog.shaper
 */

const { num, squish, titleCase, containsAllWords, removeAccents } = require('./input.rules');

/** MAX_EMPRESA → `{code, name}`. */
function toStores(rows) {
    return rows.map(r => ({ code: num(r.NROEMPRESA), name: squish(r.NOMEREDUZIDO) }));
}

/** Modos da busca de produto (os mesmos do seletor do Simulador). */
const PRODUCT_SEARCH_MODES = Object.freeze(['auto', 'plu', 'ean', 'internal', 'description']);

/**
 * O que procurar para o texto e o modo pedidos. `auto`: só dígitos → PLU,
 * EAN/DUN e código interno; senão, descrição.
 * @returns {{usePlu:boolean, plu:number, code:string, codeTypes:string[], useDescription:boolean}}
 * @throws {Error} mensagem para o usuário quando o modo não aceita o texto
 */
function productSearchParams(text, mode = 'auto') {
    const numeric = /^\d+$/.test(text);
    const pluOk = numeric && text.length <= 9;
    const m = mode || 'auto';
    if (m === 'plu' && !pluOk) throw new Error('PLU deve ter só números (até 9 dígitos).');
    if (m === 'ean' && !numeric) throw new Error('EAN/DUN deve ter só números.');
    const usePlu = pluOk && (m === 'auto' || m === 'plu');
    let codeTypes = [];
    if (m === 'ean') codeTypes = ['E', 'D'];
    else if (m === 'internal') codeTypes = ['B'];
    else if (m === 'auto' && numeric) codeTypes = ['E', 'D', 'B'];
    return {
        usePlu,
        plu: usePlu ? Number(text) : -1,
        code: text,
        codeTypes,
        useDescription: m === 'description' || (m === 'auto' && !numeric),
    };
}

const MATCH_TYPES = { Descricao: 'Descrição' };

/**
 * Busca de produto: uma linha por forma em que foi achado — o mesmo produto
 * pelo EAN da unidade e pelo DUN da caixa aparece duas vezes, cada uma com a
 * sua embalagem (`pack`), como no Simulador.
 */
function toProductMatches(rows, limit) {
    const seen = new Set();
    const out = [];
    for (const r of rows) {
        const code = num(r.SEQPRODUTO);
        const type = String(r.TIPO ?? '').trim();
        const matchedCode = String(r.CODIGO ?? code).trim();
        const key = `${code}|${type}|${matchedCode}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const pack = r.QTDEMBALAGEM === null || r.QTDEMBALAGEM === undefined ? null : num(r.QTDEMBALAGEM);
        out.push({
            code,
            description: squish(r.DESCCOMPLETA),
            matched_by: MATCH_TYPES[type] || type,
            matched_code: matchedCode,
            pack: pack && pack > 0 ? pack : null,
        });
    }
    return { total: out.length, products: out.slice(0, limit), note: 'Use o campo code (PLU) nas outras consultas.' };
}

/**
 * Árvore de categorias (linhas com pai) → lista plana com o caminho completo,
 * ordenada pelo caminho.
 */
function buildCategoryTree(rows) {
    const nodes = new Map();
    for (const r of rows) {
        const parent = r.SEQCATEGORIAPAI === null || r.SEQCATEGORIAPAI === undefined || r.SEQCATEGORIAPAI === ''
            ? null : num(r.SEQCATEGORIAPAI);
        nodes.set(num(r.SEQCATEGORIA), { parent, level: num(r.NIVELHIERARQUIA), name: squish(r.CATEGORIA) });
    }
    const list = [];
    for (const [code, n] of nodes) {
        const path = [n.name];
        let p = n.parent;
        while (p !== null && nodes.has(p) && path.length < 10) {
            path.unshift(nodes.get(p).name);
            p = nodes.get(p).parent;
        }
        const parent = n.parent !== null && nodes.has(n.parent) ? n.parent : null;
        list.push({ code, parent, level: n.level, name: n.name, path: path.join(' > ') });
    }
    return list.sort((a, b) => a.path.localeCompare(b.path, 'pt-BR'));
}

/**
 * Categorias cujo caminho contém todas as palavras; primeiro as que batem no
 * próprio nome, depois os níveis mais altos.
 */
function searchCategories(tree, query, limit) {
    const found = tree.filter(c => containsAllWords(c.path, query));
    const nameHit = c => containsAllWords(c.name, query);
    found.sort((a, b) => (nameHit(b) - nameHit(a)) || (a.level - b.level) || a.path.localeCompare(b.path, 'pt-BR'));
    return { total: found.length, categories: found.slice(0, limit) };
}

/** Compradores (ativos primeiro), opcionalmente filtrados por nome. */
function toBuyers(rows, query) {
    const list = rows
        .map(r => ({
            code: num(r.SEQCOMPRADOR),
            name: titleCase(r.COMPRADOR),
            active: String(r.STATUS ?? '').trim().toUpperCase() !== 'I',
            families: num(r.FAMILIAS),
        }))
        .filter(b => !query || containsAllWords(b.name, query));
    list.sort((a, b) => (b.active - a.active) || removeAccents(a.name).localeCompare(removeAccents(b.name)));
    return { total: list.length, buyers: list };
}

function toSuppliers(rows) {
    const list = rows.map(r => ({
        code: num(r.SEQPESSOA),
        legal_name: squish(r.NOMERAZAO),
        trade_name: squish(r.FANTASIA),
    }));
    return { total: list.length, suppliers: list };
}

module.exports = {
    PRODUCT_SEARCH_MODES, productSearchParams,
    toStores, toProductMatches, buildCategoryTree, searchCategories, toBuyers, toSuppliers };
