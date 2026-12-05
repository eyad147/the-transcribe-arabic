import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AUDIO_PROFILES,
  AUDIO_PROFILE_DEFINITIONS,
  LANGUAGE_OPTIONS,
  MAX_CHUNK_SECONDS,
  MAX_OVERLAP_SECONDS,
  MIN_CHUNK_SECONDS,
  PROVIDERS,
  PROVIDER_CAPABILITIES,
  type AudioProfileId,
  type CapabilitiesResponse,
  type LanguageCode,
  type ProviderId,
} from '@alt/shared';
import type { ApiClient } from '../lib/api/client';
import type { AppDatabase } from '../lib/db/database';
import { AppDatabase as DatabaseClass } from '../lib/db/database';
import { JobValidationError, createJob } from '../lib/jobs/controller';
import type { AppSettings, TranscriptionJob } from '../lib/jobs/types';
import { validateSourceFile, isSupportedSource } from '../lib/audio/metadata';
import { formatBytes, formatDateTime, relativeTime } from '../lib/format';
import { EmptyState, JobStatusBadge, Notice } from '../components/ui';

export interface DashboardViewProps {
  db: AppDatabase;
  api: ApiClient;
  settings: AppSettings;
  capabilities: CapabilitiesResponse | null;
  refreshKey: number;
  onOpenJob: (jobId: string) => void;
  onCreated: (jobId: string) => void;
  onOpenSettings: () => void;
}

export function DashboardView({
  db,
  api,
  settings,
  capabilities,
  refreshKey,
  onOpenJob,
  onCreated,
  onOpenSettings,
}: DashboardViewProps) {
  const [jobs, setJobs] = useState<TranscriptionJob[]>([]);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [provider, setProvider] = useState<ProviderId>(settings.provider);
  const [chunkSeconds, setChunkSeconds] = useState(settings.chunkSeconds);
  const [overlapSeconds, setOverlapSeconds] = useState(settings.overlapSeconds);
  const [profile, setProfile] = useState<AudioProfileId>(settings.audioProfile);
  const [language, setLanguage] = useState<LanguageCode>(settings.language);
  const [keepSourceCopy, setKeepSourceCopy] = useState(settings.keepSourceCopy);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [createdJobId, setCreatedJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    const [list, estimate] = await Promise.all([db.listJobs(), DatabaseClass.estimate()]);
    setJobs(list);
    setStorage(estimate);
  }, [db]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  useEffect(() => {
    setProvider(settings.provider);
    setChunkSeconds(settings.chunkSeconds);
    setOverlapSeconds(settings.overlapSeconds);
    setProfile(settings.audioProfile);
    setLanguage(settings.language);
    setKeepSourceCopy(settings.keepSourceCopy);
  }, [settings]);

  const validation = file ? validateSourceFile(file) : null;
  const configured = new Map(
    (capabilities?.providers ?? []).map((entry) => [entry.id, entry.configured]),
  );

  const pick = (candidate: File | null | undefined) => {
    setError(null);
    if (!candidate) return;
    if (!isSupportedSource(candidate)) {
      setFile(candidate);
      return;
    }
    setFile(candidate);
  };

  const start = async () => {
    if (!file || starting) return;
    setStarting(true);
    setError(null);
    setWarning(null);
    setCreatedJobId(null);
    try {
      const merged: AppSettings = {
        ...settings,
        provider,
        chunkSeconds,
        overlapSeconds,
        audioProfile: profile,
        language,
        keepSourceCopy,
      };
      const { job, sourceCopySaved } = await createJob(db, file, merged);
      setFile(null);
      if (inputRef.current) inputRef.current.value = '';
      if (settings.keepSourceCopy && !sourceCopySaved) {
        setWarning(
          'The job was created, but the local copy of the recording could not be stored (browser storage is full). If you reload before finishing, you will need to reselect the same file.',
        );
        setCreatedJobId(job.id);
      } else {
        onCreated(job.id);
      }
    } catch (caught) {
      setError(
        caught instanceof JobValidationError || caught instanceof Error
          ? caught.message
          : 'Could not create the job.',
      );
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="page-grid" dir="auto">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>New recording</h2>
            <p className="muted small">
              MP3, M4A/AAC, WAV, FLAC, OGG, or MP4/WebM with an audio track — up to 120 minutes.
            </p>
          </div>
        </div>

        <div
          className={`dropzone${dragging ? ' dragging' : ''}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            pick(event.dataTransfer.files.item(0));
          }}
        >
          <input
            ref={inputRef}
            type="file"
            accept="audio/*,video/mp4,video/webm,.m4a,.mp3,.wav,.flac,.ogg,.mp4,.webm"
            onChange={(event) => pick(event.target.files?.item(0))}
            aria-label="Choose a recording"
          />
          <p>
            <strong>Drop a lecture recording here</strong>
          </p>
          <p className="muted small">or</p>
          <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()}>
            Choose file
          </button>
        </div>

        {file ? (
          <div className="stack" style={{ marginTop: '0.9rem' }}>
            <div className="file-chip">
              <strong style={{ overflowWrap: 'anywhere' }}>{file.name}</strong>
              <span className="muted small">{formatBytes(file.size)}</span>
              <span className="spacer" />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setFile(null);
                  if (inputRef.current) inputRef.current.value = '';
                }}
              >
                Remove
              </button>
            </div>
            {validation?.warnings.map((warning) => (
              <Notice key={warning} tone="warning">
                {warning}
              </Notice>
            ))}
            {validation?.errors.map((problem) => (
              <Notice key={problem} tone="error">
                {problem}
              </Notice>
            ))}

            <fieldset>
              <legend>Transcription settings for this job</legend>
              <div className="form-grid">
                <label className="field">
                  Provider
                  <select value={provider} onChange={(event) => setProvider(event.target.value as ProviderId)}>
                    {PROVIDERS.map((id) => {
                      const isConfigured = configured.get(id) ?? true;
                      return (
                        <option key={id} value={id} disabled={!isConfigured}>
                          {PROVIDER_CAPABILITIES[id].label}
                          {isConfigured ? '' : ' — not configured'}
                        </option>
                      );
                    })}
                  </select>
                  <span className="hint">{PROVIDER_CAPABILITIES[provider].description}</span>
                </label>

                <label className="field">
                  Language
                  <select value={language} onChange={(event) => setLanguage(event.target.value as LanguageCode)}>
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
                    value={chunkSeconds}
                    onChange={(event) => setChunkSeconds(Number(event.target.value))}
                  />
                  <span className="hint">
                    {Math.round(chunkSeconds / 60)} min per request; validated against provider limits.
                  </span>
                </label>

                <label className="field">
                  Overlap (seconds)
                  <input
                    type="number"
                    min={0}
                    max={MAX_OVERLAP_SECONDS}
                    step={1}
                    value={overlapSeconds}
                    onChange={(event) => setOverlapSeconds(Number(event.target.value))}
                  />
                  <span className="hint">Re-transcribed at chunk joins, then de-duplicated.</span>
                </label>

                <label className="field">
                  Audio conversion
                  <select
                    value={profile}
                    onChange={(event) => setProfile(event.target.value as AudioProfileId)}
                  >
                    {AUDIO_PROFILES.map((id) => (
                      <option key={id} value={id}>
                        {AUDIO_PROFILE_DEFINITIONS[id].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="toggle" style={{ marginTop: '0.8rem' }}>
                <input
                  type="checkbox"
                  checked={keepSourceCopy}
                  onChange={(event) => setKeepSourceCopy(event.target.checked)}
                />
                <span>
                  Keep a local copy of the recording for recovery
                  <br />
                  <span className="muted small">
                    Stored in IndexedDB only. Disable to save space; you will reselect the file after a
                    reload.
                  </span>
                </span>
              </label>
            </fieldset>

            {error ? <Notice tone="error">{error}</Notice> : null}
            {warning ? <Notice tone="warning">{warning}</Notice> : null}
            {createdJobId ? (
              <div className="row">
                <button className="btn btn-primary" type="button" onClick={() => onCreated(createdJobId)}>
                  Open created job
                </button>
              </div>
            ) : null}

            <div className="row">
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => void start()}
                disabled={starting || (validation?.errors.length ?? 0) > 0}
              >
                {starting ? 'Preparing…' : 'Start transcription'}
              </button>
              <button className="btn" type="button" onClick={onOpenSettings}>
                Default settings
              </button>
            </div>
          </div>
        ) : (
          <p className="muted small" style={{ marginTop: '0.75rem' }}>
            Nothing leaves this browser except the converted chunks you send to your Worker.
          </p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Recent jobs</h2>
          <span className="muted small">
            {storage
              ? `${formatBytes(storage.usage)} used${storage.quota ? ` of ${formatBytes(storage.quota)}` : ''}`
              : 'Storage estimate unavailable'}
          </span>
        </div>

        {jobs.length === 0 ? (
          <EmptyState title="No jobs yet">Choose a recording above to create the first job.</EmptyState>
        ) : (
          <div className="job-list">
            {jobs.map((job) => {
              const progress = job.chunkCount > 0 ? job.completedChunks / job.chunkCount : 0;
              return (
                <div key={job.id} className="job-row">
                  <div style={{ minWidth: '12rem', flex: 1 }}>
                    <div className="job-title">{job.source.name}</div>
                    <div className="muted small">
                      {formatDateTime(job.createdAt)} · {Math.round(job.source.durationSeconds / 60)} min ·{' '}
                      {job.chunkCount} chunks · {PROVIDER_CAPABILITIES[job.settings.provider].label}
                    </div>
                  </div>
                  <JobStatusBadge status={job.status} />
                  <div style={{ width: '9rem' }}>
                    <div className="muted small">
                      {Math.round(progress * 100)}% · {relativeTime(job.updatedAt)}
                    </div>
                  </div>
                  <button className="btn btn-sm" type="button" onClick={() => onOpenJob(job.id)}>
                    Open
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <p className="muted small">
        Provider keys stay in the Worker as secrets. This app never stores the password and keeps the
        signed session in this tab only.
      </p>
      <div className="row" style={{ marginTop: '-0.5rem' }}>
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => void api.health().then(() => setError(null)).catch((caught: unknown) => {
            setError(caught instanceof Error ? caught.message : 'Worker health check failed.');
          })}
        >
          Ping Worker
        </button>
        {error ? <span className="small" style={{ color: 'var(--danger)' }}>{error}</span> : null}
      </div>
    </div>
  );
}
