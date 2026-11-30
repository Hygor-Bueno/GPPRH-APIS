-- =============================================================================
-- GAPP → Protheus | Passo 1: extração das referências    (SQL SERVER, TMPPRD12)
-- =============================================================================
-- Só SELECT. Roda com o usuário do Protheus (o mesmo do pool config/protheus).
--
-- A saída é UMA coluna (mysql_sql) com comandos MySQL prontos:
--   1. no SSMS: Ctrl+T (Results to Text) ou copiar a coluna inteira do grid;
--   2. colar no MySQL (banco global) e executar.
-- Começa apagando a carga anterior, então pode ser repetido quando o Protheus mudar.
--
-- Empresas: mesma lista de COMPANY_TABLES em
-- src/modules/protheus/repositories/cost-center.queries.js (01,02,03,06,07,08,09;
-- não existem 04 e 05). Se entrar empresa nova, acrescentar no bloco CC abaixo.
-- =============================================================================

SET NOCOUNT ON;

WITH
-- Aspas e barra invertida escapadas para literal MySQL
BR AS (
    SELECT
        REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(M0_CODIGO, ''))), '\', '\\'), '''', '''''') AS company_code,
        REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(M0_NOME, ''))),   '\', '\\'), '''', '''''') AS company_name,
        REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(M0_CODFIL, ''))), '\', '\\'), '''', '''''') AS branch_code,
        REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(M0_FILIAL, ''))), '\', '\\'), '''', '''''') AS branch_name,
        REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(M0_CGC, ''))), '.', ''), '/', ''), '-', '') AS cnpj
    FROM TMPPRD12.dbo.SYS_COMPANY
    WHERE D_E_L_E_T_ <> '*'
),
CC_ALL AS (
              SELECT '01' AS company_code, CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT010 WHERE D_E_L_E_T_ <> '*'
    UNION ALL SELECT '02', CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT020 WHERE D_E_L_E_T_ <> '*'
    UNION ALL SELECT '03', CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT030 WHERE D_E_L_E_T_ <> '*'
    UNION ALL SELECT '06', CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT060 WHERE D_E_L_E_T_ <> '*'
    UNION ALL SELECT '07', CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT070 WHERE D_E_L_E_T_ <> '*'
    UNION ALL SELECT '08', CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT080 WHERE D_E_L_E_T_ <> '*'
    UNION ALL SELECT '09', CTT_FILIAL, CTT_CUSTO, CTT_DESC01, CTT_CLASSE, CTT_BLOQ FROM TMPPRD12.dbo.CTT090 WHERE D_E_L_E_T_ <> '*'
),
-- Uma linha por (empresa, código), igual ao backend: TOP 1 ... ORDER BY CTT_FILIAL
CC AS (
    SELECT
        company_code,
        REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(CTT_CUSTO, ''))),  '\', '\\'), '''', '''''') AS cost_center_code,
        REPLACE(REPLACE(LTRIM(RTRIM(ISNULL(CTT_DESC01, ''))), '\', '\\'), '''', '''''') AS cost_center_name,
        LTRIM(RTRIM(ISNULL(CTT_CLASSE, ''))) AS cost_center_class,
        CASE WHEN LTRIM(RTRIM(ISNULL(CTT_BLOQ, ''))) = '1' THEN 1 ELSE 0 END AS is_blocked,
        ROW_NUMBER() OVER (PARTITION BY company_code, LTRIM(RTRIM(ISNULL(CTT_CUSTO, ''))) ORDER BY CTT_FILIAL) AS rn
    FROM CC_ALL
    WHERE LTRIM(RTRIM(ISNULL(CTT_CUSTO, ''))) <> ''
),
OUT_ROWS AS (
    SELECT 0 AS ord, CAST('USE global;' AS NVARCHAR(MAX)) AS mysql_sql
    UNION ALL SELECT 1, N'DELETE FROM gapp_map_protheus_branch;'
    UNION ALL SELECT 2, N'DELETE FROM gapp_map_protheus_cost_center;'
    UNION ALL
    SELECT 3,
        N'INSERT INTO gapp_map_protheus_branch (company_code, company_name, branch_code, branch_name, cnpj) VALUES ('''
        + company_code + N''', ''' + company_name + N''', ''' + branch_code + N''', ''' + branch_name + N''', '
        + CASE WHEN cnpj = '' THEN N'NULL' ELSE N'''' + cnpj + N'''' END + N');'
    FROM BR
    UNION ALL
    SELECT 4,
        N'INSERT INTO gapp_map_protheus_cost_center (company_code, cost_center_code, cost_center_name, cost_center_class, is_blocked) VALUES ('''
        + company_code + N''', ''' + cost_center_code + N''', ''' + cost_center_name + N''', '
        + CASE WHEN cost_center_class = '' THEN N'NULL' ELSE N'''' + cost_center_class + N'''' END + N', '
        + CAST(is_blocked AS NVARCHAR(1)) + N');'
    FROM CC
    WHERE rn = 1
    UNION ALL SELECT 9, N'SELECT (SELECT COUNT(*) FROM gapp_map_protheus_branch) AS filiais, (SELECT COUNT(*) FROM gapp_map_protheus_cost_center) AS centros_de_custo;'
)
SELECT mysql_sql
FROM OUT_ROWS
ORDER BY ord, mysql_sql;

-- Conferência rápida aqui no SQL Server (deve bater com o SELECT final no MySQL):
-- SELECT COUNT(*) FROM TMPPRD12.dbo.SYS_COMPANY WHERE D_E_L_E_T_ <> '*';
