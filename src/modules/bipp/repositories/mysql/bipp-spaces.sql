-- =============================================================================
-- BIPP — espaços e apps (quem vê qual app, como os espaços do Qlik)
-- Banco: global (poolGlobal). Rodar UMA vez antes do deploy da fase 3.
-- Pré-requisito: bipp-permissions.sql (BIPP_USE / BIPP_MANAGE).
--
-- ─── O modelo (decisão de 2026-12-15) ────────────────────────────────────────
-- Cada ESPAÇO é uma PERMISSÃO central (`BIPP_SPACE_<CODE>` em `_permissions`).
-- Quem entra no espaço é decidido na gestão de acessos de sempre: ligar a
-- permissão do espaço ao papel da pessoa. NÃO existe tabela de membros do BIPP
-- — o MIEPP teve uma (`miepp_users`) e ela foi removida em 15/09/2026 porque
-- dois lugares de concessão discordavam (13 pessoas com menu e 403 em tudo).
--
-- O espaço só decide QUAIS APPS a pessoa vê; não recorta dado dentro do app.
--
-- | Permissão          | Vê                                              |
-- |--------------------|-------------------------------------------------|
-- | BIPP_SPACE_<CODE>  | os apps ativos daquele espaço (se ele estiver ativo) |
-- | BIPP_USE           | todos os apps ativos (leitor geral)             |
-- | BIPP_MANAGE        | tudo, inclusive inativos, e administra espaços  |
--
-- Um app pertence a UM espaço (como no Qlik). `dataset` é a pasta do mart
-- (`/data/mart/<dataset>`) — o ETL é quem cria; app novo entra por seed aqui.
-- =============================================================================

CREATE TABLE IF NOT EXISTS bipp_spaces (
    id               INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    code             VARCHAR(30)   NOT NULL COMMENT 'ATIVOS, COMERCIAL... (maiúsculas)',
    name             VARCHAR(100)  NOT NULL,
    description      VARCHAR(500)  NULL,
    permission_code  VARCHAR(100)  NOT NULL COMMENT '_permissions.code que libera o espaço',
    status           ENUM('active','inactive') NOT NULL DEFAULT 'active',
    created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_bipp_spaces_code (code),
    UNIQUE KEY uq_bipp_spaces_permission (permission_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bipp_apps (
    id           INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    code         VARCHAR(40)   NOT NULL COMMENT 'gapp... (rota /bipp/<code>)',
    name         VARCHAR(100)  NOT NULL,
    description  VARCHAR(500)  NULL,
    dataset      VARCHAR(40)   NOT NULL COMMENT 'pasta do mart: /data/mart/<dataset>',
    space_id     INT UNSIGNED  NULL COMMENT 'NULL = sem espaço (só BIPP_USE/BIPP_MANAGE veem)',
    status       ENUM('active','inactive') NOT NULL DEFAULT 'active',
    sort_order   INT           NOT NULL DEFAULT 0,
    created_at   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_bipp_apps_code (code),
    KEY idx_bipp_apps_space (space_id),
    CONSTRAINT fk_bipp_apps_space FOREIGN KEY (space_id) REFERENCES bipp_spaces (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ─── Seed: o piloto (GAPP no espaço Gestão de Ativos) ────────────────────────
INSERT IGNORE INTO _permissions (code, description) VALUES
    ('BIPP_SPACE_ATIVOS', 'BIPP — espaço Gestão de Ativos (app GAPP)');

INSERT IGNORE INTO bipp_spaces (code, name, description, permission_code) VALUES
    ('ATIVOS', 'Gestão de Ativos', 'Ativos, despesas, combustível, manutenção e multas', 'BIPP_SPACE_ATIVOS');

INSERT IGNORE INTO bipp_apps (code, name, description, dataset, space_id, sort_order)
SELECT 'gapp', 'GAPP — Gestão de Ativos', 'Substitui o app GAPP do Qlik', 'gapp', s.id, 10
  FROM bipp_spaces s WHERE s.code = 'ATIVOS';

-- Para liberar o espaço a quem usa o GAPP, ligue a permissão ao papel (ajuste o nome):
--
-- INSERT IGNORE INTO _role_permissions (role_id, permission_id)
-- SELECT r.id, p.id FROM _roles r JOIN _permissions p ON p.code = 'BIPP_SPACE_ATIVOS'
--  WHERE r.name IN ('NOME_DO_PAPEL');

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT s.code, s.name, s.permission_code, s.status, a.code AS app, a.status AS app_status
--   FROM bipp_spaces s LEFT JOIN bipp_apps a ON a.space_id = s.id ORDER BY s.code, a.sort_order;

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- DROP TABLE IF EXISTS bipp_apps;
-- DROP TABLE IF EXISTS bipp_spaces;
-- DELETE rp FROM _role_permissions rp JOIN _permissions p ON p.id = rp.permission_id
--  WHERE p.code LIKE 'BIPP\_SPACE\_%';
-- DELETE FROM _permissions WHERE code LIKE 'BIPP\_SPACE\_%';
