'use strict';

/**
 * @fileoverview Base SQL das pastas do GAPP — o "modelo associativo" do app no
 * Qlik escrito como CTEs sobre o mart (`gapp.*`).
 *
 * - `asset`: um ativo por linha, com classe, unidade/empresa, departamento e o
 *   veículo (quando houver). Colunas de calendário da COMPRA renomeadas para
 *   `purchase_*`, para não colidir com as da despesa.
 * - `e`: uma despesa por linha, com todas as colunas do ativo dela. Calendário
 *   da DESPESA em `exp_*`.
 *
 * Cada consulta da pasta lê de `f`, que é a visão já filtrada:
 *
 *     ${filtered('expense', where)} SELECT ... FROM f ...
 *
 * `asset_label` reproduz o rótulo das barras do Qlik:
 * `if(not isnull(license_plates), classe-marca-placa, active_id-modelo)`.
 * `concat` trata nulo como vazio, igual ao `&` do Qlik.
 *
 * Veículo: 1 ativo tem 2 veículos no cadastro; o `v` fica com UMA placa por
 * ativo para não duplicar o ativo (no Qlik ele não duplica porque o veículo é
 * tabela associada, não JOIN).
 *
 * @module modules/bipp/application/gapp/gapp-sql
 */

const ASSET_CTE = `
v AS (
    SELECT active_id,
           min(license_plates)     AS license_plates,
           min(fuel_type)          AS fuel_type,
           max(last_revision_date) AS last_revision_date
      FROM gapp.dim_veiculo
     GROUP BY active_id
),
asset AS (
    SELECT a.active_id, a.brand, a.model, a.purchase_nf, a.date_purchase, a.place_purchase,
           a.value_purchase, a.change_date, a.status_active, a.nome_utilizador,
           a.unit_id, a.group_id, a.id_active_class,
           a.idade_ativo, a.faixa_idade, a.flag_nf,
           a.ano AS purchase_year, a.mes AS purchase_month, a.mes_ano AS purchase_month_start,
           c.desc_active_class, c.desc_active_type,
           u.unit_name, u.fantasy_name, u.comp_id,
           g.dep_name,
           v.license_plates, v.fuel_type, v.last_revision_date,
           CASE WHEN v.license_plates IS NOT NULL
                THEN concat(c.desc_active_class, '-', a.brand, '-', v.license_plates)
                ELSE concat(a.active_id, '-', a.model) END AS asset_label
      FROM gapp.fato_ativo a
      LEFT JOIN gapp.dim_classe_ativo   c USING (id_active_class)
      LEFT JOIN gapp.dim_unidade        u USING (unit_id)
      LEFT JOIN gapp.dim_grupo_trabalho g USING (group_id)
      LEFT JOIN v USING (active_id)
)`;

const EXPENSE_CTE = `${ASSET_CTE},
e AS (
    SELECT asset.*,
           d.expen_id, d."date" AS exp_date, d."hour" AS exp_hour, d.description,
           d.total_value, d.discount, d.provider, d.username, d.number_nf,
           d.exp_type_id_fk, d.description_type, d.driver_id_fk, d.driver_username,
           d.maint_id, d.technician,
           d.fuel_id, d.coupon_number, d.km_day_fuel, d.liter_qtd, d.description_fuel,
           d.km_backone, d.km_driven, d.flag_km_valido,
           d.fine_id, d.ait, d.article_ctb, d.infraction, d.gravity, d.points,
           d.ano AS exp_year, d.mes AS exp_month, d.mes_ano AS exp_month_start
      FROM gapp.fato_despesa d
      JOIN asset USING (active_id)
)`;

/**
 * `WITH ... , f AS (visão filtrada)` — o resto da consulta lê de `f`.
 *
 * @param {'asset'|'expense'} scope
 * @param {string} where - `buildWhere(...).sql`
 */
function filtered(scope, where) {
    const base = scope === 'asset' ? ASSET_CTE : EXPENSE_CTE;
    const from = scope === 'asset' ? 'asset' : 'e';
    return `WITH ${base},\nf AS (SELECT * FROM ${from} ${where})\n`;
}

/** Tipos de despesa (gapp_expenses_type) usados nas pastas. */
const EXPENSE_TYPE = Object.freeze({ FUEL: 1, MAINTENANCE: 2, FINE: 4, INSURANCE: 5 });

/**
 * Linha do detalhe da manutenção (alias `dm`), pela regra do Qlik
 * (mValueParts / mValueLaborForce): na PEÇA, `value` já é o total da linha;
 * no SERVIÇO, é o unitário (total = valor × quantidade). Conferido no mart:
 * é a conta que fecha com o valor do lançamento.
 */
const ITEM_TOTAL = `(CASE WHEN dm.is_service = 1 THEN dm."value" * dm.quantity ELSE dm."value" END)`;
const ITEM_UNIT = `(CASE WHEN dm.is_service = 1 THEN dm."value" ELSE dm."value" / nullif(dm.quantity, 0) END)`;

module.exports = { filtered, EXPENSE_TYPE, ITEM_TOTAL, ITEM_UNIT };
