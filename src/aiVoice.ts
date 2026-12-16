// Assistente de IA — voz de resposta do aparelho (v8.11.3).
// ---------------------------------------------------------------------------
// A voz padrão do navegador costuma soar amadora/robótica porque ele
// pega a primeira voz da lista, não a melhor. Aqui a gente classifica
// as vozes instaladas no aparelho e prefere, nesta ordem prática:
// português do Brasil, vozes naturais/neurais (Microsoft "... Online
// (Natural)", Google português do Brasil, Siri/Luciana no iPhone) e
// foge das vozes sabidamente robóticas (eSpeak, Eloquence, compact).
// A escolha manual do usuário fica guardada neste aparelho (não é
// dado de negócio nem vai para a nuvem). Sem custo: é a voz do
// próprio celular/computador.

export type VoiceLike = {
  name: string;
  lang: string;
  voiceURI: string;
  localService?: boolean;
  default?: boolean;
};

export const AI_VOICE_STORAGE_KEY = 'nexora-ai-voice-uri';
export const AI_SPEAK_STORAGE_KEY = 'nexora-ai-speak-replies';
export const AI_VOICE_AUTO = 'auto';

/** Velocidade/tom calibrados: um tico mais devagar, sem distorcer o tom. */
export const AI_SPEECH_RATE = 0.97;
export const AI_SPEECH_PITCH = 1;

const NATURAL_HINTS = [
  'natural',
  'neural',
  'premium',
  'enhanced',
  'wavenet',
  'studio',
  'siri',
];
const GOOD_PT_NAMES = [
  'luciana',
  'francisca',
  'antonio',
  'antônio',
  'thalita',
  'camila',
  'vitoria',
  'vitória',
  'felipe',
  'fernanda',
];
const ROBOTIC_HINTS = [
  'espeak',
  'eloquence',
  'compact',
  'festival',
  'pico',
  'robot',
  'desktop', // vozes antigas "Microsoft ... Desktop" soam robóticas
];

function normalizeLang(lang: string): string {
  return (lang || '').toLowerCase().replace(/_/g, '-');
}

/** Pontuação de qualidade da voz para responder em português. */
export function scoreVoice(voice: VoiceLike): number {
  const name = (voice.name || '').toLowerCase();
  const lang = normalizeLang(voice.lang);
  let score = 0;

  if (lang === 'pt-br') score += 100;
  else if (lang.startsWith('pt')) score += 70;
  else if (lang.startsWith('es')) score += 5;

  for (const hint of NATURAL_HINTS) {
    if (name.includes(hint)) score += 40;
  }
  if (name.includes('google')) score += 30;
  if (name.includes('microsoft')) score += 25;
  if (name.includes('online')) score += 15;
  for (const good of GOOD_PT_NAMES) {
    if (name.includes(good)) score += 15;
  }
  for (const bad of ROBOTIC_HINTS) {
    if (name.includes(bad)) score -= 50;
  }
  // Voz local funciona offline; a online natural já pontuou acima.
  if (voice.localService) score += 5;
  if (voice.default) score += 3;
  return score;
}

/** Vozes sem duplicar, da melhor para a pior para o português. */
export function rankVoices<T extends VoiceLike>(voices: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const voice of voices || []) {
    const key = voice.voiceURI || `${voice.name}|${voice.lang}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(voice);
  }
  return unique.sort((a, b) => {
    const byScore = scoreVoice(b) - scoreVoice(a);
    if (byScore !== 0) return byScore;
    return (a.name || '').localeCompare(b.name || '', 'pt-BR');
  });
}

/** Só as vozes em português (o que faz sentido oferecer na tela). */
export function portugueseVoices<T extends VoiceLike>(voices: T[]): T[] {
  return rankVoices(voices).filter((voice) =>
    normalizeLang(voice.lang).startsWith('pt')
  );
}

/**
 * Voz que vai falar: a escolhida pelo usuário, se ainda existir no
 * aparelho; senão, a melhor classificada. Sem nenhuma voz, null.
 */
export function pickVoice<T extends VoiceLike>(
  voices: T[],
  savedVoiceURI?: string | null
): T | null {
  const ranked = rankVoices(voices);
  if (ranked.length === 0) return null;
  if (savedVoiceURI && savedVoiceURI !== AI_VOICE_AUTO) {
    const saved = ranked.find((voice) => voice.voiceURI === savedVoiceURI);
    if (saved) return saved;
  }
  return ranked[0];
}

/** Rótulo curto e legível para a lista de escolha. */
export function voiceLabel(voice: VoiceLike): string {
  const name = (voice.name || 'Voz do aparelho')
    .replace(/^Microsoft\s+/i, '')
    .replace(/\s+Online\s*\(Natural\)/i, ' (natural)')
    .replace(/\s*-\s*Portuguese \(Brazil\)/i, '')
    .replace(/\s*-\s*Português \(Brasil\)/i, '')
    .trim();
  const lang = normalizeLang(voice.lang);
  if (lang && lang !== 'pt-br') return `${name} (${voice.lang})`;
  return name;
}

/** Limpa o texto para a voz não ler emoji/símbolo como palavra. */
export function speechText(text: string): string {
  return (text || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/[*_`#>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Divide em frases curtas: alguns navegadores cortam falas longas
 * no meio; enfileirar frases resolve sem mudar o conteúdo.
 */
export function speechChunks(text: string, maxChars = 180): string[] {
  const clean = speechText(text);
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+[.!?…]*/g) || [clean];
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) continue;
    if (current && current.length + 1 + piece.length > maxChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current} ${piece}` : piece;
    }
    while (current.length > maxChars) {
      const cut = current.lastIndexOf(' ', maxChars);
      const at = cut > 40 ? cut : maxChars;
      chunks.push(current.slice(0, at).trim());
      current = current.slice(at).trim();
    }
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

function deviceStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSavedVoiceURI(storage: StorageLike | null = deviceStorage()): string {
  try {
    return storage?.getItem(AI_VOICE_STORAGE_KEY) || AI_VOICE_AUTO;
  } catch {
    return AI_VOICE_AUTO;
  }
}

export function saveVoiceURI(
  voiceURI: string,
  storage: StorageLike | null = deviceStorage()
): void {
  try {
    storage?.setItem(AI_VOICE_STORAGE_KEY, voiceURI || AI_VOICE_AUTO);
  } catch {
    // Aparelho sem armazenamento: a escolha vale só nesta visita.
  }
}

export function loadSpeakReplies(storage: StorageLike | null = deviceStorage()): boolean {
  try {
    return storage?.getItem(AI_SPEAK_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSpeakReplies(
  speak: boolean,
  storage: StorageLike | null = deviceStorage()
): void {
  try {
    storage?.setItem(AI_SPEAK_STORAGE_KEY, speak ? '1' : '0');
  } catch {
    // Idem: sem armazenamento, vale só nesta visita.
  }
}

/** Vozes que o aparelho oferece agora (pode vir vazio no 1º instante). */
export function listDeviceVoices(): SpeechSynthesisVoice[] {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
    return window.speechSynthesis.getVoices() || [];
  } catch {
    return [];
  }
}

/**
 * Fala o texto com a melhor voz (ou a escolhida). Devolve false se o
 * aparelho não tem voz — a resposta continua em texto, sem erro.
 */
export function speakReply(text: string, savedVoiceURI?: string | null): boolean {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    const chunks = speechChunks(text);
    if (chunks.length === 0) return false;
    const voice = pickVoice(listDeviceVoices(), savedVoiceURI);
    window.speechSynthesis.cancel();
    for (const chunk of chunks) {
      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.lang = voice?.lang || 'pt-BR';
      if (voice) utterance.voice = voice;
      utterance.rate = AI_SPEECH_RATE;
      utterance.pitch = AI_SPEECH_PITCH;
      utterance.volume = 1;
      window.speechSynthesis.speak(utterance);
    }
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // Nada a parar.
  }
}
