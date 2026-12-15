'use strict';

/**
 * @fileoverview Guarda das rotas de dado de um app do BIPP (`/bipp/<app>/...`).
 *
 * Vem DEPOIS do `authMiddleware`. Responde:
 * - 404 se o app não existe (ou está inativo e a pessoa não administra) — não
 *   revela a quem não pode ver que o app existe;
 * - 403 se o app existe e está ativo, mas a pessoa não tem acesso ao espaço.
 *
 * Deixa o app em `req.bippApp` para o controller (dataset, nome...).
 *
 * @module modules/bipp/middlewares/require-app.middleware
 */

const { canSeeApp } = require('../domain/bipp-access.rules');

/**
 * @param {string} appCode - `bipp_apps.code` (ex.: 'gapp')
 * @param {{ findApp: (code: string) => Promise<Object|null> }} catalog
 */
function requireApp(appCode, catalog) {
    return async (req, res, next) => {
        try {
            const app = await catalog.findApp(appCode);
            const permissions = req.user?.permissions || [];

            if (!app || !canSeeApp(permissions, app)) {
                const visible = app && app.status === 'active';
                return res.status(visible ? 403 : 404).json({
                    error: true,
                    message: visible
                        ? 'Você não tem acesso a este app do BI. Peça a liberação do espaço ao administrador.'
                        : 'App não encontrado.',
                });
            }

            req.bippApp = app;
            return next();
        } catch (err) {
            return next(err);
        }
    };
}

module.exports = { requireApp };
