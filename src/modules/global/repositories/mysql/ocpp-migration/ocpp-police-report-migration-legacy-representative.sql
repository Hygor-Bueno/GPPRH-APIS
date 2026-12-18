-- =============================================================================
-- OCPP — Representante do GIPP ANTIGO e "não encontrado" na migração dos B.O.s
--
-- Na migração (e SÓ nela) o representante pode ser:
--   * colaborador do Protheus (como sempre);
--   * só do cadastro do GIPP antigo (GIPP.rh_dados) — o B.O. guarda o código e
--     o nome do antigo, filial/matrícula ficam NULL;
--   * "não encontrado" — o B.O. migra sem representante, que se informa depois
--     na edição do B.O. (colaborador do Protheus, como no lançamento normal).
-- O lançamento normal NÃO muda: a API continua exigindo filial + matrícula.
--
-- O usuário do poolGlobal precisa ler o cadastro antigo (como já lê GIPP.gbo):
--   GRANT SELECT ON GIPP.rh_dados      TO '<usuario_da_api>'@'%';
--   GRANT SELECT ON GIPP.rh_documentos TO '<usuario_da_api>'@'%';
--
-- ⚠ Antes do passo 1, confira o tipo atual das duas colunas e mantenha-o
--   (só muda o NULL):
--     SHOW COLUMNS FROM ocpp_police_reports LIKE 'representative%';
-- =============================================================================

-- 1) B.O.: representante passa a aceitar NULL + colunas do GIPP antigo.
ALTER TABLE ocpp_police_reports
    MODIFY representative_branch_code VARCHAR(10) NULL,
    MODIFY representative_mat         VARCHAR(10) NULL,
    ADD COLUMN representative_legacy_code INT          NULL COMMENT 'GIPP.rh_dados.codigo — só B.O. migrado com representante fora do Protheus' AFTER representative_mat,
    ADD COLUMN representative_legacy_name VARCHAR(100) NULL COMMENT 'GIPP.rh_dados.nome — idem' AFTER representative_legacy_code;

-- 2) Tabela intermediária da migração.
ALTER TABLE ocpp_police_report_migration
    MODIFY representative_source ENUM('cpf','list','name','manual','legacy','not_found') NULL
        COMMENT 'list = lista de gestores; legacy = achado no GIPP antigo; not_found = migra sem representante',
    ADD COLUMN representative_legacy_code INT NULL COMMENT 'GIPP.rh_dados.codigo' AFTER representative_source;

-- Desfazer a migração não exige voltar o passo 1: B.O. com representante NULL
-- ou do GIPP antigo continua válido (o nome aparece como "GIPP antigo").
