'use strict';

/**
 * @fileoverview Casos de uso do catálogo do BIPP: que apps a pessoa vê (menu)
 * e a administração de espaços e apps (`BIPP_MANAGE`).
 *
 * Quem ENTRA num espaço não é decidido aqui: é a permissão `BIPP_SPACE_<CODE>`
 * no papel da pessoa, pela gestão de acessos de sempre. Aqui só se cria o
 * espaço (com a permissão dele) e se diz que app mora em que espaço.
 *
 * @module modules/bipp/application/catalog/bipp-catalog.use-cases
 */

const { AppError } = require('../../../../errors/app.error');
const { canSeeApp, spacePermission, SPACE_CODE_PATTERN } = require('../../domain/bipp-access.rules');

class BippCatalogUseCases {
    /**
     * @param {Object} deps
     * @param {import('../../infrastructure/mysql-bipp-catalog.repository').MysqlBippCatalogRepository} deps.catalog
     * @param {(dataset: string) => Promise<Object|null>} deps.readManifest
     */
    constructor({ catalog, readManifest }) {
        this.catalog = catalog;
        this.readManifest = readManifest;
    }

    /**
     * Apps que a pessoa pode abrir — o menu do BI. `version` é a data da última
     * carga do dataset (null se o ETL ainda não publicou).
     */
    async listVisibleApps(permissions) {
        const apps = (await this.catalog.listApps()).filter(app => canSeeApp(permissions, app));
        return Promise.all(apps.map(async app => {
            const manifest = await this.readManifest(app.dataset);
            return {
                code: app.code,
                name: app.name,
                description: app.description,
                status: app.status,
                space: app.space ? { code: app.space.code, name: app.space.name } : null,
                version: manifest?.generated_at ?? null,
            };
        }));
    }

    /** Espaços com os apps de cada um e os papéis que têm a permissão do espaço. */
    async listSpaces() {
        const [spaces, apps, roles] = await Promise.all([
            this.catalog.listSpaces(),
            this.catalog.listApps(),
            this.catalog.listSpaceRoles(),
        ]);
        const appSummary = a => ({ code: a.code, name: a.name, status: a.status });
        return {
            spaces: spaces.map(space => ({
                ...space,
                apps: apps.filter(a => a.space?.id === space.id).map(appSummary),
                roles: roles
                    .filter(r => r.permission_code === space.permission_code)
                    .map(r => ({ id: r.role_id, name: r.role_name })),
            })),
            unassigned_apps: apps.filter(a => !a.space).map(appSummary),
        };
    }

    async createSpace({ code, name, description }) {
        const normalized = String(code).trim().toUpperCase();
        if (!SPACE_CODE_PATTERN.test(normalized)) {
            throw new AppError('Código do espaço inválido: use maiúsculas, números e _ (ex.: ATIVOS).', 400, { code: 'BIPP_SPACE_CODE' });
        }
        const permissionCode = spacePermission(normalized);
        const id = await this.catalog.createSpace({
            code: normalized,
            name: name.trim(),
            description: description?.trim() || null,
            permissionCode,
            permissionDescription: `BIPP — espaço ${name.trim()}`,
        });
        return { id, code: normalized, permission_code: permissionCode };
    }

    async updateSpace(id, { name, description, status }) {
        const updated = await this.catalog.updateSpace(id, {
            name: name?.trim(), description: description?.trim(), status,
        });
        if (!updated) throw new AppError('Espaço não encontrado.', 404, { code: 'BIPP_SPACE_NOT_FOUND' });
        return this.catalog.findSpace(id);
    }

    /** `space_id`: 0 tira o app do espaço; omitido não mexe. */
    async updateApp(code, { name, description, status, space_id: spaceIdRaw }) {
        let spaceId;
        if (spaceIdRaw !== undefined) {
            spaceId = spaceIdRaw === 0 ? null : spaceIdRaw;
            if (spaceId !== null && !(await this.catalog.findSpace(spaceId))) {
                throw new AppError('Espaço não encontrado.', 404, { code: 'BIPP_SPACE_NOT_FOUND' });
            }
        }
        const updated = await this.catalog.updateApp(code, {
            name: name?.trim(), description: description?.trim(), status, spaceId,
        });
        if (!updated) throw new AppError('App não encontrado.', 404, { code: 'BIPP_APP_NOT_FOUND' });
        return this.catalog.findApp(code);
    }
}

module.exports = { BippCatalogUseCases };
