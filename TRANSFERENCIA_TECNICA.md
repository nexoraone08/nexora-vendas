# NEXORA VENDAS — Documento Completo de Transferência Técnica

> Objetivo: qualquer desenvolvedor ou assistente de IA conseguir assumir o
> projeto, entender como tudo funciona e continuar exatamente de onde
> paramos, sem reconstruir o sistema.
>
> **Data deste documento:** 16/12/2026 (noite). **Versão:** v8.13.3 publicada.
> **Nenhum valor de senha/chave/token está neste documento** — só nomes e
> finalidades. Os valores vivem nos painéis das contas do dono (seção 9).

---

## 1. Identificação do projeto

| Item | Valor |
| --- | --- |
| Produto | NEXORA VENDAS — SaaS pt-BR/R$, caderneta digital para vendedores ambulantes, porta a porta e pequenos comerciantes |
| Dono | Ailton Rodrigues do Rosario (contas registradas em nome dele) |
| Site/aplicativo | https://www.nexoravendas.app.br (raiz redireciona 308 → www); também https://nexora-vendas.vercel.app |
| Repositório | GitHub `nexoraone08/nexora-vendas`, branch `main` |
| Último commit publicado | `d64f5ed` — "v8.13.3 instalacao PWA pelo WhatsApp" (16/12/2026) |
| Versão do produto | v8.13.3 (versionamento próprio do projeto; o `version` do `package.json` é 1.0.0 e não é usado) |
| Ambiente de trabalho do dono | Notebook, GitHub Codespaces (`/workspaces/nexora-vendas`, dev na porta 5176) e painéis web; painel do Supabase em português |
| Suporte oficial | contato@nexoravendas.app.br (e-mail; número pessoal do dono NÃO aparece no app) |
| Testes locais | 932 testes, 19 suítes (`npm run test:local`) |

Histórico resumido de versões: v2–v4 funcionalidades comerciais locais;
v5/v6 Supabase auth + sincronização; v7 cobrança Asaas; v8 visual completo;
v8.5 identidade orbital; v8.6–v8.8 segurança/sincronização/PWA offline;
v8.8.5 termos/privacidade; v8.8.6 página de venda; v8.9 Pix; v8.10 avisos;
v8.10.1 correções de auditoria; v8.11 assistente de IA; v8.12 perfil com
foto + suporte por e-mail; v8.13 instalação PWA para distribuição por
WhatsApp. Detalhes em `docs/` e nos roteiros citados na seção 12.

## 2. Regras de continuidade e comerciais (obrigatórias)

### 2.1 Continuidade (ordens do dono)

1. **Não reconstruir do zero** sem demonstrar necessidade e ter aprovação.
2. **Auditar primeiro**, apresentar exatamente o que vai mudar, esperar
   aprovação antes de implementar.
3. **Não apagar funcionalidades** nem substituir arquivos sem inspecioná-los.
4. **Preservar** dados dos usuários, cálculos financeiros/saldos/FIFO,
   Supabase/auth/RLS/sincronização e a baseline salva.
5. Rodar `npx tsc --noEmit`, `npm run build` e `npm run test:local` após
   cada alteração. **Testes adiados são adiados, nunca descartados.**
6. **Indicadores só com dados reais** — nunca preencher indicadores,
   percentuais, vencimentos ou notificações com dados fictícios.
7. **Offline-first é requisito obrigatório**; vendas/recebimentos essenciais
   nunca dependem de créditos de IA.
8. **Sem dependências novas sem autorização.**
9. Mudança visual: mostrar prévia e esperar aprovação; referência enviada
   pelo dono vence proposta não aprovada.
10. Nunca pedir ao dono que envie segredos (chaves, tokens, senhas) em chat;
    nunca registrar valores de segredos.
11. Guiar o dono um passo por vez, nomeando o destino exato (terminal do
    Codespaces, Editor SQL do Supabase, painel/tela nomeada ou chat).
    Migrações SQL: enviar o conteúdo copiável no chat para colar como nova
    consulta no Editor SQL (arquivos muito grandes vão por link).
12. Push na `main` publica o site na hora (Vercel): **não dar commit/push**
    antes da bateria de testes quando a mudança envolve cobrança/banco.

### 2.2 Regras comerciais (confirmadas em 11/12/2026)

- Planos: **Gratuito R$ 0**, **Profissional R$ 19,90/mês**,
  **Premium R$ 29,90/mês**.
- **Teste grátis de 30 dias** com recursos do Profissional, uma vez por
  conta, sem cartão e **sem cobrança automática** ao fim do teste.
- Plano pago só por escolha/autorização explícita do usuário; sem isso a
  conta volta ao Gratuito.
- Cancelamento permitido, mantendo acesso até o fim do período pago.
- Plano atualiza automaticamente na confirmação do pagamento (webhooks).
- **Carência de 7 dias** em pagamento atrasado, com acesso mantido.
- Upgrade vale após confirmação do pagamento; downgrade no próximo ciclo.
- Funcionalidades essenciais não são bloqueadas por limites de plano nesta
  fase; sincronização em nuvem em todos os planos.
- Reembolso em 7 dias (CDC art. 49), conforme os Termos de Uso no site.
- Cotas do assistente de IA: Gratuito 15 comandos uma única vez,
  Profissional 100/mês, Premium 300/mês (contagem no servidor).

### 2.3 Identidade visual (aprovada em 14/12/2026)

Azul profundo + azul elétrico, branco/cinza suave, cartões modernos, fontes
do sistema, ícones e gráficos SVG próprios, logo "N" com anel orbital
(NEXORA branco com X azul, VENDAS ciano espaçado), ícone de app simplificado,
versões clara/escura. Responsivo (celular, tablet, computador); menu inferior
no celular com 5 itens + "Mais"; Toasts em vez de `alert()` (confirmações e
erros importantes ficam visíveis); barra lateral do desktop rola junto com a
página. Arquivos em `public/` (logos SVG, ícones PNG, imagem Open Graph).

## 3. Arquitetura

### 3.1 Visão geral

```
Cliente (celular/computador)
  └─ PWA React (Vercel) ── offline-first, LocalStorage por conta
       ├─ Supabase Auth (e-mail/senha) + Postgres com RLS (sincronização)
       ├─ Edge Functions Supabase (Deno)
       │    ├─ cobrança ──► Asaas (cartão/Pix, webhook de volta)
       │    └─ IA ───────► Maritaca AI (texto) + Groq Whisper (áudio)
       └─ WhatsApp do próprio vendedor (links wa.me p/ clientes dele)

Agendamentos no banco (pg_cron) ──► asaas-worker (15 min) e
                                    asaas-scheduler (diário)
E-mail: Zoho Mail (caixa contato@ + SMTP dos e-mails do Supabase)
```

Não há servidor próprio: o "backend" é o Supabase (banco + auth + Edge
Functions). O banco é a **única fonte da verdade dos planos**; o app nunca
decide plano sozinho.

### 3.2 Frontend

- React 19 + TypeScript, Vite 6. SPA com **rotas por hash**
  (`src/routing.ts`): `#/inicio`, `#/nova-venda`, `#/vendas`, `#/clientes`,
  `#/rotas`, `#/extrato`, `#/produtos`, `#/encomendas`, `#/relatorios`,
  `#/financeiro`, `#/planos`, `#/conta`, `#/configuracoes`, `#/avisos`,
  `#/assistente`, `#/termos`, `#/privacidade`, `#/inicio-vendas`.
  F5 permanece na mesma tela. Deslogado cai na página de venda
  (`#/inicio-vendas`); logado vai direto ao Painel Inicial.
- Estado/dados locais em `src/nexoraData.ts` (modelo + cálculos: saldos,
  FIFO de recebimentos/créditos, arredondamentos). Telas em `src/*.tsx`;
  componentes base em `src/components/`; ícones próprios em `src/icons.tsx`.
- **Dados locais separados por conta** desde a v8.7 (`src/accountScope.ts`):
  chaves de LocalStorage com escopo da conta (originais: `nexora-clients`,
  `nexora-sales`, `nexora-receipts`, `nexora-profile` etc.). Trocar de conta
  no mesmo aparelho não mistura dados.
- **PWA/offline:** service worker próprio (`src/service-worker.js`); o plugin
  em `vite.config.ts` gera `dist/sw.js` no build com precache do app shell e
  versão de cache derivada do conteúdo. O SW **nunca** cacheia API/auth.
  Em desenvolvimento o SW não registra (de propósito).
- **Instalação:** `src/installPwa.ts` captura `beforeinstallprompt` desde a
  abertura; `src/InstallApp.tsx` mostra o botão pequeno "Instalar o NEXORA"
  à esquerda do sino no topo do Painel (some para quem já instalou), cartão
  na página de venda e seção em Configurações, com passo a passo por
  aparelho (Android Chrome, Samsung Internet, iPhone/iPad Safari, computador)
  e aviso para abrir no Chrome quando o link cai no navegador interno do
  WhatsApp (que não instala). Manifest `standalone`, ícones 192/512/maskable
  e apple-touch 180 em `public/`; Open Graph em `index.html` para a prévia
  do link no WhatsApp.
- **Avisos/notificações:** `src/notices.ts` + `src/Notifications.tsx` —
  central de avisos (sino com contador, `#/avisos`) só com dados reais
  (saldos abertos, rotas de hoje/pendentes, Pix vencendo/em carência, teste
  acabando) e ativação de notificação por aparelho com teste local.
  Push com o app fechado ainda **não** existe (precisa etapa VAPID no
  servidor) e não é prometido.
- **Perfil:** nome, nome da empresa e foto (recorte quadrado/redução no
  navegador, ~256×256) com botão explícito **Salvar informações**
  (`src/SettingsProfile.tsx`, `src/profileSettings.ts`). A foto fica **local
  por conta neste aparelho** (ainda não sincroniza); o nome sincroniza.
  Avatar redondo clicável (sem selo de câmera) troca a foto.
- **Suporte:** e-mail fixo no código (`src/support.ts`), janelinha com
  Copiar e-mail / Abrir no Gmail / aplicativo de e-mail
  (`src/SupportDialog.tsx`). Sem botão flutuante de WhatsApp (só o da IA).

### 3.3 Sincronização (app ⇄ Supabase)

- `src/sync.ts` + `src/cloudRows.ts`: fila de operações, upsert idempotente
  por `(owner_id, id)` com UUID gerado no aparelho, dinheiro em **centavos
  inteiros** no banco, conflito por `updated_at` (última escrita vence),
  **tombstones** (`sync_tombstones`) para exclusões entre aparelhos e
  triggers que preservam a edição mais nova.
- Login em aparelho limpo baixa os dados da conta; offline grava local e
  sincroniza ao reconectar. Backup/restauração local em `src/backup.ts`.
- **P0 de sync corrigidos na v8.14.0 local (não publicada):** trava de
  concorrência, fila sempre relida, revisão/`sendingAt` por operação,
  reconciliação de registro só local e remontagem da tela ao baixar
  dados/outra aba (ver `docs/NEXORA_Sync_v8-14.md`). Até publicar e
  conferir ao vivo em dois aparelhos, manter a orientação de um
  aparelho principal.

### 3.4 Cobrança (Asaas)

Edge Functions em `supabase/functions/` (Deno/TypeScript), lógica
compartilhada em `_shared/` (`planLogic.ts`, `reconcile.ts`, `asaas.ts`,
`ownerResolution.ts`, `profileState.ts`, `cancelQueue.ts`, `checkoutItem.ts`):

| Função | Papel | JWT |
| --- | --- | --- |
| `asaas-checkout` | Cria checkout/assinatura (cartão hospedado ou Pix) para usuário logado | sim |
| `asaas-billing` | Ações do usuário: cancelar, manter, trocar de plano, pagar agora | sim |
| `asaas-webhook` | Recebe eventos da Asaas; **persiste o evento antes de responder** | não (token próprio) |
| `asaas-worker` | Processa a fila persistente de eventos, com reprocessamento | não (token interno) |
| `asaas-scheduler` | Rotina diária: fim de teste, cancelamentos agendados, reconciliação/limpeza | não (token interno) |
| `ai-assistant` | Assistente de IA (seção 3.5) | sim |

Regras implementadas: eventos duplicados/fora de ordem não geram cobrança
duplicada nem plano errado; datas reais de vencimento/renovação vêm da
Asaas; reconciliação **não** adota cliente Asaas só pelo e-mail e **não**
cancela assinatura Pix de upgrade ainda não paga (correções v8.10.1);
`profiles.email` é amarrado ao e-mail do auth por policy + trigger + índice
único.

- **Cartão:** assinatura com renovação automática via Checkout hospedado da
  Asaas — CPF/CNPJ e cartão são coletados lá, **não** ficam no NEXORA.
  Nome do item do checkout tem limite de 30 caracteres na Asaas (usar nomes
  curtos; foi o bug da v8.8.3).
- **Pix:** assinatura `billingType=PIX` — cobrança mensal, o cliente paga o
  QR manualmente todo mês (sem débito automático; Pix Automático exige
  PJ/CNPJ ≥ 6 meses e a conta de produção é PF). Nome + CPF/CNPJ são
  digitados num formulário do NEXORA e enviados à Asaas **sem serem
  guardados** no NEXORA. O plano só sobe em `PAYMENT_RECEIVED`.
  Taxa Pix ~R$ 1,99–2,15 por cobrança paga (confirmar no contrato).
- **Agendamentos (pg_cron no banco):** `nexora-asaas-worker-15min`
  (`*/15 * * * *`) e `nexora-asaas-scheduler` (`0 3 * * *`), chamando as
  funções com o token interno. Existem em desenvolvimento e produção.

### 3.5 Assistente de IA

- Tela `#/assistente` (`src/Assistant.tsx`), botão flutuante com a cara da
  NEXORA nas telas principais do app logado.
- Conversa por **texto e áudio**; lista fechada de ações (criar/editar
  cliente, lançar venda, registrar recebimento, consultar saldo/relatório,
  criar rota/adicionar visita). **Cartão de confirmação antes de qualquer
  operação financeira**; nunca apaga registros, nunca mexe em plano/cobrança,
  nunca envia WhatsApp sozinho.
- Servidor: Edge Function `ai-assistant` reserva 1 comando de forma atômica
  (`ai_reserve_command`) conferindo cota do plano e tetos anti-abuso
  **antes** de chamar o fornecedor; não guarda texto/áudio/resposta.
- Provedores: **Maritaca AI** para texto (modelo `S5`, API compatível com
  OpenAI, `reasoning_effort: low`; ~R$ 0,001/comando; aceita Pix) e
  **Groq Whisper** (`whisper-large-v3-turbo`, plano grátis) só para
  transcrever áudio. Texto funciona mesmo sem a chave de áudio.
- Resposta falada opcional com a melhor voz pt-BR do aparelho
  (`src/aiVoice.ts`, seletor de voz na tela).
- Interruptor geral: secret `AI_ASSISTANT_ENABLED=false` desliga para todos
  sem publicar versão nova.
- A IA **ainda não é anunciada** nos textos de planos/página de venda
  (anunciar só depois de validar em produção com clientes).


## 4. Banco de dados (Supabase / Postgres)

Dois projetos Supabase:

| Ambiente | Projeto | Ref | Uso |
| --- | --- | --- | --- |
| Desenvolvimento | (projeto dev) | `bzzcqtckzfodtfzldqhm` | testes, Asaas sandbox |
| Produção | `nexora-vendas-producao` | `fkjkzwaqizidlupcixxh` | clientes reais, Asaas produção |

URL de cada projeto: `https://<ref>.supabase.co`. Senha do banco e chaves:
só nos painéis do dono (seção 9), nunca neste documento.

### 4.1 Tabelas (schema `public`, todas com RLS ligado)

Negócio (1 dono por linha; `owner_id` = `auth.users.id`):

| Tabela | Conteúdo |
| --- | --- |
| `profiles` | 1 linha por usuário: e-mail, nome, plano, fim do teste, ids Asaas, status/período/vencimento da assinatura, carência, plano pendente |
| `clients` | clientes do vendedor |
| `products` | produtos (sem estoque) |
| `sales` | vendas (valores em centavos, status Paga/Parcial/Pendente/Cancelada) |
| `receipts` | recebimentos (alocações e correções em JSONB) |
| `credits` | crédito do cliente por pagamento excedente |
| `routes` | rotas (visitas em JSONB) |
| `orders` | encomendas (pode gerar venda, `sale_id`) |
| `sync_tombstones` | exclusões para sincronização entre aparelhos |

Cobrança e IA (escrita só pelo servidor/`service_role`):

| Tabela | Conteúdo |
| --- | --- |
| `subscriptions` | assinaturas Asaas espelhadas |
| `billing_events` | fila persistente de eventos do webhook (status, tentativas, retry, dead-letter) |
| `checkout_sessions` | sessões de checkout abertas |
| `billing_alerts` | alertas de cobrança |
| `ai_usage_events` | 1 linha por comando de IA aceito (sem texto/áudio) |

Produção foi instalada com 13 tabelas (as acima menos `ai_usage_events`,
criada depois pela migração da IA) — todas com `rowsecurity = true`.

### 4.2 Relacionamentos e integridade

- `profiles.id` → `auth.users(id)` (cascade). Tabelas de negócio:
  `owner_id` → `auth.users(id)` (cascade).
- FKs compostas anti-referência cruzada: `sales/receipts/credits/orders`
  referenciam `(client_id, owner_id)` → `clients(id, owner_id)`;
  `sales/orders` referenciam `(product_id, owner_id)` →
  `products(id, owner_id)`; `orders` referencia `(sale_id, owner_id)` →
  `sales(id, owner_id)` — sempre `on delete restrict`. Ou seja: ninguém
  referencia registro de outra conta, nem por engano.
- Checks de valores não negativos e `received <= total`, `balance <= total`.
- Índices por dono (e por cliente/data onde faz sentido); índices únicos
  parciais em `profiles.asaas_customer_id`/`asaas_subscription_id` e em
  `subscriptions.asaas_subscription_id`/`billing_events.asaas_event_id`.

### 4.3 RLS e permissões (ponto crítico de segurança)

- RLS ligado em **todas** as tabelas. Políticas de negócio: "só os meus"
  (`owner_id = auth.uid()`) para selecionar/inserir/atualizar/apagar.
- `profiles`: usuário lê o próprio, cria o próprio **gratuito** e atualiza
  só dados próprios — **não** consegue se promover de plano (correção da
  auditoria v8.5/v8.6: grants por coluna + políticas). Quem muda plano é o
  servidor (`service_role`) a partir dos eventos da Asaas.
- `subscriptions`, `billing_events`, `ai_usage_events`: usuário só **lê** os
  próprios; escrita só via `service_role`. Ninguém forja evento de cobrança
  nem zera a própria cota de IA.
- GRANTs explícitos são necessários além das políticas (lição da v6.1:
  sem GRANT dá "permission denied for table"). Não remover.
- A chave `service_role`/secreta **nunca** vai ao aplicativo; o app usa só a
  chave pública (anon/publishable) e a RLS faz a separação por conta.

### 4.4 Funções e triggers no banco

- `set_updated_at()` + triggers `*_set_updated_at` (profiles, subscriptions,
  checkout_sessions…).
- `preserve_newer_tombstone()` / `preserve_newer_business_row()` /
  `block_delete_if_newer_edit()` + `business_entity_name()`: triggers de
  sincronização que impedem uma versão antiga de sobrescrever/apagar uma
  edição mais nova.
- `enforce_profile_email_matches_auth()` + trigger
  `profiles_email_matches_auth`: `profiles.email` sempre igual ao e-mail do
  auth (v8.10.1).
- `ai_reserve_command(...)` e `ai_usage_count(...)`: reserva atômica de
  cota de IA (trava por conta, idempotência, cota, teto por dia/minuto);
  execução só para `service_role`.

### 4.5 Arquivos SQL (em `docs/`, rodar no Editor SQL do Supabase)

| Arquivo | O que é |
| --- | --- |
| `docs/supabase-schema.sql` | esquema base de negócio + RLS + GRANTs |
| `docs/asaas-schema.sql` | colunas/tabelas de cobrança |
| `docs/migracao-seguranca-plano.sql` | v8.6 — plano não editável pelo usuário |
| `docs/migracao-cobranca-v8-7.sql` | v8.7 — endurecimento da cobrança |
| `docs/migracao-produto-v8-8.sql` | v8.8 — sincronização/tombstones/produto |
| `docs/migracao-pix-v8-9.sql` | v8.9 — `billing_type` Pix |
| `docs/migracao-auditoria-v8-10-1.sql` | v8.10.1 — e-mail do perfil amarrado ao auth |
| `docs/migracao-ia-v8-11.sql` | v8.11 — cota do assistente de IA |

Migrações são aditivas/idempotentes. Regra: rodar primeiro em
**desenvolvimento**, testar, depois em **produção** com aprovação. Conferir
sempre em qual projeto o Editor SQL está aberto antes de executar (o painel
é em português: "Editor SQL" → "Nova consulta" → "Executar"). Instalação de
produção do zero: os esquemas base já incorporam as migrações até a v8.8;
depois aplicar Pix, auditoria e IA na ordem.

### 4.6 Auth

- E-mail/senha com **confirmação de e-mail ligada**; login Google não
  implementado. Recuperação de senha funcionando (tela própria no app).
- Site URL: `https://www.nexoravendas.app.br`. Redirects: domínio `/**` e
  `https://nexora-vendas.vercel.app/**` (produção); em desenvolvimento
  também o endereço do Codespaces `...-5176.app.github.dev/**` (privado à
  conta GitHub — aba anônima/celular não abrem).
- E-mails de confirmação/recuperação: SMTP personalizado via Zoho em
  produção (remetente contato@; usuário = caixa principal, não o alias).
  Modelos em pt-BR: confirmar cadastro e redefinir senha já traduzidos;
  **pendente** colar os demais modelos traduzidos em produção (alguns ainda
  chegam em inglês) e verificar com conta de teste nova + recuperação.

## 5. Domínio, hospedagem e publicação

| Peça | Configuração |
| --- | --- |
| Domínio | `nexoravendas.app.br` no Registro.br, em nome do dono, vence 15/12/2027 (R$ 40/ano; o `.com.br` estava ocupado) |
| DNS | nameservers `ns1/ns2.vercel-dns.com` (DNS gerenciado na Vercel; registros de e-mail Zoho — TXT de verificação, MX ×3, SPF — ficam na Vercel, não no Registro.br) |
| Hospedagem | Vercel, time gratuito **NEXORA** (Hobby, sem cartão), projeto `nexora-vendas` importando o GitHub `main` (framework Vite) |
| Publicação do site | push na `main` → deploy automático; raiz 308 → `www` |
| Edge Functions | deploy manual via Supabase CLI (seção 8) |
| Banco/migrações | manuais no Editor SQL (seção 4.5) |

Atenção Vercel: variáveis com prefixo `VITE_` precisam ser do tipo
**Configuração** (legível); variável do tipo segredo com `VITE_` é recusada
— apagar e recriar. A antiga `VITE_SUPPORT_WHATSAPP` não é mais lida pelo
código e pode ser apagada da Vercel.

## 6. Variáveis de ambiente e segredos (só nomes e finalidades)

### 6.1 No aplicativo (Vercel / `.env` local) — valores públicos

| Nome | Finalidade |
| --- | --- |
| `VITE_SUPABASE_URL` | URL do projeto Supabase (produção na Vercel; desenvolvimento no `.env` local) |
| `VITE_SUPABASE_ANON_KEY` | chave pública (anon/publishable) do Supabase — pode ir no app; a RLS protege os dados |

`.env` nunca sobe para o GitHub (está no `.gitignore`); modelo em
`.env.example`. **Nunca** criar variável `VITE_*` com chave da Asaas, da IA
ou `service_role`.

### 6.2 Segredos do Supabase (Edge Functions → Secrets, por projeto)

| Nome | Finalidade |
| --- | --- |
| `ASAAS_ENV` | `sandbox` (dev) ou `production` (produção) |
| `ASAAS_API_KEY` | chave da API Asaas (produção: sem permissão de saque) |
| `ASAAS_WEBHOOK_TOKEN` | token que a Asaas envia no header `asaas-access-token` (32+ caracteres) |
| `ASAAS_INTERNAL_TOKEN` | token interno dos agendamentos worker/scheduler |
| `AI_CHAT_API_KEY` | chave Maritaca AI (texto do assistente) |
| `AI_TRANSCRIBE_API_KEY` | chave Groq (transcrição de áudio) |
| `AI_CHAT_BASE_URL` / `AI_CHAT_MODEL` | opcionais; padrões Maritaca / `S5` |
| `AI_TRANSCRIBE_BASE_URL` / `AI_TRANSCRIBE_MODEL` | opcionais; padrões Groq / `whisper-large-v3-turbo` |
| `AI_ASSISTANT_ENABLED` | interruptor geral da IA (`false` desliga) |

`SUPABASE_URL`, `SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` são
injetados automaticamente pelo Supabase nas Edge Functions. Depois de
alterar um segredo, **republicar as funções** (deploy "sem mudança" pode não
renovar o ambiente). Editar segredos, nunca apagar. Chaves da Asaas só
aparecem na geração: copiar na hora direto para o painel, sem foto/chat.

### 6.3 Outros acessos (valores só com o dono)

Senha do banco Supabase (produção e dev), senha de aplicativo do Zoho para
o SMTP, logins de GitHub/Vercel/Registro.br/Supabase/Asaas/Zoho/Maritaca/
Groq. Nada disso está no código nem neste documento.

## 7. Integrações externas e como reconfigurar

### 7.1 Supabase
Criar projeto → rodar SQL (seção 4.5) → Auth (e-mail/senha, confirmar
e-mail, Site URL e redirects da seção 4.6) → salvar segredos (6.2) →
publicar as 6 Edge Functions → criar os 2 agendamentos pg_cron → SMTP
personalizado (7.5). Roteiros: `docs/NEXORA_Auth_Runbook.md`,
`docs/NEXORA_Asaas_Runbook.md`.

### 7.2 Asaas (pagamentos)
- Conta real aprovada (PF, atividade "desenvolvimento e suporte
  tecnológico"), chave Pix aleatória registrada, chave de API sem permissão
  de saque. Sandbox separado para testes (`https://api-sandbox.asaas.com/v3`).
- Webhook de produção `nexora-producao`: URL
  `https://fkjkzwaqizidlupcixxh.supabase.co/functions/v1/asaas-webhook`,
  API v3, sequencial, eventos Cobranças + Assinaturas + Checkouts, com o
  mesmo token salvo em `ASAAS_WEBHOOK_TOKEN`. **Salvar o webhook depois de
  definir o token.**
- Não cancelar assinatura direto no painel sandbox da Asaas (dessincroniza
  do banco); cancelar pelo aplicativo. Pop-up do checkout pode ser
  bloqueado pelo navegador: permitir pop-ups para o site.
- Dados de teste sandbox (fictícios): João da Silva Teste, CPF
  123.456.789-09, cartão 4539 6560 4839 2220, validade 12/30, CVV 123.
  Nunca usar cartão real no sandbox.

### 7.3 Vercel + Registro.br
Seção 5. Para reconfigurar: importar o repositório (Vite), definir as 2
variáveis `VITE_*` apontando para o Supabase de produção, adicionar o
domínio, apontar os nameservers no Registro.br para a Vercel e recriar os
registros de e-mail no DNS da Vercel.

### 7.4 Maritaca AI + Groq (assistente)
- Maritaca (brasileira, aceita Pix; recarga mínima R$ 5, bônus na primeira
  recarga): gerar chave e salvar em `AI_CHAT_API_KEY`. Saldo em 16/12/2026:
  R$ 40 (recarga de R$ 20 + bônus de R$ 20), suficiente para dezenas de
  milhares de comandos no custo atual.
- Groq (grátis, sem cartão): chave em `AI_TRANSCRIBE_API_KEY`; limites do
  plano grátis de transcrição são folgados para o piloto.
- OpenAI foi descartada: crédito de API exige cartão internacional (o cartão
  do dono foi recusado) e não aceita Pix. Roteiro: `docs/NEXORA_IA_Roteiro_Ativacao.md`.

### 7.5 Zoho Mail (e-mail profissional)
Caixa principal `ailton.rodrigues@nexoravendas.app.br` com alias padrão
`contato@nexoravendas.app.br` (plano Premium em teste em 16/12/2026 —
verificar renovação). DNS na Vercel (TXT de verificação, MX ×3, SPF).
SMTP do Supabase produção: `smtppro.zoho.com:465`, remetente contato@,
usuário = endereço da caixa principal (alias como usuário falha com 535),
senha de aplicativo específica do Zoho.

### 7.6 WhatsApp
Sem API oficial: o app gera links `wa.me` para o vendedor cobrar/enviar
recibo aos clientes dele e o convite de instalação é o link do site enviado
manualmente. O suporte da NEXORA é por e-mail (não usar número pessoal).


## 8. Como rodar, alterar, testar, versionar e publicar

### 8.1 Rodar localmente

```bash
npm install
cp .env.example .env    # VITE_SUPABASE_URL/ANON_KEY do projeto de DEV
npm run dev -- --port 5176
```

No Codespaces o endereço `...-5176.app.github.dev` é privado à conta
GitHub do dono. Se a porta ocupada subir outra (5177, 5178…), encerrar os
servidores antigos e voltar para a 5176.

### 8.2 Alterar com segurança (fluxo usado no projeto)

1. Auditar o código real e apresentar exatamente o que vai mudar.
2. Esperar aprovação do dono.
3. Implementar de forma incremental, sem apagar funcionalidades.
4. `npx tsc --noEmit` + `npm run build` + `npm run test:local`
   (932 testes; acrescentar testes da mudança em `scripts/*.test.ts`).
5. Se houver migração SQL ou Edge Function: desenvolvimento primeiro,
   bateria curta de testes, só depois produção.
6. Publicar só com aprovação; conferir no site depois do deploy.
7. Salvar (commit/push) antes de pausar.

Correção de erro: reproduzir, achar a causa no código/logs (Edge Functions
→ Logs no painel do Supabase; erros do provedor de IA voltam com status e
mensagem, sem vazar chave), corrigir a causa, acrescentar teste de regressão.

### 8.3 Publicar Edge Functions

```bash
npx supabase login    # link com Ctrl+clique; código digitado só no terminal
                      # (o login expira com frequência — repetir se pedir)
npx supabase functions deploy ai-assistant asaas-checkout asaas-billing \
  asaas-worker asaas-webhook asaas-scheduler --project-ref <ref>
```

Refs: desenvolvimento `bzzcqtckzfodtfzldqhm`, produção
`fkjkzwaqizidlupcixxh` (exatamente 20 letras minúsculas — uma letra a menos
faz a CLI tratar como branch). Publicar só as funções alteradas quando for
o caso. `supabase/config.toml` define `verify_jwt` de cada função (webhook,
worker e scheduler públicos com token próprio; demais exigem login).

### 8.4 Publicar o site e versionar

```bash
git add .
git commit -m "vX.Y.Z descricao curta"
git push              # branch main -> Vercel publica automaticamente
```

Antes do `git add .`: conferir que não há pasta aninhada
(`nexora-vendas/nexora-vendas/`) e que `.env` está ignorado. Conferir o
resultado pelo `git log`/arquivo novo nomeado — um "feito" sem saída não é
prova (cópia/commit podem falhar em silêncio). Versões seguem o padrão
`vMAJOR.MINOR.PATCH` do projeto (atual v8.13.3) na mensagem do commit.

## 9. Segurança e recuperação

### 9.1 Acessos necessários para manutenção (contas do dono)

GitHub (`nexoraone08`), Supabase (dev + produção), Vercel (time NEXORA),
Registro.br, Asaas (real + sandbox), Zoho Mail, Maritaca AI, Groq.
Quem assumir precisa que o dono conceda acesso a essas contas — **não há
segredo guardado no código, no repositório ou neste documento**.

### 9.2 Recriar o ambiente do zero (perda total)

1. Clonar `nexoraone08/nexora-vendas` (ou descompactar o pacote de
   transferência) e rodar localmente (8.1) apontando para um Supabase novo.
2. Supabase novo: SQL da seção 4.5 na ordem, Auth (4.6), segredos (6.2) com
   chaves novas geradas nos painéis, deploy das 6 funções (8.3), pg_cron
   worker/scheduler, SMTP Zoho (7.5).
3. Asaas: gerar chave nova, criar webhook apontando para a nova URL da
   função com token novo (salvar nos dois lados), chave Pix.
4. Vercel: importar o repo, variáveis `VITE_*` do novo Supabase, domínio +
   DNS (5), registros de e-mail.
5. Maritaca/Groq: gerar chaves novas e salvar os segredos de IA.
6. Testar a bateria sandbox (trial, assinatura, downgrade, cancelamento,
   reembolso, evento duplicado, webhook sem token, fim de teste, atraso/
   carência, Pix) antes de liberar clientes.

### 9.3 Preservação dos dados dos usuários

- Fonte principal: Postgres do Supabase de produção (RLS por conta) +
  cópia local offline em cada aparelho + backup/restauração no app.
- Nunca rodar SQL destrutivo em produção sem backup e aprovação; migrações
  do projeto são aditivas. Antes de mexer em cobrança/plano, conferir
  `profiles`, `subscriptions` e `billing_events` da conta afetada.
- Exclusão de conta pelo usuário ainda **não** existe no app (é requisito
  futuro da Play Store — seção 11); hoje é manual pelo dono, com cuidado
  para não apagar dados de terceiros (FKs compostas ajudam).
- CPF/CNPJ de cliente: cartão só dentro do checkout hospedado da Asaas;
  Pix digitado no formulário e enviado à Asaas sem guardar. Cartão nunca
  passa pelo NEXORA.

### 9.4 Armadilhas já conhecidas (não repetir)

- Nunca definir segredo via terminal com aspas duplas (`$aact_…` expande no
  shell e corrompe a chave): usar os campos dos painéis.
- Chave da Asaas só aparece na geração; webhook precisa ser salvo após o
  token; token do webhook exige 32+ caracteres.
- Alterou segredo → republicar as funções. Login da CLI do Supabase expira.
- Variável `VITE_*` na Vercel tem que ser tipo Configuração.
- SMTP Zoho: usuário é a caixa principal, não o alias contato@.
- Item do checkout Asaas: máximo 30 caracteres.
- Não cancelar assinatura no painel da Asaas; cancelar pelo app.
- Conta antiga em carência com cobrança aberta bloqueia troca de plano
  (comportamento correto); testar Pix com conta nova.
- Service worker não roda em dev: instalação/notificação só no site
  publicado. Link do WhatsApp abre no navegador interno, que não instala —
  o app instrui a abrir no Chrome.

## 10. Estado atual (16/12/2026, noite)

### 10.1 Funcionando em produção

- Site/PWA instalável em https://www.nexoravendas.app.br (v8.13.3), página
  de venda, termos/privacidade, login/cadastro/recuperação, sincronização,
  offline, avisos/notificações por aparelho, perfil com foto, suporte por
  e-mail, botão Instalar com prévia bonita no WhatsApp.
- Cobrança real ligada: 6 Edge Functions em produção, webhook e agendamentos
  ativos, conta Asaas real aprovada, chave Pix registrada.
- **Pagamento real controlado feito:** o dono pagou R$ 19,90 (Profissional,
  Pix) para si mesmo em 16/12/2026 e o plano mudou no app. O estorno foi
  pulado por decisão dele (saldo Asaas abaixo do valor após a taxa).
- Bateria sandbox completa e aprovada (trial, Premium, downgrade,
  cancelamento/reversão, reembolso, evento duplicado, webhook sem token,
  fim de teste, atraso/carência, Pix).
- Assistente de IA funcionando em desenvolvimento e produção (texto, áudio,
  botão flutuante, voz pt-BR), com migração, segredos e função em produção.
- E-mail profissional + SMTP funcionando; e-mail de recuperação confirmado.

### 10.2 Últimas alterações (16/12/2026)

v8.10.1 correções da auditoria → v8.11.3 IA (Maritaca+Groq após recusa do
cartão na OpenAI) → v8.12.4 perfil/foto/suporte por e-mail → v8.13.3
instalação PWA (ícones, botão Instalar ao lado do sino, Open Graph, ações
rápidas acima de Desempenho/Maiores Devedores, sino maior). Baseline
publicada: `main` em `d64f5ed`, 932 testes.

## 11. Pendências, problemas conhecidos e melhorias planejadas

### 11.1 Pendências imediatas

1. **Lançamento acompanhado:** convidar poucos clientes de confiança pelo
   WhatsApp (mensagem já preparada) e acompanhar a primeira instalação;
   validar em aparelhos Android diferentes. Ainda não é venda pública ampla.
2. Confirmar se a renovação da assinatura de teste do próprio dono foi
   cancelada em Planos (para não cobrar de novo no mês seguinte).
3. Colar os modelos de e-mail pt-BR restantes no Supabase de produção e
   verificar (conta nova + recuperação de senha).
4. Apagar `VITE_SUPPORT_WHATSAPP` da Vercel (não é mais lida).
5. Retestar assinatura Profissional ao vivo após a correção do nome do item
   do checkout (v8.8.3) — teste adiado, não descartado.
6. Verificar o plano do Zoho Mail (Premium em teste em 16/12/2026) e o
   saldo/recarga da Maritaca conforme o uso da IA.
7. Anunciar a IA nos planos/página de venda só após validar com clientes.

### 11.2 Problemas/riscos conhecidos (auditoria v8.10)

- Sincronização: os 2 P0 (edição durante o sync; tela velha sobrescrevendo
  o download) foram corrigidos na v8.14.0 local, ainda não publicada nem
  conferida ao vivo em dois aparelhos → até lá, orientar um aparelho
  principal. Conflito simultâneo no mesmo registro segue LWW silencioso.
- Foto de perfil ainda não sincroniza entre aparelhos (só local por conta).
- Push com app fechado não existe (falta etapa VAPID no servidor).
- Sem exclusão de conta no app/web (requisito da Play Store).
- Textos jurídicos são base em linguagem simples, não substituem revisão
  jurídica. Taxa Pix a confirmar no contrato da Asaas.

### 11.3 Melhorias planejadas

- **Android/Play Store (decisão pendente):** recomendação TWA
  (Bubblewrap/PWABuilder) em modo "só uso" — sem vender dentro do app
  (política de cobrança do Google), assinatura continua no site. Custo
  US$ 25 uma vez (exige cartão), teste fechado 12 testadores × 14 dias,
  ~3–4 semanas. Falta código: exclusão de conta, `assetlinks.json`, modo
  Play escondendo checkout. APK direto fora da loja é viável e grátis, mas
  fica como plano B acompanhado (alertas de "app desconhecido"/Play Protect
  têm cara de golpe num app financeiro; verificação de desenvolvedor do
  Android avança no Brasil). O lançamento **não** espera a Play Store.
- Sincronizar foto de perfil (coluna/storage + migração + regra de conflito).
- Push real (VAPID) e, se um dia fizer sentido, Pix Automático (exige
  PJ/CNPJ ≥ 6 meses).

## 12. Documentos complementares

Dentro do projeto (`docs/`): runbooks de Asaas/Auth/IA/instalação/
notificações/perfil, esquemas e migrações SQL (seção 4.5). Fora do projeto,
o dono guarda auditorias, planos e roteiros das etapas (auditoria v8.10,
plano Android, plano de distribuição por WhatsApp, planos de Pix/IA,
baterias sandbox, textos jurídicos e de venda) — pedir a ele se precisar.
Em caso de conflito entre documentos antigos e este, vale este documento e
o código da `main`.
