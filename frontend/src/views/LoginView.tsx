import { useState } from 'react';
import { ApiError } from '../lib/api/client';
import { Notice } from '../components/ui';

export interface LoginViewProps {
  initialApiBaseUrl: string;
  onSignIn: (password: string, apiBaseUrl: string) => Promise<void>;
  onCheckHealth?: (apiBaseUrl: string) => Promise<string>;
}

export function LoginView({ initialApiBaseUrl, onSignIn, onCheckHealth }: LoginViewProps) {
  const [password, setPassword] = useState('');
  const [apiBaseUrl, setApiBaseUrl] = useState(initialApiBaseUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSignIn(password, apiBaseUrl);
      setPassword('');
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : 'Sign-in failed.',
      );
    } finally {
      setBusy(false);
    }
  };

  const checkHealth = async () => {
    if (!onCheckHealth) return;
    setHealth(null);
    setError(null);
    try {
      setHealth(await onCheckHealth(apiBaseUrl));
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : 'Health check failed.',
      );
    }
  };

  return (
    <div className="login-wrap">
      <main className="card login-card" dir="auto">
        <h1>
          Arabic Lecture <span style={{ color: 'var(--accent)' }}>Transcriber</span>
        </h1>
        <p className="muted small">
          Personal tool. Audio is processed in this browser; only small chunks pass through your
          Worker to the selected provider. No account, no cloud archive.
        </p>

        <form className="stack" onSubmit={submit}>
          <label className="field">
            Worker URL
            <input
              type="url"
              value={apiBaseUrl}
              onChange={(event) => setApiBaseUrl(event.target.value)}
              placeholder="https://your-worker.workers.dev"
              autoComplete="url"
              spellCheck={false}
              required
            />
            <span className="hint">The deployed Worker base URL (no trailing slash needed).</span>
          </label>

          <label className="field">
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
            <span className="hint">
              Sent once over HTTPS to receive a short-lived signed session.
            </span>
          </label>

          {error ? <Notice tone="error">{error}</Notice> : null}
          {health ? <Notice tone="success">{health}</Notice> : null}

          <div className="row">
            <button className="btn btn-primary" type="submit" disabled={busy || !password.trim()}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            {onCheckHealth ? (
              <button
                className="btn"
                type="button"
                onClick={() => void checkHealth()}
                disabled={busy}
              >
                Check connection
              </button>
            ) : null}
          </div>
        </form>
      </main>
    </div>
  );
}
