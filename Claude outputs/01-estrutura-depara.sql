-- =============================================================================
-- GAPP → Protheus | Passo 1: estrutura do DE-PARA          (MySQL, banco global)
-- =============================================================================
-- Só CRIA tabelas novas (prefixo gapp_map_). Não altera nenhuma tabela, procedure
-- ou coluna existente. Pode ser rodado mais de uma vez (IF NOT EXISTS).
--
-- Ordem dos scripts:
--   01-estrutura-depara.sql      (este)            → MySQL
--   02-extracao-protheus.sql                       → SQL Server / TMPPRD12 (só SELECT)
--      └ a saída dele é colada e executada no MySQL (carga das referências)
--   03-sugestao-depara.sql                         → MySQL (preenche o que dá automático)
--   04-pendencias-depara.sql                       → MySQL (relatório, só SELECT)
--
-- Códigos do Protheus são VARCHAR com zeros à esquerda ('02', '0201'). Nunca número.
-- =============================================================================

USE global;

-- -----------------------------------------------------------------------------
-- Referências do Protheus (cópia de leitura, recarregável pelo script 02)
-- -----------------------------------------------------------------------------

-- SYS_COMPANY: uma linha por filial.
CREATE TABLE IF NOT EXISTS gapp_map_protheus_branch (
    company_code   VARCHAR(12)  NOT NULL,
    company_name   VARCHAR(100) NULL,
    branch_code    VARCHAR(12)  NOT NULL,
    branch_name    VARCHAR(100) NULL,
    cnpj           VARCHAR(14)  NULL COMMENT 'só dígitos',
    loaded_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (branch_code),
    KEY ix_gmpb_company (company_code),
    KEY ix_gmpb_cnpj (cnpj)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='DE-PARA GAPP→Protheus: filiais (SYS_COMPANY)';

-- CTTxx0: centro de custo é por EMPRESA (a tabela é por empresa). O mesmo
-- CTT_CUSTO pode estar repetido por CTT_FILIAL; aqui fica uma linha por código,
-- como já faz o backend (TOP 1 ... ORDER BY CTT_FILIAL).
CREATE TABLE IF NOT EXISTS gapp_map_protheus_cost_center (
    company_code      VARCHAR(12)  NOT NULL,
    cost_center_code  VARCHAR(20)  NOT NULL,
    cost_center_name  VARCHAR(100) NULL,
    cost_center_class CHAR(1)      NULL COMMENT 'CTT_CLASSE: 1 = sintético, 2 = analítico',
    is_blocked        TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'CTT_BLOQ = 1',
    loaded_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (company_code, cost_center_code),
    KEY ix_gmpcc_name (company_code, cost_center_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='DE-PARA GAPP→Protheus: centros de custo (CTTxx0)';

-- -----------------------------------------------------------------------------
-- Tabelas DE-PARA (uma por cadastro manual do GAPP)
--
-- match_method: como a linha foi preenchida
--   CNPJ / ACCESS_CODE → automático e determinístico (nasce confirmed = 1)
--   NAME               → sugestão por nome igual   (nasce confirmed = 0)
--   MANUAL             → preenchido por uma pessoa  (marcar confirmed = 1)
--   NULL               → ainda sem correspondência
-- O script 03 nunca sobrescreve linha confirmada nem MANUAL.
-- -----------------------------------------------------------------------------

-- gapp_units → filial.  Usado por gapp_active.units_id_fk (loja que COMPROU)
-- e gapp_movimentation.unit_id_fk (destino da movimentação interna).
CREATE TABLE IF NOT EXISTS gapp_map_unit (
    unit_id        INT          NOT NULL,
    company_code   VARCHAR(12)  NULL,
    branch_code    VARCHAR(12)  NULL,
    match_method   ENUM('CNPJ','NAME','MANUAL') NULL,
    confirmed      TINYINT(1)   NOT NULL DEFAULT 0,
    notes          VARCHAR(255) NULL,
    updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (unit_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='DE-PARA gapp_units → filial Protheus';

-- gapp_departaments → filial + centro de custo.
-- Usado por gapp_active.used_in (onde o ativo ESTÁ) e pela auditoria em
-- andamento (gapp_active_audit_temp.transfer_*_dep_id_fk).
-- A filial nasce herdada da unidade do setor; pode ser corrigida à mão.
CREATE TABLE IF NOT EXISTS gapp_map_department (
    dep_id            INT          NOT NULL,
    company_code      VARCHAR(12)  NULL,
    branch_code       VARCHAR(12)  NULL,
    cost_center_code  VARCHAR(20)  NULL,
    match_method      ENUM('NAME','MANUAL') NULL,
    confirmed         TINYINT(1)   NOT NULL DEFAULT 0,
    notes             VARCHAR(255) NULL,
    updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (dep_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='DE-PARA gapp_departaments → filial + CC Protheus';

-- gapp_subdepartament → filial + centro de custo.
-- Usado por gapp_movimentation.sub_dep_id_fk (destino da movimentação interna).
CREATE TABLE IF NOT EXISTS gapp_map_subdepartment (
    sub_dep_id        INT          NOT NULL,
    company_code      VARCHAR(12)  NULL,
    branch_code       VARCHAR(12)  NULL,
    cost_center_code  VARCHAR(20)  NULL,
    match_method      ENUM('NAME','MANUAL') NULL,
    confirmed         TINYINT(1)   NOT NULL DEFAULT 0,
    notes             VARCHAR(255) NULL,
    updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (sub_dep_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='DE-PARA gapp_subdepartament → filial + CC Protheus';

-- gapp_user → _user.  Hoje gapp_active.user_id_fk e gapp_movimentation.user_id_fk
-- guardam gapp_user.user_id de QUEM GRAVOU (o use-case preenche com o usuário
-- logado). O vínculo com o sistema é gapp_user.access_code = _user.id.
CREATE TABLE IF NOT EXISTS gapp_map_user (
    gapp_user_id    INT          NOT NULL,
    system_user_id  INT          NULL COMMENT '_user.id',
    match_method    ENUM('ACCESS_CODE','NAME','MANUAL') NULL,
    confirmed       TINYINT(1)   NOT NULL DEFAULT 0,
    notes           VARCHAR(255) NULL,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (gapp_user_id),
    KEY ix_gmu_system_user (system_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='DE-PARA gapp_user → _user';

-- Para desfazer TUDO deste passo (nada mais depende destas tabelas):
-- DROP TABLE IF EXISTS gapp_map_user, gapp_map_subdepartment, gapp_map_department,
--                      gapp_map_unit, gapp_map_protheus_cost_center, gapp_map_protheus_branch;
