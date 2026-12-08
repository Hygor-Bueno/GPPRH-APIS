'use strict';

/**
 * @fileoverview Casos de uso — ACPP Cadastros: lojas, produtos, categorias,
 * compradores e fornecedores.
 *
 * São as buscas que transformam o que a pessoa (ou o assistente) escreveu em
 * CÓDIGOS, que é o que as consultas de lucratividade, preço e estoque aceitam.
 *
 * Lojas e árvore de categorias mudam raramente e ficam em memória por
 * `cacheTtlMs` (padrão 30 min) — cada processo do cluster tem a sua cópia.
 *
 * @module modules/global/application/acpp/catalog/acpp-catalog.use-cases
 */

const { paramError, clampInt, descriptionPattern } = require('../../../domain/acpp/input.rules');
const { analysisStores } = require('../../../domain/acpp/filter.rules');
const {
    productSearchParams, toStores, toProductMatches, buildCategoryTree, searchCategories, toBuyers, toSuppliers,
} = require('../../../domain/acpp/catalog.shaper');
const { REPORT_BASE_CATEGORIES, DIVISION, EXCLUDED_STORES } = require('../../../domain/acpp/acpp.constants');

const DEFAULT_TTL_MS = 30 * 60 * 1000;

class AcppCatalogUseCases {
    /**
     * @param {{
     *   oracleRepository: import('./ports/oracle-catalog-repository.port').OracleCatalogRepositoryPort,
     *   cacheTtlMs?: number,
     *   now?: () => number
     * }} deps
     */
    constructor({ oracleRepository, cacheTtlMs = DEFAULT_TTL_MS, now = Date.now }) {
        this.oracleRepository = oracleRepository;
        this.cacheTtlMs = cacheTtlMs;
        this.now = now;
        this._cache = new Map();
    }

    /** @private */
    async _cached(key, load) {
        const hit = this._cache.get(key);
        if (hit && this.now() - hit.at < this.cacheTtlMs) return hit.value;
        const value = await load();
        this._cache.set(key, { at: this.now(), value });
        return value;
    }

    /**
     * Lojas da análise (ativas, fora as excluídas). Usada pelos outros casos
     * de uso para validar o parâmetro de loja.
     * @returns {Promise<{code:number, name:string}[]>}
     */
    async validStores() {
        return this._cached('stores', async () =>
            analysisStores(toStores(await this.oracleRepository.findActiveStores()), EXCLUDED_STORES));
    }

    /** GET /acpp/stores */
    async listStores() {
        return { stores: await this.validStores() };
    }

    /**
     * GET /acpp/products?q= — por PLU, EAN/DUN, código interno ou descrição
     * (aceita `%` como no Consinco).
     * @throws {AppError} 400 com menos de 2 caracteres
     */
    async searchProducts({ q, limit, mode }) {
        const text = String(q ?? '').trim();
        if (text.length < 2) throw paramError('Informe ao menos 2 caracteres para buscar o produto.');

        let params;
        try {
            params = productSearchParams(text, mode);
        } catch (err) {
            throw paramError(err.message);
        }
        const rows = await this.oracleRepository.searchProducts({ ...params, pattern: descriptionPattern(text) });
        return toProductMatches(rows, clampInt(limit, 10, 1, 50));
    }

    /**
     * GET /acpp/categories?q= — qualquer nível; todas as palavras precisam
     * aparecer no caminho ("bebidas cerveja").
     */
    async searchCategories({ q, limit }) {
        if (!String(q ?? '').trim()) throw paramError('Informe o nome (ou parte do nome) da categoria.');
        const tree = await this._categoryTree();
        return searchCategories(tree, q, clampInt(limit, 15, 1, 50));
    }

    /** GET /acpp/buyers?q= — compradores com famílias vinculadas, ativos primeiro. */
    /** Árvore inteira das categorias da análise, em cache (a mesma da busca). */
    async _categoryTree() {
        return this._cached('categories', async () =>
            buildCategoryTree(await this.oracleRepository.findCategoryTree([...REPORT_BASE_CATEGORIES], DIVISION)));
    }

    /**
     * Árvore completa para a tela montar o seletor (marcar uma categoria marca
     * o que está dentro), como o formulário da Análise de Lucratividade.
     * `parent` liga cada nó ao de cima; raiz tem `parent: null`.
     */
    async categoryTree() {
        const tree = await this._categoryTree();
        return { total: tree.length, categories: tree };
    }

    async listBuyers({ q } = {}) {
        const rows = await this.oracleRepository.findBuyers(DIVISION);
        return toBuyers(rows, String(q ?? '').trim() || null);
    }

    /**
     * GET /acpp/suppliers?q= — fornecedores principais de alguma família,
     * por nome (razão social ou fantasia) ou código.
     */
    async searchSuppliers({ q, limit }) {
        const text = String(q ?? '').trim();
        if (text.length < 2) throw paramError('Informe ao menos 2 caracteres do nome do fornecedor.');
        const rows = await this.oracleRepository.searchSuppliers({
            pattern: descriptionPattern(text),
            code: /^\d+$/.test(text) ? Number(text) : null,
            limit: clampInt(limit, 20, 1, 50),
        });
        return toSuppliers(rows);
    }
}

module.exports = { AcppCatalogUseCases };
