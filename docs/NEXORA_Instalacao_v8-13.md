# NEXORA VENDAS — Instalação como aplicativo (v8.13.3)

Distribuição pelo WhatsApp antes da Play Store: o cliente recebe o
link `https://www.nexoravendas.app.br`, abre no celular e instala o
NEXORA na tela inicial, com ícone, nome e tela cheia — sem loja, sem
custo e sem mudar login, dados ou sincronização (é o mesmo app, na
mesma origem).

## O que entrou nesta versão

- **Ícones completos**: 192×192 e 512×512 (purpose any), 512×512
  maskable (símbolo dentro da zona segura, fundo cheio) e
  apple-touch-icon 180×180 opaco, gerados da identidade existente.
  Manifest atualizado e ícones no precache do service worker.
- **Botão "Instalar o NEXORA"** na página de venda (hero) e em
  Configurações → Instalar o aplicativo; no Painel Inicial de quem
  está logado, só um botão pequeno **Instalar o NEXORA** no topo,
  à esquerda do sino de notificações (o sino fica perto da data),
  sem cartão nem faixa (v8.13.3) — sem convite do navegador, o
  passo a passo abre numa janelinha ancorada na borda direita do
  topo, sem sair da tela:
  - Se o Chrome ofereceu a instalação (`beforeinstallprompt`
    guardado desde a abertura do app), um toque abre a janelinha
    oficial do navegador.
  - Se não ofereceu, abre o passo a passo curto do aparelho:
    Android Chrome (⋮ → Instalar aplicativo), Samsung Internet
    (Adicionar página a → Tela inicial), iPhone/iPad (Safari →
    Compartilhar → Adicionar à Tela de Início), computador.
  - Se o link abriu **dentro do WhatsApp** (ou outro app), o passo a
    passo já vem aberto mandando abrir no Chrome primeiro — é onde
    a pessoa trava, porque o navegador interno não instala.
  - Quem já instalou não vê o convite na página de venda nem no
    Painel; em Configurações vê o aviso "Aplicativo instalado".
- **Prévia do link (Open Graph/Twitter)**: imagem da marca
  1200×630 (`nexora-og.png`), título e descrição honestos, para o
  link chegar bonito e confiável no WhatsApp.
- **Painel Inicial**: ações rápidas (Nova Venda, Novo Cliente,
  Registrar Pagamento, Cobrar Cliente, Consultar Extrato) ficam
  depois do herói "A Receber" e dos indicadores, acima de
  "Desempenho das Vendas" e "Maiores Devedores". Sino de avisos
  maior (ícone 30px, toque 56px, contador legível).

## Conferência depois de publicar

1. Mandar o link para o próprio WhatsApp e conferir a prévia com
   imagem (o WhatsApp pode guardar prévia antiga por um tempo).
2. Abrir o link no celular: se abrir dentro do WhatsApp, seguir o
   aviso "abrir no Chrome"; no Chrome, tocar em **Instalar o
   NEXORA** na página de venda.
3. Conferir o ícone na tela inicial, abrir por ele (tela cheia, sem
   barra do navegador), entrar na conta e ver os dados.
4. Em Configurações, a seção mostra "Aplicativo instalado" quando
   aberto pelo ícone.
5. Conferir o Painel logado: botão pequeno **Instalar o NEXORA**
   ao lado do sino no topo (some depois de instalado), sem cartão
   nem faixa no Painel, ações rápidas acima de Desempenho/Maiores
   Devedores e sino maior.

Sem migração SQL, sem redeploy de função e sem dependência nova:
é só app. APK continua plano B, conforme
`NEXORA_Distribuicao_WhatsApp.md`.
