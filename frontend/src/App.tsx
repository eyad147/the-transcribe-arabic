import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, ApiClient } from './lib/api/client';
import type { CapabilitiesResponse } from '@alt/shared';
import { AppDatabase } from './lib/db/database';
import { DEFAULT_SETTINGS, type AppSettings } from './lib/jobs/types';
import { loadSettings, mergeSettings, saveSettings as persistSettings } from './lib/app/settings';
import { ffmpegService } from './lib/audio/ffmpeg';
import {
  clearStoredSession,
  getStoredSession,
  saveStoredSession,
  type StoredSession,
} from './lib/auth/session';
import { LoginView } from './views/LoginView';
import { DashboardView } from './views/DashboardView';
import { JobView } from './views/JobView';
import { TranscriptView } from './views/TranscriptView';
import { HistoryView } from './views/HistoryView';
import { SettingsView } from './views/SettingsView';
import { Notice } from './components/ui';

type Route =
  | { name: 'dashboard' }
  | { name: 'job'; id: string }
  | { name: 'transcript'; id: string }
  | { name: 'history' }
  | { name: 'settings' };

function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '') || '/';
  const segments = path.split('/').filter(Boolean);
  if (segments[0] === 'job' && segments[1]) return { name: 'job', id: segments[1] };
  if (segments[0] === 'transcript' && segments[1]) return { name: 'transcript', id: segments[1] };
  if (segments[0] === 'history') return { name: 'history' };
  if (segments[0] === 'settings') return { name: 'settings' };
  return { name: 'dashboard' };
}

function navigate(path: string): void {
  window.location.hash = path.startsWith('#') ? path : `#${path}`;
}

function errorMessage(caught: unknown, fallback: string): string {
  if (caught instanceof ApiError) return caught.message;
  return caught instanceof Error ? caught.message : fallback;
}

export default function App() {
  const [db, setDb] = useState<AppDatabase | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [session, setSession] = useState<StoredSession | null>(() => getStoredSession());
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const database = await AppDatabase.open();
        const initial = await loadSettings(database, import.meta.env.VITE_API_BASE_URL);
        if (cancelled) {
          database.close();
          return;
        }
        setDb(database);
        setSettings(initial);
      } catch (caught) {
        if (!cancelled) {
          setBootError(
            errorMessage(
              caught,
              'Could not open local storage. Private browsing may block IndexedDB; use a normal window.',
            ),
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const signOut = useCallback(() => {
    clearStoredSession();
    setSession(null);
    setCapabilities(null);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      const stored = getStoredSession();
      if (!stored && session) signOut();
    }, 30_000);
    return () => clearInterval(timer);
  }, [session, signOut]);

  const api = useMemo(
    () =>
      new ApiClient({
        baseUrl: settings.apiBaseUrl,
        getToken: () => getStoredSession()?.token ?? null,
        onUnauthorized: signOut,
      }),
    [settings.apiBaseUrl, signOut],
  );

  useEffect(() => {
    if (!session) {
      setCapabilities(null);
      return;
    }
    let cancelled = false;
    setCapabilitiesError(null);
    void api
      .capabilities()
      .then((response) => {
        if (!cancelled) setCapabilities(response);
      })
      .catch((caught: unknown) => {
        if (!cancelled)
          setCapabilitiesError(errorMessage(caught, 'Could not load Worker capabilities.'));
      });
    return () => {
      cancelled = true;
    };
  }, [api, session, refreshKey]);

  const handleSignIn = async (password: string, apiBaseUrl: string) => {
    const candidate = new ApiClient({ baseUrl: apiBaseUrl });
    const issued = await candidate.login(password);
    saveStoredSession({ token: issued.token, expiresAt: issued.expiresAt });
    const next: AppSettings = { ...settings, apiBaseUrl: apiBaseUrl.trim() };
    if (db) {
      await persistSettings(db, next).catch(() => undefined);
    }
    setSettings(next);
    setSession(getStoredSession());
  };

  const handleCheckHealth = async (apiBaseUrl: string): Promise<string> => {
    const candidate = new ApiClient({ baseUrl: apiBaseUrl });
    const health = await candidate.health();
    return `Worker OK · ${health.service} v${health.version}`;
  };

  const bump = useCallback(() => setRefreshKey((value) => value + 1), []);

  const handleSaveSettings = async (next: AppSettings) => {
    if (!db) throw new Error('Local storage is not ready yet.');
    const merged = mergeSettings(next, settings);
    const baseChanged = merged.apiBaseUrl.trim() !== settings.apiBaseUrl.trim();
    await persistSettings(db, merged);
    setSettings(merged);
    if (baseChanged) {
      signOut();
      setBootError(null);
      navigate('/');
    }
  };

  if (bootError) {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <h1>Storage unavailable</h1>
          <Notice tone="error">{bootError}</Notice>
          <p className="muted small">
            IndexedDB is required for jobs and recovery. Try a normal (non-private) window.
          </p>
        </div>
      </div>
    );
  }

  if (!db) {
    return (
      <div className="login-wrap">
        <p className="muted">Opening the local database…</p>
      </div>
    );
  }

  if (!session) {
    return (
      <LoginView
        initialApiBaseUrl={settings.apiBaseUrl}
        onSignIn={handleSignIn}
        onCheckHealth={handleCheckHealth}
      />
    );
  }

  const navItems: Array<{ path: string; label: string; active: boolean }> = [
    { path: '/', label: 'Dashboard', active: route.name === 'dashboard' },
    { path: '/history', label: 'History', active: route.name === 'history' },
    { path: '/settings', label: 'Settings', active: route.name === 'settings' },
  ];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          Arabic Lecture <span>Transcriber</span>
        </div>
        <nav className="nav-links" aria-label="Main">
          {navItems.map((item) => (
            <a
              key={item.path}
              href={`#${item.path}`}
              aria-current={item.active ? 'page' : undefined}
              onClick={(event) => {
                event.preventDefault();
                navigate(item.path);
              }}
            >
              {item.label}
            </a>
          ))}
        </nav>
        <button className="btn btn-ghost btn-sm" type="button" onClick={signOut}>
          Sign out
        </button>
      </header>

      {capabilitiesError ? <Notice tone="warning">{capabilitiesError}</Notice> : null}

      {route.name === 'dashboard' ? (
        <DashboardView
          db={db}
          api={api}
          ffmpeg={ffmpegService}
          settings={settings}
          capabilities={capabilities}
          refreshKey={refreshKey}
          onOpenJob={(id) => navigate(`/job/${id}`)}
          onCreated={(id) => {
            bump();
            navigate(`/job/${id}`);
          }}
          onOpenSettings={() => navigate('/settings')}
        />
      ) : null}

      {route.name === 'job' ? (
        <JobView
          db={db}
          api={api}
          ffmpeg={ffmpegService}
          jobId={route.id}
          onOpenTranscript={(id) => navigate(`/transcript/${id}`)}
          onBack={() => navigate('/')}
          onDeleted={() => {
            bump();
            navigate('/');
          }}
        />
      ) : null}

      {route.name === 'transcript' ? (
        <TranscriptView
          db={db}
          api={api}
          capabilities={capabilities}
          settings={settings}
          jobId={route.id}
          onBack={() => navigate('/')}
          onOpenJob={(id) => navigate(`/job/${id}`)}
        />
      ) : null}

      {route.name === 'history' ? (
        <HistoryView
          db={db}
          refreshKey={refreshKey}
          onOpenJob={(id) => navigate(`/job/${id}`)}
          onOpenTranscript={(id) => navigate(`/transcript/${id}`)}
          onChanged={bump}
          onNewJob={() => navigate('/')}
        />
      ) : null}

      {route.name === 'settings' ? (
        <SettingsView db={db} settings={settings} onSave={handleSaveSettings} onClearedAll={bump} />
      ) : null}
    </div>
  );
}
