// Assistente de IA — tela de conversa (v8.11.0).
// ---------------------------------------------------------------------------
// Texto ou áudio (gravado no aparelho, transcrito no servidor). A IA só
// propõe; operação que mexe em dados mostra cartão de confirmação com
// os dados reais conferidos (aiActions.ts) e só executa no toque em
// Confirmar. Consulta de leitura responde direto, com número dos dados
// reais. Sem chave ativada/sem login/sem internet, a tela avisa com
// honestidade e o resto do app segue normal. A conversa não é guardada.

import { useEffect, useRef, useState } from 'react';
import {
  enqueueSyncOperationsBulk,
  loadCredits,
  loadRoutes,
  readStorage,
  saveCredits,
  saveRoutes,
  writeStorage,
} from './nexoraData';
import {
  AI_MAX_AUDIO_SECONDS,
  AI_MAX_TEXT_CHARS,
  aiQuotaLabel,
  type AiProposal,
  type AiQuotaState,
} from './aiLogic';
import {
  executeAiProposal,
  prepareAiProposal,
  type AiData,
  type AiPrepared,
} from './aiActions';
import {
  blobToBase64,
  getAssistantStatus,
  sendAssistantCommand,
  type AssistantHistoryItem,
} from './assistant';
import {
  AI_VOICE_AUTO,
  listDeviceVoices,
  loadSavedVoiceURI,
  loadSpeakReplies,
  pickVoice,
  portugueseVoices,
  saveSpeakReplies,
  saveVoiceURI,
  speakReply,
  stopSpeaking,
  voiceLabel,
} from './aiVoice';
import Button from './components/Button';
import { showToast } from './components/Toast';
import { IconAssistant, IconCheck, IconMic, IconSend, IconStop, IconX } from './icons';

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
};

type PendingProposal = {
  id: string;
  draft: AiProposal;
  prepared: Extract<AiPrepared, { ok: true }>;
  error: string;
};

const EXECUTED_KEY = 'nexora-ai-executed';
const SUGGESTIONS = [
  'Lança uma venda de 50 reais pra Maria, fiado',
  'Recebi 100 reais do João no Pix',
  'Quanto a Maria me deve?',
  'Cadastra o cliente Carlos, de Belém',
  'Resumo das vendas deste mês',
];

function loadAiData(): AiData {
  return {
    clients: readStorage('nexora-clients', []),
    sales: readStorage('nexora-sales', []),
    receipts: readStorage('nexora-receipts', []),
    credits: loadCredits(),
    routes: loadRoutes(),
  };
}

function persistAiData(data: AiData, changedKeys: string[]) {
  for (const key of changedKeys) {
    if (key === 'nexora-clients') writeStorage(key, data.clients);
    else if (key === 'nexora-sales') writeStorage(key, data.sales);
    else if (key === 'nexora-receipts') writeStorage(key, data.receipts);
    else if (key === 'nexora-credits') saveCredits(data.credits);
    else if (key === 'nexora-routes') saveRoutes(data.routes);
  }
}

function loadExecutedIds(): string[] {
  try {
    const saved = readStorage<string[]>(EXECUTED_KEY, []);
    return Array.isArray(saved) ? saved.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Campos editáveis no cartão de confirmação, por tipo de ação. */
const EDITABLE_FIELDS: Record<
  string,
  { key: string; label: string; kind: 'text' | 'money' | 'number' | 'date' }[]
> = {
  cadastrar_cliente: [
    { key: 'name', label: 'Nome', kind: 'text' },
    { key: 'phone', label: 'Telefone', kind: 'text' },
    { key: 'city', label: 'Cidade', kind: 'text' },
    { key: 'locality', label: 'Bairro/localidade', kind: 'text' },
  ],
  editar_cliente: [
    { key: 'name', label: 'Novo nome', kind: 'text' },
    { key: 'phone', label: 'Telefone', kind: 'text' },
    { key: 'city', label: 'Cidade', kind: 'text' },
    { key: 'locality', label: 'Bairro/localidade', kind: 'text' },
    { key: 'address', label: 'Endereço', kind: 'text' },
  ],
  lancar_venda: [
    { key: 'description', label: 'Produto/serviço', kind: 'text' },
    { key: 'quantity', label: 'Quantidade', kind: 'number' },
    { key: 'unitPrice', label: 'Preço de cada um (R$)', kind: 'money' },
    { key: 'received', label: 'Recebido na hora (R$)', kind: 'money' },
  ],
  registrar_recebimento: [{ key: 'amount', label: 'Valor recebido (R$)', kind: 'money' }],
  criar_rota: [
    { key: 'name', label: 'Nome da rota', kind: 'text' },
    { key: 'date', label: 'Data', kind: 'date' },
  ],
  adicionar_visita: [],
};

function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const mime of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // segue para o próximo
    }
  }
  return '';
}

export default function Assistant() {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'boas-vindas',
      role: 'assistant',
      text:
        'Oi! Eu ajudo você a usar o NEXORA falando ou escrevendo. ' +
        'Exemplos: "lança uma venda de 50 reais pra Maria, fiado", ' +
        '"recebi 100 do João", "quanto a Maria me deve?". ' +
        'Nada é lançado sem você conferir e confirmar.',
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [quota, setQuota] = useState<AiQuotaState | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [canUse, setCanUse] = useState<boolean | null>(null);
  const [pending, setPending] = useState<PendingProposal | null>(null);
  const [speakReplies, setSpeakReplies] = useState(() => loadSpeakReplies());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => listDeviceVoices());
  const [voiceURI, setVoiceURI] = useState<string>(() => loadSavedVoiceURI());
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const speakRef = useRef(false);
  speakRef.current = speakReplies;
  const voiceURIRef = useRef(voiceURI);
  voiceURIRef.current = voiceURI;

  // As vozes do aparelho podem chegar depois da tela abrir
  // (voiceschanged); sem isso a lista ficava vazia e a voz era a
  // padrão robótica do navegador (v8.11.3).
  useEffect(() => {
    const refresh = () => setVoices(listDeviceVoices());
    refresh();
    try {
      window.speechSynthesis?.addEventListener?.('voiceschanged', refresh);
    } catch {
      // Sem evento de vozes: a lista inicial já foi lida.
    }
    return () => {
      try {
        window.speechSynthesis?.removeEventListener?.('voiceschanged', refresh);
      } catch {
        // Nada a remover.
      }
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    getAssistantStatus().then((result) => {
      if (!alive) return;
      if (result.ok) {
        setQuota(result.data.quota);
        setCanUse(result.data.configured);
        if (!result.data.configured) {
          setStatusNote(
            result.data.disabled
              ? 'O assistente de IA está desligado no momento. O resto do aplicativo funciona normalmente.'
              : 'O assistente de IA ainda não foi ativado. O resto do aplicativo funciona normalmente.'
          );
        }
      } else {
        setCanUse(false);
        setStatusNote(result.error);
        if (result.quota) setQuota(result.quota);
      }
    });
    return () => {
      alive = false;
      stopStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, pending, busy]);

  function stopStream() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  function pushMessage(role: ChatMessage['role'], text: string) {
    setMessages((current) => [...current, { id: crypto.randomUUID(), role, text }]);
    if (role === 'assistant' && speakRef.current) {
      // Melhor voz pt-BR do aparelho (ou a escolhida), com velocidade
      // e tom calibrados. Sem voz, a resposta fica só em texto.
      speakReply(text, voiceURIRef.current);
    }
  }

  function historyForServer(): AssistantHistoryItem[] {
    return messages
      .filter((m) => m.id !== 'boas-vindas')
      .map((m) => ({ role: m.role, text: m.text }));
  }

  async function handleReply(
    result: Awaited<ReturnType<typeof sendAssistantCommand>>,
    spokenText?: string
  ) {
    setBusy(false);
    if (!result.ok) {
      if (result.quota) setQuota(result.quota);
      pushMessage('assistant', result.error);
      return;
    }
    if (result.data.quota) setQuota(result.data.quota);
    if (result.data.transcript && !spokenText) {
      pushMessage('user', `🎙️ ${result.data.transcript}`);
    }
    const proposal = result.data.proposal;
    if (!proposal) {
      pushMessage('assistant', result.data.reply);
      return;
    }
    // Confere contra os dados reais deste aparelho antes de mostrar.
    const prepared = prepareAiProposal(proposal, loadAiData());
    if (!prepared.ok) {
      pushMessage('assistant', prepared.error);
      return;
    }
    if (prepared.readOnly) {
      pushMessage('assistant', prepared.answer || prepared.lines.join('\n'));
      return;
    }
    pushMessage('assistant', result.data.reply);
    setPending({
      id: crypto.randomUUID(),
      draft: prepared.proposal,
      prepared,
      error: '',
    });
  }

  async function sendText() {
    const text = input.trim();
    if (!text || busy) return;
    if (text.length > AI_MAX_TEXT_CHARS) {
      showToast('Comando muito longo. Resuma em uma frase.', 'error');
      return;
    }
    setInput('');
    setPending(null);
    pushMessage('user', text);
    setBusy(true);
    const result = await sendAssistantCommand({ text, history: historyForServer() });
    await handleReply(result, text);
  }

  async function startRecording() {
    if (busy || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      pushMessage(
        'assistant',
        'Este aparelho/navegador não grava áudio aqui. Você pode escrever o comando.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = pickAudioMime();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        void finishRecording(recorder.mimeType || mime || 'audio/webm');
      };
      recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((seconds) => {
          if (seconds + 1 >= AI_MAX_AUDIO_SECONDS) {
            stopRecording();
          }
          return seconds + 1;
        });
      }, 1000);
    } catch {
      stopStream();
      pushMessage(
        'assistant',
        'Não consegui usar o microfone. Confira a permissão do microfone para este site, ou escreva o comando.'
      );
    }
  }

  function stopRecording() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecording(false);
  }

  async function finishRecording(mime: string) {
    stopStream();
    setRecording(false);
    const blob = new Blob(chunksRef.current, { type: mime });
    chunksRef.current = [];
    if (blob.size === 0) {
      pushMessage('assistant', 'O áudio ficou vazio. Tente gravar de novo.');
      return;
    }
    setPending(null);
    setBusy(true);
    try {
      const audioBase64 = await blobToBase64(blob);
      const result = await sendAssistantCommand({
        audioBase64,
        audioMime: mime,
        history: historyForServer(),
      });
      await handleReply(result);
    } catch {
      setBusy(false);
      pushMessage('assistant', 'Não consegui ler o áudio gravado. Tente de novo.');
    }
  }

  function updateDraftField(key: string, rawValue: string, kind: string) {
    if (!pending) return;
    const value =
      kind === 'money' || kind === 'number'
        ? Number(rawValue.replace(',', '.')) || 0
        : rawValue;
    const draft: AiProposal = {
      ...pending.draft,
      fields: { ...pending.draft.fields, [key]: value },
    };
    const prepared = prepareAiProposal(draft, loadAiData());
    if (prepared.ok && !prepared.readOnly) {
      setPending({ ...pending, draft: prepared.proposal, prepared, error: '' });
    } else {
      setPending({
        ...pending,
        draft,
        error: prepared.ok ? '' : prepared.error,
      });
    }
  }

  function confirmPending() {
    if (!pending || pending.error) return;
    const executed = loadExecutedIds();
    if (executed.includes(pending.id)) {
      setPending(null);
      pushMessage('assistant', 'Isso já foi confirmado antes; não lancei de novo.');
      return;
    }
    const result = executeAiProposal(pending.draft, loadAiData());
    if (!result.ok) {
      setPending({ ...pending, error: result.error });
      return;
    }
    persistAiData(result.result.data, result.result.changedKeys);
    if (result.result.syncOps.length > 0) {
      enqueueSyncOperationsBulk(result.result.syncOps);
    }
    try {
      writeStorage(EXECUTED_KEY, [...executed, pending.id].slice(-100));
    } catch {
      // Sem gravar o id, o cartão já saiu da tela; toque duplo não relança.
    }
    setPending(null);
    pushMessage('assistant', `Pronto! ${result.result.message}`);
    showToast('Feito pelo assistente.', 'success');
  }

  function cancelPending() {
    setPending(null);
    pushMessage('assistant', 'Cancelado. Nada foi lançado.');
  }

  const editable = pending ? EDITABLE_FIELDS[pending.draft.type] || [] : [];
  const ptVoices = portugueseVoices(voices);
  const bestVoice = pickVoice(voices, AI_VOICE_AUTO);
  const voiceSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  function toggleSpeak(checked: boolean) {
    setSpeakReplies(checked);
    saveSpeakReplies(checked);
    if (!checked) stopSpeaking();
  }

  function chooseVoice(nextVoiceURI: string) {
    setVoiceURI(nextVoiceURI);
    saveVoiceURI(nextVoiceURI);
  }

  function previewVoice() {
    speakReply(
      'Oi! Eu sou o assistente do NEXORA VENDAS. Posso lançar vendas, registrar recebimentos e consultar saldos para você.',
      voiceURI
    );
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1>Assistente IA</h1>
          <p>
            Fale ou escreva o que precisa. Nada é lançado sem você confirmar.
            {quota ? ` ${aiQuotaLabel(quota)}.` : ''}
          </p>
        </div>
      </header>

      <section className="nx-section nx-ai" aria-label="Conversa com o assistente">
        {statusNote && (
          <p className="nx-ai-note" role="status">
            {statusNote}
          </p>
        )}

        <div className="nx-ai-messages" ref={listRef} aria-live="polite">
          {messages.map((message) => (
            <div
              key={message.id}
              className={`nx-ai-message nx-ai-message--${message.role}`}
            >
              {message.role === 'assistant' && (
                <span className="nx-ai-avatar" aria-hidden="true">
                  <IconAssistant size={18} />
                </span>
              )}
              <p>{message.text}</p>
            </div>
          ))}
          {busy && (
            <div className="nx-ai-message nx-ai-message--assistant">
              <span className="nx-ai-avatar" aria-hidden="true">
                <IconAssistant size={18} />
              </span>
              <p>Pensando…</p>
            </div>
          )}

          {pending && (
            <article className="nx-ai-confirm" aria-label="Confirmar ação do assistente">
              <strong>{pending.prepared.title}</strong>
              <ul>
                {pending.prepared.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {editable.length > 0 && (
                <div className="nx-ai-fields">
                  {editable
                    .filter(
                      (field) =>
                        pending.draft.type !== 'editar_cliente' ||
                        typeof pending.draft.fields[field.key] === 'string'
                    )
                    .map((field) => (
                      <label key={field.key}>
                        {field.label}
                        <input
                          className="nx-input"
                          type={field.kind === 'date' ? 'date' : 'text'}
                          inputMode={
                            field.kind === 'money' || field.kind === 'number'
                              ? 'decimal'
                              : undefined
                          }
                          value={String(pending.draft.fields[field.key] ?? '')}
                          onChange={(event) =>
                            updateDraftField(field.key, event.target.value, field.kind)
                          }
                        />
                      </label>
                    ))}
                </div>
              )}
              {pending.error && (
                <p className="nx-ai-error" role="alert">
                  {pending.error}
                </p>
              )}
              <div className="nx-ai-actions">
                <Button onClick={confirmPending} disabled={Boolean(pending.error)}>
                  <IconCheck size={18} /> Confirmar
                </Button>
                <Button variant="secondary" onClick={cancelPending}>
                  <IconX size={18} /> Cancelar
                </Button>
              </div>
            </article>
          )}
        </div>

        <div className="nx-ai-suggestions" aria-label="Exemplos de comandos">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className="nx-ai-chip"
              disabled={busy || canUse === false}
              onClick={() => setInput(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>

        <div className="nx-ai-composer">
          <div className="nx-ai-voice">
            <label className="nx-ai-speak">
              <input
                type="checkbox"
                checked={speakReplies}
                disabled={!voiceSupported}
                onChange={(event) => toggleSpeak(event.target.checked)}
              />
              Ouvir respostas (voz do aparelho)
            </label>
            {voiceSupported && ptVoices.length > 0 && (
              <>
                <label className="nx-ai-voice-label" htmlFor="nx-ai-voice-select">
                  Voz
                </label>
                <select
                  id="nx-ai-voice-select"
                  className="nx-input nx-ai-voice-select"
                  value={voiceURI}
                  onChange={(event) => chooseVoice(event.target.value)}
                  aria-label="Escolher a voz do assistente"
                >
                  <option value={AI_VOICE_AUTO}>
                    Automática, a melhor do aparelho
                    {bestVoice ? ` (${voiceLabel(bestVoice)})` : ''}
                  </option>
                  {ptVoices.map((voice) => (
                    <option key={voice.voiceURI} value={voice.voiceURI}>
                      {voiceLabel(voice)}
                    </option>
                  ))}
                </select>
                <Button variant="secondary" size="small" onClick={previewVoice}>
                  Ouvir exemplo
                </Button>
              </>
            )}
            {voiceSupported && ptVoices.length === 0 && (
              <span className="nx-ai-voice-note">
                Este aparelho não mostrou uma voz em português; a resposta
                continua em texto.
              </span>
            )}
          </div>
          <div className="nx-ai-input-row">
            <textarea
              className="nx-input nx-ai-input"
              value={input}
              maxLength={AI_MAX_TEXT_CHARS}
              rows={2}
              placeholder='Ex.: lança uma venda de 50 reais pra Maria, fiado'
              disabled={busy || canUse === false}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void sendText();
                }
              }}
              aria-label="Comando para o assistente"
            />
            {recording ? (
              <Button variant="danger" onClick={stopRecording} aria-label="Parar gravação">
                <IconStop size={18} /> {recordSeconds}s
              </Button>
            ) : (
              <Button
                variant="secondary"
                onClick={() => void startRecording()}
                disabled={busy || canUse === false}
                aria-label="Gravar comando por áudio"
              >
                <IconMic size={18} /> Falar
              </Button>
            )}
            <Button
              onClick={() => void sendText()}
              disabled={busy || recording || canUse === false || !input.trim()}
              aria-label="Enviar comando"
            >
              <IconSend size={18} /> Enviar
            </Button>
          </div>
          <p className="nx-ai-privacy">
            O assistente precisa de internet. Seu comando (texto ou áudio) é
            processado por um fornecedor de IA para entender o pedido; o áudio
            não fica guardado e esta conversa não é salva. Veja a Política de
            Privacidade.
          </p>
        </div>
      </section>
    </>
  );
}
