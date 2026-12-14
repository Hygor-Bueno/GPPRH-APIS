// Config do PM2 que roda DENTRO do container do backend interno.
//
// Não confundir com o ecosystem.config.js da raiz, que é o do PM2 do host.
// Este arquivo só é lido pelo `pm2-runtime` dentro da imagem.
//
// ⚠️ O sufixo `.config.js` é OBRIGATÓRIO. O PM2 decide se um arquivo é
// configuração ou script pela extensão — só aceita `.json`, `.yaml`/`.yml` e
// `.config.js`. Com o nome `ecosystem.docker.js` ele executa o arquivo como
// script, o `module.exports` abaixo não faz nada, e o container sobe sem
// servidor algum escutando (o log mostra "starting in -fork mode-" e nenhuma
// linha do app).
//
// Por que PM2 dentro de container: o cluster mode do Node compartilha UMA porta
// entre os workers, e é assim que o Apache enxerga o backend hoje (um único
// upstream). Rodar 2 réplicas de container exigiria load balancer na frente e
// mudaria comportamento já validado em produção. O `pm2-runtime` existe
// exatamente para esse caso: roda em foreground, sem daemon, e o container
// morre se o app morrer.

module.exports = {
  apps: [
    {
      name: "api-gipp-enterprises",
      script: "./src/server.internal.js",

      exec_mode: "cluster",
      instances: 2,

      // Mesmos valores validados no ecosystem.config.js do host.
      kill_timeout: 10000,
      max_memory_restart: "1G",
      exp_backoff_restart_delay: 100,

      // NÃO redirecionar para /dev/stdout: o `pm2-runtime` em modo no-daemon já
      // encaminha o stdout/stderr dos workers para o stdout do container.
      // Redirecionar também para /dev/stdout duplica cada linha de log.

      // Gravar também em arquivo, em cima do bind mount `./logs:/app/logs` do
      // compose: sem isto o único caminho até um erro de produção é
      // `docker logs` na máquina do Docker, e quem depura pelo compartilhamento
      // de rede fica sem nada. Não conflita com o aviso acima — o destino aqui
      // é arquivo, não /dev/stdout, então `docker logs` continua igual.
      //
      // `merge_logs` junta as duas instâncias do cluster num arquivo só: com
      // ele desligado o PM2 sufixa o nome com o id do worker e a mesma
      // requisição pode cair em qualquer um dos dois arquivos.
      error_file: "/app/logs/api-gipp-enterprises-error.log",
      out_file: "/app/logs/api-gipp-enterprises-out.log",
      merge_logs: true,

      // Sem isto as linhas de `console.error` entram no arquivo sem hora, o que
      // inviabiliza cruzar o erro com o histórico de status do banco.
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Renderizador da grade de produtos do MIEPP
    // ─────────────────────────────────────────────────────────────────────────
    //
    // ⚠️ `instances: 1`, e não é economia. O app acima roda em cluster com 2
    //    instâncias; um laço de cadência ali rodaria DUAS vezes — duas consultas
    //    ao Consinco por ciclo, dois Chromium simultâneos e duas gravações
    //    concorrentes na mesma grade. É o mesmo motivo que pôs o
    //    transcodificador de vídeo em processo próprio. O worker ainda pega um
    //    `GET_LOCK` no MySQL como cinto extra, caso alguém mude este número.
    //
    // Fica no MESMO container do backend porque a imagem já traz o Chromium do
    // Puppeteer — o container `transcoder` só tem ffmpeg.
    {
      name: "miepp-grid-renderer",
      script: "./src/workers/miepp-grid-renderer.js",

      exec_mode: "fork",
      instances: 1,

      kill_timeout: 10000,
      exp_backoff_restart_delay: 100,

      // O pico é o Chromium, que abre e fecha a cada ciclo. Se bater neste
      // teto, é vazamento — e aí reiniciar é o comportamento certo.
      max_memory_restart: "700M",

      error_file: "/app/logs/miepp-grid-renderer-error.log",
      out_file: "/app/logs/miepp-grid-renderer-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Coletor do relógio de ponto (CPPP — Control iD REP-C)
    // ─────────────────────────────────────────────────────────────────────────
    //
    // ⚠️ `instances: 1`, pelo mesmo motivo do renderizador: no cluster da API a
    //    coleta diária rodaria duas vezes. Único processo que fala com o
    //    relógio; a rota da tela só enfileira. Leve (uma chamada HTTP por dia e
    //    MySQL), por isso no mesmo container e sem imagem própria.
    //
    // `kill_timeout` maior que o dos outros: uma coleta integral leva até
    // 180s, e o PM2 matar no meio deixa a coleta `running` até o próximo boot
    // marcá-la como abandonada (nada se perde — a seguinte recomeça do
    // primeiro NSR que faltar —, mas é ruído evitável).
    {
      name: "cppp-afd-collector",
      script: "./src/workers/cppp-afd-collector.js",

      exec_mode: "fork",
      instances: 1,

      kill_timeout: 30000,
      exp_backoff_restart_delay: 100,
      max_memory_restart: "400M",

      error_file: "/app/logs/cppp-afd-collector-error.log",
      out_file: "/app/logs/cppp-afd-collector-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Lembretes da reserva de espaços (REPP)
    // ─────────────────────────────────────────────────────────────────────────
    //
    // ⚠️ `instances: 1`, pelo mesmo motivo dos dois acima: no cluster da API
    //    cada ciclo rodaria duas vezes. Leve (uma consulta a cada 30s e um POST
    //    ao WebSocket por lembrete), por isso no mesmo container.
    {
      name: "repp-reminder",
      script: "./src/workers/repp-reminder.js",

      exec_mode: "fork",
      instances: 1,

      kill_timeout: 10000,
      exp_backoff_restart_delay: 100,
      max_memory_restart: "300M",

      error_file: "/app/logs/repp-reminder-error.log",
      out_file: "/app/logs/repp-reminder-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Fila de análises de Lucratividade do ACPP (Excel + PDF)
    // ─────────────────────────────────────────────────────────────────────────
    //
    // ⚠️ `instances: 1`: a fila roda uma análise por vez, na ordem dos
    //    pedidos. A rota da tela só enfileira (`acpp_reports`). Pesado
    //    (minutos de Oracle pelo pool próprio do ACPP e um Chromium para o
    //    PDF), mas fora do cluster da API — não tira processo de quem atende.
    //
    // Parar no meio (deploy) não perde nada: a análise "rodando" vira
    // "interrompida" no próximo boot e a pessoa gera de novo.
    {
      name: "acpp-report-worker",
      script: "./src/workers/acpp-report-worker.js",

      exec_mode: "fork",
      instances: 1,

      kill_timeout: 30000,
      exp_backoff_restart_delay: 100,
      max_memory_restart: "1G",

      error_file: "/app/logs/acpp-report-worker-error.log",
      out_file: "/app/logs/acpp-report-worker-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Fila de e-mail (SMTP da Locaweb)
    // ─────────────────────────────────────────────────────────────────────────
    //
    // ⚠️ `instances: 1`: no cluster da API cada e-mail sairia duas vezes. A
    //    rota só enfileira (`mail_queue`). Leve (MySQL + uma conexão SMTP por
    //    e-mail), por isso no mesmo container.
    //
    // `kill_timeout` acima do MAIL_TIMEOUT_SECONDS (30s): no SIGTERM o worker
    // termina o e-mail em andamento antes de sair. Se for morto antes, o
    // e-mail vira `interrupted` (conferir antes de reenviar), nunca duplica.
    {
      name: "mail-sender",
      script: "./src/workers/mail-sender.js",

      exec_mode: "fork",
      instances: 1,

      kill_timeout: 45000,
      exp_backoff_restart_delay: 100,
      max_memory_restart: "300M",

      error_file: "/app/logs/mail-sender-error.log",
      out_file: "/app/logs/mail-sender-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Recebimento de e-mail (IMAP da Locaweb) — SOMENTE LEITURA da caixa
    // ─────────────────────────────────────────────────────────────────────────
    //
    // `instances: 1` + GET_LOCK por ciclo, como o mail-sender. Desligado por
    // padrão (MAIL_IMAP_ENABLED): sobe, avisa no log e não lê nada.
    // `max_memory_restart` maior que o do envio: a mensagem inteira (até
    // MAIL_IMAP_MAX_MESSAGE_MB) é lida em memória para separar os anexos.
    {
      name: "mail-receiver",
      script: "./src/workers/mail-receiver.js",

      exec_mode: "fork",
      instances: 1,

      kill_timeout: 45000,
      exp_backoff_restart_delay: 100,
      max_memory_restart: "400M",

      error_file: "/app/logs/mail-receiver-error.log",
      out_file: "/app/logs/mail-receiver-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",

      env: {
        NODE_ENV: "production"
      }
    }
  ]
};
