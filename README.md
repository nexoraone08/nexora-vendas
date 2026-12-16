# NEXORA VENDAS

SaaS em pt-BR (R$) para vendedores ambulantes, vendedores porta a porta e
pequenos comerciantes: uma caderneta digital inteligente que substitui a
caderneta de papel — clientes, vendas a prazo, recebimentos, dívidas,
rotas/visitas, encomendas, produtos, relatórios, cobrança por WhatsApp e
assistente de IA por texto/áudio.

- **Site/aplicativo em produção:** https://www.nexoravendas.app.br
- **Versão atual publicada:** v8.13.3 (16/12/2026). Local, não publicada:
  v8.14.0 — correção dos P0 de sincronização (`docs/NEXORA_Sync_v8-14.md`)
- **Repositório:** GitHub `nexoraone08/nexora-vendas`, branch `main`,
  último commit publicado `d64f5ed` ("v8.13.3 instalacao PWA pelo WhatsApp")
- **Documento completo de continuidade:** [TRANSFERENCIA_TECNICA.md](TRANSFERENCIA_TECNICA.md)
  — leia antes de alterar qualquer coisa.

## O que é

Aplicativo web instalável (PWA), **offline-first**: funciona sem internet no
celular/computador e sincroniza com a nuvem (Supabase) quando há conexão.
Distribuição atual: link pelo WhatsApp → cliente abre, instala na tela
inicial e usa como aplicativo normal (sem Play Store por enquanto).

Funcionalidades principais:

- Cadastro de clientes, produtos, vendas a prazo, recebimentos (com crédito
  do cliente por pagamento excedente, FIFO), extrato, relatórios (CSV/impressão)
- Rotas/visitas, encomendas, cobrança e recibo por WhatsApp (função do
  vendedor para os clientes dele)
- Login/cadastro com confirmação de e-mail e recuperação de senha
- Sincronização em nuvem por conta, com dados locais separados por conta
- Planos: Gratuito R$ 0, Profissional R$ 19,90/mês, Premium R$ 29,90/mês,
  teste grátis de 30 dias (regras completas no documento de transferência)
- Pagamento da assinatura via Asaas: cartão (renovação automática, checkout
  hospedado) ou Pix (cobrança mensal paga manualmente pelo QR)
- Assistente de IA por texto e áudio (Maritaca AI + Groq Whisper), com
  confirmação antes de qualquer operação financeira e cota por plano
- Central de avisos (sino) e notificações por aparelho, só com dados reais
- Página de venda para visitantes deslogados, Termos de Uso e Política de
  Privacidade dentro do site, suporte oficial por e-mail
  (contato@nexoravendas.app.br)

## Tecnologias

| Camada | Tecnologia |
| --- | --- |
| Interface | React 19 + TypeScript 5.7, Vite 6 (build 6.4.6) |
| Estilo | CSS próprio (`src/styles.css`, `src/sales.css`), fontes do sistema, ícones SVG próprios, gráficos SVG próprios — sem biblioteca de UI |
| Offline/PWA | Service worker próprio (`src/service-worker.js`, gerado no build), manifest, LocalStorage por conta |
| Backend | Supabase (Postgres + Auth + Row Level Security + Edge Functions em Deno/TypeScript) |
| Pagamentos | Asaas (assinaturas cartão/Pix, webhook, fila persistente) |
| IA | Maritaca AI (texto, modelo S5) + Groq Whisper (transcrição de áudio) |
| Hospedagem | Vercel (deploy automático da branch `main`), domínio Registro.br |
| E-mail profissional | Zoho Mail (contato@nexoravendas.app.br, também SMTP do Supabase) |

Dependências de runtime (só três, de propósito): `react`, `react-dom`,
`@supabase/supabase-js`. **Não adicionar dependências sem autorização do dono.**

## Como executar localmente

Pré-requisitos: Node.js LTS e npm.

```bash
npm install
cp .env.example .env   # preencher VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY
                       # do projeto Supabase de DESENVOLVIMENTO
npm run dev -- --port 5176
```

- Porta oficial de desenvolvimento: **5176** (no GitHub Codespaces o app
  abre no endereço `...-5176.app.github.dev`, privado à conta GitHub).
- No modo dev o service worker **não** registra (de propósito); instalação
  PWA e notificações se testam no site publicado/instalado.

## Verificação (obrigatória antes de publicar)

```bash
npx tsc --noEmit     # tipos
npm run build        # build de produção (aviso conhecido: chunk > 500 kB)
npm run test:local   # suíte local completa (932 testes na v8.13.3)
```

## Estrutura do projeto

```
index.html                  entrada, Open Graph, manifest, ícones
vite.config.ts              Vite + plugin do service worker (precache)
public/                     manifest.webmanifest, ícones, logos, imagem OG
src/
  App.tsx                   casca do app: menu, topo (sino + Instalar), telas
  main.tsx                  bootstrap
  SalesPage.tsx             página de venda (deslogado, #/inicio-vendas)
  Clients/Sales/Finance/…   telas (clientes, vendas, financeiro, rotas,
                            encomendas, produtos, relatórios, extrato…)
  Plans.tsx / billing.ts    tela de planos e chamadas de cobrança
  Assistant.tsx             tela do assistente de IA (texto/áudio)
  InstallApp.tsx            botão/fluxo "Instalar o NEXORA"
  Notifications.tsx         central de avisos
  SettingsProfile.tsx       perfil (nome, empresa, foto, Salvar informações)
  nexoraData.ts             modelo de dados local e cálculos financeiros
  sync.ts / cloudRows.ts    sincronização com Supabase (fila, tombstones)
  auth.ts / supabase.ts     autenticação e cliente Supabase
  accountScope.ts           separação dos dados locais por conta
  routing.ts                rotas por hash (#/clientes, #/planos…)
  aiLogic.ts / aiActions.ts regras e ações fechadas do assistente
  legal.tsx                 Termos de Uso e Política de Privacidade
  support.ts                suporte oficial por e-mail
  components/               Badge, Button, Card, Charts, PasswordField,
                            StatCard, Toast
supabase/
  config.toml               verify_jwt de cada Edge Function
  functions/
    asaas-checkout/         cria checkout/assinatura (cartão e Pix)
    asaas-webhook/          recebe eventos da Asaas (público, com token)
    asaas-worker/           processa a fila de eventos (interno)
    asaas-billing/          ações de assinatura do usuário logado
    asaas-scheduler/        rotina diária (trial, cancelamentos, limpeza)
    ai-assistant/           assistente de IA (cota + provedores)
    _shared/                lógica compartilhada (planos, reconciliação…)
docs/                       esquemas SQL, migrações e roteiros (runbooks)
scripts/                    testes locais (*.test.ts + run-local-tests.mjs)
```

## Regras que não podem ser quebradas

Resumo (detalhe no documento de transferência):

1. Não reconstruir do zero, não apagar funcionalidades nem substituir
   arquivos sem auditar e ter aprovação do dono.
2. Preservar dados dos usuários, cálculos financeiros/saldos/FIFO,
   Supabase/auth/RLS/sincronização.
3. Indicadores, percentuais, vencimentos e notificações **só com dados
   reais** — nunca dados fictícios.
4. Vendas/recebimentos essenciais nunca dependem de créditos de IA.
5. Nenhum segredo no código, no GitHub ou em chat: chaves vivem nos
   painéis (Vercel/Supabase) como variáveis/segredos.
6. Rodar tipos, build e testes depois de cada alteração; testes adiados
   são adiados, nunca descartados.

## Publicação (resumo)

Push na branch `main` do GitHub → Vercel publica automaticamente em
https://www.nexoravendas.app.br. Edge Functions e migrações SQL são
publicadas/rodadas separadamente no Supabase (desenvolvimento primeiro,
produção depois, com aprovação). Passo a passo completo, variáveis,
integrações, recuperação de ambiente e estado atual:
**[TRANSFERENCIA_TECNICA.md](TRANSFERENCIA_TECNICA.md)**.
