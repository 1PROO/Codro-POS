import { useState, type FormEvent } from 'react';
import type { MeResponse } from '@codro/shared';
import { ar } from '../i18n/ar.ts';
import { formatApiErrorMessage, login } from '../lib/api.ts';

interface LoginPageProps {
  onSuccess: (session: MeResponse) => void;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const session = await login({ username, password });
      onSuccess(session);
    } catch (err) {
      setError(formatApiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="page-center" dir="rtl">
      <section className="card login-card">
        <header className="card-header">
          <h1>{ar.appName}</h1>
          <h2>{ar.login.title}</h2>
          <p className="muted">{ar.login.subtitle}</p>
        </header>

        <form onSubmit={(e) => void handleSubmit(e)} className="form-stack">
          <label className="field">
            <span>{ar.login.usernameLabel}</span>
            <input
              type="text"
              name="username"
              autoComplete="username"
              dir="ltr"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={ar.login.usernamePlaceholder}
              required
            />
          </label>

          <label className="field">
            <span>{ar.login.passwordLabel}</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={ar.login.passwordPlaceholder}
              required
            />
          </label>

          {error && (
            <div role="alert" className="alert-error">
              {error}
            </div>
          )}

          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? ar.login.submitting : ar.login.submit}
          </button>
        </form>
      </section>
    </main>
  );
}
