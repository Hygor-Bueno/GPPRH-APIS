-- =============================================================================
-- GAPP → Protheus | Passo 2: relatório de pendências       (MySQL, global — só SELECT)
-- =============================================================================
-- Rodar depois do 03. Cada bloco é uma consulta independente; dá para exportar
-- qualquer uma para Excel no Workbench e distribuir para quem vai preencher.
--
-- "Em uso" = referenciado por algum ativo, movimentação ou auditoria em andamento.
-- Cadastro que ninguém usa não precisa de DE-PARA (aparece só no resumo).
--
-- A migração (passo 3) só começa quando os blocos A3, B e C voltarem vazios
-- — ou com exceções aceitas por escrito.
-- =============================================================================

USE global;

-- =============================================================================
-- A. RESUMO E LISTAS PARA PREENCHER
-- =============================================================================

-- A1. Resumo: quanto falta, contando só o que está em uso
WITH
uso_unidade AS (
    SELECT unit_id, SUM(qtd) AS qtd FROM (
        SELECT units_id_fk AS unit_id, COUNT(*) AS qtd FROM gapp_active WHERE units_id_fk IS NOT NULL GROUP BY units_id_fk
        UNION ALL
        SELECT unit_id_fk, COUNT(*) FROM gapp_movimentation WHERE unit_id_fk IS NOT NULL GROUP BY unit_id_fk
    ) x GROUP BY unit_id),
uso_setor AS (
    SELECT dep_id, SUM(qtd) AS qtd FROM (
        SELECT used_in AS dep_id, COUNT(*) AS qtd FROM gapp_active WHERE used_in IS NOT NULL GROUP BY used_in
        UNION ALL
        SELECT transfer_origin_dep_id_fk, COUNT(*) FROM gapp_active_audit_temp WHERE transfer_origin_dep_id_fk IS NOT NULL GROUP BY transfer_origin_dep_id_fk
        UNION ALL
        SELECT transfer_dep_id_fk, COUNT(*) FROM gapp_active_audit_temp WHERE transfer_dep_id_fk IS NOT NULL GROUP BY transfer_dep_id_fk
    ) x GROUP BY dep_id),
uso_subsetor AS (
    SELECT sub_dep_id_fk AS sub_dep_id, COUNT(*) AS qtd FROM gapp_movimentation WHERE sub_dep_id_fk IS NOT NULL GROUP BY sub_dep_id_fk),
uso_usuario AS (
    SELECT user_id, SUM(qtd) AS qtd FROM (
        SELECT user_id_fk AS user_id, COUNT(*) AS qtd FROM gapp_active WHERE user_id_fk IS NOT NULL GROUP BY user_id_fk
        UNION ALL
        SELECT user_id_fk, COUNT(*) FROM gapp_movimentation WHERE user_id_fk IS NOT NULL GROUP BY user_id_fk
    ) x GROUP BY user_id)
SELECT 'unidades' AS cadastro,
       COUNT(*) AS total_cadastro, COUNT(u.unit_id) AS em_uso,
       SUM(u.unit_id IS NOT NULL AND m.confirmed = 1) AS em_uso_confirmados,
       SUM(u.unit_id IS NOT NULL AND m.confirmed = 0 AND m.branch_code IS NOT NULL) AS em_uso_sugeridos,
       SUM(u.unit_id IS NOT NULL AND m.confirmed = 0 AND m.branch_code IS NULL) AS em_uso_sem_correspondencia
  FROM gapp_map_unit m LEFT JOIN uso_unidade u ON u.unit_id = m.unit_id
UNION ALL
SELECT 'setores', COUNT(*), COUNT(u.dep_id),
       SUM(u.dep_id IS NOT NULL AND m.confirmed = 1),
       SUM(u.dep_id IS NOT NULL AND m.confirmed = 0 AND m.cost_center_code IS NOT NULL),
       SUM(u.dep_id IS NOT NULL AND m.confirmed = 0 AND m.cost_center_code IS NULL)
  FROM gapp_map_department m LEFT JOIN uso_setor u ON u.dep_id = m.dep_id
UNION ALL
SELECT 'subsetores', COUNT(*), COUNT(u.sub_dep_id),
       SUM(u.sub_dep_id IS NOT NULL AND m.confirmed = 1),
       SUM(u.sub_dep_id IS NOT NULL AND m.confirmed = 0 AND m.cost_center_code IS NOT NULL),
       SUM(u.sub_dep_id IS NOT NULL AND m.confirmed = 0 AND m.cost_center_code IS NULL)
  FROM gapp_map_subdepartment m LEFT JOIN uso_subsetor u ON u.sub_dep_id = m.sub_dep_id
UNION ALL
SELECT 'usuários', COUNT(*), COUNT(u.user_id),
       SUM(u.user_id IS NOT NULL AND m.confirmed = 1),
       SUM(u.user_id IS NOT NULL AND m.confirmed = 0 AND m.system_user_id IS NOT NULL),
       SUM(u.user_id IS NOT NULL AND m.confirmed = 0 AND m.system_user_id IS NULL)
  FROM gapp_map_user m LEFT JOIN uso_usuario u ON u.user_id = m.gapp_user_id;


-- A2. Unidades em uso que faltam confirmar (CNPJ do GAPP ao lado do Protheus)
SELECT mu.unit_id, u.unit_number, u.unit_name, u.cnpj AS cnpj_gapp, c.fantasy_name AS empresa_gapp,
       (SELECT COUNT(*) FROM gapp_active a WHERE a.units_id_fk = mu.unit_id)     AS ativos_compra,
       (SELECT COUNT(*) FROM gapp_movimentation v WHERE v.unit_id_fk = mu.unit_id) AS movimentacoes,
       mu.match_method AS sugestao_por, mu.company_code, mu.branch_code,
       pb.branch_name AS filial_protheus, pb.cnpj AS cnpj_protheus
  FROM gapp_map_unit mu
  JOIN gapp_units u ON u.unit_id = mu.unit_id
  LEFT JOIN gapp_company c ON c.comp_id = u.comp_id_fk
  LEFT JOIN gapp_map_protheus_branch pb ON pb.branch_code = mu.branch_code
 WHERE mu.confirmed = 0
   AND (EXISTS (SELECT 1 FROM gapp_active a WHERE a.units_id_fk = mu.unit_id)
     OR EXISTS (SELECT 1 FROM gapp_movimentation v WHERE v.unit_id_fk = mu.unit_id))
 ORDER BY ativos_compra + movimentacoes DESC;


-- A3. Setores em uso que faltam confirmar (o grosso do trabalho manual)
SELECT md.dep_id,
       CONCAT_WS(' > ', c.fantasy_name, u.unit_name, d.dep_name) AS caminho_gapp,
       d.status_dep,
       (SELECT COUNT(*) FROM gapp_active a WHERE a.used_in = md.dep_id) AS ativos,
       (SELECT COUNT(*) FROM gapp_active_audit_temp t
         WHERE md.dep_id IN (t.transfer_origin_dep_id_fk, t.transfer_dep_id_fk)) AS em_auditoria_aberta,
       md.match_method AS sugestao_por, md.company_code, md.branch_code, pb.branch_name AS filial_protheus,
       md.cost_center_code, pc.cost_center_name AS cc_protheus
  FROM gapp_map_department md
  JOIN gapp_departaments d ON d.dep_id = md.dep_id
  LEFT JOIN gapp_units u ON u.unit_id = d.unit_id_fk
  LEFT JOIN gapp_company c ON c.comp_id = u.comp_id_fk
  LEFT JOIN gapp_map_protheus_branch pb ON pb.branch_code = md.branch_code
  LEFT JOIN gapp_map_protheus_cost_center pc
         ON pc.company_code = md.company_code AND pc.cost_center_code = md.cost_center_code
 WHERE md.confirmed = 0
   AND (EXISTS (SELECT 1 FROM gapp_active a WHERE a.used_in = md.dep_id)
     OR EXISTS (SELECT 1 FROM gapp_active_audit_temp t
                 WHERE md.dep_id IN (t.transfer_origin_dep_id_fk, t.transfer_dep_id_fk)))
 ORDER BY ativos DESC, caminho_gapp;


-- A4. Subsetores em uso que faltam confirmar
SELECT ms.sub_dep_id,
       CONCAT_WS(' > ', c.fantasy_name, u.unit_name, d.dep_name, s.sub_dep_name) AS caminho_gapp,
       (SELECT COUNT(*) FROM gapp_movimentation v WHERE v.sub_dep_id_fk = ms.sub_dep_id) AS movimentacoes,
       ms.match_method AS sugestao_por, ms.company_code, ms.branch_code, pb.branch_name AS filial_protheus,
       ms.cost_center_code, pc.cost_center_name AS cc_protheus,
       md.cost_center_code AS cc_do_setor_pai
  FROM gapp_map_subdepartment ms
  JOIN gapp_subdepartament s ON s.sub_dep_id = ms.sub_dep_id
  LEFT JOIN gapp_departaments d ON d.dep_id = s.dep_id_fk
  LEFT JOIN gapp_map_department md ON md.dep_id = s.dep_id_fk
  LEFT JOIN gapp_units u ON u.unit_id = d.unit_id_fk
  LEFT JOIN gapp_company c ON c.comp_id = u.comp_id_fk
  LEFT JOIN gapp_map_protheus_branch pb ON pb.branch_code = ms.branch_code
  LEFT JOIN gapp_map_protheus_cost_center pc
         ON pc.company_code = ms.company_code AND pc.cost_center_code = ms.cost_center_code
 WHERE ms.confirmed = 0
   AND EXISTS (SELECT 1 FROM gapp_movimentation v WHERE v.sub_dep_id_fk = ms.sub_dep_id)
 ORDER BY movimentacoes DESC, caminho_gapp;


-- A5. Usuários GAPP em uso sem vínculo confirmado com _user
SELECT mu.gapp_user_id, g.name AS nome_gapp, g.access_code,
       (SELECT COUNT(*) FROM gapp_active a WHERE a.user_id_fk = mu.gapp_user_id)        AS ativos,
       (SELECT COUNT(*) FROM gapp_movimentation v WHERE v.user_id_fk = mu.gapp_user_id) AS movimentacoes,
       mu.match_method AS sugestao_por, mu.system_user_id, su.name AS nome_sistema
  FROM gapp_map_user mu
  JOIN gapp_user g ON g.user_id = mu.gapp_user_id
  LEFT JOIN _user su ON su.id = mu.system_user_id
 WHERE mu.confirmed = 0
   AND (EXISTS (SELECT 1 FROM gapp_active a WHERE a.user_id_fk = mu.gapp_user_id)
     OR EXISTS (SELECT 1 FROM gapp_movimentation v WHERE v.user_id_fk = mu.gapp_user_id))
 ORDER BY ativos + movimentacoes DESC;


-- =============================================================================
-- B. DE-PARA PREENCHIDO, MAS INVÁLIDO NO PROTHEUS (confirmado ou sugerido)
-- =============================================================================
SELECT * FROM (
    SELECT 'unidade' AS cadastro, m.unit_id AS id_gapp, m.company_code, m.branch_code, NULL AS cost_center_code,
           CASE
             WHEN pb.branch_code IS NULL                 THEN 'filial não existe no Protheus'
             WHEN pb.company_code <> m.company_code      THEN 'filial não pertence à empresa informada'
           END AS problema
      FROM gapp_map_unit m
      LEFT JOIN gapp_map_protheus_branch pb ON pb.branch_code = m.branch_code
     WHERE m.branch_code IS NOT NULL
    UNION ALL
    SELECT 'setor', m.dep_id, m.company_code, m.branch_code, m.cost_center_code,
           CASE
             WHEN m.cost_center_code IS NOT NULL AND m.branch_code IS NULL THEN 'CC sem filial'
             WHEN pb.branch_code IS NULL                 THEN 'filial não existe no Protheus'
             WHEN pb.company_code <> m.company_code      THEN 'filial não pertence à empresa informada'
             WHEN m.cost_center_code IS NULL             THEN NULL
             WHEN pc.cost_center_code IS NULL            THEN 'CC não existe nessa empresa'
             WHEN pc.is_blocked = 1                      THEN 'CC bloqueado no Protheus'
             WHEN pc.cost_center_class = '1'             THEN 'CC sintético (não recebe lançamento)'
           END
      FROM gapp_map_department m
      LEFT JOIN gapp_map_protheus_branch pb ON pb.branch_code = m.branch_code
      LEFT JOIN gapp_map_protheus_cost_center pc
             ON pc.company_code = m.company_code AND pc.cost_center_code = m.cost_center_code
     WHERE m.branch_code IS NOT NULL OR m.cost_center_code IS NOT NULL
    UNION ALL
    SELECT 'subsetor', m.sub_dep_id, m.company_code, m.branch_code, m.cost_center_code,
           CASE
             WHEN m.cost_center_code IS NOT NULL AND m.branch_code IS NULL THEN 'CC sem filial'
             WHEN pb.branch_code IS NULL                 THEN 'filial não existe no Protheus'
             WHEN pb.company_code <> m.company_code      THEN 'filial não pertence à empresa informada'
             WHEN m.cost_center_code IS NULL             THEN NULL
             WHEN pc.cost_center_code IS NULL            THEN 'CC não existe nessa empresa'
             WHEN pc.is_blocked = 1                      THEN 'CC bloqueado no Protheus'
             WHEN pc.cost_center_class = '1'             THEN 'CC sintético (não recebe lançamento)'
           END
      FROM gapp_map_subdepartment m
      LEFT JOIN gapp_map_protheus_branch pb ON pb.branch_code = m.branch_code
      LEFT JOIN gapp_map_protheus_cost_center pc
             ON pc.company_code = m.company_code AND pc.cost_center_code = m.cost_center_code
     WHERE m.branch_code IS NOT NULL OR m.cost_center_code IS NOT NULL
    UNION ALL
    SELECT 'usuário', m.gapp_user_id, NULL, NULL, NULL, 'usuário do sistema não existe em _user'
      FROM gapp_map_user m
      LEFT JOIN _user su ON su.id = m.system_user_id
     WHERE m.system_user_id IS NOT NULL AND su.id IS NULL
) x
WHERE problema IS NOT NULL
ORDER BY cadastro, id_gapp;


-- =============================================================================
-- C. PROBLEMAS NOS DADOS ATUAIS (independem do DE-PARA)
-- =============================================================================
SELECT * FROM (
    -- Ativo sem local, ou apontando para setor apagado
    SELECT 'ativo' AS origem, a.active_id AS id, 'used_in vazio (ativo sem local)' AS problema, a.status_active AS status
      FROM gapp_active a WHERE a.used_in IS NULL
    UNION ALL
    SELECT 'ativo', a.active_id, CONCAT('used_in = ', a.used_in, ' não existe em gapp_departaments'), a.status_active
      FROM gapp_active a LEFT JOIN gapp_departaments d ON d.dep_id = a.used_in
     WHERE a.used_in IS NOT NULL AND d.dep_id IS NULL
    -- Loja de compra
    UNION ALL
    SELECT 'ativo', a.active_id, 'units_id_fk vazio (sem loja de compra)', a.status_active
      FROM gapp_active a WHERE a.units_id_fk IS NULL
    UNION ALL
    SELECT 'ativo', a.active_id, CONCAT('units_id_fk = ', a.units_id_fk, ' não existe em gapp_units'), a.status_active
      FROM gapp_active a LEFT JOIN gapp_units u ON u.unit_id = a.units_id_fk
     WHERE a.units_id_fk IS NOT NULL AND u.unit_id IS NULL
    -- Quem gravou
    UNION ALL
    SELECT 'ativo', a.active_id, CONCAT('user_id_fk = ', a.user_id_fk, ' não existe em gapp_user'), a.status_active
      FROM gapp_active a LEFT JOIN gapp_user g ON g.user_id = a.user_id_fk
     WHERE a.user_id_fk IS NOT NULL AND g.user_id IS NULL
    -- Movimentação interna sem destino completo
    UNION ALL
    SELECT 'movimentação', v.mov_id, 'interna sem unidade ou subsetor de destino', v.status_mov
      FROM gapp_movimentation v
     WHERE v.internal = 1 AND (v.unit_id_fk IS NULL OR v.sub_dep_id_fk IS NULL)
    UNION ALL
    SELECT 'movimentação', v.mov_id, CONCAT('sub_dep_id_fk = ', v.sub_dep_id_fk, ' não existe'), v.status_mov
      FROM gapp_movimentation v LEFT JOIN gapp_subdepartament s ON s.sub_dep_id = v.sub_dep_id_fk
     WHERE v.sub_dep_id_fk IS NOT NULL AND s.sub_dep_id IS NULL
    UNION ALL
    SELECT 'movimentação', v.mov_id, CONCAT('unit_id_fk = ', v.unit_id_fk, ' não existe'), v.status_mov
      FROM gapp_movimentation v LEFT JOIN gapp_units u ON u.unit_id = v.unit_id_fk
     WHERE v.unit_id_fk IS NOT NULL AND u.unit_id IS NULL
    -- Unidade da movimentação ≠ unidade dona do subsetor (qual vale?)
    UNION ALL
    SELECT 'movimentação', v.mov_id,
           CONCAT('unit_id_fk = ', v.unit_id_fk, ', mas o subsetor ', v.sub_dep_id_fk, ' é da unidade ', d.unit_id_fk),
           v.status_mov
      FROM gapp_movimentation v
      JOIN gapp_subdepartament s ON s.sub_dep_id = v.sub_dep_id_fk
      JOIN gapp_departaments d   ON d.dep_id = s.dep_id_fk
     WHERE v.unit_id_fk IS NOT NULL AND NOT (d.unit_id_fk <=> v.unit_id_fk)
    UNION ALL
    SELECT 'movimentação', v.mov_id, CONCAT('user_id_fk = ', v.user_id_fk, ' não existe em gapp_user'), v.status_mov
      FROM gapp_movimentation v LEFT JOIN gapp_user g ON g.user_id = v.user_id_fk
     WHERE v.user_id_fk IS NOT NULL AND g.user_id IS NULL
    -- Cadastro sem pai: o DE-PARA não consegue herdar a filial
    UNION ALL
    SELECT 'setor', d.dep_id, 'setor sem unidade (unit_id_fk vazio ou apagado)', d.status_dep
      FROM gapp_departaments d LEFT JOIN gapp_units u ON u.unit_id = d.unit_id_fk
     WHERE u.unit_id IS NULL
    UNION ALL
    SELECT 'subsetor', s.sub_dep_id, 'subsetor sem setor (dep_id_fk vazio ou apagado)', s.status_sub_dep
      FROM gapp_subdepartament s LEFT JOIN gapp_departaments d ON d.dep_id = s.dep_id_fk
     WHERE d.dep_id IS NULL
) x
ORDER BY origem, problema, id;


-- =============================================================================
-- D. SIMULAÇÃO — como cada registro FICARIA (nada é gravado)
-- =============================================================================

-- D1. Ativos
SELECT a.active_id, a.brand, a.model, a.status_active,
       u.unit_name                                  AS loja_compra_gapp,
       mu.branch_code                               AS purchase_branch_code,
       CONCAT_WS(' > ', c.fantasy_name, du.unit_name, d.dep_name) AS local_gapp,
       md.company_code                              AS location_company_code,
       md.branch_code                               AS location_branch_code,
       md.cost_center_code                          AS location_cost_center_code,
       pc.cost_center_name                          AS cc_protheus,
       g.name AS gravado_por_gapp, mus.system_user_id,
       CASE
         WHEN a.used_in IS NULL OR md.dep_id IS NULL             THEN 'BLOQUEADO: sem local'
         WHEN md.confirmed = 0                                   THEN 'PENDENTE: setor não confirmado'
         WHEN a.units_id_fk IS NOT NULL AND NOT (mu.confirmed <=> 1) THEN 'PENDENTE: loja de compra não confirmada'
         WHEN a.user_id_fk  IS NOT NULL AND NOT (mus.confirmed <=> 1) THEN 'PENDENTE: usuário não confirmado'
         ELSE 'PRONTO'
       END AS situacao
  FROM gapp_active a
  LEFT JOIN gapp_units u            ON u.unit_id = a.units_id_fk
  LEFT JOIN gapp_map_unit mu        ON mu.unit_id = a.units_id_fk
  LEFT JOIN gapp_departaments d     ON d.dep_id = a.used_in
  LEFT JOIN gapp_units du           ON du.unit_id = d.unit_id_fk
  LEFT JOIN gapp_company c          ON c.comp_id = du.comp_id_fk
  LEFT JOIN gapp_map_department md  ON md.dep_id = a.used_in
  LEFT JOIN gapp_map_protheus_cost_center pc
         ON pc.company_code = md.company_code AND pc.cost_center_code = md.cost_center_code
  LEFT JOIN gapp_user g             ON g.user_id = a.user_id_fk
  LEFT JOIN gapp_map_user mus       ON mus.gapp_user_id = a.user_id_fk
 ORDER BY situacao, a.active_id;

-- D2. Totais da simulação de ativos (critério de pronto: só "PRONTO")
SELECT situacao, COUNT(*) AS ativos FROM (
    SELECT CASE
             WHEN a.used_in IS NULL OR md.dep_id IS NULL             THEN 'BLOQUEADO: sem local'
             WHEN md.confirmed = 0                                   THEN 'PENDENTE: setor não confirmado'
             WHEN a.units_id_fk IS NOT NULL AND NOT (mu.confirmed <=> 1) THEN 'PENDENTE: loja de compra não confirmada'
             WHEN a.user_id_fk  IS NOT NULL AND NOT (mus.confirmed <=> 1) THEN 'PENDENTE: usuário não confirmado'
             ELSE 'PRONTO'
           END AS situacao
      FROM gapp_active a
      LEFT JOIN gapp_map_unit mu       ON mu.unit_id = a.units_id_fk
      LEFT JOIN gapp_map_department md ON md.dep_id = a.used_in
      LEFT JOIN gapp_map_user mus      ON mus.gapp_user_id = a.user_id_fk
) x GROUP BY situacao ORDER BY situacao;

-- D3. Movimentações (interna = destino; externa não tem local)
SELECT v.mov_id, v.active_id_fk, v.internal, v.status_mov,
       mu.branch_code      AS destino_filial_pela_unidade,
       ms.branch_code      AS destino_filial_pelo_subsetor,
       ms.company_code     AS destination_company_code,
       ms.cost_center_code AS destination_cost_center_code,
       mus.system_user_id,
       CASE
         WHEN v.internal = 0 AND NOT (mus.confirmed <=> 1) AND v.user_id_fk IS NOT NULL THEN 'PENDENTE: usuário'
         WHEN v.internal = 0                                         THEN 'PRONTO (externa)'
         WHEN ms.sub_dep_id IS NULL                                  THEN 'BLOQUEADO: sem subsetor'
         WHEN ms.confirmed = 0                                       THEN 'PENDENTE: subsetor'
         WHEN mu.branch_code IS NOT NULL AND NOT (mu.branch_code <=> ms.branch_code) THEN 'CONFLITO: filial da unidade ≠ do subsetor'
         WHEN v.user_id_fk IS NOT NULL AND NOT (mus.confirmed <=> 1) THEN 'PENDENTE: usuário'
         ELSE 'PRONTO'
       END AS situacao
  FROM gapp_movimentation v
  LEFT JOIN gapp_map_unit mu           ON mu.unit_id = v.unit_id_fk
  LEFT JOIN gapp_map_subdepartment ms  ON ms.sub_dep_id = v.sub_dep_id_fk
  LEFT JOIN gapp_map_user mus          ON mus.gapp_user_id = v.user_id_fk
 ORDER BY situacao, v.mov_id;


-- =============================================================================
-- E. INFORMATIVO — setores do GAPP que vão virar o MESMO destino no Protheus
-- (não é erro: mostra o que vai ser consolidado; vale conferir se faz sentido)
-- =============================================================================
SELECT md.company_code, md.branch_code, md.cost_center_code, pc.cost_center_name,
       COUNT(*) AS setores_gapp,
       GROUP_CONCAT(CONCAT(d.dep_id, ':', d.dep_name) ORDER BY d.dep_id SEPARATOR ' | ') AS setores
  FROM gapp_map_department md
  JOIN gapp_departaments d ON d.dep_id = md.dep_id
  LEFT JOIN gapp_map_protheus_cost_center pc
         ON pc.company_code = md.company_code AND pc.cost_center_code = md.cost_center_code
 WHERE md.cost_center_code IS NOT NULL
 GROUP BY md.company_code, md.branch_code, md.cost_center_code, pc.cost_center_name
HAVING COUNT(*) > 1
 ORDER BY setores_gapp DESC;
