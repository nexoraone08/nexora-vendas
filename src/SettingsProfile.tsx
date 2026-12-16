// Configurações → Seu perfil (v8.12.0).
// ---------------------------------------------------------------------------
// Antes o nome salvava sozinho ao digitar e confundia ("salvou ou
// não?"). Agora é rascunho + botão claro "Salvar informações", com
// confirmação visual de salvo. A foto (perfil ou empresa) é escolhida
// do aparelho, recortada/reduzida no navegador e entra no mesmo
// rascunho: só grava quando tocar em Salvar. Guardada localmente, na
// conta ativa deste aparelho (e no backup); ainda não sincroniza
// entre aparelhos — ver docs/NEXORA_Perfil_v8-12.md.

import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import Button from './components/Button';
import { IconCheck } from './icons';
import {
  isProfileDirty,
  processProfilePhotoFile,
  profileInitial,
  type ProfileSettings,
} from './profileSettings';

type SettingsProfileProps = {
  /** Perfil já salvo (o que o app usa hoje). */
  saved: ProfileSettings;
  /** Rascunho em edição; vive no App para não perder ao trocar de tela. */
  draft: ProfileSettings;
  onDraftChange: (draft: ProfileSettings) => void;
  /** Grava o rascunho; devolve true só se gravou de verdade. */
  onSave: () => boolean;
  /** Confirmação visual logo depois de salvar. */
  justSaved: boolean;
};

export default function SettingsProfile(props: SettingsProfileProps) {
  const { saved, draft, onDraftChange, onSave, justSaved } = props;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState('');

  const dirty = isProfileDirty(saved, draft);

  async function onChoosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Limpa já: escolher a mesma foto de novo também dispara o evento.
    event.target.value = '';
    if (!file) return;
    setProcessingPhoto(true);
    setPhotoError('');
    try {
      const photoDataUrl = await processProfilePhotoFile(file);
      onDraftChange({ ...draft, photoDataUrl });
    } catch (error) {
      setPhotoError(
        error instanceof Error
          ? error.message
          : 'Não consegui preparar essa foto. Tente outra.'
      );
    } finally {
      setProcessingPhoto(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (dirty && !processingPhoto) onSave();
  }

  return (
    <section className="nx-section" style={{ maxWidth: 680 }}>
      <h2 style={{ marginBottom: 8 }}>Seu perfil</h2>
      <p style={{ marginBottom: 20 }}>
        Seu nome, o nome da empresa e a foto aparecem no menu e na
        saudação. Nada é gravado até você tocar em{' '}
        <strong>Salvar informações</strong>.
      </p>

      <form onSubmit={onSubmit}>
        <div className="nx-profile-photo-row">
          <div className="nx-profile-photo" aria-hidden="true">
            {draft.photoDataUrl ? (
              <img src={draft.photoDataUrl} alt="" />
            ) : (
              <span>{profileInitial(draft)}</span>
            )}
          </div>
          <div className="nx-profile-photo-actions">
            <strong>Foto de perfil ou da empresa</strong>
            <p>
              Escolha uma imagem do aparelho. Ela é recortada quadrada e
              reduzida aqui mesmo, e fica salva neste aparelho, na sua
              conta (entra também no backup).
            </p>
            <div className="nx-profile-photo-buttons">
              <Button
                variant="secondary"
                size="small"
                disabled={processingPhoto}
                onClick={() => fileInputRef.current?.click()}
              >
                {processingPhoto
                  ? 'Preparando foto…'
                  : draft.photoDataUrl
                    ? 'Trocar foto'
                    : 'Escolher foto'}
              </Button>
              {draft.photoDataUrl && (
                <Button
                  variant="ghost"
                  size="small"
                  disabled={processingPhoto}
                  onClick={() =>
                    onDraftChange({ ...draft, photoDataUrl: null })
                  }
                >
                  Remover foto
                </Button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
              aria-label="Escolher foto de perfil ou da empresa"
              className="nx-visually-hidden"
              onChange={onChoosePhoto}
            />
            {photoError && (
              <p className="nx-profile-error" role="alert">
                {photoError}
              </p>
            )}
          </div>
        </div>

        <label htmlFor="profile-name">Seu nome</label>
        <input
          id="profile-name"
          type="text"
          value={draft.name}
          maxLength={80}
          autoComplete="name"
          onChange={(e) => onDraftChange({ ...draft, name: e.target.value })}
          placeholder="Ex.: Ailton"
          className="nx-input"
          style={{ marginBottom: 6 }}
        />
        <p className="nx-profile-hint">
          Aparece na saudação e como autor quando você corrige um
          recebimento. Em branco, continua “Usuário deste dispositivo”.
        </p>

        <label htmlFor="profile-business">Nome da empresa ou negócio</label>
        <input
          id="profile-business"
          type="text"
          value={draft.businessName}
          maxLength={80}
          autoComplete="organization"
          onChange={(e) =>
            onDraftChange({ ...draft, businessName: e.target.value })
          }
          placeholder="Ex.: Variedades do Ailton"
          className="nx-input"
          style={{ marginBottom: 18 }}
        />

        <div className="nx-profile-save-row">
          <Button
            type="submit"
            variant="primary"
            disabled={!dirty || processingPhoto}
          >
            Salvar informações
          </Button>
          {dirty && (
            <Button
              variant="ghost"
              disabled={processingPhoto}
              onClick={() => {
                setPhotoError('');
                onDraftChange(saved);
              }}
            >
              Desfazer alterações
            </Button>
          )}
          {dirty ? (
            <span className="nx-profile-unsaved" role="status">
              Alterações ainda não salvas.
            </span>
          ) : justSaved ? (
            <span className="nx-profile-saved" role="status">
              <IconCheck size={16} /> Informações salvas.
            </span>
          ) : null}
        </div>
      </form>
    </section>
  );
}
