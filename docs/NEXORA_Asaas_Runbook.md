# NEXORA VENDAS — Runbook Asaas (v7.1, sandbox primeiro)

> **Nunca envie chaves, tokens ou senhas em chat (WhatsApp, e-mail, print).**
> Todos os segredos abaixo são configurados por você, no seu terminal,
> com `supabase secrets set`. Nada de segredo vai para o GitHub, para o
> `.env` do app ou para os logs.

## 1. O que você precisa criar (conta Asaas sandbox)

1. Crie a conta **sandbox** da Asaas (ambiente de testes, sem dinheiro real).
2. No painel sandbox, em **Integrações → Chave da API**, gere a chave sandbox
   (começa com `$aact_hmlg_`). Guarde-a — você só vai colá-la no comando
   de segredos abaixo, nunca em chat.
3. No painel sandbox, em **Integrações → Webhooks**, crie um token de webhook
   (uma senha só para o webhook, ex.: uma sequência longa que só você sabe).
   Guarde-o também.
4. Crie um terceiro segredo interno (qualquer sequência longa, ex.: gerada
   por você): ele é o `ASAAS_INTERNAL_TOKEN`, usado só entre as funções
   (webhook → worker, agendador → worker).

## 2. Banco (migração) — projeto Supabase de DESENVOLVIMENTO

1. No Supabase (projeto de desenvolvimento, o mesmo já validado), abra
   **Editor SQL → Nova consulta**.
2. Rode o arquivo `docs/asaas-schema.sql` (depois do `supabase-schema.sql`
   da v6.1, que já está aplicado).
3. Verificação (nova consulta):
   ```sql
   select tablename, rowsecurity from pg_tables
   where schemaname = 'public'
     and tablename in ('subscriptions', 'billing_events')
   order by tablename;
   ```
   Esperado: as duas tabelas, com `rowsecurity = true`.
4. Confira as colunas novas em `profiles` (Editor de tabelas → profiles):
   `asaas_customer_id`, `asaas_subscription_id`, `plan_status`,
   `current_period_end`, `next_due_date`, `cancel_at_period_end`,
   `trial_started_at`, `last_payment_at`, `grace_ends_at`, `pending_plan`.

## 3. Segredos do Supabase (no seu terminal, projeto de desenvolvimento)

```bash
supabase link --project-ref SEU_PROJECT_REF
supabase secrets set ASAAS_API_KEY="COLE_A_CHAVE_SANDBOX_AQUI"
supabase secrets set ASAAS_WEBHOOK_TOKEN="COLE_O_TOKEN_DO_WEBHOOK_AQUI"
supabase secrets set ASAAS_INTERNAL_TOKEN="CRIE_UMA_SENHA_LONGA_AQUI"
supabase secrets set ASAAS_ENV=sandbox
```

- Troque `SEU_PROJECT_REF` pelo ref do projeto (o mesmo da URL do Supabase).
- As aspas são importantes: a chave começa com `$aact_` e o `$` pode ser
  interpretado pelo terminal sem aspas.
- Produção, só depois da bateria de testes: mesmos comandos, com a chave
  de produção (`$aact_prod_`) e `ASAAS_ENV=production`, no projeto de
  produção (que ainda não existe — etapa separada).

## 4. Deploy das Edge Functions (desenvolvimento)

```bash
supabase functions deploy asaas-checkout
supabase functions deploy asaas-webhook
supabase functions deploy asaas-worker
supabase functions deploy asaas-billing
supabase functions deploy asaas-scheduler
```

## 5. Webhook na Asaas sandbox

1. No painel sandbox, **Integrações → Webhooks → Novo webhook**:
   - Nome: `NEXORA VENDAS (dev)`
   - URL: `https://SEU_PROJECT_REF.supabase.co/functions/v1/asaas-webhook`
   - Token de autenticação: o mesmo `ASAAS_WEBHOOK_TOKEN` do passo 3.
   - Tipo de envio: `SEQUENTIALLY` (eventos na ordem).
   - Eventos: `CHECKOUT_CREATED`, `CHECKOUT_PAID`, `CHECKOUT_CANCELED`,
     `CHECKOUT_EXPIRED`, `SUBSCRIPTION_CREATED`, `SUBSCRIPTION_UPDATED`,
     `SUBSCRIPTION_INACTIVATED`, `SUBSCRIPTION_DELETED`, `PAYMENT_CREATED`,
     `PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE`,
     `PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_DELETED`.
2. Teste: pague um Checkout de teste (cartão de teste da Asaas, nunca
   cartão real no sandbox) e confira em **Editor de tabelas →
   billing_events** se o evento chegou com `status = processado`.

## 6. Rotina agendada (trial / cancelamento / carência)

- Agende a função `asaas-scheduler` para rodar **1x por dia** (pg_cron ou
  Supabase Scheduled Function, conforme o projeto oferecer). Exemplo com
  pg_cron (rodar no Editor SQL, depois de confirmar o endereço da função):
  ```sql
  -- Ajuste a URL e o segredo interno antes de rodar.
  select cron.schedule(
    'nexora-asaas-scheduler',
    '0 3 * * *',
    $$select net.http_post(
      url := 'https://SEU_PROJECT_REF.supabase.co/functions/v1/asaas-scheduler',
      headers := '{"Content-Type": "application/json", "x-internal-token": "SEU_ASAAS_INTERNAL_TOKEN"}'::jsonb,
      body := '{}'::jsonb
    )$$
  );
  ```
- Sem a rotina agendada, trial vencido e cancelamento programado só viram
  Gratuito quando o usuário abrir o app (a leitura protege, mas a virada
  no banco depende da rotina).

## 7. Bateria de testes (sandbox) — resumo

Ver a tabela completa no plano v7.1 (§9, T1–T25). O essencial:

| Teste | Como | Esperado |
|---|---|---|
| Trial | Começar teste em Planos | `trial`, termina em +30 dias, nada na Asaas |
| Trial de novo | Começar teste de novo | Recusado ("já usou seu teste") |
| Assinar Profissional | Pagar Checkout com cartão de teste | `CHECKOUT_PAID` → `SUBSCRIPTION_CREATED` → `PAYMENT_CONFIRMED` → plano Profissional ativo |
| Só CHECKOUT_PAID | Pagar e parar antes da confirmação | Plano NÃO sobe ("aguardando confirmação") |
| Cancelar | Cancelar em Planos | Sem DELETE imediato; acesso até o fim do período pago |
| Pagamento vencido | Simular vencimento (sandbox) | Carência de 7 dias com aviso; depois, Gratuito |
| Evento duplicado | Reenviar evento no painel Asaas | Plano muda uma vez só |
| Webhook sem token | POST sem `asaas-access-token` | 401, nada muda no banco |
| Worker falha | Forçar falha e reprocessar | Evento em `falhou`, depois processado uma vez só |

## 8. Se algo der errado

- **Evento em `falhou` em billing_events**: veja `processing_error`,
  corrija a causa e reprocesse chamando o worker com
  `{"eventId": "evt_..."}` (ou aguarde a próxima varredura automática).
- **Fila do webhook interrompida na Asaas**: reative no painel da Asaas
  e reprocesse os eventos retidos (ficam 14 dias).
- **Plano divergente**: em Planos, clique em **Atualizar status** — a
  função `asaas-billing` reconfere a assinatura na Asaas e alinha o banco.
- **Chave vazou ou expirou**: gere outra na Asaas, troque o segredo
  (`supabase secrets set ASAAS_API_KEY="..."`) e invalide a antiga.
  Chave sem uso por 3 meses é desativada pela Asaas.

## 9. O que NÃO fazer

- Não colocar a chave da Asaas no app, no `.env`, no GitHub ou no chat.
- Não usar a API key como token de webhook.
- Não confiar no redirecionamento do Checkout (`successUrl`) como
  confirmação de pagamento — só o webhook muda o plano.
- Não ir para produção antes de todos os testes de sandbox passarem.

## 10. Lições de sandbox (2026-12-11/12) — chave e Checkout

- **A chave da Asaas começa com `$aact_`** (sandbox: `$aact_hmlg_`).
  NUNCA configurar o segredo pelo terminal com aspas duplas
  (`supabase secrets set ASAAS_API_KEY="$aact_..."`): o shell interpreta
  o `$aact_...` como variável e apaga esse pedaço — o segredo fica
  inválido ou vazio, e a função responde 502
  ("ASAAS_API_KEY inválida" / "não configurada"). Configurar pelo
  **painel do Supabase → Edge Functions → Secrets**, ou no terminal com
  **aspas simples** em volta do valor inteiro.
- **Depois de trocar um segredo, redeploy** das funções que o usam
  (ex.: `supabase functions deploy asaas-checkout`), senão a função
  continua enxergando o valor antigo/vazio.
- **A chave da Asaas só é exibida na geração.** Não há opção de copiar
  depois no painel (Integrações → Chaves de API mostra só nome e
  situação). Copie na hora de gerar e guarde em local seguro; se
  perder, gere uma nova chave e atualize o segredo (a antiga pode ser
  desativada/excluída no painel).
- **POST /v3/checkouts exige `items` e `callback`** (erro real
  2026-12-12: "O campo 'items' é obrigatório"). O valor vai em
  `items[{name, description, quantity, value}]` (reais); `subscription`
  só leva `cycle` + `nextDueDate`; `callback` leva
  `successUrl`/`cancelUrl`/`expiredUrl`. A criação devolve o `id`; o
  link do pagador é `https://asaas.com/checkoutSession/show?id=<id>`
  (sandbox: mesmo caminho em `sandbox.asaas.com`), salvo se a resposta
  já trouxer o link.
- **T17 VALIDADO (2026-12-12, v7.4): customer pré-criado incompleto é
  recusado.** Criar o cliente Asaas só com nome+e-mail e informá-lo no
  Checkout retorna: "O campo phone/cpfCnpj/address/addressNumber/
  postalCode/province/city deve existir para o customer informado" — o
  Checkout hospedado NÃO completa os dados de um customer informado.
  Correção: Checkout **sem `customer` e sem `customerData`** (o campo é
  opcional na documentação oficial: sem ele, o pagador preenche
  CPF/CNPJ, telefone e endereço na própria página da Asaas). CPF/CNPJ
  continua nunca passando pelo NEXORA nem sendo armazenado (decisão 4).
  O vínculo é feito pelo worker: `externalReference` (= user.id) do
  checkout/assinatura/pagamento, `asaas_checkout_id` salvo no profile,
  customer gravado no `CHECKOUT_PAID` e ids da assinatura nos webhooks;
  após `PAYMENT_CONFIRMED` o worker grava `asaas_customer_id`/
  `asaas_subscription_id` vindos da Asaas. Um `asaas_customer_id`
  antigo/incompleto no profile é ignorado pelo checkout e substituído
  pelo customer real após o pagamento.
- **Reteste v7.4:** atualizar o Codespaces com o zip v7.4
  (`unzip -o` + `cp -a nexora-vendas/. .`), redeploy de
  `asaas-checkout` **e** `asaas-worker`, F5 no app, **Assinar
  Premium**, preencher na página da Asaas os dados de teste (cartão de
  teste, CPF fictício, telefone e endereço de teste) e confirmar que o
  plano só sobe após `PAYMENT_CONFIRMED` (conferir `billing_events`
  com status `processado`).
- **Token do webhook 401 persistente (2026-12-12, v7.5):** mesmo após
  trocar o token nos dois lados (Asaas e segredo `ASAAS_WEBHOOK_TOKEN`
  no painel do Supabase) e redeployar, a Asaas continuou recebendo 401
  "Token do webhook inválido". Causas prováveis: valor colado com
  espaço/quebra de linha nas pontas, e/ou função com ambiente antigo em
  cache — o deploy respondeu **"No change found in Function:
  asaas-webhook"**, ou seja, sem mudança de código o deploy pode **não
  renovar os segredos** enxergados pela função. Correção v7.5:
  comparação com `trim()` nos dois lados (token vazio continua 401) e
  diagnóstico seguro no corpo do 401 — apenas `secretConfigured`
  (boolean), `expectedLength` e `receivedLength` (comprimentos após
  trim); **nunca** o valor, prefixo, sufixo ou hash do token. O
  comentário de versão no cabeçalho força o deploy a reconhecer a
  mudança e renovar o ambiente.
- **Após trocar um segredo:** redeployar **com mudança real** de código
  na função (ou aguardar a propagação) e conferir se o deploy não
  respondeu "No change found". Se responder, a função pode continuar
  com o valor antigo.
- **O token do webhook pode ser uma senha inventada** pelo dono da
  conta, digitada **igual** nos dois lados (campo "Token de
  autenticação" do webhook na Asaas e segredo `ASAAS_WEBHOOK_TOKEN` no
  Supabase) — não precisa ser o token gerado pela Asaas, e evita erro
  de copiar/colar. Nunca enviar o token pelo chat.
- **Eventos penalizados travam a fila sequencial:** com envio
  sequencial, um evento penalizado (ex.: 401 repetido) bloqueia a
  entrega dos seguintes. Não há botão de reenviar/remover penalização
  visível no painel sandbox; **apagar o webhook e recriar** (mesma URL,
  mesmos 15 eventos, sequencial) gera uma **fila nova** sem os eventos
  penalizados. Depois de recriar, atualizar o segredo com o token novo
  e redeployar `asaas-webhook`.
- **Reteste v7.5:** atualizar o Codespaces com o zip v7.5
  (`unzip -o` + `cp -a nexora-vendas/. .`), redeploy de
  `asaas-webhook`, pagar de novo no Checkout de teste e conferir o
  plano/`billing_events`. Se ainda der 401, abrir **Logs de Webhooks**
  na Asaas e ler no corpo da resposta os comprimentos retornados
  (`expectedLength` × `receivedLength` e `secretConfigured`) para
  saber se o segredo está vazio ou com tamanho diferente do token
  enviado — sem expor o valor.
- **GRANTs para `service_role` são obrigatórios (2026-12-12, v7.6):**
  com o token do webhook finalmente batendo, a entrega passou a falhar
  com **500 "permission denied for table billing_events"**. As Edge
  Functions acessam o banco como `service_role`, e `docs/asaas-schema.sql`
  só tinha GRANT para `authenticated`. Correção: GRANT
  select/insert/update/delete para `service_role` em `profiles`,
  `subscriptions` e `billing_events` (já incluído no schema v7.6; num
  banco já criado, rodar os três GRANTs no SQL Editor). RLS continua
  ligado e `service_role` nunca vai para o app.
- **`owner_not_found` em SUBSCRIPTION_*/PAYMENT_* (2026-12-12, v7.6):**
  os eventos passaram a ser gravados (21 registros), mas só os
  `CHECKOUT_*` tinham `owner_id`; assinatura/pagamento falhavam com
  `owner_not_found: não consegui identificar o usuário do evento`. O
  `externalReference` não vem nesses payloads e customer/subscription
  ainda não estavam em `profiles`/`subscriptions`. O payload de
  pagamento traz `payment.customer`, `payment.subscription` e
  `payment.checkoutSession`. Novas vias de resolução no worker, nesta
  ordem: (a) `externalReference`; (b) `checkoutSession` →
  `profiles.asaas_checkout_id`; (c) evento irmão já identificado com o
  mesmo customer/assinatura/checkoutSession; (d) customer → `profiles`,
  assinatura → `subscriptions`; (e) reconfirmar assinatura/cliente na
  Asaas (externalReference da assinatura, ou e-mail do cliente batendo
  com **exatamente um** profile — ambíguo não adivinha). Ao resolver, o
  worker grava `asaas_customer_id`/`asaas_subscription_id` no profile
  para os próximos eventos resolverem direto.
- **Reprocessar os `falhou`:** a varredura do worker pega `recebido` e
  `falhou` com `next_retry_at` vencido (backoff de 1 min até 6 h). Se o
  `next_retry_at` estiver distante e bloquear o reteste, zerar só o
  agendamento no SQL Editor (não apaga evento nenhum):
  `update public.billing_events set next_retry_at = now() where status = 'falhou';`
  A varredura roda quando um webhook novo acorda o worker, no
  agendador diário, ou por reprocessamento manual interno; o botão
  **Atualizar status** do app reconcilia a assinatura já vinculada,
  mas não dispara a varredura da fila.
- **Reteste v7.6:** atualizar o Codespaces com o zip v7.6
  (`unzip -o` + `cp -a nexora-vendas/. .`), redeploy de
  `asaas-worker`, zerar o `next_retry_at` dos `falhou` (SQL acima) e
  gerar um evento novo (ex.: **Assinar Premium** e pagar no Checkout de
  teste) para acordar o worker — ou aguardar a varredura. Conferir em
  `billing_events` os eventos `processado` (incl. `PAYMENT_CONFIRMED`)
  e no app o plano **Premium** ativo.


## Segurança do plano — fechar o cofre (v8.6, auditoria C1/C2)

- **Problema:** policy `for all` + GRANT total a `authenticated` em
  `profiles` permitia ao usuário logado mudar o próprio `plan` para
  Premium; em `billing_events`/`subscriptions`, permitia forjar
  `PAYMENT_CONFIRMED`, assinatura falsa e apagar a auditoria.
- **Correção:** GRANT por coluna + políticas por operação
  (`docs/migracao-seguranca-plano.sql`, já refletida nos schemas para
  projeto novo). Usuário logado lê a própria linha, cria o perfil
  nascendo gratuito e atualiza só `name`/`support_phone`/
  `support_message`. Plano, status, datas e ids Asaas: só
  `service_role` (Edge Functions). `billing_events`/`subscriptions`:
  usuário só lê as próprias linhas.
- **Ordem de aplicação no projeto existente:** (1) atualizar o app para
  a v8.6 (a migração de dados locais não envia mais `plan`); (2) rodar
  `docs/migracao-seguranca-plano.sql` inteiro no Editor SQL; (3) conferir
  as três consultas de verificação do fim do arquivo; (4) teste
  anti-autopromoção do changelog v8.6; (5) conferir no app login, sync,
  trial/assinar/atualizar status. Nenhum redeploy de Edge Function é
  necessário; o fallback de escrita com JWT do usuário nas funções passa
  a ser recusado de propósito (fail-closed) — quem grava cobrança é o
  `service_role`.
- **Projeto novo:** rodar `docs/supabase-schema.sql`, depois
  `docs/asaas-schema.sql` (já fechados); a migração separada é só para
  projeto criado antes da v8.6.
