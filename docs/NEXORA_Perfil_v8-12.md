# NEXORA VENDAS — Perfil v8.12.4: salvar informações + foto + suporte por e-mail

Novidades (só app, sem migração SQL e sem redeploy de função):

- **Configurações → Seu perfil** com botão claro **Salvar informações**.
  Digitar não salva mais sozinho: é rascunho, com aviso de
  "Alterações ainda não salvas", botão **Desfazer alterações** e
  confirmação visual **"Informações salvas"** (+ aviso na tela) só
  depois de gravar de verdade. O rascunho não se perde ao trocar de
  tela e voltar.
- Campos: **Seu nome** (saudação e autor das correções, como antes) e
  **Nome da empresa ou negócio** (título do menu lateral; o nome da
  pessoa vira a linha de baixo).
- **Foto de perfil ou da empresa**: escolher imagem do aparelho
  (JPG/PNG/WebP/GIF/HEIC, até 12 MB), recorte quadrado central e redução
  para 256×256 JPEG no navegador (~15–40 KB). Botões **Trocar foto** e
  **Remover foto**; a foto só entra ao tocar em **Salvar informações**.
  Aparece em Configurações, no menu lateral e na saudação do Painel
  Inicial. Sem foto, continua a inicial/ícone de antes. Na
  **v8.12.3**, clicar/tocar na foto (ou na inicial) da saudação ou do
  menu lateral — dica "Trocar foto", sem selo/ícone por cima da foto — abre direto a
  escolha da imagem; depois do recorte, cai em Configurações com a
  prévia para conferir e tocar em **Salvar informações**. Na
  **v8.12.4**, o avatar da saudação e do menu lateral é um **círculo
  perfeito e um pouco maior** (saudação 64px, celular 56px, menu
  48px, Configurações 96px), sem selo por cima da foto — corrige a
  foto oval/esticada, causada pelo
  padding genérico dos botões do conteúdo.
- **Sem botão flutuante do WhatsApp** (removido: poluía junto com o
  flutuante da IA, que fica). Na **v8.12.2**, o suporte oficial é por
  **e-mail** (**contato@nexoravendas.app.br**, assunto pré-preenchido
  "Suporte NEXORA VENDAS"), como item claro e clicável da **barra de
  opções** no computador (grupo **Ajuda → Suporte por e-mail**), no
  topo do menu **Mais** no celular e também em **Configurações →
  Ajuda e suporte**, além da página de venda e dos Termos/Privacidade.
  Na **v8.12.3**, tocar em **Suporte por e-mail** abre uma
  **janelinha do próprio app** com o e-mail e três botões:
  **Copiar e-mail**, **Abrir no Gmail** (escrever pelo navegador, já
  endereçado e com o assunto "Suporte NEXORA VENDAS") e **Abrir no
  meu aplicativo de e-mail**. Isso corrige a tela em branco que o
  link direto abria em aparelho sem aplicativo de e-mail configurado.
  Nenhum número pessoal é exposto e o suporte não depende mais de
  variável de ambiente: a antiga `VITE_SUPPORT_WHATSAPP` não é lida
  pelo código e **pode ser apagada da Vercel** (Settings →
  Environment Variables) depois de publicar esta versão.

## Onde a foto fica (e o que ainda não faz)

A foto e o nome da empresa ficam em `nexora-profile`, chave já
separada por conta neste aparelho (escopo `u:<userId>`/`local`) e já
incluída no backup exportado/restaurado. O **nome da pessoa** continua
sincronizando como antes (`profiles.name`).

A foto **ainda não sincroniza entre aparelhos**: o caminho atual de
perfil no Supabase (`profiles`) só tem nome/suporte, com GRANT restrito
de propósito (segurança do plano, v8.6). Sincronizar a foto exige uma
etapa própria, com aprovação:

1. Coluna nova em `profiles` (ex.: `avatar_data text` com CHECK de
   tamanho/formato) ou bucket de Storage com policy por dono;
2. GRANT de UPDATE só nessa coluna para `authenticated` (nunca
   colunas de plano/cobrança);
3. Migração rodada em desenvolvimento e produção;
4. Regra de conflito (qual aparelho vence) e fallback sem a coluna;
5. Bateria em dois aparelhos antes de anunciar.

Até lá, a tela e a Política de Privacidade dizem a verdade: a foto
fica neste aparelho (e no backup).

## Como conferir (depois de aplicar e publicar)

1. Configurações: digitar nome e empresa → aparece "Alterações ainda
   não salvas" e o menu **não** muda ainda.
2. **Salvar informações** → "Informações salvas", menu e saudação
   atualizam. Recarregar (F5): continua salvo. Clicar na foto/inicial
   da saudação (ou do menu lateral) abre direto a escolha da imagem e
   volta para Configurações com a prévia, para salvar.
3. **Escolher foto** (uma foto qualquer do aparelho) → prévia redonda;
   sem salvar, menu continua sem foto. Salvar → foto no menu e na
   saudação. **Remover foto** + Salvar → volta a inicial.
4. Trocar de tela com alteração não salva e voltar: rascunho continua.
5. Nenhuma tela mostra mais o botão flutuante verde do WhatsApp; só o
   flutuante da IA. No computador, conferir **Ajuda → Suporte por
   e-mail** na barra de opções: abre a janelinha com
   contato@nexoravendas.app.br — testar **Copiar e-mail** (aparece
   "E-mail copiado!"), **Abrir no Gmail** (nova aba já endereçada,
   assunto "Suporte NEXORA VENDAS") e fechar no X/fundo/Esc; no
   celular, abrir **Mais** e conferir **Suporte por e-mail** no topo
   abrindo a mesma janelinha. O suporte também continua em
   Configurações → Ajuda e suporte, na página de venda e nos
   Termos/Privacidade.
