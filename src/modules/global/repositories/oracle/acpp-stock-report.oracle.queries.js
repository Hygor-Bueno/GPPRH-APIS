'use strict';

/**
 * @fileoverview Queries Oracle (Consinco) da Análise de Estoque em fila
 * (Excel + PDF) do ACPP. Somente SELECT. Porte de `motor/estoque.py` da
 * ferramenta Python: `sql_estoque`, `sql_lotes`, `sql_outros`,
 * `sql_hist_dw`, `sql_hist_hoje` e `_sql_ent`.
 *
 * **De onde vem cada data da comparação** (regra do Python, `_fonte_hist`
 * com `historico = dw`):
 *   - data passada → Consinco DW (`consincodw.fato_estoque`, saldo do local
 *     LOJA no fim do dia + custo do dia). Não pesa na base produção;
 *   - hoje → base produção (`mrl_produtoempresa.estqloja`, o saldo de agora,
 *     e o último custo do dia em `mrl_custodiaemp`);
 *   - entradas entre as datas → DW para os dias passados
 *     (`fato_compra` + `fato_movtoestq`) e produção só para o dia de hoje.
 * O modo `historico = producao` do Python (histórico diário da produção para
 * datas passadas) NÃO foi portado: é justamente o que sobrecarregaria a base.
 *
 * Diferenças intencionais em relação ao Python:
 *   - datas vão como bind variables (lá eram literais no texto);
 *   - aceita também filtro de produto e fornecedor, como o resto do ACPP;
 *   - roda pelo pool próprio do ACPP, com trava de servidor.
 *
 * @module modules/global/repositories/oracle/acpp-stock-report.oracle.queries
 */

const { buildIntList } = require('../../../../config/oracle');
const { acppQuery } = require('./acpp.oracle.connection');
const { categoryCte, SUPPLIER_NAME, SUPPLIER_JOINS } = require('./acpp.oracle.queries');

/**
 * @typedef {{
 *   stores:number[], baseCategories:number[], division:number,
 *   categories?:number[]|null, buyers?:number[]|null, products?:number[]|null, suppliers?:number[]|null,
 * }} StockScope
 */

const toDate = bind => `to_date(:${bind}, 'YYYY-MM-DD')`;

/** Nome do fornecedor + "S" se for empresa da rede (`_FORN` do Python). */
const SUPPLIER_COLUMNS = `${SUPPLIER_NAME} fornecedor,
       case when ie.seqpessoaemp is not null then 'S' else 'N' end forn_interno`;

/** Fornecedor principal da família (subconsulta usada nas três consultas). */
const SUPPLIER_OF_FAMILY = `(select max(ff.seqfornecedor) from consinco.map_famfornec ff
                 where ff.seqfamilia = p.seqfamilia and ff.principal = 'S') seqfornec`;

/** Atributos comuns do histórico e dos outros locais (`_ATTR` do Python). */
const ATTR = `e.nomereduzido loja, p.desccompleta produto, fc.n1, fc.n2,
               replace(replace(trim(mc.comprador), chr(10)), chr(13)) comprador,
               ${SUPPLIER_OF_FAMILY}`;

/** `select x.*, fornecedor ... from (inner) x` + filtro de fornecedor por fora. */
function withSupplier(inner, scope) {
    const outer = scope.suppliers?.length ? `\n where x.seqfornec in (${buildIntList(scope.suppliers)})` : '';
    return `select x.*, ${SUPPLIER_COLUMNS}
  from (${inner}) x${SUPPLIER_JOINS.replace(/%SUPPLIER%/g, 'x.seqfornec')}${outer}`;
}

/**
 * Junções e filtros comuns: produto nas categorias/compradores escolhidos
 * (`_filtro_prod`). `:division` vai como bind.
 */
function productFilter(scope, storeCol, productCol) {
    let f = `
          join consinco.map_produto p on p.seqproduto = ${productCol}
          join fc on fc.seqfamilia = p.seqfamilia and fc.nrodivisao = :division
          join consinco.max_empresa e on e.nroempresa = ${storeCol}
          left join consinco.map_famdivisao fd on fd.seqfamilia = p.seqfamilia and fd.nrodivisao = :division
          left join consinco.max_comprador mc on mc.seqcomprador = fd.seqcomprador
         where ${storeCol} in (${buildIntList(scope.stores)})
           and fc.s1 in (${buildIntList(scope.baseCategories)})
           and fc.sel = 1`;
    if (scope.buyers?.length) f += ` and fd.seqcomprador in (${buildIntList(scope.buyers)})`;
    if (scope.products?.length) f += ` and ${productCol} in (${buildIntList(scope.products)})`;
    return f;
}

/**
 * Foto do estoque de hoje, item a item (`sql_estoque`): saldo do local LOJA,
 * reservas, venda média, custo, datas, prazo de validade, comprador (e se
 * está ativo), receita (produzido / insumo) e fornecedor principal.
 * @param {StockScope} scope
 */
function buildStockReportItemsQuery(scope) {
    let filters = '';
    if (scope.buyers?.length) filters += ` and fd.seqcomprador in (${buildIntList(scope.buyers)})`;
    if (scope.products?.length) filters += ` and pe.seqproduto in (${buildIntList(scope.products)})`;
    const inner = `select pe.nroempresa, e.nomereduzido loja, pe.seqproduto, p.desccompleta produto, fc.n1, fc.n2, fc.n3,
               nvl(pe.estqloja, 0) estq, 0 troca,
               nvl(pe.qtdreservadavda, 0) + nvl(pe.qtdreservadareceb, 0) + nvl(pe.qtdreservadafixa, 0) reserva,
               nvl(pe.medvdiageral, 0) vdadia, nvl(pe.cmultcusliquidoemp, 0) custo,
               to_char(pe.dtaultvenda, 'YYYY-MM-DD') dtaultvenda, to_char(pe.dtaultentrada, 'YYYY-MM-DD') dtaultentrada, pe.statuscompra,
               case when nvl(p.pzovalidadedia, 0) > 0 then p.pzovalidadedia
                    when nvl(p.pzovalidademes, 0) > 0 then p.pzovalidademes * 30 end prazo,
               replace(replace(trim(mc.comprador), chr(10)), chr(13)) comprador, mc.status comp_status,
               case when exists (select 1 from consinco.mrl_rrprodutofinal rf
                                   join consinco.mrl_receitarendto rr on rr.seqreceitarendto = rf.seqreceitarendto
                                  where rf.seqproduto = pe.seqproduto and rr.statusrecrendto = 'A') then 'Produzido'
                    when exists (select 1 from consinco.mrl_rrcomponente rc
                                   join consinco.mrl_receitarendto rr on rr.seqreceitarendto = rc.seqreceitarendto
                                  where rc.seqproduto = pe.seqproduto and rr.statusrecrendto = 'A') then 'Insumo' end receita,
               ${SUPPLIER_OF_FAMILY}
          from consinco.mrl_produtoempresa pe
          join consinco.map_produto p on p.seqproduto = pe.seqproduto
          join fc on fc.seqfamilia = p.seqfamilia and fc.nrodivisao = :division
          join consinco.max_empresa e on e.nroempresa = pe.nroempresa
          left join consinco.map_famdivisao fd on fd.seqfamilia = p.seqfamilia and fd.nrodivisao = :division
          left join consinco.max_comprador mc on mc.seqcomprador = fd.seqcomprador
         where pe.nroempresa in (${buildIntList(scope.stores)})
           and fc.s1 in (${buildIntList(scope.baseCategories)})
           and fc.sel = 1${filters}
           and (nvl(pe.estqloja, 0) <> 0 or nvl(pe.medvdiageral, 0) > 0)`;
    return { sql: `${categoryCte(scope.categories)}\n${withSupplier(inner, scope)}`, binds: { division: scope.division } };
}

/**
 * Recebimentos com data de validade (conferência de recebimento), dos itens
 * com estoque hoje, dos últimos `months` meses (`sql_lotes`).
 * @param {StockScope & {months?:number}} scope
 */
function buildStockReportLotsQuery(scope) {
    const months = Math.trunc(scope.months || 24);
    // O Python fazia `.replace('where ...', 'and ...', 0)` — contagem 0, ou seja, nada: o WHERE fica.
    const where = productFilter(scope, 'i.nroempresa', 'i.seqproduto');
    return {
        sql: `${categoryCte(scope.categories)}
select i.nroempresa, i.seqproduto, to_char(i.dtavalidade, 'YYYY-MM-DD') validade, sum(i.qtdembitem) qtd,
       to_char(max(r.dtahorgeracao), 'YYYY-MM-DD') entrada
  from consinco.mad_cargarecitem i
  join consinco.mad_cargareceb r on r.nroempresa = i.nroempresa and r.nrocargareceb = i.nrocargareceb
  join consinco.mrl_produtoempresa pe on pe.nroempresa = i.nroempresa and pe.seqproduto = i.seqproduto${where}
   and r.statuscarga = 'L' and r.dtacancelamento is null
   and r.dtahorgeracao >= add_months(trunc(sysdate), -${months})
   and i.dtavalidade between date '2000-01-01' and date '2090-12-31'
   and nvl(pe.estqloja, 0) > 0
 group by i.nroempresa, i.seqproduto, i.dtavalidade`,
        binds: { division: scope.division },
    };
}

/**
 * Saldo dos outros locais (troca, produção...) — só informativo (`sql_outros`).
 * @param {StockScope} scope
 */
function buildStockReportOtherLocationsQuery(scope) {
    const inner = `select pl.nroempresa, pl.seqproduto, l.local, pl.estoque qtd, nvl(pe.cmultcusliquidoemp, 0) custo, ${ATTR}
          from consinco.mrl_prodlocal pl
          join consinco.mrl_local l on l.nroempresa = pl.nroempresa and l.seqlocal = pl.seqlocal
          join consinco.mrl_produtoempresa pe on pe.nroempresa = pl.nroempresa and pe.seqproduto = pl.seqproduto`
        + productFilter(scope, 'pl.nroempresa', 'pl.seqproduto')
        + "\n           and l.tiplocal <> 'L' and pl.estoque <> 0";
    return { sql: `${categoryCte(scope.categories)}\n${withSupplier(inner, scope)}`, binds: { division: scope.division } };
}

/** Dia anterior de uma data `AAAA-MM-DD`. */
function previousDay(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

/** Dia seguinte de uma data `AAAA-MM-DD`. */
function nextDay(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

/**
 * CTE `ent`: entradas de `since + 1` até `date` (`_sql_ent`, fonte DW): dias
 * passados no DW, o dia de hoje (se entra no intervalo) na produção.
 * @returns {{cte:string, binds:object}}
 */
function entriesCte(storesList, since, date, today) {
    const empty = { cte: '\nent as (select 0 nroempresa, 0 seqproduto, 0 entradas from dual where 1 = 0),', binds: {} };
    if (!since) return empty;
    const start = nextDay(since);
    const parts = [];
    const binds = {};
    const dwEnd = date < previousDay(today) ? date : previousDay(today);
    if (start <= dwEnd) {
        binds.e_dw_start = start;
        binds.e_dw_end = dwEnd;
        parts.push(`select c.nroempresa, c.seqproduto, c.qtditem q
            from consincodw.fato_compra c
           where c.nroempresa in (${storesList}) and c.tipcgo = 'E' and c.dtaentrada between ${toDate('e_dw_start')} and ${toDate('e_dw_end')}
          union all
          select m.nroempresa, m.seqproduto, m.qtdlancto
            from consincodw.fato_movtoestq m
            join loc on loc.nroempresa = m.nroempresa and loc.seqlocal = m.seqlocal
           where m.nroempresa in (${storesList}) and m.tiplancto = 'E' and m.dtaoperacao between ${toDate('e_dw_start')} and ${toDate('e_dw_end')}`);
    }
    if (date >= today) {
        binds.e_prod_start = start > today ? start : today;
        binds.e_prod_end = date;
        parts.push(`select d.nroempresa, d.seqproduto, nvl(d.qtdentrada, 0) q
            from consinco.mrl_prodestoquedia d
            join loc on loc.nroempresa = d.nroempresa and loc.seqlocal = d.seqlocal
           where d.nroempresa in (${storesList}) and d.tipolancto is null
             and d.dtaentradasaida between ${toDate('e_prod_start')} and ${toDate('e_prod_end')}`);
    }
    if (!parts.length) return empty;
    return {
        cte: `
ent as (select nroempresa, seqproduto, sum(q) entradas from (
          ${parts.join('\n          union all\n          ')}
        ) group by nroempresa, seqproduto),`,
        binds,
    };
}

/**
 * Estoque e custo de cada item numa data, para a comparação entre datas
 * (`sql_hist_dw` / `sql_hist_hoje` + `_sql_hist_base`). Com `entriesSince`,
 * traz também as entradas de `entriesSince + 1` até `date`.
 *
 * - `date < today` → DW: `fato_estoque` (QTDESTQLOJA = saldo do local LOJA
 *   no fim do dia; VLRCTOFISCALUNITDIA = custo líquido do dia).
 * - `date >= today` → produção: saldo atual (`estqloja`, o mesmo da foto de
 *   hoje) e o último custo líquido do dia. O histórico diário de hoje ainda
 *   não está completo, por isso não serve para hoje.
 *
 * @param {StockScope & {date:string, today:string, entriesSince?:string|null}} p
 */
function buildStockReportHistoryQuery(p) {
    const stores = buildIntList(p.stores);
    const ent = entriesCte(stores, p.entriesSince || null, p.date, p.today);
    const fromDw = p.date < p.today;
    const q = fromDw
        ? `
q as (select f.nroempresa, f.seqproduto, f.qtdestqloja qtd, f.vlrctofiscalunitdia custo
        from consincodw.fato_estoque f
       where f.nroempresa in (${stores}) and f.dtaestoque = ${toDate('d_date')})`
        : `
cus as (select nroempresa, seqproduto, max(cmdiacusliquidoemp) keep (dense_rank last order by dtaentradasaida) custo
          from consinco.mrl_custodiaemp
         where nroempresa in (${stores}) and dtaentradasaida between ${toDate('d_date')} - 400 and ${toDate('d_date')}
         group by nroempresa, seqproduto),
q as (select pe.nroempresa, pe.seqproduto, nvl(pe.estqloja, 0) qtd, c.custo
        from consinco.mrl_produtoempresa pe
        left join cus c on c.nroempresa = pe.nroempresa and c.seqproduto = pe.seqproduto
       where pe.nroempresa in (${stores}) and nvl(pe.estqloja, 0) <> 0)`;
    const loc = `
loc as (select nroempresa, seqlocal from consinco.mrl_local
         where nroempresa in (${stores}) and tiplocal = 'L'),`;
    const inner = `select m.nroempresa, m.seqproduto, m.qtd, nvl(en.entradas, 0) entradas, nvl(m.custo, 0) custo, ${ATTR}
          from (select nvl(q.nroempresa, x.nroempresa) nroempresa, nvl(q.seqproduto, x.seqproduto) seqproduto,
                       nvl(q.qtd, 0) qtd, q.custo
                  from q full join ent x on x.nroempresa = q.nroempresa and x.seqproduto = q.seqproduto) m
          left join ent en on en.nroempresa = m.nroempresa and en.seqproduto = m.seqproduto`
        + productFilter(p, 'm.nroempresa', 'm.seqproduto')
        + '\n           and (m.qtd <> 0 or nvl(en.entradas, 0) <> 0)';
    return {
        sql: `${categoryCte(p.categories)},${loc}${ent.cte}${q}\n${withSupplier(inner, p)}`,
        binds: { division: p.division, d_date: p.date, ...ent.binds },
    };
}

const run = builder => (params, options) => {
    const { sql, binds } = builder(params);
    return acppQuery(sql, binds, options);
};

module.exports = {
    // builders (puros — cobertos por teste)
    buildStockReportItemsQuery,
    buildStockReportLotsQuery,
    buildStockReportOtherLocationsQuery,
    buildStockReportHistoryQuery,
    // execução
    findStockReportItems: run(buildStockReportItemsQuery),
    findStockReportLots: run(buildStockReportLotsQuery),
    findStockReportOtherLocations: run(buildStockReportOtherLocationsQuery),
    findStockReportHistory: run(buildStockReportHistoryQuery),
};
