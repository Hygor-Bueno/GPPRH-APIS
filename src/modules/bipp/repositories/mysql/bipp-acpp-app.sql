-- =============================================================================
-- BIPP — app ACPP (lucratividade do Consinco) no espaço Comercial
-- Banco: global (poolGlobal). Rodar UMA vez. Pré-requisito: bipp-spaces.sql.
--
-- O dado vem do mart `acpp` (ETL gipp-bipp-etl, pipeline `acpp`): mesmos
-- números da rota /acpp/profitability, até ontem, sem "documentos".
-- Quem entra no espaço: ligar BIPP_SPACE_COMERCIAL ao papel na gestão de acessos.
-- =============================================================================

INSERT IGNORE INTO _permissions (code, description) VALUES
    ('BIPP_SPACE_COMERCIAL', 'BIPP — espaço Comercial (app ACPP, lucratividade)');

INSERT IGNORE INTO bipp_spaces (code, name, description, permission_code) VALUES
    ('COMERCIAL', 'Comercial', 'Venda e lucratividade (Consinco)', 'BIPP_SPACE_COMERCIAL');

INSERT IGNORE INTO bipp_apps (code, name, description, dataset, space_id, sort_order)
SELECT 'acpp', 'ACPP — Lucratividade', 'Venda, custo, impostos e lucratividade (critérios do 16127)', 'acpp', s.id, 20
  FROM bipp_spaces s WHERE s.code = 'COMERCIAL';

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT s.code, s.name, s.permission_code, a.code AS app, a.dataset, a.status
--   FROM bipp_spaces s LEFT JOIN bipp_apps a ON a.space_id = s.id ORDER BY s.code, a.sort_order;

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- DELETE FROM bipp_apps WHERE code = 'acpp';
-- DELETE FROM bipp_spaces WHERE code = 'COMERCIAL';
-- DELETE rp FROM _role_permissions rp JOIN _permissions p ON p.id = rp.permission_id
--  WHERE p.code = 'BIPP_SPACE_COMERCIAL';
-- DELETE FROM _permissions WHERE code = 'BIPP_SPACE_COMERCIAL';
