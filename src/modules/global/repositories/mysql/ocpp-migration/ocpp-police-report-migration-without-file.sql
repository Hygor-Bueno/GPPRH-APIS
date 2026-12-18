-- =============================================================================
-- OCPP — Registro SEM B.O. em arquivo na migração dos B.O.s
--
-- Na revisão da migração (e SÓ nela) a linha pode ser marcada "Sem PDF": o
-- registro não tem o documento e o B.O. migra sem ele. O PDF pode ser anexado
-- depois na edição do B.O. O lançamento normal NÃO muda (PDF obrigatório).
--
-- ⚠ Antes do passo 1, confira o tipo atual da coluna e mantenha-o (só muda o NULL):
--     SHOW COLUMNS FROM ocpp_police_reports LIKE 'file_id_fk';
-- Se houver FOREIGN KEY para _files, ela continua valendo (NULL é aceito).
-- =============================================================================

-- 1) B.O.: PDF passa a aceitar NULL.
ALTER TABLE ocpp_police_reports
    MODIFY file_id_fk INT UNSIGNED NULL;

-- 2) Tabela intermediária da migração.
ALTER TABLE ocpp_police_report_migration
    ADD COLUMN without_file TINYINT(1) NOT NULL DEFAULT 0
        COMMENT '1 = registro sem B.O. em arquivo: migra sem PDF' AFTER file_id_fk;
