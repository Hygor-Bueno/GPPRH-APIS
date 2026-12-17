-- =============================================================================
-- BIPP — cargas do ETL configuradas pela tela "Cargas" do BI
-- Banco: global (poolGlobal). Rodar UMA vez, uma instrução por vez.
--
-- Quem escreve o quê:
--   - a API (tela, BIPP_MANAGE): liga/desliga, horário e janela de cada carga;
--     pede "rodar agora" (linha 'queued' em bipp_load_runs) e cancela pedido
--     que ainda não começou;
--   - o agendador do ETL (container bipp-etl-agent no 192): lê a configuração,
--     roda a carga na hora certa ou quando pedida, grava status, linhas e LOG
--     de cada execução, e dá sinal de vida em bipp_load_agent.
-- A API NUNCA mexe no Docker do servidor: só grava aqui.
--
-- Horários: tudo no relógio do MySQL (NOW()); run_at é a hora do dia nesse
-- relógio. A API e o agendador comparam sempre com o NOW() do banco.
-- =============================================================================

CREATE TABLE IF NOT EXISTS bipp_loads (
    code          VARCHAR(40)  NOT NULL COMMENT 'pipeline do ETL (gapp, acpp)',
    name          VARCHAR(100) NOT NULL,
    source        VARCHAR(100) NOT NULL COMMENT 'só texto, para a tela',
    enabled       TINYINT(1)   NOT NULL DEFAULT 1,
    run_at        CHAR(5)      NOT NULL COMMENT 'HH:MM, todo dia',
    refresh_days  SMALLINT     NULL COMMENT 'janela de regravação; NULL = carga completa toda vez',
    sort_order    INT          NOT NULL DEFAULT 0,
    updated_by    INT          NULL,
    updated_at    DATETIME     NULL,
    PRIMARY KEY (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bipp_load_runs (
    id             BIGINT       NOT NULL AUTO_INCREMENT,
    load_code      VARCHAR(40)  NOT NULL,
    trigger_type   ENUM('schedule', 'manual') NOT NULL,
    status         ENUM('queued', 'running', 'ok', 'error', 'interrupted', 'cancelled') NOT NULL,
    requested_by   INT          NULL COMMENT 'usuário que pediu (manual)',
    requested_at   DATETIME     NOT NULL,
    started_at     DATETIME     NULL,
    finished_at    DATETIME     NULL,
    rows_json      TEXT         NULL COMMENT 'linhas por tabela do mart (manifesto)',
    error_message  VARCHAR(1000) NULL,
    log_text       MEDIUMTEXT   NULL COMMENT 'saída da carga (o fim, se for grande)',
    PRIMARY KEY (id),
    KEY idx_bipp_load_runs_load (load_code, requested_at),
    KEY idx_bipp_load_runs_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bipp_load_agent (
    id         TINYINT     NOT NULL,
    last_seen  DATETIME    NOT NULL,
    host       VARCHAR(100) NULL,
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- As duas cargas de hoje, nos horários dos timers que elas substituem.
INSERT IGNORE INTO bipp_loads (code, name, source, enabled, run_at, refresh_days, sort_order) VALUES
    ('gapp', 'GAPP — Gestão de Ativos', 'MySQL global (tabelas gapp_*)', 1, '03:00', NULL, 10),
    ('acpp', 'ACPP — Lucratividade',    'Oracle Consinco (DW)',          1, '05:00', 30,   20);

-- O usuário do ETL (no 192) lê a configuração e grava as execuções. Só isso.
-- Ajuste o nome do banco se não for `global`.
GRANT SELECT                 ON global.bipp_loads      TO 'bipp_etl'@'192.168.0.99';
GRANT SELECT, INSERT, UPDATE ON global.bipp_load_runs  TO 'bipp_etl'@'192.168.0.99';
GRANT SELECT, INSERT, UPDATE ON global.bipp_load_agent TO 'bipp_etl'@'192.168.0.99';

-- ─── Só no dia da troca (timers do systemd → agendador) ──────────────────────
-- Sem isto, o agendador, ao subir, vê que o horário de hoje já passou sem
-- execução registrada e roda as duas cargas de novo na hora. Este registro diz
-- a verdade (hoje quem rodou foi o timer antigo) e conta como "hoje já foi".
-- INSERT INTO bipp_load_runs (load_code, trigger_type, status, requested_at, finished_at, error_message)
-- SELECT code, 'schedule', 'cancelled', NOW(), NOW(), 'Hoje já rodou pelo timer antigo do systemd (troca para o agendador).'
--   FROM bipp_loads;

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT code, enabled, run_at, refresh_days FROM bipp_loads ORDER BY sort_order;
-- SHOW GRANTS FOR 'bipp_etl'@'192.168.0.99';

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- REVOKE SELECT ON global.bipp_loads FROM 'bipp_etl'@'192.168.0.99';
-- REVOKE SELECT, INSERT, UPDATE ON global.bipp_load_runs FROM 'bipp_etl'@'192.168.0.99';
-- REVOKE SELECT, INSERT, UPDATE ON global.bipp_load_agent FROM 'bipp_etl'@'192.168.0.99';
-- DROP TABLE IF EXISTS bipp_load_agent;
-- DROP TABLE IF EXISTS bipp_load_runs;
-- DROP TABLE IF EXISTS bipp_loads;
