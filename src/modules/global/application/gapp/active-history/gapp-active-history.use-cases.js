const { AppError } = require('../../../../../errors/app.error');
const { collectRefIds, parseChanges } = require('../../../domain/gapp/active-history/history-refs.rules');

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;

/**
 * Histórico completo do ativo: cadastro, movimentações, identificadores e
 * termos (gravado pelos triggers). Devolve os eventos e os nomes dos ids que
 * eles citam (`refs`), para a tela não precisar de outra consulta.
 *
 * Em partes, para a tela carregar pouco por vez: `before` é o menor
 * `history_id` já exibido; busca-se um a mais que o `limit` só para saber se
 * `has_more`.
 */
class GappActiveHistoryUseCases {
    /**
     * @param {Object} deps
     * @param {import('./ports/active-history-repository.port').ActiveHistoryRepositoryPort} deps.repository
     * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
     */
    constructor({ repository, userRepository }) {
        this.repository = repository;
        this.userRepository = userRepository;
    }

    async list(activeId, query = {}, user) {
        const gappUser = await this.userRepository.findAuthByAccessCode(user?.id);
        if (!gappUser) throw new AppError('Usuário autenticado não está cadastrado no GAPP (access_code não localizado)', 404);
        if (!(await this.repository.activeInGroup(activeId, gappUser.work_group_fk))) {
            throw new AppError('Ativo não encontrado.', 404, { code: 'GAPP_ACTIVE_NOT_FOUND' });
        }

        const limit = Math.min(Math.max(Number(query.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
        const before = Number(query.before) > 0 ? Number(query.before) : null;
        const rows = await this.repository.listByActive(activeId, limit + 1, before);
        const events = rows.slice(0, limit).map(row => ({ ...row, changes: parseChanges(row.changes) }));
        return { events, refs: await this.repository.findNames(collectRefIds(events)), has_more: rows.length > limit };
    }
}

module.exports = { GappActiveHistoryUseCases, DEFAULT_LIMIT, MAX_LIMIT };
