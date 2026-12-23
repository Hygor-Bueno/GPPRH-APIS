'use strict';

/**
 * @fileoverview Caixas de e-mail por colaborador (Fase 5) — gestão pela TI
 * (`MAIL_ACCOUNTS_MANAGE`) e a escolha do remetente no envio.
 *
 * ─── A senha ─────────────────────────────────────────────────────────────────
 * Entra só por aqui, é cifrada na hora (`MailCredentialsCipher`) e NUNCA sai:
 * nenhuma resposta tem a senha nem a cifra — só `has_password` e a data.
 * O endereço não muda depois de cadastrado (a cifra está presa a ele): para
 * trocar, cadastre outra caixa.
 *
 * ─── Testar conexão ──────────────────────────────────────────────────────────
 * Login no SMTP (sem enviar) e no IMAP (só para achar a pasta de enviados),
 * com tempo curto. É a única coisa desta API que fala com a Locaweb na
 * requisição — como o "testar conexão" do CPPP. Senha recusada marca a caixa
 * como "credencial inválida" na hora (não insistir: bloqueia a caixa).
 *
 * ─── Caixa do sistema ────────────────────────────────────────────────────────
 * Uma das caixas pode ser marcada como a do SISTEMA: por ela saem os e-mails
 * automáticos; pessoa sem caixa vinculada não envia. O login é testado antes de marcar, e ela não pode
 * ser desativada enquanto outra não assumir. Sem nenhuma marcada, valem
 * `MAIL_USER`/`MAIL_PASSWORD` do .env.
 *
 * @module modules/global/application/mail/mail-account.use-cases
 */

const { AppError } = require('../../../../errors/app.error');
const { isValidEmail } = require('../../../../infra/mail/mail.service');
const { classifyMailError } = require('../../../../infra/mail/mail.errors');
const { senderDisplayName, previewSignature, isMobile } = require('../../../../infra/mail/mail-signature');
const { formatJobTitle } = require('../../domain/mail/job-title.rules');

const notFound = () => new AppError('Caixa de e-mail não encontrada.', 404, { code: 'MAIL_ACCOUNT_NOT_FOUND' });
const oneLine = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);

const MSG_INVALID = (address) => `A Locaweb recusou a senha de ${address}. A TI precisa cadastrar a senha atual em "Caixas de e-mail".`;
const MSG_HELD_INVALID = (address) => `Parado: a senha da caixa ${address} foi recusada. Sai assim que a TI atualizar a senha.`;
const MSG_HELD_DISABLED = (address) => `Parado: a caixa ${address} está desativada.`;

/** O que a tela da TI vê de uma caixa (sem senha, sem cifra). */
function toPublicAccount(row) {
    return {
        id: row.id,
        address: row.address,
        display_name: row.display_name,
        shared: row.shared,
        is_system: row.is_system === true,
        phone: row.phone ?? null,
        status: row.status,
        status_message: row.status_message ?? null,
        save_to_sent: row.save_to_sent,
        sent_folder: row.sent_folder ?? null,
        has_password: row.has_password,
        password_set_at: row.password_set_at ?? null,
        last_verified_at: row.last_verified_at ?? null,
        last_used_at: row.last_used_at ?? null,
        ...(row.user_count !== undefined ? { user_count: row.user_count } : {}),
    };
}

function readFields(input, { partial = false } = {}) {
    const out = {};
    if (!partial || input.display_name !== undefined) {
        const name = oneLine(input.display_name, 101);
        if (!name) throw new AppError('Informe o nome que aparece no "De:".', 400, { code: 'MAIL_ACCOUNT_INVALID' });
        if (name.length > 100) throw new AppError('O nome passa de 100 caracteres.', 400, { code: 'MAIL_ACCOUNT_INVALID' });
        out.displayName = name;
    }
    if (!partial || input.shared !== undefined) out.shared = input.shared === true || input.shared === 'true' || input.shared === 1;
    if (!partial || input.phone !== undefined) {
        const phone = oneLine(input.phone, 31);
        if (phone.length > 30) throw new AppError('O telefone passa de 30 caracteres.', 400, { code: 'MAIL_ACCOUNT_INVALID' });
        out.phone = phone || null;
    }
    if (!partial || input.save_to_sent !== undefined) out.saveToSent = input.save_to_sent !== false && input.save_to_sent !== 'false';
    return out;
}

class MailAccountUseCases {
    /**
     * @param {object} deps
     * @param {import('../../infrastructure/mail/mysql-mail-account.repository').MysqlMailAccountRepository} deps.repository
     * @param {{noteHeld: Function, releaseHeld: Function}} deps.queue repositório da fila
     * @param {import('../../../../infra/mail/mail-credentials.cipher').MailCredentialsCipher} deps.cipher
     * @param {{verifyAccount: Function}} deps.mailService
     * @param {(account: {address: string, password: string}) => {connect: Function, findSentFolder: Function, close: Function}} deps.createImap
     * @param {ReturnType<import('../../../../config/mail').loadMailConfig>} deps.config
     * @param {{findByEmployee: Function}} [deps.jobTitles] função no Protheus (sugestão de cargo)
     * @param {{error: Function}} [deps.logger]
     */
    constructor({ repository, queue, cipher, mailService, createImap, config, jobTitles = null, logger = console }) {
        this.jobTitles = jobTitles;
        this.logger = logger;
        this.repository = repository;
        this.queue = queue;
        this.cipher = cipher;
        this.mailService = mailService;
        this.createImap = createImap;
        this.config = config;
    }

    // ─── gestão (TI) ─────────────────────────────────────────────────────────

    async list() {
        return (await this.repository.list()).map(toPublicAccount);
    }

    async get(id) {
        const account = await this.repository.findById(id);
        if (!account) throw notFound();
        return { ...toPublicAccount(account), users: await this.repository.listUsers(id) };
    }

    async create(input, user) {
        const address = String(input?.address ?? '').trim().toLowerCase();
        if (!isValidEmail(address)) throw new AppError('Endereço de e-mail inválido.', 400, { code: 'MAIL_ACCOUNT_INVALID' });
        if (await this.repository.existsAddress(address)) {
            throw new AppError('Já existe uma caixa cadastrada com este endereço.', 409, { code: 'MAIL_ACCOUNT_DUPLICATE' });
        }
        const fields = readFields(input ?? {});
        const passwordEnc = this.cipher.encrypt(input?.password, address);
        const id = await this.repository.create({ address, ...fields, passwordEnc, userId: user.id });
        return this.get(id);
    }

    async update(id, input, user) {
        const account = await this.repository.findById(id);
        if (!account) throw notFound();
        if (input?.address !== undefined && String(input.address).trim().toLowerCase() !== account.address) {
            throw new AppError('O endereço não muda depois de cadastrado. Para outro endereço, cadastre outra caixa.', 400, {
                code: 'MAIL_ACCOUNT_ADDRESS_LOCKED',
            });
        }
        const fields = readFields(input ?? {}, { partial: true });
        await this.repository.update(id, {
            displayName: fields.displayName ?? account.display_name,
            shared: fields.shared ?? account.shared,
            phone: fields.phone !== undefined ? fields.phone : account.phone,
            saveToSent: fields.saveToSent ?? account.save_to_sent,
            userId: user.id,
        });

        if (input?.password !== undefined && input.password !== '') {
            if (account.status === 'disabled') {
                throw new AppError('Ative a caixa antes de trocar a senha.', 409, { code: 'MAIL_ACCOUNT_DISABLED' });
            }
            await this.repository.setPassword(id, this.cipher.encrypt(input.password, account.address), user.id);
            await this.queue.releaseHeld(id);
        }
        return this.get(id);
    }

    /** Desativar segura os e-mails da caixa na fila; ativar os solta. */
    async setActive(id, active, user) {
        const account = await this.repository.findById(id);
        if (!account) throw notFound();
        if (active) {
            if (!account.has_password) throw new AppError('Cadastre a senha antes de ativar.', 409, { code: 'MAIL_ACCOUNT_NO_PASSWORD' });
            if (account.status === 'disabled') {
                await this.repository.setStatus(id, 'active', null, user.id);
                await this.queue.releaseHeld(id);
            }
        } else if (account.is_system) {
            throw new AppError('Esta é a caixa do sistema. Escolha outra caixa para o sistema antes de desativar esta.', 409, {
                code: 'MAIL_ACCOUNT_IS_SYSTEM',
            });
        } else if (account.status !== 'disabled') {
            await this.repository.setStatus(id, 'disabled', `Desativada por ${oneLine(user.name || user.username || `#${user.id}`, 100)}.`, user.id);
            await this.queue.noteHeld(id, { message: MSG_HELD_DISABLED(account.address), errorCode: 'MAIL_ACCOUNT_DISABLED' });
        }
        return this.get(id);
    }

    /**
     * Login de verdade, sem enviar nada.
     *
     * @returns {Promise<{ok: boolean, smtp: {ok: boolean, message: string}, imap: {ok: boolean, message: string, sent_folder: string|null}|null, account: object}>}
     */
    async test(id) {
        const account = await this.repository.findSecret(id);
        if (!account) throw notFound();
        if (!account.has_password) throw new AppError('Cadastre a senha antes de testar.', 409, { code: 'MAIL_ACCOUNT_NO_PASSWORD' });
        const password = this.cipher.decrypt(account.password_enc, account.address);
        const credentials = { address: account.address, password };

        let smtp;
        try {
            await this.mailService.verifyAccount(credentials);
            smtp = { ok: true, message: 'Login no envio (SMTP) aceito.' };
        } catch (raw) {
            const error = classifyMailError(raw);
            if (error.code === 'MAIL_AUTH_FAILED') {
                await this.repository.markInvalid(id, MSG_INVALID(account.address));
                await this.queue.noteHeld(id, { message: MSG_HELD_INVALID(account.address), errorCode: 'MAIL_ACCOUNT_INVALID' });
                smtp = { ok: false, message: 'A Locaweb recusou a senha. Confira e cadastre de novo.' };
            } else {
                smtp = { ok: false, message: error.message };
            }
        }

        let imap = null;
        let sentFolder = null;
        if (smtp.ok && account.save_to_sent) {
            const client = this.createImap(credentials);
            try {
                await client.connect();
                sentFolder = await client.findSentFolder(account.sent_folder);
                imap = sentFolder
                    ? { ok: true, message: `Cópias vão para a pasta "${sentFolder}".`, sent_folder: sentFolder }
                    : { ok: false, message: 'Login aceito, mas a pasta de enviados não foi encontrada: os e-mails saem sem cópia.', sent_folder: null };
            } catch (error) {
                imap = { ok: false, message: `Não foi possível abrir a caixa por IMAP (${String(error?.responseText || error?.message || 'erro').slice(0, 150)}): os e-mails saem sem cópia em Enviados.`, sent_folder: null };
            } finally {
                await client.close().catch(() => {});
            }
        }

        if (smtp.ok) {
            await this.repository.markVerified(id, sentFolder);
            await this.queue.releaseHeld(id);
        }
        return { ok: smtp.ok, smtp, imap, account: toPublicAccount(await this.repository.findById(id)) };
    }

    /**
     * Passa a caixa do sistema para esta. O login é testado na hora: marcar uma
     * caixa que a Locaweb recusa pararia o e-mail de todo mundo sem caixa própria.
     */
    async setSystem(id, user) {
        const account = await this.repository.findById(id);
        if (!account) throw notFound();
        if (account.is_system) return this.get(id);
        if (account.status === 'disabled') {
            throw new AppError('Ative a caixa antes de usá-la no sistema.', 409, { code: 'MAIL_ACCOUNT_DISABLED' });
        }
        const { ok, smtp } = await this.test(id);
        if (!ok) {
            throw new AppError(`A caixa do sistema não mudou: o teste de ${account.address} falhou. ${smtp.message}`, 409, {
                code: 'MAIL_ACCOUNT_TEST_FAILED',
            });
        }
        if (!(await this.repository.setSystem(id, user.id))) {
            throw new AppError('A caixa do sistema não mudou: esta caixa deixou de estar ativa. Atualize a tela.', 409, {
                code: 'MAIL_ACCOUNT_NOT_ACTIVE',
            });
        }
        // Os que estavam parados pela caixa do sistema anterior saem por esta.
        await this.queue.releaseHeld(id);
        return this.get(id);
    }

    /** A caixa do sistema marcada no banco; null = nenhuma (vale o .env). */
    async systemMailbox() {
        const account = await this.repository.findSystem();
        return account && { address: account.address, display_name: account.display_name, status: account.status };
    }

    async searchUsers(term) {
        const q = String(term ?? '').trim();
        if (q.length < 2) return [];
        return this.repository.searchUsers(q.slice(0, 60));
    }

    async linkUser(accountId, userId, input, user) {
        const account = await this.repository.findById(accountId);
        if (!account) throw notFound();
        const person = await this.repository.findUser(userId);
        if (!person) throw new AppError('Usuário não encontrado.', 404, { code: 'MAIL_ACCOUNT_USER_NOT_FOUND' });
        const jobTitle = oneLine(input?.job_title, 101);
        const phone = oneLine(input?.phone, 31);
        if (jobTitle.length > 100 || phone.length > 30) {
            throw new AppError('Cargo até 100 e telefone até 30 caracteres.', 400, { code: 'MAIL_ACCOUNT_INVALID' });
        }
        await this.repository.upsertLink(accountId, userId, {
            isDefault: input?.is_default === true || input?.is_default === 'true',
            jobTitle: jobTitle || null,
            phone: phone || null,
        }, user.id);
        return this.repository.listUsers(accountId);
    }

    /** A pessoa usa esta caixa? (decide quem lê o conteúdo dela) */
    async isLinked(accountId, userId) {
        return (await this.repository.findLink(accountId, userId)) !== null;
    }

    async unlinkUser(accountId, userId, user) {
        if (!(await this.repository.findById(accountId))) throw notFound();
        if (!(await this.repository.deleteLink(accountId, userId, user.id))) {
            throw new AppError('Esta pessoa não está ligada à caixa.', 404, { code: 'MAIL_ACCOUNT_LINK_NOT_FOUND' });
        }
        return this.repository.listUsers(accountId);
    }

    /**
     * Cargo sugerido para a assinatura: a função da pessoa no Protheus
     * (`SRA.RA_CODFUNC` → `SRJ.RJ_DESC`), em caixa normal. É só sugestão — a
     * TI edita. Protheus fora do ar não é erro: volta sem sugestão e o motivo.
     *
     * @returns {Promise<{job_title: string|null, raw: string|null, reason: string|null}>}
     */
    async jobTitleSuggestion(userId) {
        const person = await this.repository.findUser(userId);
        if (!person) throw new AppError('Usuário não encontrado.', 404, { code: 'MAIL_ACCOUNT_USER_NOT_FOUND' });
        const none = (reason) => ({ job_title: null, raw: null, reason });
        if (!this.jobTitles) return none('Consulta ao Protheus indisponível.');
        if (!person.registration || !person.table_protheus) return none('Esta pessoa não tem matrícula do Protheus no cadastro.');
        let row;
        try {
            row = await this.jobTitles.findByEmployee({
                tableProtheus: person.table_protheus,
                registration: person.registration,
                branchCode: person.branch_code,
            });
        } catch (error) {
            this.logger.error(`[mail:accounts] cargo do Protheus (usuário #${userId}): ${error?.message}`);
            return none('Não foi possível consultar o Protheus agora.');
        }
        if (!row) return none('Matrícula não encontrada no Protheus.');
        if (!row.function_name) return none('Sem função cadastrada no Protheus.');
        return { job_title: formatJobTitle(row.function_name), raw: row.function_name, reason: null };
    }

    /**
     * Prévia da PRÓPRIA assinatura numa caixa dela — para a tela de escrever
     * mostrar como o e-mail vai sair. Caixa que não é dela: 404 (não revela
     * que existe).
     */
    async ownSignaturePreview(user, accountId) {
        const rows = await this.repository.sendersForUser(user.id);
        if (!rows.some((r) => r.id === Number(accountId))) {
            throw new AppError('Caixa não encontrada.', 404, { code: 'MAIL_ACCOUNT_NOT_FOUND' });
        }
        return this.signaturePreview(Number(accountId), user.id);
    }

    /** Prévia da assinatura de uma pessoa nesta caixa (imagens em `data:`). */
    async signaturePreview(accountId, userId) {
        const account = await this.repository.findById(accountId);
        if (!account) throw notFound();
        const link = await this.repository.findLink(accountId, userId);
        const person = await this.repository.findUser(userId);
        if (!link || !person) throw new AppError('Esta pessoa não está ligada à caixa.', 404, { code: 'MAIL_ACCOUNT_LINK_NOT_FOUND' });
        const data = this.signatureData(account, link, person.name || person.login);
        return {
            from: `${senderDisplayName({ personName: person.name || person.login, accountName: account.display_name, shared: account.shared })} <${account.address}>`,
            html: previewSignature(data, this.config.signature).html,
        };
    }

    // ─── envio ───────────────────────────────────────────────────────────────

    /**
     * Celular sai com o ícone do WhatsApp; o outro número, com o de telefone. O
     * da pessoa vence o da caixa: ramal substitui o telefone do setor, e celular
     * aparece junto com ele.
     */
    signatureData(account, link, personName) {
        const phones = [link.phone || link.user_phone, account.phone || account.account_phone].filter(Boolean);
        return {
            name: personName,
            job_title: link.job_title ?? null,
            department: account.shared ? account.display_name : null,
            email: account.address,
            whatsapp: phones.find((phone) => isMobile(phone)) ?? null,
            phone: phones.find((phone) => !isMobile(phone)) ?? null,
        };
    }

    /** "Enviar como": as caixas da pessoa (a padrão primeiro). */
    async sendersFor(user) {
        const rows = await this.repository.sendersForUser(user.id);
        return rows.map((r) => ({
            id: r.id,
            address: r.address,
            display_name: r.display_name,
            shared: r.shared,
            is_default: r.is_default,
            status: r.status,
            status_message: r.status === 'active' ? null : (r.status_message ?? null),
        }));
    }

    /**
     * Remetente de um pedido.
     *
     * - **Sem caixa ligada** → `null` (caixa do sistema). Pedir uma caixa → 403.
     * - **Com caixa ligada, sai SEMPRE por uma caixa dela** — a do sistema não é
     *   opção (decisão de 09/12/2026: quem tem caixa, usa a sua). `accountId`
     *   ausente → a padrão (se no ar), senão outra dela que esteja no ar;
     *   `0` (sistema) → 403; caixa que não é dela → 403.
     * - Caixa escolhida fora do ar → 409 com o motivo (a pessoa não envia até a
     *   TI corrigir — não cai na do sistema por baixo dos panos).
     *
     * @returns {Promise<{accountId: number, fromAddress: string, fromName: string, signature: object}|null>}
     */
    async resolveSender(user, accountId) {
        const rows = await this.repository.sendersForUser(user.id);
        const asked = accountId === undefined || accountId === null || accountId === '' ? null : Number(accountId);

        if (!rows.length) {
            if (asked) throw new AppError('Você não pode enviar por esta caixa.', 403, { code: 'MAIL_ACCOUNT_FORBIDDEN' });
            // A caixa do sistema é só dos e-mails automáticos, nunca de uma pessoa.
            throw new AppError('Você ainda não tem caixa de e-mail no GIPP. Peça à TI para vincular a sua.', 403, {
                code: 'MAIL_ACCOUNT_NOT_LINKED',
            });
        }
        if (asked === 0) {
            throw new AppError('Você tem caixa de e-mail própria: o envio sai por ela, não pela caixa do sistema.', 403, {
                code: 'MAIL_ACCOUNT_REQUIRED',
            });
        }

        let chosen;
        if (asked === null) {
            chosen = rows.find((r) => r.is_default && r.status === 'active')
                ?? rows.find((r) => r.status === 'active')
                ?? rows.find((r) => r.is_default)
                ?? rows[0];
        } else {
            chosen = rows.find((r) => r.id === asked);
            if (!chosen) throw new AppError('Você não pode enviar por esta caixa.', 403, { code: 'MAIL_ACCOUNT_FORBIDDEN' });
        }
        if (chosen.status !== 'active') {
            throw new AppError(chosen.status === 'disabled'
                ? `A caixa ${chosen.address} está desativada. Fale com a TI.`
                : `A senha da caixa ${chosen.address} foi recusada pela Locaweb. A TI precisa atualizar antes de enviar por ela.`, 409, {
                code: chosen.status === 'disabled' ? 'MAIL_ACCOUNT_DISABLED' : 'MAIL_ACCOUNT_INVALID',
            });
        }
        const person = await this.repository.findUser(user.id);
        const personName = person?.name || person?.login || user.name || user.username || `Usuário ${user.id}`;
        return {
            accountId: chosen.id,
            fromAddress: chosen.address,
            fromName: senderDisplayName({ personName, accountName: chosen.display_name, shared: chosen.shared }),
            signature: this.signatureData(chosen, chosen, personName),
        };
    }
}

module.exports = { MailAccountUseCases, toPublicAccount, MSG_INVALID, MSG_HELD_INVALID };
