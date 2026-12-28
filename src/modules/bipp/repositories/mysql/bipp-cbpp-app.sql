-- =============================================================================
-- BIPP — app CBPP (apuração da CBS, Consinco) no espaço Fiscal + a carga dele
-- Banco: global (poolGlobal). Rodar UMA vez, uma instrução por vez.
-- Pré-requisitos: bipp-spaces.sql e bipp-loads.sql.
--
-- A carga entra DESLIGADA (enabled = 0): ligar na tela "Cargas" depois que a
-- imagem nova do ETL (com o pipeline `cbpp`) estiver no servidor.
-- Quem entra no espaço: ligar BIPP_SPACE_FISCAL ao papel na gestão de acessos.
-- =============================================================================

INSERT IGNORE INTO _permissions (code, description) VALUES
    ('BIPP_SPACE_FISCAL', 'BIPP — espaço Fiscal (app CBPP, apuração da CBS)');

INSERT IGNORE INTO bipp_spaces (code, name, description, permission_code) VALUES
    ('FISCAL', 'Fiscal', 'Apuração da CBS e inconsistências (Consinco)', 'BIPP_SPACE_FISCAL');

INSERT IGNORE INTO bipp_apps (code, name, description, dataset, space_id, sort_order)
SELECT 'cbpp', 'CBPP — Apuração da CBS', 'Entradas, saídas e inconsistências da CBS na Consinco', 'cbpp', s.id, 30
  FROM bipp_spaces s WHERE s.code = 'FISCAL';

INSERT IGNORE INTO bipp_loads (code, name, source, enabled, run_at, refresh_days, sort_order) VALUES
    ('cbpp', 'CBPP — Apuração da CBS', 'Oracle Consinco (notas e cupons)', 0, '04:00', 10, 30);

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT s.code, s.name, s.permission_code, a.code AS app, a.dataset, a.status
--   FROM bipp_spaces s LEFT JOIN bipp_apps a ON a.space_id = s.id ORDER BY s.code, a.sort_order;
-- SELECT code, enabled, run_at, refresh_days FROM bipp_loads ORDER BY sort_order;

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- DELETE FROM bipp_loads WHERE code = 'cbpp';
-- DELETE FROM bipp_apps WHERE code = 'cbpp';
-- DELETE FROM bipp_spaces WHERE code = 'FISCAL';
-- DELETE rp FROM _role_permissions rp JOIN _permissions p ON p.id = rp.permission_id
--  WHERE p.code = 'BIPP_SPACE_FISCAL';
-- DELETE FROM _permissions WHERE code = 'BIPP_SPACE_FISCAL';
