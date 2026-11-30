# GAPP → Protheus: DE-PARA (passos 1 e 2)

Nada aqui altera código, procedure ou tabela existente. Os scripts só **criam e preenchem tabelas novas `gapp_map_*`** no banco `global`. Para desfazer, use o `DROP` comentado no fim do 01.

## Ordem

| # | Arquivo | Onde | O que faz |
|---|---|---|---|
| 1 | `01-estrutura-depara.sql` | MySQL `global` | Cria 2 tabelas de referência do Protheus e 4 de DE-PARA |
| 2 | `02-extracao-protheus.sql` | SQL Server `TMPPRD12` (só SELECT) | Gera os `INSERT` das filiais (`SYS_COMPANY`) e dos CCs (`CTT010…090`). **Copie a coluna inteira e execute no MySQL.** |
| 3 | `03-sugestao-depara.sql` | MySQL | Preenche o que dá para preencher automaticamente |
| 4 | `04-pendencias-depara.sql` | MySQL (só SELECT) | Relatório: o que falta, o que está inválido, problemas nos dados e simulação |

Rode o 3 e o 4 de novo sempre que recarregar o Protheus ou terminar uma rodada de preenchimento. O 3 nunca sobrescreve o que foi confirmado ou preenchido à mão.

## O que vira o quê

| Cadastro GAPP | Usado em | Vira |
|---|---|---|
| `gapp_units` | `gapp_active.units_id_fk` (loja de compra), `gapp_movimentation.unit_id_fk` | empresa + filial |
| `gapp_departaments` | `gapp_active.used_in` (onde o ativo está), auditoria aberta | empresa + filial + CC |
| `gapp_subdepartament` | `gapp_movimentation.sub_dep_id_fk` | empresa + filial + CC |
| `gapp_user` | `user_id_fk` do ativo e da movimentação (**quem gravou**) | `_user.id` |

`work_group_fk` **não entra**: continua sendo o grupo de trabalho que controla o acesso.

## Preenchimento automático

- **Unidade:** pelo CNPJ (confirmada). Se não achar, pelo nome da filial (só sugestão).
- **Setor e subsetor:** a filial vem da unidade. O CC é sugerido quando há **um único** CC analítico e desbloqueado com o mesmo nome, na mesma empresa.
- **Usuário:** pelo `access_code = _user.id` (confirmado), que é o mesmo vínculo que o backend usa hoje. Se não achar, pelo nome único (só sugestão).

## Como preencher e confirmar

Use as listas A2 a A5 do relatório. Elas mostram só o que está **em uso** e vêm ordenadas por quantidade de ativos.

```sql
-- aceitar uma sugestão
UPDATE gapp_map_department SET confirmed = 1 WHERE dep_id = 12;

-- informar à mão
UPDATE gapp_map_department
   SET company_code = '02', branch_code = '0201', cost_center_code = '1001',
       match_method = 'MANUAL', confirmed = 1, notes = 'validado com Fulano (controladoria)'
 WHERE dep_id = 11;
```

O bloco **B** acusa CC inexistente, bloqueado ou sintético, e filial de outra empresa, mesmo em linha confirmada.

## Critério para começar a migração (passo 3)

- A1 sem nada em `em_uso_sugeridos` nem em `em_uso_sem_correspondencia`.
- B vazio.
- C resolvido ou com exceção aceita.
- D2 só com `PRONTO`.

## Decisões em aberto

1. **Ativo sem local** (`used_in` vazio ou setor apagado): onde fica, ou se fica sem local.
2. **Movimentação com unidade diferente da unidade do subsetor** (CONFLITO na D3): qual das duas vale.
3. **Usuário GAPP sem `_user`** (cadastros antigos): apontar para outra pessoa, para um usuário técnico "legado", ou deixar nulo.
4. **Cadastros sem uso** (unidades e setores que nenhum registro usa): não precisam de DE-PARA, só serão desativados no fim.
