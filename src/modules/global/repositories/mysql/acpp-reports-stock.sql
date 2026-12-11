-- =============================================================================
-- ACPP — fila de análises: Análise de Estoque (kind = 'stock')
-- Banco: global (poolGlobal). Rodar UMA vez ANTES do deploy que traz a
-- Análise de Estoque — o worker grava `summary` ao concluir qualquer análise.
--
-- Estoque na fila:
--   - só hoje:   p1_start/p1_end = NULL, p2_start = p2_end = hoje;
--   - comparar:  p1 = Data 1, p2 = Data 2 (um dia cada).
--   - `summary`: valor (custo) e itens com saldo hoje e, na comparação, o
--     valor do estoque nas duas datas (v1, v2). DECIMAL(12,8) das margens não
--     cabe dinheiro, por isso um JSON à parte.
--
-- Idempotente o suficiente: o MODIFY pode rodar de novo; o ADD COLUMN só
-- falha (1060 "Duplicate column") se já foi rodado — pode ignorar.
-- =============================================================================

ALTER TABLE acpp_reports
    MODIFY p1_start DATE NULL,
    MODIFY p1_end   DATE NULL;

ALTER TABLE acpp_reports
    ADD COLUMN summary JSON NULL COMMENT 'estoque: {value, items, v1, v2}' AFTER margin1;
