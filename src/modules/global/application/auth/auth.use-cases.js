/**
 * @fileoverview Casos de uso — Auth (login via AD com fallback local).
 * @module modules/global/application/auth/auth.use-cases
 */

const { AppError } = require('../../../../errors/app.error');
const { UnauthorizedError } = require('../../../../errors/unauthorized.error');
const { User } = require('../../domain/user.entity');
const { verifyPassword, hashPassword } = require('../../domain/auth/password.utils');
const { generateTemporaryPassword } = require('../../domain/auth/temporary-password');
const { mapUserWithOrganization } = require('../../domain/auth/login-payload.mapper');
const { LOAD_MOMENT, logLoadFailure } = require('./session-authorization.use-cases');

/** Mesma mensagem da recusa da procedure (RN16): sem papel ou sem aplicação não entra. */
const NO_PERMISSION_ASSIGNED_MESSAGE = 'O usuário não possui permissão atribuída.';

class AuthUseCases {
    /**
     * @param {{
     *   repository: import('./ports/auth-repository.port').AuthRepositoryPort,
     *   protheusRepository: import('./ports/protheus-employee-repository.port').ProtheusEmployeeRepositoryPort,
     *   ldapAuthenticator: import('./ports/ldap-authenticator.port').LdapAuthenticatorPort,
     *   sessionAuthorization: import('./session-authorization.use-cases').SessionAuthorizationUseCases,
     * }} deps
     */
    constructor({ repository, protheusRepository, ldapAuthenticator, sessionAuthorization }) {
        this.repository = repository;
        this.protheusRepository = protheusRepository;
        this.ldapAuthenticator = ldapAuthenticator;
        this.sessionAuthorization = sessionAuthorization;
    }

    /**
     * `file_id` da foto do usuário da sessão, ou `null`.
     *
     * Consultado no `/me` em vez de carimbado no token de propósito: o token só
     * é reemitido no login ou no refresh, então uma foto trocada hoje só
     * apareceria na próxima sessão. Aqui a resposta é sempre a atual, ao custo
     * de uma consulta numa rota que o front chama na abertura do app.
     *
     * @param {number} userId
     * @returns {Promise<number|null>}
     */
    async getPhotoFileId(userId) {
        return this.repository.findPhotoFileId(userId);
    }

    /**
     * Autentica via AD (com fallback pro cadastro local em caso de credenciais
     * inválidas no AD) e retorna o payload de sessão já enriquecido com dados
     * do Protheus.
     * @param {string} username @param {string} password
     * @throws {UnauthorizedError} credenciais inválidas
     * @throws {AppError} 503 se o AD estiver indisponível
     */
    async login(username, password) {
        const userId = await this._authenticate(username, password);
        return this._buildSessionUser(userId);
    }

    /**
     * Troca a senha do próprio usuário autenticado.
     *
     * ⚠️ Só funciona para usuário LOCAL (sem `ad_guid`). Para usuário de AD a
     * senha do banco é apenas um espelho: o `_loginViaAd` a sobrescreve a cada
     * login bem-sucedido, e o AD é tentado antes do cadastro local. Alterá-la
     * aqui não mudaria nada no login e daria ao usuário uma falsa confirmação —
     * por isso recusamos explicitamente em vez de gravar.
     *
     * @param {number} userId          - `req.user.id` (nunca vem do body)
     * @param {string} currentPassword
     * @param {string} newPassword
     * @throws {AppError} 400 se for usuário de AD ou a nova senha for igual à atual
     * @throws {UnauthorizedError} se a senha atual não conferir
     */
    async changeOwnPassword(userId, currentPassword, newPassword) {
        const account = await this.repository.findCredentialsById(userId);
        if (!account) throw new UnauthorizedError('Usuário não encontrado');

        if (account.ad_guid) {
            throw new AppError(
                'Sua senha é gerenciada pelo Active Directory. Altere-a pelo Windows — a troca por aqui não teria efeito.',
                400
            );
        }

        if (!account.password) {
            throw new AppError('Usuário sem senha local cadastrada. Procure o administrador.', 400);
        }

        if (!(await verifyPassword(currentPassword, account.password))) {
            throw new UnauthorizedError('Senha atual incorreta');
        }

        if (currentPassword === newPassword) {
            throw new AppError('A nova senha deve ser diferente da atual', 400);
        }

        await this.repository.updatePassword(userId, await hashPassword(newPassword));
    }

    /**
     * Reset de senha pela gestão de acessos.
     *
     * Gera uma senha temporária aleatória, grava o hash e liga
     * `must_change_password`. A senha em claro é devolvida UMA ÚNICA VEZ, para
     * quem resetou entregar ao usuário — não fica gravada em lugar nenhum e não
     * há como recuperá-la depois.
     *
     * Só vale para usuário local: quem tem `ad_guid` recebe a senha do Active
     * Directory sobrescrita a cada login, então resetar aqui não teria efeito
     * nenhum e daria uma falsa sensação de que o acesso foi restabelecido.
     *
     * @param {number} targetUserId
     * @returns {Promise<{user_id: number, temporary_password: string}>}
     * @throws {AppError} 404 se o usuário não existe / 400 se for usuário de AD
     */
    async resetUserPassword(targetUserId) {
        const account = await this.repository.findCredentialsById(targetUserId);

        if (!account) {
            throw new AppError('Usuário não encontrado.', 404, { code: 'USER_NOT_FOUND' });
        }

        if (account.ad_guid) {
            throw new AppError(
                'Este usuário é do Active Directory. A senha dele é gerenciada pelo Windows e não pode ser resetada por aqui.',
                400,
                { code: 'AD_USER' },
            );
        }

        const temporaryPassword = generateTemporaryPassword();
        const affected = await this.repository.resetPassword(
            targetUserId,
            await hashPassword(temporaryPassword),
        );

        if (affected === 0) {
            throw new AppError('Não foi possível resetar a senha deste usuário.', 500, {
                code: 'RESET_FAILED',
            });
        }

        return { user_id: targetUserId, temporary_password: temporaryPassword };
    }

    /**
     * @private
     * @returns {Promise<number>} `_user.id` do usuário autenticado.
     */
    async _authenticate(username, password) {
        try {
            return await this._loginViaAd(username, password);
        } catch (err) {
            // Se o AD rejeitar (credenciais inválidas ou não mapeado), tenta o cadastro local.
            if (err instanceof UnauthorizedError) {
                return await this._loginViaLocalDb(username, password);
            }
            throw err;
        }
    }

    /** @private */
    async _loginViaLocalDb(username, password) {
        const user = await this.repository.findLocalUserByUsername(username);
        if (!user) throw new UnauthorizedError('Usuário não encontrado');
        if (!(await verifyPassword(password, user.password))) {
            throw new UnauthorizedError('Senha incorreta');
        }
        return user.id;
    }

    /** @private */
    async _loginViaAd(username, password) {
        try {
            const auth = await this.ldapAuthenticator.authenticate(username, password);

            const existingUser = await this.repository.findUserByAdGuid(auth.guid);

            if (existingUser) {
                // Usuário já mapeado — atualiza senha e retorna sem consultar o Protheus
                const knownUser = new User({
                    user: username,
                    name: existingUser.name,
                    registration: existingUser.registration,
                    branch_code: existingUser.branch_code,
                    table_protheus: existingUser.table_protheus,
                    ad_guid: auth.guid,
                });
                await knownUser.setPassword(password);
                await this.repository.upsertAdLogin(knownUser);
                return existingUser.id;
            }

            // Primeiro login — busca dados no Protheus
            const [employee] = await this.protheusRepository.findEmployeeDataByName(auth.name);
            const newUser = new User({
                user: username,
                name: employee['RA_NOME'],
                registration: employee['RA_MAT'],
                branch_code: employee['M0_CODFIL'],
                table_protheus: employee['TABELA'],
                ad_guid: auth.guid,
            });
            await newUser.setPassword(password);
            await this.repository.upsertAdLogin(newUser);

            // O vínculo é relido pelo GUID em vez de confiar no que a procedure
            // fez: se ela não gravou o `ad_guid`, o login falha aqui — nunca
            // segue adiante com uma identidade que não conseguimos provar.
            const mappedUser = await this.repository.findUserByAdGuid(auth.guid);
            if (!mappedUser) {
                throw new AppError(
                    'Login no AD aceito, mas o usuário não ficou vinculado ao cadastro local. Procure o administrador.',
                    500,
                    { code: 'AD_LINK_MISSING' },
                );
            }
            return mappedUser.id;
        } catch (err) {
            if (err.message?.includes('Invalid Credentials')) {
                throw new UnauthorizedError('Usuário ou senha inválidos no Active Directory');
            }
            if (err.message?.includes('LDAP') || err.message?.includes('connect')) {
                throw new AppError('Serviço de autenticação (AD) indisponível', 503);
            }
            throw err;
        }
    }

    /**
     * Sempre recebe o `_user.id` — nunca o GUID do AD.
     *
     * A procedure filtra por `ad_guid = p OR id = p`, e no MySQL comparar a
     * coluna INT `id` com uma string faz conversão numérica do prefixo: o GUID
     * '3c214b06…' vira 3 e casava com o usuário 3. Foi assim que uma
     * colaboradora recebeu a sessão do diretor em 06/10/2026. Por isso o id vai
     * como string só de dígitos, e a linha devolvida é conferida: se não for
     * exatamente o usuário autenticado, o login é recusado.
     *
     * @private
     * @param {number} userId
     */
    async _buildSessionUser(userId) {
        const userData = await this.repository.findUserAuthorization(String(userId));
        if (Number(userData.id) !== Number(userId)) {
            console.error(
                `[auth] sp_get_user_authorization devolveu o usuário ${userData.id} para o login do usuário ${userId} — sessão recusada.`
            );
            throw new AppError('Não foi possível confirmar a identidade do usuário. Procure o administrador.', 500, {
                code: 'SESSION_IDENTITY_MISMATCH',
            });
        }
        const lists = await this._loadSessionLists(userId, userData.user);
        // A filial vai junto porque a matrícula não é única entre empresas: sem
        // ela a busca no Protheus pode devolver o vínculo de outra pessoa, e a
        // sessão herdaria empresa e centro de custo errados.
        const orgData = await this.protheusRepository.findUserOrganization(
            userData.registration,
            userData.branch_code,
        );
        return mapUserWithOrganization(userData, orgData, lists);
    }

    /**
     * Papéis, permissões e aplicações completos, lidos por linhas (GIPP-001).
     *
     * As colunas de mesmo nome da `sp_get_user_authorization` vêm de
     * `GROUP_CONCAT` e cortam em 1.024 bytes sem erro; não são usadas.
     * - Falha do banco: login recusado com 503 `AUTH_PERMISSIONS_UNAVAILABLE`,
     *   nunca sessão com lista parcial ou vazia (RN07), e a causa vai para o
     *   log (RN08). Nenhum cookie é emitido: o erro sai antes do `createSession`.
     * - Sem papel ou sem aplicação (retirada no mesmo instante, entre a
     *   procedure e esta leitura): a mesma recusa da procedure (RN16).
     *
     * @private
     * @param {number} userId
     * @param {string} username - só para o log.
     */
    async _loadSessionLists(userId, username) {
        let lists;
        try {
            lists = await this.sessionAuthorization.loadLists(userId);
        } catch (error) {
            logLoadFailure({ momento: LOAD_MOMENT.LOGIN, userId: Number(userId), username, error });
            throw new AppError(
                'Não foi possível carregar suas permissões. Tente novamente; se continuar, procure a TI.',
                503,
                { code: 'AUTH_PERMISSIONS_UNAVAILABLE' },
            );
        }
        if (lists.roles.length === 0 || lists.application_ids.length === 0) {
            console.warn('[auth] Login recusado: sem papel ou sem aplicação na leitura das listas', {
                momento: LOAD_MOMENT.LOGIN,
                user_id: Number(userId),
                username,
                papeis: lists.roles.length,
                aplicacoes: lists.application_ids.length,
            });
            throw new AppError(NO_PERMISSION_ASSIGNED_MESSAGE);
        }
        return lists;
    }
}

module.exports = { AuthUseCases };
