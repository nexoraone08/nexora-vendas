# NEXORA VENDAS — Correção dos P0 de sincronização (v8.14.0)

Data: 16/12/2026 (noite). Etapa 2 da revisão técnica
(`NEXORA_Revisao_Tecnica_v8-13.md`), aprovada pelo Ailton. Sem SQL,
sem migração, sem redeploy de função: só app. Não publicada ainda.

## Problemas corrigidos

### P0-1 — Edição durante a sincronização se perdia
Antes: `syncNow` carregava a fila uma vez em memória e regravava essa
cópia a cada operação confirmada. Venda/recebimento lançado durante o
sync tinha a operação apagada pela cópia velha e nunca subia (a tela
podia mostrar "Sincronizado"); exclusão durante o sync ressuscitava.
Também não havia trava: sync automático + manual (ou duas abas)
podiam rodar juntos e se sobrescrever.

Agora (`src/sync.ts`, `src/nexoraData.ts`):
- **Trava de concorrência**: uma sincronização por vez na aba; chamada
  durante outra agenda nova passagem ao terminar. Entre abas, Web
  Locks API (`navigator.locks`, trava `nexora-sync`) quando disponível.
- **Fila nunca regravada de cópia velha**: confirmar/falhar/bloquear
  relê a fila do armazenamento e mexe só naquela operação
  (`removeQueueOp`/`updateQueueOp`).
- **Revisão da operação** (`revision`): edição nova no mesmo registro
  coalesce e sobe a revisão. Se mudou durante o próprio envio, a
  operação continua pendente após confirmar e sobe na nova passagem.
- **`sendingAt`**: operação em envio é marcada; criar+excluir durante
  o envio (ou após tentativa) vira exclusão de verdade em vez de se
  cancelar — o criar pode já ter chegado à nuvem.
- **Nova passagem automática** quando operação nasceu/foi editada
  durante a sincronização (teto de 3 passagens; o resto fica pendente
  visível, nunca some).
- **Reconciliação no download**: registro que só existe neste aparelho,
  sem tombstone e sem operação na fila, é enfileirado para subir
  (cobre operação perdida, recusa por fila cheia e fila corrompida).
- **Remescla no download**: se a lista local mudar durante a
  mescla/gravação, remescla com a lista fresca em vez de gravar por
  cima do lançamento novo.

### P0-2 — Tela aberta com dado velho sobrescrevia o download
Antes: cada tela carregava as listas uma vez e regrava a lista
inteira; nenhuma escutava o sync. Pagamento baixado de outro aparelho
podia ser sobrescrito por lançamento na tela velha — saldo pago
voltava, crédito podia ser gasto duas vezes. Idem duas abas.

Agora (`src/sync.ts`, `src/App.tsx`, `src/accountScope.ts`):
- Download que baixa/atualiza/apaga registro dispara
  `SYNC_DATA_CHANGED_EVENT` (`nexora-data-changed`); o App remonta o
  conteúdo na mesma tela (rota no hash) com as listas novas.
- Outra aba que grava lista de registros da conta ativa (evento
  `storage`, chave reconhecida por `isRecordListStorageKey`) também
  remonta, com debounce de 300 ms para juntar as chaves de um
  lançamento. Fila, meta e outras contas não remontam.

## Preservado
Dados, cálculos financeiros/FIFO, ordem por dependência, fila com
dono, tombstones, merge por `updated_at`, edição pendente intocável
no download, comportamento de bloqueadas e mensagens em pt-BR.
Nenhuma regra comercial mudou.

## Testes
- Nova suíte `scripts/sync-p0.test.ts` (26 testes): reproduz os dois
  cenários — operação nascida/editada durante o sync sobrevive,
  criar+excluir durante o envio vira exclusão, reconciliação
  enfileira registro só local, chave de outra aba reconhecida só no
  escopo ativo, fiação trava/evento/remontagem.
- `npx tsc --noEmit` OK; `npm run build` OK (só o aviso conhecido de
  chunk > 500 kB); `npm run test:local` **958 testes, 0 falhas**
  (20 suítes; 932 anteriores + 26 novos).

## Ainda não testado ao vivo
Dois aparelhos reais sincronizando ao mesmo tempo e duas abas — a
lógica está coberta por teste, mas a conferência prática é no
Codespaces/celular depois de aplicar o pacote (roteiro no passo dele).
Conflito simultâneo no mesmo registro continua LWW silencioso
(P1 da revisão, etapa própria); orientação de aparelho principal
pode ser relaxada só depois da conferência ao vivo.
