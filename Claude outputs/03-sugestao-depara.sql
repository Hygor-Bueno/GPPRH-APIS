-- =============================================================================
-- GAPP → Protheus | Passo 1: preenchimento automático do DE-PARA   (MySQL, global)
-- =============================================================================
-- Pré-requisitos: 01 rodado e a saída do 02 carregada (referências do Protheus).
--
-- Só escreve nas tabelas gapp_map_*. Não toca em gapp_active, gapp_movimentation
-- nem em nenhum cadastro do GAPP.
--
-- Pode (e deve) ser rodado de novo depois de recarregar o Protheus ou de
-- confirmar unidades: ele RECALCULA só as linhas com confirmed = 0 que não são
-- MANUAL. O que uma pessoa preencheu/confirmou nunca é sobrescrito.
--
-- Regras:
--   unidade      → filial pelo CNPJ (único no Protheus)  ...... confirmed = 1
--                  senão pelo nome da filial (único)       ...... sugestão
--   setor        → filial herdada da unidade do setor;
--                  CC pelo nome igual, na empresa da filial, só CC analítico
--                  e não bloqueado, e só se houver UM com esse nome ... sugestão
--   subsetor     → filial herdada do setor; CC pelo nome, mesma regra .. sugestão
--   usuário      → access_code = _user.id ..................... confirmed = 1
--                  senão nome igual e único em _user .......... sugestão
-- Comparação de nome: collation do banco (sem caixa e sem acento) + TRIM.
-- =============================================================================

USE global;

START TRANSACTION;

-- -----------------------------------------------------------------------------
-- 1. Uma linha de DE-PARA para cada registro dos cadastros manuais
-- -----------------------------------------------------------------------------
INSERT IGNORE INTO gapp_map_unit (unit_id)           SELECT unit_id    FROM gapp_units;
INSERT IGNORE INTO gapp_map_department (dep_id)      SELECT dep_id     FROM gapp_departaments;
INSERT IGNORE INTO gapp_map_subdepartment (sub_dep_id) SELECT sub_dep_id FROM gapp_subdepartament;
INSERT IGNORE INTO gapp_map_user (gapp_user_id)      SELECT user_id    FROM gapp_user;

-- -----------------------------------------------------------------------------
-- 2. Unidades → filial
-- -----------------------------------------------------------------------------
-- 2a. Limpa a sugestão anterior (só linhas automáticas não confirmadas)
UPDATE gapp_map_unit
   SET company_code = NULL, branch_code = NULL, match_method = NULL
 WHERE confirmed = 0 AND NOT (match_method <=> 'MANUAL');

-- 2b. CNPJ: só dígitos, completado com zeros à esquerda; CNPJ único no Protheus
UPDATE gapp_map_unit m
  JOIN gapp_units u ON u.unit_id = m.unit_id
  JOIN (SELECT cnpj, MIN(company_code) AS company_code, MIN(branch_code) AS branch_code
          FROM gapp_map_protheus_branch
         WHERE cnpj IS NOT NULL AND cnpj <> ''
         GROUP BY cnpj
        HAVING COUNT(*) = 1) b
    ON b.cnpj = LPAD(REGEXP_REPLACE(u.cnpj, '[^0-9]', ''), 14, '0')
   SET m.company_code = b.company_code, m.branch_code = b.branch_code,
       m.match_method = 'CNPJ', m.confirmed = 1
 WHERE m.confirmed = 0 AND NOT (m.match_method <=> 'MANUAL')
   AND REGEXP_REPLACE(u.cnpj, '[^0-9]', '') <> '';

-- 2c. Nome da unidade = nome da filial (único) — só sugestão
UPDATE gapp_map_unit m
  JOIN gapp_units u ON u.unit_id = m.unit_id
  JOIN (SELECT branch_name, MIN(company_code) AS company_code, MIN(branch_code) AS branch_code
          FROM gapp_map_protheus_branch
         GROUP BY branch_name
        HAVING COUNT(*) = 1) b
    ON b.branch_name = TRIM(u.unit_name)
   SET m.company_code = b.company_code, m.branch_code = b.branch_code, m.match_method = 'NAME'
 WHERE m.confirmed = 0 AND m.match_method IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Setores → filial + CC
-- -----------------------------------------------------------------------------
-- 3a. Filial herdada da unidade do setor (recalcula as automáticas)
UPDATE gapp_map_department m
  JOIN gapp_departaments d ON d.dep_id = m.dep_id
  LEFT JOIN gapp_map_unit mu ON mu.unit_id = d.unit_id_fk
   SET m.company_code = mu.company_code, m.branch_code = mu.branch_code,
       m.cost_center_code = NULL, m.match_method = NULL
 WHERE m.confirmed = 0 AND NOT (m.match_method <=> 'MANUAL');

-- 3b. CC com o mesmo nome do setor, na empresa da filial
UPDATE gapp_map_department m
  JOIN gapp_departaments d ON d.dep_id = m.dep_id
  JOIN (SELECT company_code, cost_center_name, MIN(cost_center_code) AS cost_center_code
          FROM gapp_map_protheus_cost_center
         WHERE is_blocked = 0 AND (cost_center_class = '2' OR cost_center_class IS NULL)
         GROUP BY company_code, cost_center_name
        HAVING COUNT(*) = 1) cc
    ON cc.company_code = m.company_code AND cc.cost_center_name = TRIM(d.dep_name)
   SET m.cost_center_code = cc.cost_center_code, m.match_method = 'NAME'
 WHERE m.confirmed = 0 AND m.match_method IS NULL;

-- -----------------------------------------------------------------------------
-- 4. Subsetores → filial + CC
-- -----------------------------------------------------------------------------
-- 4a. Filial herdada do setor pai (já resolvido no passo 3)
UPDATE gapp_map_subdepartment m
  JOIN gapp_subdepartament s ON s.sub_dep_id = m.sub_dep_id
  LEFT JOIN gapp_map_department md ON md.dep_id = s.dep_id_fk
   SET m.company_code = md.company_code, m.branch_code = md.branch_code,
       m.cost_center_code = NULL, m.match_method = NULL
 WHERE m.confirmed = 0 AND NOT (m.match_method <=> 'MANUAL');

-- 4b. CC com o mesmo nome do subsetor
UPDATE gapp_map_subdepartment m
  JOIN gapp_subdepartament s ON s.sub_dep_id = m.sub_dep_id
  JOIN (SELECT company_code, cost_center_name, MIN(cost_center_code) AS cost_center_code
          FROM gapp_map_protheus_cost_center
         WHERE is_blocked = 0 AND (cost_center_class = '2' OR cost_center_class IS NULL)
         GROUP BY company_code, cost_center_name
        HAVING COUNT(*) = 1) cc
    ON cc.company_code = m.company_code AND cc.cost_center_name = TRIM(s.sub_dep_name)
   SET m.cost_center_code = cc.cost_center_code, m.match_method = 'NAME'
 WHERE m.confirmed = 0 AND m.match_method IS NULL;

-- -----------------------------------------------------------------------------
-- 5. Usuários GAPP → _user
-- -----------------------------------------------------------------------------
UPDATE gapp_map_user
   SET system_user_id = NULL, match_method = NULL
 WHERE confirmed = 0 AND NOT (match_method <=> 'MANUAL');

-- 5a. access_code = _user.id (é o mesmo vínculo que o backend usa hoje)
UPDATE gapp_map_user m
  JOIN gapp_user g ON g.user_id = m.gapp_user_id
  JOIN _user su    ON su.id = g.access_code
   SET m.system_user_id = su.id, m.match_method = 'ACCESS_CODE', m.confirmed = 1
 WHERE m.confirmed = 0 AND NOT (m.match_method <=> 'MANUAL');

-- 5b. Nome igual e único em _user — só sugestão
UPDATE gapp_map_user m
  JOIN gapp_user g ON g.user_id = m.gapp_user_id
  JOIN (SELECT name, MIN(id) AS id FROM _user GROUP BY name HAVING COUNT(*) = 1) su
    ON su.name = TRIM(g.name)
   SET m.system_user_id = su.id, m.match_method = 'NAME'
 WHERE m.confirmed = 0 AND m.match_method IS NULL;

COMMIT;

-- -----------------------------------------------------------------------------
-- Resultado
-- -----------------------------------------------------------------------------
SELECT 'unidades' AS cadastro, COUNT(*) AS total,
       SUM(confirmed = 1) AS confirmados,
       SUM(confirmed = 0 AND branch_code IS NOT NULL) AS sugeridos,
       SUM(confirmed = 0 AND branch_code IS NULL) AS sem_correspondencia
  FROM gapp_map_unit
UNION ALL
SELECT 'setores', COUNT(*), SUM(confirmed = 1),
       SUM(confirmed = 0 AND cost_center_code IS NOT NULL), SUM(confirmed = 0 AND cost_center_code IS NULL)
  FROM gapp_map_department
UNION ALL
SELECT 'subsetores', COUNT(*), SUM(confirmed = 1),
       SUM(confirmed = 0 AND cost_center_code IS NOT NULL), SUM(confirmed = 0 AND cost_center_code IS NULL)
  FROM gapp_map_subdepartment
UNION ALL
SELECT 'usuários', COUNT(*), SUM(confirmed = 1),
       SUM(confirmed = 0 AND system_user_id IS NOT NULL), SUM(confirmed = 0 AND system_user_id IS NULL)
  FROM gapp_map_user;
