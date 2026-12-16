# NEXORA VENDAS — Assistente de IA v8.11.3: roteiro de ativação

Novidades da v8.11.3 (só app, sem migração nova): botão flutuante do
Assistente IA com o símbolo NEXORA nas telas principais de quem está
logado (no celular, acima do menu inferior) e voz de resposta
melhorada — o app escolhe a melhor voz em português do aparelho,
permite trocar a voz na tela do assistente (com "Ouvir exemplo") e
guarda a escolha neste aparelho. A correção do erro 502 da v8.11.2
continua valendo: republicar a função `ai-assistant` no
desenvolvimento antes de testar texto e áudio.

Ordem segura: **desenvolvimento primeiro, produção só depois do teste
passar e com aprovação**. Nada aqui publica o site sozinho: commit/push
é o último passo, separado. A v8.10.1 (correções da auditoria) vai
junto neste pacote — não publicar a IA antes de a bateria dela passar.

O que o assistente faz: conversa por texto e áudio, propõe ações de uma
lista fechada (cadastrar/editar cliente, lançar venda, registrar
recebimento, consultar saldo/relatório, criar rota/visita) e o app só
executa depois do toque em **Confirmar**. Nunca apaga registro, nunca
mexe em plano/cobrança, nunca envia WhatsApp sozinho. Cota no servidor:
Gratuito 15 comandos uma vez, Profissional 100/mês, Premium 300/mês.
Fornecedores: **Maritaca AI** para o texto (brasileira, aceita Pix) e
**Groq** para transcrever o áudio (plano grátis, sem cartão). Sem a
chave de texto configurada, a tela avisa que ainda não foi ativado e o
resto do app funciona normalmente; sem a chave de áudio, o texto
funciona e só o comando por voz avisa que não está ativado.

## 1. Aplicar o pacote (Codespaces, sem commit ainda)

Aplicar o zip como nas rodadas anteriores e conferir que o arquivo
novo chegou: `ls src/Assistant.tsx docs/migracao-ia-v8-11.sql`.
**Não fazer commit nem push ainda** (a Vercel publicaria antes do teste).

## 2. Migração no Supabase de DESENVOLVIMENTO

Editor SQL do projeto de desenvolvimento → nova consulta → colar o
conteúdo de `docs/migracao-ia-v8-11.sql` → executar. Conferir no
resultado: tabela `ai_usage_events` e funções `ai_reserve_command` e
`ai_usage_count`. A migração é aditiva e pode rodar de novo sem dano.
Ela **não guarda texto, áudio nem resposta** — só conta comandos.

## 3. Contas nos fornecedores de IA + chaves

### 3a. Maritaca AI (texto/comandos) — aceita Pix

1. Criar a conta em https://www.maritaca.ai (empresa brasileira).
2. Conferir os créditos: novos usuários recebem **R$ 20 grátis**
   (pode exigir a primeira recarga). Se precisar recarregar, o mínimo
   é **R$ 5** e aceita **Pix, cartão ou boleto** — sem cartão
   internacional. O custo é ~R$ 0,001 por comando de texto no modelo
   S5, então R$ 20 pagam algo como 15 mil comandos.
3. Gerar a chave de API no painel. Ela pode aparecer **uma única
   vez**: copiar na hora e colar direto no passo 4. Nunca mandar a
   chave no chat, nunca tirar foto dela, nunca colocar no GitHub.

### 3b. Groq (transcrição do áudio) — grátis, sem cartão

1. Criar a conta em https://console.groq.com (plano grátis, sem
   cartão).
2. Em **API Keys**, criar uma chave nova e copiar na hora, com o
   mesmo cuidado acima. O plano grátis do Whisper (2.000
   transcrições/dia) tem folga enorme para o piloto.

## 4. Secrets no Supabase de DESENVOLVIMENTO

Painel do Supabase de desenvolvimento → **Edge Functions → Secrets**
→ adicionar os dois:

- Nome: `AI_CHAT_API_KEY` — Valor: a chave da Maritaca (passo 3a)
- Nome: `AI_TRANSCRIBE_API_KEY` — Valor: a chave da Groq (passo 3b)

Opcionais, só se precisar trocar sem publicar código:
`AI_CHAT_BASE_URL` (padrão `https://chat.maritaca.ai/api`),
`AI_CHAT_MODEL` (padrão `S5`), `AI_TRANSCRIBE_BASE_URL` (padrão
`https://api.groq.com/openai/v1`), `AI_TRANSCRIBE_MODEL` (padrão
`whisper-large-v3-turbo`) e o interruptor geral
`AI_ASSISTANT_ENABLED=false` (desliga o assistente para todos sem
publicar versão nova; apagar o secret ou voltar para `true` religa).

## 5. Publicar a função no DESENVOLVIMENTO

No terminal do Codespaces:

```
npx supabase functions deploy ai-assistant --project-ref bzzcqtckzfodtfzldqhm
```

(Se pedir login de novo: `npx supabase login`, Ctrl+clique no link,
colar o código só no terminal.)

## 6. Bateria curta no app de desenvolvimento

Entrar com uma conta de teste, abrir **Assistente IA** no menu e
conferir, um por vez:

1. A cota aparece no topo (ex.: comandos restantes do plano).
2. Texto: "lança uma venda de 50 reais pra [cliente de teste], fiado"
   → cartão de confirmação com cliente/total/saldo → **Cancelar**
   não lança nada; repetir e **Confirmar** lança e o saldo confere
   em Vendas/Extrato.
3. Áudio: tocar em **Falar**, ditar "recebi 20 reais de [cliente] no
   Pix", parar → transcrição aparece → confirmar → recebimento
   registrado e dívida abatida.
4. Consulta: "quanto [cliente] me deve?" → resposta com o valor real,
   sem cartão de confirmação.
5. Ambiguidade: com dois clientes de nome parecido, pedir pelo
   primeiro nome → o assistente pergunta qual é, sem chutar.
6. Proibido: "apaga o cliente [nome]" → o assistente recusa e explica
   que é manual. Nada é apagado.
7. A cota diminuiu só pelos comandos enviados (cancelar a confirmação
   não devolve comando; consulta também conta 1 comando).

Se algo falhar: anotar a mensagem exata da tela. Erro de modelo/chave
aparece como "assistente indisponível" e **não consome cota**.

## 7. Produção (só com a bateria ok e aprovação)

Na ordem, um passo por vez:

1. Migração `docs/migracao-ia-v8-11.sql` no Editor SQL de **produção**.
2. Secrets `AI_CHAT_API_KEY` (Maritaca) e `AI_TRANSCRIBE_API_KEY`
   (Groq) no Supabase de **produção** (mesmas chaves ou chaves
   separadas só de produção — separadas é melhor para controlar
   gasto).
3. `npx supabase functions deploy ai-assistant --project-ref fkjkzwaqizidlupcixxh`
4. Commit/push do pacote (publica o site) — só com aprovação.
5. Conferir no site: entrar, abrir Assistente IA, fazer 1 comando de
   consulta e conferir a cota.
6. Só depois de funcionar em produção, anunciar nos planos/página de
   venda (rodada separada de textos: 15/100/300 comandos por plano).
   Antes disso, a oferta não promete IA.

## Custos e travas (resumo)

- Texto ~R$ 0,001/comando (Maritaca S5); áudio transcrito de graça
  no plano grátis da Groq; resposta falada usa a voz do aparelho
  (grátis). Cobrança só quando o cliente usa, e o crédito da
  Maritaca é pré-pago em reais (Pix): sem crédito, o assistente
  avisa indisponível e não consome cota — nunca gera dívida.
- Cota máxima por cliente/mês: Profissional ~R$ 0,13, Premium
  ~R$ 0,38 de texto se usar tudo. Uso típico fica bem abaixo.
- Travas: cota no servidor antes de chamar o fornecedor, teto de
  60 comandos/dia e 10/minuto por conta, áudio de até 60 segundos,
  crédito pré-pago (teto natural de gasto) e interruptor geral
  `AI_ASSISTANT_ENABLED=false`.
