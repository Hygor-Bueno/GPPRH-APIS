-- ============================================================
-- Permissões do módulo BIPP (BI Peg Pese — substituto do Qlik)
-- Execute uma vez no banco `global` (10.10.10.99)
-- Rotas cobertas (consulta do mart Parquet + administração de espaços):
--   /bipp/gapp/summary, /bipp/apps, /bipp/admin/*
--   (/bipp/health é pública — não usa permissão)
-- ============================================================

INSERT IGNORE INTO `_permissions` (code, description) VALUES
    ('BIPP_USE',    'Módulo BIPP — consultar os apps de BI (substituto do Qlik)'),
    ('BIPP_MANAGE', 'Administração do BIPP — espaços e apps; inclui as consultas');

-- ─────────────────────────────────────────────────────────────────────────────
-- Resumo das permissões por funcionalidade:
--
--  BIPP_USE     → leitor geral: vê TODOS os apps ativos
--  BIPP_MANAGE  → tudo do módulo, inclusive administrar espaços e apps
--
--  ⚠️ Para dar acesso a UM espaço, use a permissão BIPP_SPACE_<CODE> do espaço
--     (bipp-spaces.sql). BIPP_USE é para quem deve ver tudo.
--
--  Observação: SYSTEM_OWNER continua com bypass total (permission.middleware).
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── Vínculo com papéis ───────────────────────────────────────────────────────
-- Papéis administrativos recebem BIPP_MANAGE + BIPP_USE.
INSERT IGNORE INTO `_role_permissions` (role_id, permission_id)
SELECT r.id, p.id
  FROM `_roles` r
 CROSS JOIN `_permissions` p
 WHERE r.name IN ('SYSTEM_OWNER', 'ADMIN')
   AND p.code IN ('BIPP_USE', 'BIPP_MANAGE');

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT r.name AS papel, p.code AS permissao
--   FROM `_role_permissions` rp
--   JOIN `_roles`       r ON r.id = rp.role_id
--   JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code IN ('BIPP_USE', 'BIPP_MANAGE')
--  ORDER BY r.name, p.code;

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- DELETE rp FROM `_role_permissions` rp
--   JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code IN ('BIPP_USE', 'BIPP_MANAGE');
-- DELETE FROM `_permissions` WHERE code IN ('BIPP_USE', 'BIPP_MANAGE');
