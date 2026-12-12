import { useEffect, useState } from 'react';
import {
  AUDIO_PROFILES,
  AUDIO_PROFILE_DEFINITIONS,
  DEFAULT_AI_SYSTEM_PROMPT,
  LANGUAGE_OPTIONS,
  MAX_CHUNK_SECONDS,
  MAX_CLEAN_PROMPT_CHARS,
  MAX_OVERLAP_SECONDS,
  MIN_CHUNK_SECONDS,
  PROVIDERS,
  PROVIDER_CAPABILITIES,
  type AudioProfileId,
  type LanguageCode,
  type ProviderId,
} from '@alt/shared';
import type { AppDatabase } from '../lib/db/database';
import { AppDatabase as DatabaseClass } from '../lib/db/database';
import { mergeSettings } from '../lib/app/settings';
import type { AppSettings } from '../lib/jobs/types';
import { formatBytes } from '../lib/format';
import { Notice } from '../components/ui';

export interface SettingsViewProps {
  db: AppDatabase;
  settings: AppSettings;
  onSave: (settings: AppSettings) => Promise<void>;
  onClearedAll: () => void;
}

export function SettingsView({ db, settings, onSave, onClearedAll }: SettingsViewProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    void DatabaseClass.estimate().then(setStorage);
  }, [notice]);

  const update = <Key extends keyof AppSettings>(key: Key, value: AppSettings[Key]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (draft.chunkSeconds < MIN_CHUNK_SECONDS || draft.chunkSeconds > MAX_CHUNK_SECONDS) {
        throw new Error(`Chunk length must be ${MIN_CHUNK_SECONDS}–${MAX_CHUNK_SECONDS} seconds.`);
      }
      if (draft.overlapSeconds < 0 || draft.overlapSeconds >= draft.chunkSeconds) {
        throw new Error('Overlap must be smaller than the chunk length.');
      }
      if (!draft.cleanPrompt.trim()) {
        throw new Error(
          'The system prompt for AI cannot be empty. Use "Reset to default system prompt" to restore the built-in text.',
        );
      }
      await onSave(draft);
      setNotice('Settings saved. They apply to new jobs; running jobs keep their original plan.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const clearAll = async () => {
    if (
      !window.confirm(
        'Delete every job, transcript, stored recording copy, and usage entry from this browser? This cannot be undone.',
      )
    ) {
      return;
    }
    setClearing(true);
    setError(null);
    try {
      await db.deleteAllJobs();
      setNotice('All local job data was deleted. Settings were kept.');
      onClearedAll();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not clear local data.');
    } finally {
      setClearing(false);
    }
  };

  const exportBackup = async () => {
    setError(null);
    try {
      const data = await db.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `transcript-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setNotice('Backup downloaded. It contains job + transcript metadata, not audio.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not export backup.');
    }
  };

  const importBackup = async (file: File | null | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const data = JSON.parse(text) as unknown;
      await db.importAll(data as Parameters<AppDatabase['importAll']>[0]);
      const storedSettings = await db.getSetting<unknown>('app');
      await onSave(mergeSettings(storedSettings, settings));
      setNotice('Backup imported. Refreshing.');
      onClearedAll();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not import backup.');
    }
  };

  return (
    <div className="page-grid" dir="auto">
      <form className="card" onSubmit={(event) => void save(event)}>
        <div className="card-head">
          <div>
            <h2>Settings</h2>
            <p className="muted small">
              Defaults for new jobs. Provider keys live only on the Worker.
            </p>
          </div>
        </div>

        <fieldset>
          <legend>Connection</legend>
          <label className="field">
            Worker base URL
            <input
              type="text"
              value={draft.apiBaseUrl}
              onChange={(event) => update('apiBaseUrl', event.target.value)}
              spellCheck={false}
              autoComplete="url"
            />
            <span className="hint">
              Changing this signs out of the current Worker and uses the new URL for the next
              request.
            </span>
          </label>
        </fieldset>

        <fieldset style={{ marginTop: '0.9rem' }}>
          <legend>Transcription defaults</legend>
          <div className="form-grid">
            <label className="field">
              Provider
              <select
                value={draft.provider}
                onChange={(event) => update('provider', event.target.value as ProviderId)}
              >
                {PROVIDERS.map((id) => (
                  <option key={id} value={id}>
                    {PROVIDER_CAPABILITIES[id].label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Language
              <select
                value={draft.language}
                onChange={(event) => update('language', event.target.value as LanguageCode)}
              >
                {LANGUAGE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Chunk length (seconds)
              <input
                type="number"
                min={MIN_CHUNK_SECONDS}
                max={MAX_CHUNK_SECONDS}
                step={30}
                value={draft.chunkSeconds}
                onChange={(event) => update('chunkSeconds', Number(event.target.value))}
              />
            </label>

            <label className="field">
              Overlap (seconds)
              <input
                type="number"
                min={0}
                max={MAX_OVERLAP_SECONDS}
                step={1}
                value={draft.overlapSeconds}
                onChange={(event) => update('overlapSeconds', Number(event.target.value))}
              />
            </label>

            <label className="field">
              Audio conversion
              <select
                value={draft.audioProfile}
                onChange={(event) => update('audioProfile', event.target.value as AudioProfileId)}
              >
                {AUDIO_PROFILES.map((id) => (
                  <option key={id} value={id}>
                    {AUDIO_PROFILE_DEFINITIONS[id].label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Transcript direction
              <select
                value={draft.direction}
                onChange={(event) =>
                  update('direction', event.target.value as AppSettings['direction'])
                }
              >
                <option value="auto">Automatic (mixed Arabic/English)</option>
                <option value="rtl">Always right-to-left</option>
                <option value="ltr">Always left-to-right</option>
              </select>
            </label>
          </div>

          <label className="field" style={{ marginTop: '0.9rem' }}>
            System prompt for AI
            <textarea
              value={draft.cleanPrompt}
              onChange={(event) => update('cleanPrompt', event.target.value)}
              rows={9}
              maxLength={MAX_CLEAN_PROMPT_CHARS}
              dir="auto"
              spellCheck={false}
            />
            <span className="hint">
              This exact text — and nothing else — is sent as the system instruction when you click
              "Send to AI"; the app and Worker add nothing extra ({draft.cleanPrompt.length}/
              {MAX_CLEAN_PROMPT_CHARS}). No secrets.
            </span>
          </label>
          <div className="row" style={{ marginTop: '0.45rem' }}>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => update('cleanPrompt', DEFAULT_AI_SYSTEM_PROMPT)}
            >
              Reset to default system prompt
            </button>
          </div>

          <label className="toggle" style={{ marginTop: '0.8rem' }}>
            <input
              type="checkbox"
              checked={draft.keepSourceCopy}
              onChange={(event) => update('keepSourceCopy', event.target.checked)}
            />
            <span>
              Keep a local copy of each recording for recovery
              <br />
              <span className="muted small">
                Uses IndexedDB quota. Without a copy you must reselect the original file after a
                reload.
              </span>
            </span>
          </label>
        </fieldset>

        {error ? <Notice tone="error">{error}</Notice> : null}
        {notice ? <Notice tone="success">{notice}</Notice> : null}

        <div className="row" style={{ marginTop: '0.9rem' }}>
          <button className="btn btn-primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save settings'}
          </button>
          <button
            className="btn"
            type="button"
            onClick={() => {
              setDraft(settings);
              setError(null);
              setNotice(null);
            }}
          >
            Reset changes
          </button>
        </div>
      </form>

      <section className="card">
        <div className="card-head">
          <h2>Local storage</h2>
          <span className="muted small">
            {storage
              ? `${formatBytes(storage.usage)} used${storage.quota ? ` of ${formatBytes(storage.quota)}` : ''}`
              : 'Estimate unavailable'}
          </span>
        </div>
        <p className="muted small">
          Recordings, chunk results, verbatim and clean transcripts, edits, and usage counters are
          stored in this browser. Deleting a job removes all of it. Nothing is uploaded to storage
          you control elsewhere.
        </p>
        <button
          className="btn btn-danger"
          type="button"
          onClick={() => void clearAll()}
          disabled={clearing}
        >
          {clearing ? 'Deleting…' : 'Delete all local job data'}
        </button>
        <div className="row" style={{ marginTop: '0.6rem' }}>
          <button className="btn btn-sm" type="button" onClick={() => void exportBackup()}>
            Export backup (JSON)
          </button>
          <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
            Import backup
            <input
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(event) => void importBackup(event.target.files?.item(0))}
            />
          </label>
        </div>
      </section>
    </div>
  );
}
