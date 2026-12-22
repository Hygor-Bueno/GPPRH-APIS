-- =============================================================================
-- OCPP — B.O. sem PDF e representante do GIPP ANTIGO (B.O.s migrados)
--
-- B.O.s vindos da migração podem:
--   * não ter PDF (registro sem documento) — anexa-se depois na edição;
--   * ter o representante só no cadastro do GIPP antigo (GIPP.rh_dados): o
--     B.O. guarda o código e o NOME de lá, e as telas mostram esse nome;
--   * não ter representante (não encontrado) — informa-se depois na edição.
-- O LANÇAMENTO de B.O. não muda: PDF e colaborador do Protheus obrigatórios.
--
-- ⚠ Rode ANTES de subir a API (as listas de B.O. passam a ler
--   representative_legacy_name). Se as colunas já existem (rodou os SQLs da
--   migração neste banco), pule.
-- ⚠ Confira o tipo atual das três colunas e mantenha-o (só muda o NULL):
--     SHOW COLUMNS FROM ocpp_police_reports WHERE Field IN ('file_id_fk', 'representative_branch_code', 'representative_mat');
-- =============================================================================

ALTER TABLE ocpp_police_reports
    MODIFY file_id_fk                 INT UNSIGNED NULL,
    MODIFY representative_branch_code VARCHAR(10)  NULL,
    MODIFY representative_mat         VARCHAR(10)  NULL,
    ADD COLUMN representative_legacy_code INT          NULL COMMENT 'GIPP.rh_dados.codigo — só B.O. migrado com representante fora do Protheus' AFTER representative_mat,
    ADD COLUMN representative_legacy_name VARCHAR(100) NULL COMMENT 'GIPP.rh_dados.nome — idem' AFTER representative_legacy_code;
