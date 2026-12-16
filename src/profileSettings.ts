// Perfil do vendedor/empresa (v8.12.0) — lógica pura + foto no aparelho.
// ---------------------------------------------------------------------------
// O perfil mora em `nexora-profile`, chave já separada por conta
// (accountScope) e já incluída no backup. Nome continua sincronizando
// como antes (profiles.name); nome da empresa e foto são LOCAIS por
// enquanto: sincronizar a foto exigiria coluna/storage novos no
// Supabase (ver docs/NEXORA_Perfil_v8-12.md). Nada aqui inventa dado:
// foto inválida ou grande demais é descartada, nunca "consertada".
//
// A foto é recortada quadrada e reduzida no navegador (256×256 JPEG)
// antes de guardar, para caber com folga no LocalStorage (~15–40 KB).

export type ProfileSettings = {
  /** Nome da pessoa (autor das correções, saudação). */
  name: string;
  /** Nome da empresa/negócio (menu lateral). Opcional. */
  businessName: string;
  /** Foto de perfil/empresa já reduzida (data URL) ou null. */
  photoDataUrl: string | null;
};

export const EMPTY_PROFILE: ProfileSettings = {
  name: '',
  businessName: '',
  photoDataUrl: null,
};

export const PROFILE_NAME_MAX = 80;
export const PROFILE_BUSINESS_MAX = 80;

/** Lado final da foto guardada (quadrada). */
export const PROFILE_PHOTO_SIZE = 256;
/** Teto do data URL guardado (~135 KB de imagem). Acima, descarta. */
export const PROFILE_PHOTO_MAX_CHARS = 180_000;
/** Teto do arquivo escolhido antes de reduzir. */
export const PROFILE_PHOTO_MAX_FILE_BYTES = 12 * 1024 * 1024;

const PHOTO_DATA_URL =
  /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** A foto guardada é um data URL de imagem pequeno o bastante? */
export function isValidProfilePhotoDataUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= PROFILE_PHOTO_MAX_CHARS &&
    PHOTO_DATA_URL.test(value)
  );
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * Lê qualquer formato antigo/corrompido e devolve um perfil seguro.
 * Perfis de antes da v8.12.0 só têm `name`: o resto nasce vazio.
 */
export function sanitizeProfileSettings(value: unknown): ProfileSettings {
  const raw =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    name: cleanText(raw.name, PROFILE_NAME_MAX),
    businessName: cleanText(raw.businessName, PROFILE_BUSINESS_MAX),
    photoDataUrl: isValidProfilePhotoDataUrl(raw.photoDataUrl)
      ? raw.photoDataUrl
      : null,
  };
}

/** O que o botão "Salvar informações" grava: textos sem espaços das pontas. */
export function normalizeProfileForSave(
  draft: ProfileSettings
): ProfileSettings {
  const clean = sanitizeProfileSettings(draft);
  return {
    name: clean.name.trim(),
    businessName: clean.businessName.trim(),
    photoDataUrl: clean.photoDataUrl,
  };
}

/** Há alteração esperando o botão Salvar? (compara já normalizado) */
export function isProfileDirty(
  saved: ProfileSettings,
  draft: ProfileSettings
): boolean {
  return (
    JSON.stringify(normalizeProfileForSave(saved)) !==
    JSON.stringify(normalizeProfileForSave(draft))
  );
}

/** Nome principal no menu: empresa, senão a pessoa, senão o padrão. */
export function profileDisplayName(profile: ProfileSettings): string {
  return (
    profile.businessName.trim() || profile.name.trim() || 'Meu negócio'
  );
}

/** Linha de baixo no menu: a pessoa quando a empresa é o título. */
export function profileSubtitle(profile: ProfileSettings): string {
  if (profile.businessName.trim() && profile.name.trim()) {
    return profile.name.trim();
  }
  return 'Administrador';
}

/** Inicial do avatar quando não há foto. */
export function profileInitial(profile: ProfileSettings): string {
  const label = profile.businessName.trim() || profile.name.trim();
  return (label.charAt(0) || 'N').toUpperCase();
}

/** Tamanho aproximado, em bytes, da imagem dentro do data URL. */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * Recorte quadrado central: de uma imagem qualquer, o maior quadrado
 * do meio (rosto/logo no centro não é cortado pelas bordas).
 */
export function centerCropRect(
  sourceWidth: number,
  sourceHeight: number
): { sx: number; sy: number; size: number } {
  const width = Math.max(1, Math.floor(sourceWidth) || 1);
  const height = Math.max(1, Math.floor(sourceHeight) || 1);
  const size = Math.min(width, height);
  return {
    sx: Math.floor((width - size) / 2),
    sy: Math.floor((height - size) / 2),
    size,
  };
}

const ACCEPTED_PHOTO_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

/**
 * Confere o arquivo escolhido antes de processar. Devolve a mensagem
 * de erro para a tela, ou null quando pode seguir.
 */
export function validateProfilePhotoFile(file: {
  type: string;
  size: number;
}): string | null {
  if (!ACCEPTED_PHOTO_TYPES.has(file.type)) {
    return 'Escolha uma imagem JPG, PNG, WebP, GIF ou HEIC.';
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return 'Não consegui ler essa imagem. Tente outra.';
  }
  if (file.size > PROFILE_PHOTO_MAX_FILE_BYTES) {
    return 'Essa imagem é muito grande. Escolha uma de até 12 MB.';
  }
  return null;
}

/**
 * Reduz a foto no navegador: recorte quadrado central, 256×256, JPEG.
 * Se ainda ficar grande, reduz qualidade/tamanho até caber no teto.
 * Roda só no clique de escolher a foto; nada sai do aparelho aqui.
 */
export async function processProfilePhotoFile(file: File): Promise<string> {
  const invalid = validateProfilePhotoFile(file);
  if (invalid) throw new Error(invalid);

  const bitmap = await loadImageBitmap(file);
  try {
    const { sx, sy, size } = centerCropRect(bitmap.width, bitmap.height);
    const attempts: { side: number; quality: number }[] = [
      { side: PROFILE_PHOTO_SIZE, quality: 0.82 },
      { side: PROFILE_PHOTO_SIZE, quality: 0.65 },
      { side: 192, quality: 0.65 },
      { side: 160, quality: 0.55 },
    ];
    for (const attempt of attempts) {
      const dataUrl = drawSquareJpeg(bitmap, sx, sy, size, attempt);
      if (isValidProfilePhotoDataUrl(dataUrl)) return dataUrl;
    }
    throw new Error('Não consegui reduzir essa imagem. Tente outra foto.');
  } finally {
    bitmap.close?.();
  }
}

type LoadedImage = {
  width: number;
  height: number;
  source: CanvasImageSource;
  close?: () => void;
};

async function loadImageBitmap(file: File): Promise<LoadedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        source: bitmap,
        close: () => bitmap.close(),
      };
    } catch {
      // Cai para o caminho <img> abaixo (formatos que o bitmap recusa).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () =>
        reject(new Error('Não consegui abrir essa imagem. Tente outra.'));
      img.src = url;
    });
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      source: image,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function drawSquareJpeg(
  image: LoadedImage,
  sx: number,
  sy: number,
  size: number,
  attempt: { side: number; quality: number }
): string {
  const canvas = document.createElement('canvas');
  canvas.width = attempt.side;
  canvas.height = attempt.side;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Este navegador não conseguiu preparar a foto.');
  }
  // Fundo branco: PNG transparente não vira preto no JPEG.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, attempt.side, attempt.side);
  context.drawImage(
    image.source,
    sx,
    sy,
    size,
    size,
    0,
    0,
    attempt.side,
    attempt.side
  );
  return canvas.toDataURL('image/jpeg', attempt.quality);
}
