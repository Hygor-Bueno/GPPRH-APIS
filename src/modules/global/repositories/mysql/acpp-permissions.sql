-- ============================================================
-- Permissões do módulo ACPP (Análise Comercial Peg Pese)
-- Execute uma vez no banco `global` (10.10.10.99)
-- Rotas cobertas (todas GET, somente leitura no Consinco):
--   /api/v1/global/acpp/stores
--   /api/v1/global/acpp/products            (?q=)
--   /api/v1/global/acpp/categories          (?q=)
--   /api/v1/global/acpp/buyers
--   /api/v1/global/acpp/suppliers           (?q=)
--   /api/v1/global/acpp/profitability
--   /api/v1/global/acpp/products/:plu/price
--   /api/v1/global/acpp/products/:plu/competitors
--   /api/v1/global/acpp/stock
-- ============================================================

INSERT IGNORE INTO `_permissions` (code, description) VALUES
    ('ACPP_USE',    'Módulo ACPP — consultar venda, lucratividade, preço/margem, concorrência e estoque no Consinco'),
    ('ACPP_MANAGE', 'Administração total do ACPP — inclui as consultas e futuras operações do módulo');

-- ─────────────────────────────────────────────────────────────────────────────
-- Resumo das permissões por funcionalidade:
--
--  ACPP_USE     → todas as rotas /acpp (leitura)
--  ACPP_MANAGE  → tudo do módulo (hoje equivale a ACPP_USE)
--
--  ⚠️ Quem tem ACPP_USE vê lucratividade de TODOS os compradores, lojas e
--     fornecedores (decisão de 2026-12-08). Dê só para o comercial.
--
--  Observação: SYSTEM_OWNER continua com bypass total (permission.middleware).
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── Vínculo com papéis ───────────────────────────────────────────────────────
-- Papéis administrativos recebem ACPP_MANAGE + ACPP_USE.
-- Ajuste a lista de `r.name` conforme os papéis existentes no ambiente.
-- Diferente do BPPP, NÃO herda de EPP_USE: margem e lucratividade são
-- informação do comercial, não de toda loja.
INSERT IGNORE INTO `_role_permissions` (role_id, permission_id)
SELECT r.id, p.id
  FROM `_roles` r
 CROSS JOIN `_permissions` p
 WHERE r.name IN ('SYSTEM_OWNER', 'ADMIN')
   AND p.code IN ('ACPP_USE', 'ACPP_MANAGE');

-- Para liberar o comercial, vincule ACPP_USE ao papel deles (ajuste o nome):
--
-- INSERT IGNORE INTO `_role_permissions` (role_id, permission_id)
-- SELECT r.id, p.id
--   FROM `_roles` r
--   JOIN `_permissions` p ON p.code = 'ACPP_USE'
--  WHERE r.name IN ('COMERCIAL');

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- Quais papéis ficaram com as permissões do ACPP:
--
-- SELECT r.name AS papel, p.code AS permissao
--   FROM `_role_permissions` rp
--   JOIN `_roles`       r ON r.id = rp.role_id
--   JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code IN ('ACPP_USE', 'ACPP_MANAGE')
--  ORDER BY r.name, p.code;
--
-- Quais usuários passaram a ter acesso (via papéis):
--
-- SELECT DISTINCT u.id, u.name, p.code
--   FROM `_user_roles`       ur
--   JOIN `_user`             u  ON u.id  = ur.user_id
--   JOIN `_role_permissions` rp ON rp.role_id = ur.role_id
--   JOIN `_permissions`      p  ON p.id  = rp.permission_id
--  WHERE p.code IN ('ACPP_USE', 'ACPP_MANAGE')
--  ORDER BY u.name;

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- DELETE rp FROM `_role_permissions` rp
--   JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code IN ('ACPP_USE', 'ACPP_MANAGE');
-- DELETE FROM `_permissions` WHERE code IN ('ACPP_USE', 'ACPP_MANAGE');
