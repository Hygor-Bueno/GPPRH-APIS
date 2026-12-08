/**
 * Smoke test do ACPP (Análise Comercial) contra o Consinco REAL — NÃO altera nada.
 *
 * Responde, antes do deploy:
 *   1. a conexão do pool do ACPP cai no srvora01? (trava de servidor)
 *   2. o usuário Oracle da API enxerga todas as views/tabelas que o ACPP lê?
 *   3. a lucratividade bate com a referência da ferramenta Python?
 *      (loja 1, 01–10/10/2026 = 34,45% e 01–10/11/2026 = 34,60%)
 *   4. quanto tempo cada consulta leva e qual o tamanho da resposta
 *      (≈ tokens que o assistente vai gastar para ler).
 *
 * Usa os MESMOS casos de uso das rotas (`application/acpp`), sem HTTP e sem login.
 *
 * Uso (no servidor 192.168.0.99, ANTES do deploy — o container em produção
 * não é tocado; a imagem de teste é descartável):
 *
 *   cd /home/administrador/Documents/gpprh/api-acpp
 *   docker build -f Dockerfile.internal -t acpp-smoke:local .
 *   docker run -d --name acpp-smoke -v "$PWD/../api/.env:/app/.env:ro" \
 *     -e LD_LIBRARY_PATH=/opt/oracle/instantclient_19_27 -e TZ=America/Sao_Paulo \
 *     -v /opt/oracle/instantclient_19_27:/opt/oracle/instantclient_19_27:ro \
 *     -v "$PWD/scripts:/app/scripts:ro" \
 *     acpp-smoke:local node scripts/acpp-smoke.js
 *   docker logs -f acpp-smoke            # Ctrl+C aqui só para de acompanhar
 *   docker logs acpp-smoke > acpp-smoke.txt 2>&1
 *   docker rm acpp-smoke
 *   docker image rm acpp-smoke:local
 *
 * Em segundo plano (`-d`) porque a lucratividade leva minutos por consulta:
 * em primeiro plano, um Ctrl+C deixava o container vivo e a imagem não saía.
 *
 * Flags:
 *   --store=1        loja usada nos testes de preço/estoque (padrão 1)
 *   --skip-heavy     pula a lucratividade de todas as lojas (a consulta mais pesada)
 */

'use strict';

require('dotenv').config();

const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'modules', 'global');
const { currentHost, closeAcppPool, acppQuery } = require(path.join(SRC, 'repositories/oracle/acpp.oracle.connection'));
const { AcppCatalogUseCases } = require(path.join(SRC, 'application/acpp/catalog/acpp-catalog.use-cases'));
const { AcppProfitabilityUseCases } = require(path.join(SRC, 'application/acpp/profitability/acpp-profitability.use-cases'));
const { AcppPricingUseCases } = require(path.join(SRC, 'application/acpp/pricing/acpp-pricing.use-cases'));
const { AcppStockUseCases } = require(path.join(SRC, 'application/acpp/stock/acpp-stock.use-cases'));
const { OracleCatalogRepository } = require(path.join(SRC, 'infrastructure/acpp/oracle-catalog.repository'));
const { OracleProfitabilityRepository } = require(path.join(SRC, 'infrastructure/acpp/oracle-profitability.repository'));
const { OraclePricingRepository } = require(path.join(SRC, 'infrastructure/acpp/oracle-pricing.repository'));
const { OracleStockRepository } = require(path.join(SRC, 'infrastructure/acpp/oracle-stock.repository'));
const { localClock } = require(path.join(SRC, 'domain/acpp/period.rules'));
const { ProfitabilityReportBuilder } = require(path.join(SRC, 'application/acpp/report/profitability-report.builder'));
const { OracleReportRepository } = require(path.join(SRC, 'infrastructure/acpp/oracle-report.repository'));
const { EFFECTS, EFFECT_NAMES } = require(path.join(SRC, 'domain/acpp/report/report.constants'));

const args = process.argv.slice(2).reduce((acc, a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    acc[k] = v === undefined ? true : v;
    return acc;
}, {});
const STORE = Number(args.store || 1);

/** Objetos lidos pelo ACPP (schema CONSINCO). */
const OBJECTS = [
    'dwv_baseabcvenda', 'etlv_basevenda', 'etlv_custodia', 'map_categoria', 'map_famdivcateg', 'map_famdivisao',
    'max_comprador', 'ge_pessoa', 'max_empresa', 'map_produto', 'map_prodcodigo', 'map_famfornec', 'map_famembalagem',
    'maxv_consproduto_gcustos', 'max_divisao', 'map_familia', 'mad_famsegmento', 'mrl_prodempseg', 'mrl_cotacao',
    'mrl_concorrente', 'mrl_concorrenteempresa', 'mrl_produtoempresa',
    // relatório de Lucratividade (worker)
    'map_prodcodigovencimento', 'mrl_promocao', 'mrl_lecustoverba',
];

const results = [];
let failures = 0;

function line(status, name, detail = '') {
    if (status === 'FALHA') failures++;
    results.push({ status, name, detail });
    console.log(`${status.padEnd(5)} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function timed(name, fn, check) {
    const t0 = Date.now();
    // Consultas longas não imprimem nada: avisa o que está rodando, para não parecer travado.
    console.log(`...   ${name} (rodando)`);
    try {
        const data = await fn();
        const ms = Date.now() - t0;
        const chars = JSON.stringify(data).length;
        const extra = check ? check(data) : '';
        line(extra && extra.startsWith('!') ? 'FALHA' : 'OK', name,
            `${(ms / 1000).toFixed(1)} s, ${chars} caracteres (~${Math.round(chars / 4)} tokens)${extra ? `; ${extra.replace(/^!/, '')}` : ''}`);
        return data;
    } catch (err) {
        line('FALHA', name, `${((Date.now() - t0) / 1000).toFixed(1)} s — ${err.message}`);
        return null;
    }
}

const shift = (iso, days) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
};

async function main() {
    console.log(`ACPP smoke — ${new Date().toISOString()} — loja de teste ${STORE}\n`);

    // 1. Trava de servidor
    try {
        const h = await currentHost();
        line('OK', 'Servidor Oracle', `conectado em "${h.host}" (esperado: ${h.expected || 'sem trava'})`);
    } catch (err) {
        line('FALHA', 'Servidor Oracle', err.message);
        console.log('\nSem conexão válida não há o que testar.');
        return;
    }

    // 2. Acesso às views/tabelas
    const missing = [];
    for (const obj of OBJECTS) {
        console.log(`...   acesso a consinco.${obj}`);
        try {
            await acppQuery(`SELECT 1 FROM consinco.${obj} WHERE ROWNUM = 1`);
        } catch (err) {
            missing.push(`${obj} (${String(err.message).split('\n')[0]})`);
        }
    }
    if (missing.length) line('FALHA', 'Acesso às views do Consinco', `sem acesso a: ${missing.join('; ')}`);
    else line('OK', 'Acesso às views do Consinco', `${OBJECTS.length} objetos`);

    const catalog = new AcppCatalogUseCases({ oracleRepository: new OracleCatalogRepository() });
    const profit = new AcppProfitabilityUseCases({ oracleRepository: new OracleProfitabilityRepository(), catalog });
    const pricing = new AcppPricingUseCases({ oracleRepository: new OraclePricingRepository(), catalog });
    const stock = new AcppStockUseCases({ oracleRepository: new OracleStockRepository(), catalog });
    const today = localClock().date;

    // 3. Referência da ferramenta Python
    await timed('Referência loja 1 (out × nov/2026)', () => profit.getProfitability({
        stores: '1', start: '2026-11-01', end: '2026-11-10', baseStart: '2026-10-01', baseEnd: '2026-10-10',
    }), r => {
        const p = r.totals.period.margin_pct, b = r.totals.base.margin_pct;
        const ok = Math.abs(p - 34.60) <= 0.01 && Math.abs(b - 34.45) <= 0.01;
        return `${ok ? '' : '!'}margem base ${b}% (Python 34,45%) → período ${p}% (Python 34,60%)`;
    });

    // 3b. Relatório de Lucratividade (motor portado do Python) — mesma referência
    const report = new ProfitabilityReportBuilder({ oracleRepository: new OracleReportRepository(), catalog });
    let bridge = null;
    await timed('Relatório de Lucratividade loja 1 (out × nov/2026)', async () => {
        const req = await report.resolveRequest({
            stores: '1', p1Start: '2026-10-01', p1End: '2026-10-10', p2Start: '2026-11-01', p2End: '2026-11-10',
        });
        const ctx = await report.build(req);
        const t = ctx.totals;
        bridge = t;
        const sum = Object.values(t.effects).reduce((a, b) => a + b, 0);
        return {
            m0: t.all.margin0 * 100, m1: t.all.margin1 * 100,
            gap: Math.abs(sum - (t.recurring.margin1 - t.recurring.margin0)),
            products: ctx.products.length, suppliers: ctx.suppliers.length, alerts: ctx.alerts.length,
            validity: !!ctx.validity, b2b: ctx.b2bClients.length, warnings: ctx.warnings,
        };
    }, r => {
        const ok = Math.abs(r.m0 - 34.45) <= 0.01 && Math.abs(r.m1 - 34.60) <= 0.01 && r.gap < 1e-9;
        return `${ok ? '' : '!'}margem ${r.m0.toFixed(2)}% → ${r.m1.toFixed(2)}% (Python 34,45% → 34,60%); ` +
            `${r.products} produtos, ${r.suppliers} fornecedores, ${r.alerts} alertas, ` +
            `validade ${r.validity ? 'sim' : 'não'}, ${r.b2b} linhas de cliente B2B` +
            (r.warnings.length ? `; avisos: ${r.warnings.join(' | ')}` : '');
    });
    if (bridge) {
        // Ponte para conferir com o PDF do Python (mesmos períodos), em p.p.
        console.log(`      ponte (sem B2B): ${(bridge.recurring.margin0 * 100).toFixed(2)}% → ${(bridge.recurring.margin1 * 100).toFixed(2)}%`);
        for (const e of EFFECTS) console.log(`        ${EFFECT_NAMES[e].padEnd(26)} ${(bridge.effects[e] * 100).toFixed(2)} p.p.`);
    }

    // 4. Cadastros
    const stores = await timed('Lojas', () => catalog.listStores(), r => `${r.stores.length} lojas`);
    const products = await timed('Busca de produto "coca"', () => catalog.searchProducts({ q: 'coca' }),
        r => `${r.total} achados`);
    await timed('Busca de produto por PLU/EAN', () => catalog.searchProducts({
        q: String(products?.products?.[0]?.code || 1),
    }), r => `${r.total} achados`);
    await timed('Categorias "bebidas"', () => catalog.searchCategories({ q: 'bebidas' }), r => `${r.total} achadas`);
    const buyers = await timed('Compradores', () => catalog.listBuyers({}), r => `${r.total} compradores`);
    await timed('Fornecedor "ambev"', () => catalog.searchSuppliers({ q: 'ambev' }), r => `${r.total} achados`);

    // 5. Lucratividade (consultas típicas do assistente)
    await timed('Últimos 7 dias (com hoje) por canal', () => profit.getProfitability({
        stores: String(STORE), start: shift(today, -6), end: today, groupBy: 'channel',
    }), r => r.period);
    await timed('Mês anterior × mesmo período por categoria nível 1', () => profit.getProfitability({
        stores: String(STORE), start: '2026-11-01', end: '2026-11-30', baseStart: '2026-10-01', baseEnd: '2026-10-30',
        groupBy: 'category_level1',
    }), r => `${r.total_groups} grupos`);
    await timed('Top 10 produtos da loja (novembro)', () => profit.getProfitability({
        stores: String(STORE), start: '2026-11-01', end: '2026-11-30', groupBy: 'product', limit: 10,
    }), r => `${r.total_groups} produtos, ${r.others ? `${r.others.groups} em "others"` : 'sem resto'}`);
    if (buyers?.buyers?.[0]) {
        await timed(`Comprador ${buyers.buyers[0].code} por fornecedor (novembro)`, () => profit.getProfitability({
            start: '2026-11-01', end: '2026-11-30', buyers: String(buyers.buyers[0].code), groupBy: 'supplier', limit: 10,
        }), r => `${r.total_groups} fornecedores`);
    }
    if (!args['skip-heavy']) {
        await timed('Todas as lojas por loja (novembro) — a mais pesada', () => profit.getProfitability({
            start: '2026-11-01', end: '2026-11-30', groupBy: 'store',
        }), r => `${r.total_groups} lojas; total ${r.totals.period.margin_pct}%`);
    }

    // 6. Preço e concorrência
    const plu = products?.products?.[0]?.code;
    if (plu) {
        await timed(`Simulação de preço PLU ${plu} loja ${STORE}`, () => pricing.simulatePrice({
            plu, store: STORE, price: 10, targetMargin: 20,
        }), r => `preço ${r.regular_price}, margem ${r.regular_price_margin_pct}%`);
        await timed(`Concorrentes PLU ${plu} loja ${STORE}`, () => pricing.competitorPrices({ plu, store: STORE }),
            r => `${r.competitors.length} pesquisas ativas`);
    } else {
        line('AVISO', 'Simulação de preço', 'nenhum produto achado na busca para testar');
    }

    // 7. Estoque
    if (buyers?.buyers?.[0]) {
        await timed(`Estoque do comprador ${buyers.buyers[0].code} na loja ${STORE}`, () => stock.getStockSituation({
            stores: String(STORE), buyers: String(buyers.buyers[0].code), limit: 10,
        }), r => r.summary_by_situation.map(s => `${s.label}: ${s.items}`).join(', '));
    }

    console.log(`\n${failures ? `${failures} FALHA(S)` : 'Tudo OK'} — ${results.length} verificações. lojas: ${stores?.stores?.length ?? '?'}`);
}

main()
    .catch(err => { console.error('Erro inesperado:', err); failures++; })
    .finally(async () => {
        await closeAcppPool().catch(() => {});
        process.exit(failures ? 1 : 0);
    });
