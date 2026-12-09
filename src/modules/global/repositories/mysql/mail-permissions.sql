-- ============================================================
-- Permissões do envio de e-mail
-- Execute uma vez no banco `global` (10.10.10.99)
-- Rotas cobertas:
--   GET  /api/v1/global/mail/settings     (MAIL_SEND)
--   POST /api/v1/global/mail              (MAIL_SEND)  enfileira
--   GET  /api/v1/global/mail              (MAIL_SEND)  os próprios; MAIL_MANAGE vê todos
--   GET  /api/v1/global/mail/:id          (MAIL_SEND)  o próprio; MAIL_MANAGE qualquer um
--   POST /api/v1/global/mail/:id/cancel   (MAIL_SEND)  o próprio; MAIL_MANAGE qualquer um
-- ============================================================

INSERT IGNORE INTO `_permissions` (code, description) VALUES
    ('MAIL_SEND',   'E-mail — enviar e-mail pelo sistema e acompanhar os próprios envios'),
    ('MAIL_MANAGE', 'E-mail — ver e cancelar os envios de todos (inclui MAIL_SEND)');

-- ─────────────────────────────────────────────────────────────────────────────
--  ⚠️ O e-mail sai com o remetente da EMPRESA (MAIL_FROM). Dê MAIL_SEND só
--     a quem precisa: é uma forma de falar em nome da empresa para fora.
--
--  Observação: SYSTEM_OWNER continua com bypass total (permission.middleware).
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── Vínculo com papéis ───────────────────────────────────────────────────────
-- ⚠️ Este seed NÃO liga a nenhum papel. A versão anterior ligava a papéis
--    chamados 'SYSTEM_OWNER' e 'ADMIN', que não existem neste banco (o papel
--    administrativo é SUPER_ADMIN): rodou sem erro e gravou 0 linhas
--    (constatado em 09/12/2026). Dar as permissões pela tela de Gestão de
--    Acessos (fica registrado e passa pela revisão), junto com o acesso à
--    aplicação 49 "E-mail", que é o que faz o item aparecer no menu.

-- Para liberar outro papel (ajuste o nome):
--
-- INSERT IGNORE INTO `_role_permissions` (role_id, permission_id)
-- SELECT r.id, p.id
--   FROM `_roles` r
--   JOIN `_permissions` p ON p.code = 'MAIL_SEND'
--  WHERE r.name IN ('NOME_DO_PAPEL');

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT r.name AS papel, p.code AS permissao
--   FROM `_role_permissions` rp
--   JOIN `_roles`       r ON r.id = rp.role_id
--   JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code IN ('MAIL_SEND', 'MAIL_MANAGE')
--  ORDER BY r.name, p.code;

-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- DELETE rp FROM `_role_permissions` rp
--   JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code IN ('MAIL_SEND', 'MAIL_MANAGE');
-- DELETE FROM `_permissions` WHERE code IN ('MAIL_SEND', 'MAIL_MANAGE');
