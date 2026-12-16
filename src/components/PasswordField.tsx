// Campo de senha com botão olhinho (mostrar/ocultar), v8.8.5.
// Usado no login, no cadastro e na redefinição de senha. Cada campo
// controla a própria visibilidade; a senha nunca sai do formulário.

import { useState } from 'react';
import { IconEye, IconEyeOff } from '../icons';

type PasswordFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  placeholder?: string;
};

export default function PasswordField(props: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="nx-field">
      <label className="nx-label" htmlFor={props.id}>
        {props.label}
      </label>
      <div className="nx-password-wrap">
        <input
          className="nx-input"
          id={props.id}
          type={visible ? 'text' : 'password'}
          autoComplete={props.autoComplete}
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
        />
        <button
          type="button"
          className="nx-password-toggle"
          aria-label={visible ? 'Ocultar senha' : 'Mostrar senha'}
          aria-pressed={visible}
          title={visible ? 'Ocultar senha' : 'Mostrar senha'}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <IconEyeOff size={20} /> : <IconEye size={20} />}
        </button>
      </div>
    </div>
  );
}
