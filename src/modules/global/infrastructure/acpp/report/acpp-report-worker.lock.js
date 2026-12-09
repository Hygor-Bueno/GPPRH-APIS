'use strict';

/**
 * @fileoverview Trava do worker da fila do ACPP: `GET_LOCK` do MySQL numa
 * conexão dedicada, segurada enquanto o processo viver.
 *
 * A trava do MySQL pertence à SESSÃO. Se a rede cai, o Node percebe (a
 * consulta estoura o timeout) e fecha o socket do lado dele — mas o FIN não
 * chega ao servidor, e a sessão antiga continua viva no MySQL segurando a
 * trava até o keepalive TCP do Linux do servidor derrubá-la (7200s + 9×75s ≈
 * 2h11). Foi o que aconteceu em 08/12/2026: queda às 23:04, e o worker logou
 * "outro worker está com a fila" até 01:17 sem nenhum outro worker rodando.
 *
 * Por isso este módulo guarda o `CONNECTION_ID()` de toda sessão deste
 * processo que segura (ou pode estar segurando) a trava. Ao reabrir, se o
 * `GET_LOCK` falhar e `IS_USED_LOCK` apontar exatamente um desses ids, a
 * sessão é órfã nossa: é encerrada com `KILL <id>` pela conexão nova e a
 * trava é pedida de novo (esperando até `killWaitSeconds`, porque o KILL é
 * assíncrono). Nunca se mata um id que este processo não guardou, e nem um id
 * guardado se o MySQL reiniciou desde então (o id pode ter sido reaproveitado
 * por outra conexão — confere-se pelo `Uptime`).
 *
 * Keepalive curto (`enableKeepAlive`/`keepAliveInitialDelay` do mysql2) foi
 * avaliado e NÃO resolve: ele só faz o lado do Node perceber a queda mais
 * cedo (e isso o timeout de consulta já faz em 15s). Quem segura a trava é a
 * sessão no SERVIDOR, que só cai pelo keepalive do kernel do servidor ou por
 * `wait_timeout` — e a conexão da trava fica ociosa durante análises de
 * vários minutos, então um `wait_timeout` curto derrubaria a trava no meio
 * delas. Ver docs/acpp.md, "A trava do worker".
 *
 * @module modules/global/infrastructure/acpp/report/acpp-report-worker.lock
 */

/** `ER_NO_SUCH_THREAD`: a sessão já tinha terminado — a trava está livre. */
const ER_NO_SUCH_THREAD = 1094;

/** Quantos ids de sessões perdidas guardar (cada queda acrescenta um). */
const MAX_REMEMBERED = 10;

/** Relógio monotônico em ms: ajuste de hora do sistema não afeta a conta. */
const monotonicNow = () => Number(process.hrtime.bigint() / 1000000n);

class AcppReportWorkerLock {
    /**
     * @param {object} deps
     * @param {{ getConnection(): Promise<object> }} deps.pool pool mysql2/promise
     * @param {string} deps.name nome do `GET_LOCK`
     * @param {{ warn: Function }} [deps.logger]
     * @param {string} [deps.tag] prefixo dos logs
     * @param {number} [deps.killWaitSeconds] espera do `GET_LOCK` depois do KILL
     * @param {() => number} [deps.now] relógio em ms (teste)
     */
    constructor({ pool, name, logger = console, tag = '[acpp:report]', killWaitSeconds = 5, now = monotonicNow }) {
        this.pool = pool;
        this.name = name;
        this.logger = logger;
        this.tag = tag;
        this.killWaitSeconds = killWaitSeconds;
        this.now = now;
        /** @type {{ conn: object, id: number, since: number } | null} */
        this.held = null;
        /** Sessões deste processo que podem ter ficado com a trava: id → desde quando (ms). */
        this.lost = new Map();
    }

    /** `CONNECTION_ID()` da sessão que segura a trava agora, ou `null`. */
    get connectionId() {
        return this.held ? this.held.id : null;
    }

    /**
     * Garante a trava.
     * @returns {Promise<{ held: boolean, acquired: boolean }>} `acquired` é
     *   `true` só quando a trava acabou de ser obtida (o worker recupera as
     *   análises órfãs nessa hora).
     */
    async ensure() {
        if (this.held && (await this.stillMine())) return { held: true, acquired: false };
        return this.acquire();
    }

    /** Fecha a conexão da trava (encerramento do processo). */
    release() {
        if (!this.held) return;
        try { this.held.conn.destroy(); } catch { /* já perdida */ }
        this.held = null;
    }

    /** Confere se a conexão guardada ainda segura a trava; se não, a descarta. */
    async stillMine() {
        const { conn, id, since } = this.held;
        try {
            const [[row]] = await conn.query('SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS mine', [this.name]);
            if (Number(row.mine) === 1) return true;
            this.logger.warn(`${this.tag} a sessão ${id} não segura mais a trava; reabrindo.`);
        } catch (error) {
            this.logger.warn(`${this.tag} conexão da trava caiu (${error.message}); reabrindo.`);
        }
        // Fechar aqui é só do lado do Node: se a rede caiu, a sessão continua
        // viva no MySQL com a trava. O id fica guardado para o KILL.
        this.remember(id, since);
        try { conn.destroy(); } catch { /* já perdida */ }
        this.held = null;
        return false;
    }

    /** Pede a trava numa conexão nova; encerra a sessão órfã deste processo se for ela quem a segura. */
    async acquire() {
        const conn = await this.pool.getConnection();
        const attemptAt = this.now();
        try {
            if (await this.tryLock(conn, 0)) return { held: true, acquired: true };

            const holder = await this.holderOf(conn);
            if (holder !== null && this.lost.has(holder)
                && (await this.killOrphan(conn, holder))
                && (await this.tryLock(conn, this.killWaitSeconds))) {
                return { held: true, acquired: true };
            }

            conn.release();
            if (holder === null) {
                this.logger.warn(`${this.tag} a trava foi liberada durante a tentativa; tento no próximo ciclo.`);
            } else if (this.lost.has(holder)) {
                this.logger.warn(`${this.tag} a sessão ${holder} (perdida por este worker) ainda segura a trava; tento de novo no próximo ciclo.`);
            } else {
                this.logger.warn(`${this.tag} outro worker está com a fila (sessão ${holder} do MySQL); aguardando.`);
            }
            return { held: false, acquired: false };
        } catch (error) {
            // A resposta do GET_LOCK pode ter se perdido depois de o MySQL
            // conceder a trava a esta sessão: o id é guardado (a sessão é
            // nossa) e a conexão é fechada em vez de voltar ao pool — assim
            // nada deste processo volta a usá-la e um KILL futuro não atinge
            // conexão em uso.
            if (Number.isSafeInteger(conn.threadId)) this.remember(conn.threadId, attemptAt);
            try { conn.destroy(); } catch { /* já perdida */ }
            throw error;
        }
    }

    /** `GET_LOCK` com espera em segundos; ao obter, a conexão passa a ser a da trava. */
    async tryLock(conn, waitSeconds) {
        const [[row]] = await conn.query('SELECT GET_LOCK(?, ?) AS ok, CONNECTION_ID() AS id', [this.name, waitSeconds]);
        if (Number(row.ok) !== 1) return false;
        // Com a trava nesta sessão, nenhuma das perdidas pode estar com ela.
        this.lost.clear();
        this.held = { conn, id: Number(row.id), since: this.now() };
        return true;
    }

    /** `CONNECTION_ID()` de quem segura a trava, ou `null` se está livre. */
    async holderOf(conn) {
        const [[row]] = await conn.query('SELECT IS_USED_LOCK(?) AS holder', [this.name]);
        return row.holder === null || row.holder === undefined ? null : Number(row.holder);
    }

    /**
     * `KILL` na sessão órfã — só se o id é de uma sessão perdida por este
     * processo e o MySQL não reiniciou desde então.
     * @returns {Promise<boolean>} se vale pedir a trava de novo
     */
    async killOrphan(conn, id) {
        const since = this.lost.get(id);
        if (!(await this.serverUpSince(conn, since))) {
            this.lost.delete(id);
            this.logger.warn(`${this.tag} a sessão ${id} segura a trava, mas o MySQL reiniciou depois que a perdemos (id reaproveitado); não encerro.`);
            return false;
        }
        this.logger.warn(`${this.tag} a sessão ${id} do MySQL é uma conexão perdida deste worker e ainda segura a trava; encerrando com KILL.`);
        try {
            await conn.query('KILL ?', [id]);
        } catch (error) {
            if (error.errno === ER_NO_SUCH_THREAD) return true;
            if (!error.sqlState) throw error; // conexão: quem chamou descarta
            this.logger.warn(`${this.tag} não consegui encerrar a sessão ${id} (${error.message}).`);
            return false;
        }
        return true;
    }

    /** O MySQL está de pé desde `since` (sem reinício no meio)? Na dúvida, não. */
    async serverUpSince(conn, since) {
        try {
            const [rows] = await conn.query("SHOW GLOBAL STATUS LIKE 'Uptime'");
            const uptimeMs = Number(rows?.[0]?.Value) * 1000;
            if (!Number.isFinite(uptimeMs)) return false;
            // `Uptime` é em segundos inteiros; 2s de folga para o arredondamento.
            return uptimeMs + 2000 >= this.now() - since;
        } catch (error) {
            if (!error.sqlState) throw error;
            return false;
        }
    }

    remember(id, since) {
        if (!Number.isSafeInteger(id) || id <= 0) return;
        if (!this.lost.has(id)) this.lost.set(id, since);
        while (this.lost.size > MAX_REMEMBERED) this.lost.delete(this.lost.keys().next().value);
    }
}

module.exports = { AcppReportWorkerLock, ER_NO_SUCH_THREAD };
