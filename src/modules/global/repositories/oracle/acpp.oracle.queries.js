'use strict';

/**
 * @fileoverview Queries Oracle (Consinco) do ACPP — Análise Comercial Peg Pese.
 * Somente SELECT.
 *
 * Origem: ferramentas Python do comercial (`\\10.10.10.191\consinco\Automações`),
 * portadas sem mudar regra de negócio:
 *   - lucratividade: `AnaliseLucratividade/motor/extracao.py` (critérios do
 *     relatório 16127) via `assistente-comercial/fase1/sql_consultas.py`;
 *   - simulação de preço, concorrentes, busca de produto:
 *     `SimuladorPrecos/sql/*.sql` (mesmas fórmulas do Consinco);
 *   - estoque: `AnaliseLucratividade/motor/estoque.py` (sem lotes/receitas).
 *
 * Diferenças intencionais em relação ao Python:
 *   - texto e datas vão como bind variables (lá eram literais escapados);
 *   - listas de códigos usam `buildIntList` (só inteiros entram no texto);
 *   - as colunas saem com nomes em inglês (`GKEY`, `SALES`...) para o shaper;
 *   - tudo roda pelo pool próprio do ACPP, com trava de servidor
 *     (`acpp.oracle.connection.js`) — nunca pelo `oracleQuery` compartilhado.
 *
 * @module modules/global/repositories/oracle/acpp.oracle.queries
 */

const { buildIntList } = require('../../../../config/oracle');
const { acppQuery } = require('./acpp.oracle.connection');

/** Cadastros e simulador: fila rápida, que não espera as análises (ver acpp.oracle.connection). */
const FAST = Object.freeze({ lane: 'fast' });
const { CHANNEL_CGOS } = require('../../domain/acpp/acpp.constants');

// ─── Fragmentos ─────────────────────────────────────────────────────────────

/** Remove acentos de uma coluna já em maiúsculas (unistr: independe do charset da sessão). */
const ACCENT_FROM = `unistr('\\00C1\\00C0\\00C2\\00C3\\00C4\\00C9\\00C8\\00CA\\00CB\\00CD\\00CC\\00CE\\00CF\\00D3\\00D2\\00D4\\00D5\\00D6\\00DA\\00D9\\00DB\\00DC\\00C7')`;
const noAccent = col => `translate(upper(${col}), ${ACCENT_FROM}, 'AAAAAEEEEIIIIOOOOOUUUUC')`;

/** Nome do fornecedor: nome reduzido se for empresa do grupo, senão razão social. */
const SUPPLIER_NAME = `replace(replace(trim(case when ie.seqpessoaemp is not null then ie.nomereduzido
          else pf.nomerazao end), chr(10)), chr(13))`;

const SUPPLIER_JOINS = `
  left join consinco.ge_pessoa pf on pf.seqpessoa = %SUPPLIER%
  left join (select seqpessoaemp, max(nomereduzido) nomereduzido from consinco.max_empresa group by seqpessoaemp) ie
         on ie.seqpessoaemp = %SUPPLIER%`;

/**
 * CTE família → categorias dos níveis 1, 2 e 3. `sel = 1` se a família está
 * dentro de alguma categoria escolhida (em qualquer nível), como a árvore da
 * ABC de Vendas.
 * @param {number[]|null} selected
 */
function categoryCte(selected) {
    const sel = selected && selected.length
        ? `max(case when a.seqcategoria in (${buildIntList(selected)}) then 1 else 0 end) sel`
        : '1 sel';
    return `
with cat as (select seqcategoria, seqcategoriapai, nivelhierarquia, categoria, nrodivisao
               from consinco.map_categoria where tipcategoria = 'M'),
anc as (select connect_by_root seqcategoria leaf, seqcategoria, nrodivisao, nivelhierarquia, categoria
          from cat connect by prior seqcategoriapai = seqcategoria and prior nrodivisao = nrodivisao),
fc as (select f.seqfamilia, f.nrodivisao,
              max(case when a.nivelhierarquia = 1 then a.seqcategoria end) s1,
              max(case when a.nivelhierarquia = 2 then a.seqcategoria end) s2,
              max(case when a.nivelhierarquia = 3 then a.seqcategoria end) s3,
              max(case when a.nivelhierarquia = 1 then a.categoria end) n1,
              max(case when a.nivelhierarquia = 2 then a.categoria end) n2,
              max(case when a.nivelhierarquia = 3 then a.categoria end) n3,
              ${sel}
         from consinco.map_famdivcateg f
         join anc a on a.leaf = f.seqcategoria and a.nrodivisao = f.nrodivisao
        where f.status = 'A'
        group by f.seqfamilia, f.nrodivisao)`;
}

/** O DW (até ontem). */
const DW_SOURCE = 'consinco.dwv_baseabcvenda';

/**
 * Venda de HOJE: o DW só tem até ontem. Mesma origem que o ETL do DW usa
 * (`etlv_basevenda` + `etlv_custodia`) e as mesmas fórmulas — cópia fiel de
 * `motor/extracao.py:fonte_producao` (validada em 30/11/2026: 0,002% de
 * diferença no custo). Usa o bind `:d_today`.
 * @param {number[]} stores
 */
function todaySource(stores) {
    return `(
select 1 agrupamento, g.dtaoperacao, g.nroempresa, g.seqnf, g.codgeraloper, g.nrosegmento, g.nrodivisao,
       g.seqcliente, cli.nomerazao nomerazaocliente, g.seqproduto, mp.seqfamilia, mp.desccompleta produto,
       (select max(fe.embalagem) from consinco.map_famembalagem fe
         where fe.seqfamilia = mp.seqfamilia and fe.qtdembalagem = g.qtdembalagem) embalagem,
       (select max(ff.seqfornecedor) from consinco.map_famfornec ff
         where ff.seqfamilia = mp.seqfamilia and ff.principal = 'S') seqfornecedorprincipal,
       g.indpromocao, g.seqpromocao, g.codproduto,
       g.sinal * g.qtdoperacao qtdoperacaounid,
       g.sinal * g.vlroperacao vlroperacao,
       g.sinal * g.ctoliq vlrctoliquido,
       g.sinal * g.imposto vlrimposto,
       g.sinal * (g.vlroperacao - g.ctoliq - decode(g.tipdocfiscal, 'D', g.vlrctoverba, 0) - g.imposto
                  - nvl(g.vlrdespoperacionalitem, 0) - g.vlrverbacompra) vlrlucratividadeliq,
       g.sinal * g.vlrpromoc vlrpromoc,
       g.sinal * g.vlrdespoperacionalitem vlrdespesa
  from (
select fv.dtaoperacao, fv.nroempresa, fv.seqnf, fv.codgeraloper, fv.seqcliente, fv.seqproduto, fv.qtdembalagem,
       fv.nrorepresentante,
       max(fv.tipdocfiscal) tipdocfiscal, decode(max(fv.tipcgo), 'E', -1, 1) sinal,
       max(fv.nrosegmento) nrosegmento, max(fv.nrodivisao) nrodivisao,
       sum(fv.qtdoperacao) qtdoperacao, sum(fv.vlroperacao) vlroperacao, sum(fv.vlrpromoc) vlrpromoc,
       decode(sum(fv.vlrpromoc), 0, 'N', 'S') indpromocao,
       max(fv.seqpromocao) seqpromocao, max(fv.codproduto) codproduto,
       sum(fv.vlrdespoperacionalitem) vlrdespoperacionalitem, sum(fv.vlrverbacompra) vlrverbacompra,
       max(cv.vlrctoverba) * max(fv.propqtdprodutobasefixo) * sum(fv.qtdoperacao) vlrctoverba,
       sum(fv.vlricmsst) + sum(fv.vlripi) + sum(fv.vlrpis) + sum(fv.vlrcofins)
         + decode(nvl(sum(fv.vlricmsefetivo), 0), 0, sum(fv.vlricms), sum(fv.vlricmsefetivo)) imposto,
       ( (max(cv.vlrctoproduto) + max(cv.vlrctoipi) - max(cv.vlrctocredicms) - max(cv.vlrctocredpis)
          - max(cv.vlrctocredcofins) + max(cv.vlrctoicmsst) + max(cv.vlrctodespnf) + max(cv.vlrctodespforanf)
          - max(cv.vlrctodctoforanf)) * max(fv.propqtdprodutobase) * max(fv.percacrescimocustorelac)
         + (- max(cv.vlrctocredicmspresum) - max(cv.vlrctocredicmsestorno) + max(cv.vlrctodespfixa)
            - max(cv.vlrctodescfixo)) * max(fv.percacrescimocustorelac)
         + max(decode(cv.qtdctovenda, 0, 0, cv.vlrctoverbavdaacr / cv.qtdctovenda))
            * max(fv.propqtdprodutobase) * max(fv.percacrescimocustorelac)
         - max(cv.vlrctoverba) * max(fv.propqtdprodutobasefixo)
       ) * sum(fv.qtdoperacao)
       + case when max(fv.indcontribicms) || max(fv.fisicajuridica) || max(fv.indconsumidorfinal)
                   || max(fv.tipdocfiscal) in ('SJNC', 'SJND')
              then max(cv.vlrctoimpostopresum) * max(fv.propqtdprodutobase) * sum(fv.qtdoperacao)
              else 0 end ctoliq
  from consinco.etlv_basevenda fv, consinco.etlv_custodia cv
 where cv.nroempresa(+) = fv.nroempresa
   and cv.seqproduto(+) = fv.seqprodutocusto
   and cv.dtaentradasaida(+) = fv.dtaoperacao
   and fv.dtaoperacao = to_date(:d_today, 'YYYY-MM-DD')
   and fv.nroempresa in (${buildIntList(stores)})
 group by fv.dtaoperacao, fv.nroempresa, fv.seqnf, fv.codgeraloper, fv.seqcliente, fv.seqproduto,
          fv.qtdembalagem, fv.nrorepresentante
       ) g
  join consinco.map_produto mp on mp.seqproduto = g.seqproduto
  left join consinco.ge_pessoa cli on cli.seqpessoa = g.seqcliente
)`;
}

// ─── Lucratividade ──────────────────────────────────────────────────────────

/** CGO → código do canal (`pdv`, `b2b`, `ifood`, `ecommerce`, `other`), a partir de `CHANNEL_CGOS`. */
const CHANNEL_CASE = `case ${Object.entries(CHANNEL_CGOS)
    .map(([code, cgos]) => `when b.codgeraloper in (${buildIntList(cgos)}) then '${code}'`)
    .join(' ')} else 'other' end`;

/** `group_by` → [expressão da chave, expressão do nome, junta fornecedor?]. Lista fechada. */
const GROUP_EXPRESSIONS = Object.freeze({
    total: [null, null, false],
    channel: [CHANNEL_CASE, null, false],
    store: ['b.nroempresa', null, false],
    category_level1: ['fc.s1', 'fc.n1', false],
    category_level2: ['fc.s2', `fc.n1 || ' > ' || fc.n2`, false],
    category_level3: ['fc.s3', `fc.n1 || ' > ' || fc.n2 || ' > ' || fc.n3`, false],
    product: ['b.seqproduto', `b.produto || ' (' || b.embalagem || ')'`, false],
    supplier: ['b.seqfornecedorprincipal', SUPPLIER_NAME, true],
    buyer: ['fd.seqcomprador', 'replace(replace(trim(mc.comprador), chr(10)), chr(13))', false],
    month: [`to_char(b.dtaoperacao, 'YYYY-MM')`, null, false],
    day: [`to_char(b.dtaoperacao, 'YYYY-MM-DD')`, null, false],
    promotion: [`nvl(b.indpromocao, 'N')`, null, false],
});

/**
 * Monta o SQL de venda/custo/imposto/lucratividade somados por período
 * (`P` = pedido, `B` = base) e pela dimensão escolhida.
 *
 * @param {{
 *   stores:number[], period:{start:string,end:string}, base?:{start:string,end:string}|null,
 *   segments:number[], cgos:number[], baseCategories:number[], groupBy:string,
 *   products?:number[]|null, categories?:number[]|null, buyers?:number[]|null, suppliers?:number[]|null,
 *   source:'dw'|'today', today?:string
 * }} p
 * @returns {{sql:string, binds:object}}
 */
function buildProfitabilityQuery(p) {
    const dim = GROUP_EXPRESSIONS[p.groupBy];
    if (!dim) throw new Error(`buildProfitabilityQuery: group_by desconhecido "${p.groupBy}"`);
    const [keyExpr, nameExpr, joinSupplier] = dim;

    const binds = { p_start: p.period.start, p_end: p.period.end };
    const inPeriod = `b.dtaoperacao between to_date(:p_start, 'YYYY-MM-DD') and to_date(:p_end, 'YYYY-MM-DD')`;
    let perExpr = `'P'`;
    let dates = inPeriod;
    if (p.base) {
        binds.b_start = p.base.start;
        binds.b_end = p.base.end;
        const inBase = `b.dtaoperacao between to_date(:b_start, 'YYYY-MM-DD') and to_date(:b_end, 'YYYY-MM-DD')`;
        perExpr = `case when ${inPeriod} then 'P' else 'B' end`;
        dates = `(${inPeriod} or ${inBase})`;
    }

    let filters = '';
    if (p.products?.length) filters += `
     and b.seqproduto in (${buildIntList(p.products)})`;
    if (p.buyers?.length) filters += `
     and fd.seqcomprador in (${buildIntList(p.buyers)})`;
    if (p.suppliers?.length) filters += `
     and b.seqfornecedorprincipal in (${buildIntList(p.suppliers)})`;

    let source = DW_SOURCE;
    if (p.source === 'today') {
        source = todaySource(p.stores);
        binds.d_today = p.today;
    }

    // O período (P/B) é calculado numa view interna e agrupado fora: expressão
    // com bind variable repetida no GROUP BY dá ORA-00979 no Oracle.
    const sql = `${categoryCte(p.categories)}
select per, ${keyExpr ? 'gkey, max(gname) gname' : 'null gkey, null gname'},
       sum(qty) qty, sum(sales) sales, sum(net_cost) net_cost, sum(taxes) taxes, sum(profit) profit,
       sum(promo_sales) promo_sales, sum(expense) expense, count(distinct seqnf) docs
  from (
  select ${perExpr} per,
         ${keyExpr || 'null'} gkey,
         ${nameExpr || 'null'} gname,
         b.qtdoperacaounid qty, b.vlroperacao sales, b.vlrctoliquido net_cost, b.vlrimposto taxes,
         b.vlrlucratividadeliq profit, b.vlrpromoc promo_sales, b.vlrdespesa expense, b.seqnf
    from ${source} b
    join fc on fc.seqfamilia = b.seqfamilia and fc.nrodivisao = b.nrodivisao
    left join consinco.map_famdivisao fd on fd.seqfamilia = b.seqfamilia and fd.nrodivisao = b.nrodivisao
    left join consinco.max_comprador mc on mc.seqcomprador = fd.seqcomprador${joinSupplier ? SUPPLIER_JOINS.replace(/%SUPPLIER%/g, 'b.seqfornecedorprincipal') : ''}
   where b.nroempresa in (${buildIntList(p.stores)})
     and ${dates}
     and b.agrupamento = 1
     and b.nrosegmento in (${buildIntList(p.segments)})
     and b.codgeraloper in (${buildIntList(p.cgos)})
     and fc.s1 in (${buildIntList(p.baseCategories)})
     and fc.sel = 1${filters}
  )
 group by per${keyExpr ? ', gkey' : ''}`;

    return { sql, binds };
}

/** @param {{timeoutMs?:number, signal?:AbortSignal}} [options] */
async function sumProfitability(params, options = {}) {
    const { sql, binds } = buildProfitabilityQuery(params);
    return acppQuery(sql, binds, options);
}

// ─── Relatório de Lucratividade (worker) ────────────────────────────────────
//
// Cópia de `motor/extracao.py` (sql_vendas, sql_b2b_clientes, sql_verbas).
// Diferenças: datas por bind (P1/P2), agrupamento numa view interna (bind
// repetido no GROUP BY dá ORA-00979) e filtros opcionais de produto e
// fornecedor, que o Python não tinha.

/**
 * Promoções de validade/vencimento — os nomes são digitados, então a busca
 * aceita erros comuns (VALIDDAE, VALIADE, VENCTO, VECIMENTO...). VALDA (marca)
 * fica de fora. Mesmas expressões do Python (`RX_VENC`, `RX_VALID`, `RX_EXCLUI`).
 */
const RX_EXPIRY = 'VENC|VCTO|V[EI]?N?C[IE]?M[EI]?N';
const RX_VALIDITY = '(^|[^A-Z])VAL[A-Z]{0,3}D[A-Z]{1,5}([^A-Z]|$)';
const RX_VALIDITY_EXCLUDE = '(^|[^A-Z])VALDA([^A-Z]|$)';

/**
 * CTEs `cod` (códigos da etiqueta "Produtos próximos ao vencimento") e `pr`
 * (promoções de vencimento `V` ou validade `D`).
 * @param {number[]} stores
 */
function validityCte(stores) {
    return `,
cod as (select distinct codacesso from consinco.map_prodcodigovencimento),
pr as (select seqpromocao, nroempresa,
              max(case when regexp_like(upper(promocao), '${RX_EXPIRY}') then 'V' else 'D' end) tipo,
              max(upper(trim(promocao))) nome
         from consinco.mrl_promocao
        where nroempresa in (${buildIntList(stores)})
          and (regexp_like(upper(promocao), '${RX_EXPIRY}')
               or (regexp_like(upper(promocao), '${RX_VALIDITY}') and not regexp_like(upper(promocao), '${RX_VALIDITY_EXCLUDE}')))
        group by seqpromocao, nroempresa)`;
}

const P1_RANGE = `between to_date(:p1_start, 'YYYY-MM-DD') and to_date(:p1_end, 'YYYY-MM-DD')`;
const P2_RANGE = `between to_date(:p2_start, 'YYYY-MM-DD') and to_date(:p2_end, 'YYYY-MM-DD')`;

/**
 * Binds e origem comuns às consultas do relatório.
 * @param {{p1:{start:string,end:string}, p2:{start:string,end:string}, stores:number[], source:'dw'|'today', today?:string}} p
 */
function _reportSource(p) {
    const binds = { p1_start: p.p1.start, p1_end: p.p1.end, p2_start: p.p2.start, p2_end: p.p2.end };
    if (p.source === 'today') {
        binds.d_today = p.today;
        return { source: todaySource(p.stores), binds };
    }
    return { source: DW_SOURCE, binds };
}

/** Filtros opcionais de comprador, produto e fornecedor (`and ...`). */
function _reportFilters(p) {
    let f = '';
    if (p.buyers?.length) f += ` and fd.seqcomprador in (${buildIntList(p.buyers)})`;
    if (p.products?.length) f += ` and b.seqproduto in (${buildIntList(p.products)})`;
    if (p.suppliers?.length) f += ` and b.seqfornecedorprincipal in (${buildIntList(p.suppliers)})`;
    return f;
}

/**
 * Venda por período × origem de validade × CGO × categoria (N1/N2/N3) ×
 * produto × oferta — a "folha" da decomposição da margem.
 *
 * @param {{
 *   stores:number[], p1:{start:string,end:string}, p2:{start:string,end:string},
 *   segments:number[], cgos:number[], baseCategories:number[],
 *   categories?:number[]|null, buyers?:number[]|null, products?:number[]|null, suppliers?:number[]|null,
 *   source:'dw'|'today', today?:string
 * }} p
 * @returns {{sql:string, binds:object}}
 */
function buildReportSalesQuery(p) {
    const { source, binds } = _reportSource(p);
    const sql = `${categoryCte(p.categories)}${validityCte(p.stores)}
select per, venc, max(promocao_venc) promocao_venc, cgo, n1, n2, n3, seqproduto,
       max(produto) produto, max(emb) emb, promo,
       sum(qtd) qtd, sum(vlr) vlr, sum(ctoliq) ctoliq, sum(imposto) imposto, sum(lucro) lucro,
       sum(vlrpromoc) vlrpromoc, sum(despesa) despesa, count(distinct seqnf) ndoc,
       max(comprador) comprador, max(comp_status) comp_status, max(seqfornec) seqfornec,
       max(fornecedor) fornecedor, max(forn_interno) forn_interno
  from (
  select case when b.dtaoperacao ${P1_RANGE} then 'P1' else 'P2' end per,
         case when cod.codacesso is not null then 'E' else nvl(pr.tipo, 'N') end venc,
         case when cod.codacesso is null then pr.nome end promocao_venc,
         b.codgeraloper cgo, fc.n1, fc.n2, fc.n3, b.seqproduto, b.produto, b.embalagem emb,
         nvl(b.indpromocao, 'N') promo,
         b.qtdoperacaounid qtd, b.vlroperacao vlr, b.vlrctoliquido ctoliq, b.vlrimposto imposto,
         b.vlrlucratividadeliq lucro, b.vlrpromoc vlrpromoc, b.vlrdespesa despesa, b.seqnf,
         replace(replace(trim(mc.comprador), chr(10)), chr(13)) comprador, mc.status comp_status,
         b.seqfornecedorprincipal seqfornec, ${SUPPLIER_NAME} fornecedor,
         case when ie.seqpessoaemp is not null then 'S' else 'N' end forn_interno
    from ${source} b
    join fc on fc.seqfamilia = b.seqfamilia and fc.nrodivisao = b.nrodivisao
    left join consinco.map_famdivisao fd on fd.seqfamilia = b.seqfamilia and fd.nrodivisao = b.nrodivisao
    left join consinco.max_comprador mc on mc.seqcomprador = fd.seqcomprador${SUPPLIER_JOINS.replace(/%SUPPLIER%/g, 'b.seqfornecedorprincipal')}
    left join cod on cod.codacesso = b.codproduto
    left join pr on pr.seqpromocao = b.seqpromocao and pr.nroempresa = b.nroempresa
   where b.nroempresa in (${buildIntList(p.stores)})
     and (b.dtaoperacao ${P1_RANGE} or b.dtaoperacao ${P2_RANGE})
     and b.agrupamento = 1
     and b.nrosegmento in (${buildIntList(p.segments)})
     and b.codgeraloper in (${buildIntList(p.cgos)})
     and fc.s1 in (${buildIntList(p.baseCategories)})
     and fc.sel = 1${_reportFilters(p)}
  )
 group by per, venc, cgo, n1, n2, n3, seqproduto, promo`;
    return { sql, binds };
}

/**
 * Clientes B2B (CGO 518/529) por período e categoria N1, marcando se a venda
 * está dentro do recorte da análise (`na_analise`). Como no Python, o filtro de
 * comprador restringe também o total do cliente; produto e fornecedor só
 * entram na marcação.
 * @param {Parameters<typeof buildReportSalesQuery>[0]} p
 */
function buildReportB2bQuery(p) {
    const { source, binds } = _reportSource(p);
    const buyers = p.buyers?.length ? ` and fd.seqcomprador in (${buildIntList(p.buyers)})` : '';
    const sql = `${categoryCte(p.categories)}
select per, seqcliente, max(cliente) cliente, n1, na_analise,
       count(distinct seqnf) ndoc, sum(vlr) vlr, sum(lucro) lucro
  from (
  select case when b.dtaoperacao ${P1_RANGE} then 'P1' else 'P2' end per,
         b.seqcliente, b.nomerazaocliente cliente, nvl(fc.n1, '(SEM CATEGORIA)') n1,
         case when fc.s1 in (${buildIntList(p.baseCategories)}) and fc.sel = 1${_reportFilters(p)}
              then 'S' else 'N' end na_analise,
         b.seqnf, b.vlroperacao vlr, b.vlrlucratividadeliq lucro
    from ${source} b
    left join fc on fc.seqfamilia = b.seqfamilia and fc.nrodivisao = b.nrodivisao
    left join consinco.map_famdivisao fd on fd.seqfamilia = b.seqfamilia and fd.nrodivisao = b.nrodivisao
   where b.nroempresa in (${buildIntList(p.stores)})
     and (b.dtaoperacao ${P1_RANGE} or b.dtaoperacao ${P2_RANGE})
     and b.agrupamento = 1
     and b.nrosegmento in (${buildIntList(p.segments)})
     and b.codgeraloper in (${buildIntList(CHANNEL_CGOS.b2b)})${buyers}
  )
 group by per, seqcliente, n1, na_analise`;
    return { sql, binds };
}

/**
 * Verba sell out (Verba Bon. da Consulta Produtos) consumida em cada período,
 * por produto (`MRL_LECUSTOVERBA`). Base produção: já inclui hoje.
 * @param {{stores:number[], p1:{start:string,end:string}, p2:{start:string,end:string}}} p
 */
function buildReportVerbasQuery(p) {
    const binds = { p1_start: p.p1.start, p1_end: p.p1.end, p2_start: p.p2.start, p2_end: p.p2.end };
    const sql = `
select per, seqproduto, sum(vlr) vlrverba
  from (
  select case when trunc(v.dtamovimento) ${P1_RANGE} then 'P1' else 'P2' end per, v.seqproduto,
         nvl(v.qtdutilizadaverba, 0) * nvl(v.vlrunitverba, 0) + nvl(v.vlrapurverbapct, 0) vlr
    from consinco.mrl_lecustoverba v
   where v.nroempresa in (${buildIntList(p.stores)})
     and (v.dtamovimento between to_date(:p1_start, 'YYYY-MM-DD') and to_date(:p1_end, 'YYYY-MM-DD') + 0.99999
          or v.dtamovimento between to_date(:p2_start, 'YYYY-MM-DD') and to_date(:p2_end, 'YYYY-MM-DD') + 0.99999)
  )
 group by per, seqproduto
having sum(vlr) <> 0`;
    return { sql, binds };
}

/** @param {Parameters<typeof buildReportSalesQuery>[0]} params @param {{timeoutMs?:number, signal?:AbortSignal}} [options] */
async function findReportSales(params, options) {
    const { sql, binds } = buildReportSalesQuery(params);
    return acppQuery(sql, binds, options);
}

/** @param {Parameters<typeof buildReportB2bQuery>[0]} params @param {{timeoutMs?:number, signal?:AbortSignal}} [options] */
async function findReportB2bClients(params, options) {
    const { sql, binds } = buildReportB2bQuery(params);
    return acppQuery(sql, binds, options);
}

/** @param {Parameters<typeof buildReportVerbasQuery>[0]} params @param {{timeoutMs?:number, signal?:AbortSignal}} [options] */
async function findReportVerbas(params, options) {
    const { sql, binds } = buildReportVerbasQuery(params);
    return acppQuery(sql, binds, options);
}

// ─── Cadastros ──────────────────────────────────────────────────────────────

const SQL_ACTIVE_STORES = `
SELECT nroempresa, nomereduzido
  FROM consinco.max_empresa
 WHERE status = 'A'
 ORDER BY nroempresa`;

async function findActiveStores() {
    return acppQuery(SQL_ACTIVE_STORES, {}, FAST);
}

/** Compradores com famílias vinculadas na divisão. */
const SQL_BUYERS = `
SELECT c.seqcomprador, MAX(c.comprador) comprador, MAX(c.status) status, COUNT(DISTINCT f.seqfamilia) familias
  FROM consinco.max_comprador c
  JOIN consinco.map_famdivisao f ON f.seqcomprador = c.seqcomprador AND f.nrodivisao = :division
 GROUP BY c.seqcomprador`;

async function findBuyers(division) {
    return acppQuery(SQL_BUYERS, { division }, FAST);
}

/** Árvore de categorias a partir dos departamentos do relatório. */
function buildCategoryTreeQuery(baseCategories, division) {
    return {
        sql: `
SELECT seqcategoria, seqcategoriapai, nivelhierarquia, categoria
  FROM consinco.map_categoria
 WHERE tipcategoria = 'M' AND statuscategor = 'A' AND nrodivisao = :division
 START WITH seqcategoria IN (${buildIntList(baseCategories)}) AND nivelhierarquia = 1
CONNECT BY PRIOR seqcategoria = seqcategoriapai AND PRIOR nrodivisao = nrodivisao`,
        binds: { division },
    };
}

async function findCategoryTree(baseCategories, division) {
    const { sql, binds } = buildCategoryTreeQuery(baseCategories, division);
    return acppQuery(sql, binds, FAST);
}

/**
 * Busca de produto do Simulador (`busca_banco.sql`): PLU, EAN/DUN, código
 * interno ou descrição. Até 200 linhas, PLU e EAN primeiro.
 *
 * @param {{usePlu:boolean, plu:number, code:string, codeTypes:string[], useDescription:boolean, pattern:string}} p
 */
function buildProductSearchQuery(p) {
    const ALLOWED = new Set(['E', 'D', 'B']);
    const types = p.codeTypes.filter(t => ALLOWED.has(t));
    return {
        sql: `
select * from (
  select seqproduto, desccompleta, tipo, codigo, qtdembalagem from (
    select p.seqproduto, p.desccompleta, 'PLU' tipo, to_char(p.seqproduto) codigo, cast(null as number) qtdembalagem, 0 ord
      from consinco.map_produto p
     where 1 = :use_plu and p.seqproduto = :plu
    union all
    select p.seqproduto, p.desccompleta, decode(c.tipcodigo, 'D', 'DUN', 'B', 'Interno', 'EAN') tipo,
           trim(c.codacesso) codigo, c.qtdembalagem, decode(c.tipcodigo, 'B', 2, 1) ord
      from consinco.map_prodcodigo c
      join consinco.map_produto p on p.seqproduto = c.seqproduto
     where ltrim(trim(c.codacesso), '0') = ltrim(trim(:code), '0')
       and c.tipcodigo in (${types.length ? types.map(t => `'${t}'`).join(',') : `'#'`})
    union all
    select p.seqproduto, p.desccompleta, 'Descricao' tipo, to_char(p.seqproduto) codigo, cast(null as number) qtdembalagem, 3 ord
      from consinco.map_produto p
     where 1 = :use_desc
       and ${noAccent('p.desccompleta')} like :pattern
  ) order by ord, desccompleta
) where rownum <= 200`,
        binds: {
            use_plu: p.usePlu ? 1 : 0,
            plu: p.usePlu ? p.plu : -1,
            code: types.length ? p.code : '#',
            use_desc: p.useDescription ? 1 : 0,
            pattern: p.pattern,
        },
    };
}

async function searchProducts(params) {
    const { sql, binds } = buildProductSearchQuery(params);
    return acppQuery(sql, binds, FAST);
}

const SQL_PRODUCT_NAME = `SELECT seqproduto, desccompleta FROM consinco.map_produto WHERE seqproduto = :plu`;

async function findProductName(plu) {
    const rows = await acppQuery(SQL_PRODUCT_NAME, { plu }, FAST);
    return rows[0] ? String(rows[0].DESCCOMPLETA ?? '').trim() : null;
}

/** Fornecedores principais de alguma família, por nome (razão ou fantasia) ou código. */
function buildSupplierSearchQuery({ pattern, code, limit }) {
    const nameCond = `(${noAccent('p.nomerazao')} like :pattern or ${noAccent('p.fantasia')} like :pattern)`;
    const cond = code !== null && code !== undefined ? `(p.seqpessoa = :code or ${nameCond})` : nameCond;
    const binds = { pattern, max_rows: limit };
    if (code !== null && code !== undefined) binds.code = code;
    return {
        sql: `
select * from (
  select p.seqpessoa, p.nomerazao, p.fantasia
    from consinco.ge_pessoa p
   where exists (select 1 from consinco.map_famfornec ff where ff.seqfornecedor = p.seqpessoa and ff.principal = 'S')
     and ${cond}
   order by p.nomerazao)
 where rownum <= :max_rows`,
        binds,
    };
}

async function searchSuppliers(params) {
    const { sql, binds } = buildSupplierSearchQuery(params);
    return acppQuery(sql, binds, FAST);
}

// ─── Preço (Simulador) ──────────────────────────────────────────────────────

/** Custos, índices e preços de UM produto em UMA loja (`simulacao.sql` do Simulador). */
const SQL_PRICE_SIMULATION = `
select g.nroempresa, g.nomereduzido, g.metodoprecificacao,
 round(g.cmultvlrnf/g.padraoembvenda*:pack,6) custo_nf,
 round(nvl(g.cmultcbs,0)/g.padraoembvenda*:pack,6) cbs,
 round(nvl(g.cmultibsuf,0)/g.padraoembvenda*:pack,6) ibs_uf,
 round(nvl(g.cmultibsmun,0)/g.padraoembvenda*:pack,6) ibs_mun,
 round(nvl(g.cmultis,0)/g.padraoembvenda*:pack,6) imp_seletivo,
 round(decode(g.indfaturaipi,'S',g.cmultvlrnf*g.peraliqipient/100,g.cmultipi)/g.padraoembvenda*:pack,6) ipi,
 round(g.cmulticmsst/g.padraoembvenda*:pack,6) icms_st,
 round(g.cmultdespnf/g.padraoembvenda*:pack,6) desp_nf,
 round(decode(g.metodoprecificacao,'L',nvl(g.cmultcredcbs,0)+nvl(g.cmultcredibsuf,0)+nvl(g.cmultcredibsmun,0),0)/g.padraoembvenda*:pack,6) cred_cbs_ibs,
 round(decode(g.metodoprecificacao,'L',nvl(g.cmultcredicms,0),0)/g.padraoembvenda*:pack,6) cred_icms,
 round(nvl(g.cmultcredicmsantecip,0)/g.padraoembvenda*:pack,6) cred_icms_antecip,
 round(decode(g.metodoprecificacao,'B',0,nvl(g.cmultcredpis,0)+nvl(g.cmultcredcofins,0))/g.padraoembvenda*:pack,6) cred_piscofins,
 round(decode(g.metodoprecificacao,'L',nvl(g.cmultcredipi,0),0)/g.padraoembvenda*:pack,6) cred_ipi,
 round(nvl(g.cmultdespforanf,0)/g.padraoembvenda*:pack,6) despesas,
 round(nvl(g.cmultvlrcompror,0)/g.padraoembvenda*:pack,6) compror,
 round(nvl(g.custoverba,0)/g.padraoembvenda*:pack,6) verba_bonif,
 round(nvl(g.custoverbaacr,0)/g.padraoembvenda*:pack,6) verba_acresc,
 round(nvl(g.cmultdctoforanf,0)/g.padraoembvenda*:pack,6) descontos,
 round((g.vlrcustoliquido - nvl(g.custoverba,0) + nvl(g.custoverbaacr,0))/g.padraoembvenda*:pack,6) custo_liquido_bd,
 nvl(e.perdespoperacional,0) per_desp_oper,
 nvl(e.percpmf,0)+nvl(e.perir,0)+nvl(e.peroutroimposto,0)
   + case when f.situacaonfpissai in ('01','02') then nvl(e.perpis,0) else 0 end
   + case when f.situacaonfcofinssai in ('01','02') then nvl(e.percofins,0) else 0 end per_outros_imp,
 case when f.situacaonfpissai in ('01','02') then nvl(e.perpis,0) else 0 end
   + case when f.situacaonfcofinssai in ('01','02') then nvl(e.percofins,0) else 0 end per_piscofins,
 nvl(t.peraliqicmscalcpreco, nvl(t.peraliquotaicms,0) * nvl(t.pertributado,100) / 100) per_icms,
 nvl(fs.percomissaonormalfs,0) per_comissao,
 nvl(consinco.fbuscamargemlucrocadastro(g.seqproduto, g.nroempresa, :pack, e.nrosegmentoprinc),0) per_margem_cadastro,
 s.precovalidnormal preco_normal,
 s.precovalidpromoc preco_promoc,
 s.statusvenda
from consinco.maxv_consproduto_gcustos g
join consinco.max_empresa e on e.nroempresa = g.nroempresa
join consinco.max_divisao d on d.nrodivisao = e.nrodivisao
join consinco.map_produto p on p.seqproduto = g.seqproduto
join consinco.map_familia f on f.seqfamilia = p.seqfamilia
left join consinco.map_famdivisao fd on fd.seqfamilia = p.seqfamilia and fd.nrodivisao = e.nrodivisao
left join consinco.mad_famsegmento fs on fs.seqfamilia = p.seqfamilia and fs.nrosegmento = e.nrosegmentoprinc
left join consinco.mrl_prodempseg s on s.seqproduto = g.seqproduto and s.nroempresa = g.nroempresa
  and s.nrosegmento = e.nrosegmentoprinc and s.qtdembalagem = :pack
outer apply (select x.peraliquotaicms, x.pertributado, x.peraliqicmscalcpreco
  from table(consinco.pkg_carregaimposto.fc_buscatributacao(g.seqproduto, 'S', fd.nrotributacao,
    decode(d.tipdivisao,'A','SC','SN'), 0, e.uf, e.uf, e.nroempresa, 3, trunc(sysdate))) x
  where rownum = 1) t
where g.seqproduto = :plu
  and g.nroempresa = :store
  and e.status = 'A'
order by g.nroempresa`;

async function findPriceSimulation(plu, store, pack) {
    return acppQuery(SQL_PRICE_SIMULATION, { plu, store, pack }, FAST);
}

/** Preços de concorrentes ATIVOS (validade >= hoje), como a tela de pesquisa do Consinco. */
const SQL_COMPETITORS = `
select g.fantasia concorrente,
       to_char(c.dtapesquisa, 'DD/MM/YYYY') dtapesquisa,
       to_char(c.dtavalidade, 'DD/MM/YYYY') dtavalidade,
       c.tipprecoconcor tipo,
       c.vlrprecopraticado preco,
       nvl(c.qtdembpreco, 1) qtdembpreco
from consinco.mrl_cotacao c
join consinco.map_produto pr on pr.seqfamilia = c.seqfamilia
join consinco.ge_pessoa g on g.seqpessoa = c.seqconcorrente
where pr.seqproduto = :plu
  and c.nroempresa = :store
  and c.vlrprecopraticado > 0
  and c.dtavalidade >= trunc(sysdate)
  and exists (select 1 from consinco.mrl_concorrente d
               where d.seqconcorrente = c.seqconcorrente
                 and (exists (select 1 from consinco.mrl_concorrenteempresa e
                               where e.seqconcorrente = d.seqconcorrente and e.nroempresa = c.nroempresa)
                      or not exists (select 1 from consinco.mrl_concorrenteempresa e
                                      where e.seqconcorrente = d.seqconcorrente and e.nroempresa != c.nroempresa)))
order by c.dtapesquisa desc, g.fantasia, c.vlrprecopraticado`;

async function findCompetitorPrices(plu, store) {
    return acppQuery(SQL_COMPETITORS, { plu, store }, FAST);
}

/** Embalagens da família do produto (`embalagens_banco` do Simulador), da menor para a maior. */
const SQL_PRODUCT_PACKAGES = `
select e.qtdembalagem, e.embalagem
  from consinco.map_famembalagem e
  join consinco.map_produto p on p.seqfamilia = e.seqfamilia
 where p.seqproduto = :plu
 order by e.qtdembalagem`;

async function findProductPackages(plu) {
    return acppQuery(SQL_PRODUCT_PACKAGES, { plu }, FAST);
}

// ─── Estoque ────────────────────────────────────────────────────────────────

/**
 * Foto do estoque de hoje (local LOJA), por item e loja — mesma origem e
 * campos da Análise de Estoque (`mrl_produtoempresa`), sem receitas e lotes.
 *
 * @param {{stores:number[], baseCategories:number[], division:number, products?:number[]|null,
 *          categories?:number[]|null, buyers?:number[]|null, suppliers?:number[]|null}} p
 */
function buildStockQuery(p) {
    let filters = '';
    if (p.products?.length) filters += `\n           and pe.seqproduto in (${buildIntList(p.products)})`;
    if (p.buyers?.length) filters += `\n           and fd.seqcomprador in (${buildIntList(p.buyers)})`;
    const outer = p.suppliers?.length ? `\n where x.seqfornec in (${buildIntList(p.suppliers)})` : '';
    return {
        sql: `${categoryCte(p.categories)}
select x.*, ${SUPPLIER_NAME} fornecedor
  from (select pe.nroempresa, e.nomereduzido loja, pe.seqproduto, p.desccompleta produto, fc.n1, fc.n2, fc.n3,
               nvl(pe.estqloja, 0) estq,
               nvl(pe.qtdreservadavda, 0) + nvl(pe.qtdreservadareceb, 0) + nvl(pe.qtdreservadafixa, 0) reserva,
               nvl(pe.medvdiageral, 0) vdadia, nvl(pe.cmultcusliquidoemp, 0) custo,
               to_char(pe.dtaultvenda, 'YYYY-MM-DD') dtaultvenda, to_char(pe.dtaultentrada, 'YYYY-MM-DD') dtaultentrada,
               pe.statuscompra,
               case when nvl(p.pzovalidadedia, 0) > 0 then p.pzovalidadedia
                    when nvl(p.pzovalidademes, 0) > 0 then p.pzovalidademes * 30 end prazo,
               replace(replace(trim(mc.comprador), chr(10)), chr(13)) comprador,
               (select max(ff.seqfornecedor) from consinco.map_famfornec ff
                 where ff.seqfamilia = p.seqfamilia and ff.principal = 'S') seqfornec
          from consinco.mrl_produtoempresa pe
          join consinco.map_produto p on p.seqproduto = pe.seqproduto
          join fc on fc.seqfamilia = p.seqfamilia and fc.nrodivisao = :division
          join consinco.max_empresa e on e.nroempresa = pe.nroempresa
          left join consinco.map_famdivisao fd on fd.seqfamilia = p.seqfamilia and fd.nrodivisao = :division
          left join consinco.max_comprador mc on mc.seqcomprador = fd.seqcomprador
         where pe.nroempresa in (${buildIntList(p.stores)})
           and fc.s1 in (${buildIntList(p.baseCategories)})
           and fc.sel = 1${filters}
           and (nvl(pe.estqloja, 0) <> 0 or nvl(pe.medvdiageral, 0) > 0)) x${SUPPLIER_JOINS.replace(/%SUPPLIER%/g, 'x.seqfornec')}${outer}`,
        binds: { division: p.division },
    };
}

async function findStockSnapshot(params) {
    const { sql, binds } = buildStockQuery(params);
    return acppQuery(sql, binds);
}

module.exports = {
    // fragmentos (usados também pela Análise de Estoque em fila)
    categoryCte,
    SUPPLIER_NAME,
    SUPPLIER_JOINS,
    // builders (puros — cobertos por teste)
    buildProfitabilityQuery,
    buildCategoryTreeQuery,
    buildProductSearchQuery,
    buildSupplierSearchQuery,
    buildStockQuery,
    buildReportSalesQuery,
    buildReportB2bQuery,
    buildReportVerbasQuery,
    GROUP_EXPRESSIONS,
    // execução
    sumProfitability,
    findActiveStores,
    findBuyers,
    findCategoryTree,
    searchProducts,
    findProductName,
    searchSuppliers,
    findPriceSimulation,
    findCompetitorPrices,
    findProductPackages,
    findStockSnapshot,
    findReportSales,
    findReportB2bClients,
    findReportVerbas,
};
