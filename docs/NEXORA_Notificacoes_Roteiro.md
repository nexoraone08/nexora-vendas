# NEXORA VENDAS — Notificações (v8.10.0): roteiro de teste

## O que entrou nesta versão

1. **Central de avisos dentro do app** (sino no topo do Painel Inicial,
   item **Avisos** no menu e em **Mais** no celular, endereço `#/avisos`),
   com contador. Só avisos de **dados reais**:
   - cliente com **saldo em aberto** (valor real + idade real da venda
     mais antiga). A venda ainda não tem campo de vencimento, então o
     aviso **não** diz "atrasado"; se um dia houver vencimento
     cadastrado, o aviso passa a ser "vence hoje"/"atrasada" pela data
     real;
   - **visitas/rotas de hoje** com visita pendente (e rota passada ainda
     pendente);
   - **assinatura Pix vencendo** (até 3 dias, pela data real da Asaas),
     Pix vencida e **pagamento atrasado em carência** (com a data real
     do fim da carência);
   - **fim do teste grátis** próximo (até 5 dias), sem cobrança
     automática.
   Sem dado real, nenhum aviso: a tela mostra "Tudo em dia".
2. **Notificação neste aparelho**: em **Configurações → Notificações
   neste aparelho**, o botão **"Ativar notificações neste aparelho"**
   pede a permissão do navegador **só ao clicar** e mostra uma
   notificação local de teste (via service worker). Depois, o botão
   **"Enviar notificação de teste"** repete o teste. Tocar na
   notificação abre/foca o app na central de avisos.

## O que ainda NÃO existe (próxima etapa)

**Push com o app totalmente fechado.** Isso exige servidor de push com
chaves **VAPID**: guardar a inscrição de cada aparelho
(`PushManager.subscribe`) no banco, uma Edge Function para enviar nos
horários certos e agendamento. O service worker já tem o handler
`push` preparado, mas sem esse servidor nada chega com o app fechado.
Não prometer isso ao cliente nesta versão.

## Como testar no navegador (computador)

1. Abrir o site publicado (https), entrar na conta.
2. No Painel Inicial, conferir o **sino** no topo: o contador é a
   quantidade de avisos reais. Tocar abre **Avisos**.
3. Conferir cada aviso contra os dados: saldo do cliente em
   **Rotas e Cobranças**, rota de hoje, assinatura em **Planos**.
4. Ir em **Configurações → Notificações neste aparelho** e tocar em
   **Ativar notificações neste aparelho**; aceitar a permissão do
   navegador. Deve aparecer a notificação de teste.
5. Tocar na notificação: o app deve focar/abrir em **Avisos**.
6. Recarregar a página em `#/avisos` (F5): continua na tela de avisos.

## Como testar no celular

### Android (Chrome)
1. Abrir o site no Chrome, entrar, e instalar o app (menu ⋮ →
   **Instalar app** / **Adicionar à tela inicial**).
2. Abrir pelo ícone, ir em **Configurações** e ativar as notificações;
   aceitar a permissão.
3. Conferir a notificação de teste na barra de notificações e tocar
   nela: abre nos **Avisos**.
4. No Painel Inicial, conferir sino + contador; em **Mais → Avisos**
   também aparece o contador.

### iPhone/iPad (Safari)
1. A notificação só funciona com o app instalado: **Compartilhar →
   Adicionar à Tela de Início**, abrir pelo ícone.
2. Em **Configurações**, ativar as notificações e aceitar.
   Sem instalar, a tela explica esse caminho em vez de falhar calada.

## Se a permissão for negada

O app avisa e explica: liberar nas permissões do site no navegador
(cadeado/ícone ao lado do endereço → Notificações → Permitir) e voltar
em Configurações. Os avisos dentro do app funcionam mesmo sem
permissão.
