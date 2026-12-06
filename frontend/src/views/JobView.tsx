import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../lib/api/client';
import type { AppDatabase } from '../lib/db/database';
import type { FfmpegService, FfmpegState } from '../lib/audio/ffmpeg';
import {
  JobValidationError,
  MissingSourceError,
  deleteJob,
  startJob,
} from '../lib/jobs/controller';
import { resetChunk, resetFailedChunks, type TranscriptionRunner } from '../lib/jobs/runner';
import type {
  ChunkRecord,
  TranscriptRecord,
  TranscriptionJob,
  UsageRecord,
} from '../lib/jobs/types';
import { formatDuration } from '../lib/audio/metadata';
import { formatBytes, formatDateTime } from '../lib/format';
import { mergeTranscripts } from '../lib/merge/merge';
import { buildTxt } from '../lib/export/txt';
import { ChunkStatusBadge, JobStatusBadge, Notice, ProgressBar } from '../components/ui';

export interface JobViewProps {
  db: AppDatabase;
  api: ApiClient;
  ffmpeg: FfmpegService;
  jobId: string;
  onOpenTranscript: (jobId: string) => void;
  onBack: () => void;
  onDeleted: () => void;
}

interface ConversionProgress {
  chunkIndex: number;
  ratio: number | null;
  overallRatio: number;
}

const FFMPEG_LABELS: Record<FfmpegState, string> = {
  idle: 'Waiting for the audio engine',
  loading: 'Loading the audio engine (FFmpeg, local)…',
  ready: 'Audio engine ready',
  error: 'Audio engine failed to load',
};

export function JobView({
  db,
  api,
  ffmpeg,
  jobId,
  onOpenTranscript,
  onBack,
  onDeleted,
}: JobViewProps) {
  const [job, setJob] = useState<TranscriptionJob | null>(null);
  const [chunks, setChunks] = useState<ChunkRecord[]>([]);
  const [transcript, setTranscript] = useState<TranscriptRecord | null>(null);
  const [usage, setUsage] = useState<UsageRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSource, setNeedsSource] = useState(false);
  const [ffmpegState, setFfmpegState] = useState<FfmpegState>(ffmpeg.getState());
  const [conversion, setConversion] = useState<ConversionProgress | null>(null);
  const [logLine, setLogLine] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const runnerRef = useRef<TranscriptionRunner | null>(null);
  const autoStartedRef = useRef(false);
  const reselectRef = useRef<HTMLInputElement | null>(null);
  const runningRef = useRef(false);

  const load = useCallback(async () => {
    const [loadedJob, loadedChunks, loadedTranscript, loadedUsage] = await Promise.all([
      db.getJob(jobId),
      db.listChunks(jobId),
      db.getTranscript(jobId),
      db.listUsage(jobId),
    ]);
    setJob(loadedJob ?? null);
    setChunks(loadedChunks);
    setTranscript(loadedTranscript ?? null);
    setUsage(loadedUsage);
    setLoading(false);
  }, [db, jobId]);

  useEffect(() => {
    void load();
  }, [load]);

  const begin = useCallback(
    async (file?: File) => {
      if (runningRef.current) return;
      runningRef.current = true;
      setRunning(true);
      setError(null);
      setNeedsSource(false);
      setFfmpegState(ffmpeg.getState());
      try {
        const handle = await startJob({
          db,
          client: api,
          ffmpeg,
          jobId,
          ...(file ? { file } : {}),
          onUpdate: (nextJob, nextChunks) => {
            setJob(nextJob);
            setChunks(nextChunks);
          },
          onProgress: setConversion,
          onFfmpegState: (state, message) => {
            setFfmpegState(state);
            if (state === 'error' && message) setError(message);
          },
          onRunner: (runner) => {
            runnerRef.current = runner;
          },
        });
        setJob(handle.job);
        await handle.done;
      } catch (caught) {
        if (caught instanceof MissingSourceError) {
          setNeedsSource(true);
          setError(caught.message);
        } else {
          setError(
            caught instanceof JobValidationError || caught instanceof Error
              ? caught.message
              : 'The job could not run.',
          );
        }
      } finally {
        runningRef.current = false;
        runnerRef.current = null;
        setRunning(false);
        setConversion(null);
        await load();
      }
    },
    [api, db, ffmpeg, jobId, load],
  );

  // A queued job (just created) and an interrupted processing job resume
  // automatically. Paused and cancelled jobs wait for the user.
  useEffect(() => {
    if (loading || autoStartedRef.current || !job) return;
    if (job.status !== 'queued' && job.status !== 'processing') return;
    autoStartedRef.current = true;
    void begin();
  }, [begin, job, loading]);

  useEffect(() => ffmpeg.onLog((line) => setLogLine(line)), [ffmpeg]);

  // Navigating away must not leave an invisible runner behind: a remount
  // would auto-start a second runner for the same job and duplicate requests.
  useEffect(
    () => () => {
      runnerRef.current?.cancel();
      runnerRef.current = null;
    },
    [],
  );

  const pause = () => {
    runnerRef.current?.pause();
    setJob((current) => (current ? { ...current, status: 'paused' } : current));
  };

  const resume = () => {
    if (runningRef.current && runnerRef.current) {
      runnerRef.current.resume();
    } else {
      autoStartedRef.current = true;
      void begin();
    }
  };

  const cancel = async () => {
    runnerRef.current?.cancel();
    setBusyAction('cancel');
    try {
      await load();
    } finally {
      setBusyAction(null);
    }
  };

  const retryFailed = async () => {
    setBusyAction('retry');
    setError(null);
    try {
      await resetFailedChunks(db, jobId);
      autoStartedRef.current = true;
      await begin();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not retry the failed chunks.');
    } finally {
      setBusyAction(null);
    }
  };

  const retryChunk = async (chunk: ChunkRecord) => {
    if (chunk.unknownOutcome) {
      const proceed = window.confirm(
        `Chunk ${chunk.index + 1} was interrupted after its upload left the browser. The provider may already have processed it, so retrying could send the same audio twice. Inspect the result (or your provider dashboard) before continuing. Retry this chunk anyway?`,
      );
      if (!proceed) return;
    }
    setBusyAction(`retry-${chunk.index}`);
    setError(null);
    try {
      const reset = await resetChunk(db, jobId, chunk.index);
      if (!reset) {
        // The chunk changed state since it was rendered; refresh instead of
        // guessing which chunk to retry.
        await load();
        return;
      }
      autoStartedRef.current = true;
      await begin();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not retry this chunk.');
    } finally {
      setBusyAction(null);
    }
  };

  const remove = async () => {
    if (
      !window.confirm('Delete this job and all of its local transcripts? This cannot be undone.')
    ) {
      return;
    }
    runnerRef.current?.cancel();
    setBusyAction('delete');
    try {
      await deleteJob(db, jobId);
      onDeleted();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the job.');
    } finally {
      setBusyAction(null);
    }
  };

  const reselect = async (candidate: File | null | undefined) => {
    if (!candidate) return;
    if (runningRef.current) return;
    autoStartedRef.current = true;
    await begin(candidate);
  };

  if (loading) {
    return <p className="muted">Loading job…</p>;
  }

  if (!job) {
    return (
      <div className="card">
        <p>This job no longer exists.</p>
        <button className="btn" type="button" onClick={onBack}>
          Back to dashboard
        </button>
      </div>
    );
  }

  const completed = chunks.filter((chunk) => chunk.status === 'completed').length;
  const failed = chunks.filter(
    (chunk) => chunk.status === 'failed' || chunk.status === 'unknown',
  ).length;
  const unknown = chunks.filter((chunk) => chunk.unknownOutcome).length;
  const progress = chunks.length > 0 ? completed / chunks.length : 0;
  const activeChunk = chunks.find((chunk) => chunk.status === 'processing');
  const isPaused = job.status === 'paused';
  const isFinished = job.status === 'completed' || job.status === 'needs-review';
  const canOpenTranscript = Boolean(transcript?.verbatim);

  const providerRequests = usage.length;
  const audioSeconds = usage.reduce((sum, item) => sum + item.audioSeconds, 0);
  const successes = usage.filter((item) => item.success).length;
  const failures = providerRequests - successes;
  const retries = usage.reduce((sum, item) => sum + Math.max(0, item.attempts - 1), 0);
  const providersUsed = Array.from(new Set(usage.map((item) => item.provider)));
  const modelsUsed = Array.from(new Set(usage.map((item) => item.model)));

  const exportPartial = () => {
    const done = chunks
      .filter((chunk) => chunk.status === 'completed' && (chunk.text ?? '').trim())
      .sort((a, b) => a.index - b.index)
      .map((chunk) => ({ index: chunk.index, text: chunk.text ?? '' }));
    if (done.length === 0) return;
    const merged = mergeTranscripts(done, {
      overlapSeconds: job.settings.overlapSeconds,
    });
    const text = merged.text;
    const blob = new Blob([buildTxt({ title: `${job.source.name} (partial)`, text })], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${job.source.name.replace(/[^A-Za-z0-9._-]+/g, '-') || 'transcript'}-partial.txt`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className="page-grid" dir="auto">
      <div className="row">
        <button className="btn btn-ghost btn-sm" type="button" onClick={onBack}>
          ← Dashboard
        </button>
        <span className="spacer" />
        <button
          className="btn btn-danger btn-sm"
          type="button"
          onClick={() => void remove()}
          disabled={busyAction === 'delete'}
        >
          Delete job
        </button>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2 style={{ overflowWrap: 'anywhere' }}>{job.source.name}</h2>
            <p className="muted small">
              {formatBytes(job.source.size)} · {formatDuration(job.source.durationSeconds)} ·{' '}
              {formatDuration(job.settings.chunkSeconds)} chunks with {job.settings.overlapSeconds}s
              overlap · created {formatDateTime(job.createdAt)}
            </p>
          </div>
          <JobStatusBadge status={job.status} />
        </div>

        <div className="stack">
          <div>
            <div className="row small muted" style={{ marginBottom: '0.3rem' }}>
              <span>
                {completed} / {chunks.length} chunks completed
                {failed > 0 ? ` · ${failed} need attention` : ''}
              </span>
              <span className="spacer" />
              <span>{Math.round(progress * 100)}%</span>
            </div>
            <ProgressBar
              value={progress}
              unknown={running && activeChunk !== undefined && progress === 0}
            />
          </div>

          {running ? (
            <p className="muted small">
              {conversion && conversion.ratio !== null
                ? `Converting chunk ${conversion.chunkIndex + 1}… ${Math.round(conversion.ratio * 100)}%`
                : FFMPEG_LABELS[ffmpegState]}
              {logLine ? ` · ${logLine.slice(0, 140)}` : ''}
            </p>
          ) : null}

          {error ? <Notice tone={needsSource ? 'warning' : 'error'}>{error}</Notice> : null}

          {unknown > 0 ? (
            <Notice tone="warning">
              {unknown} chunk{unknown === 1 ? '' : 's'} may have been processed by the provider
              before the connection dropped. Retrying could send the same audio twice. Inspect the
              result (or your provider dashboard) before using a chunk’s “Retry” button or “Retry
              failed chunks”.
            </Notice>
          ) : null}

          {needsSource ? (
            <div className="row">
              <p className="small" style={{ margin: 0 }}>
                The original recording is not stored. Reselect the same file to continue — the
                fingerprint is verified before any request is sent.
              </p>
              <input
                ref={reselectRef}
                type="file"
                aria-label="Reselect the original recording"
                accept="audio/*,video/*,.m4a,.mp3,.wav,.flac,.ogg,.mp4,.webm"
                style={{ display: 'none' }}
                onChange={(event) => void reselect(event.target.files?.item(0))}
              />
              <button className="btn" type="button" onClick={() => reselectRef.current?.click()}>
                Reselect file
              </button>
            </div>
          ) : null}

          <div className="row">
            {running ? (
              <>
                {isPaused ? (
                  <button className="btn btn-primary" type="button" onClick={resume}>
                    Resume
                  </button>
                ) : (
                  <button className="btn" type="button" onClick={pause}>
                    Pause
                  </button>
                )}
                <button className="btn btn-danger" type="button" onClick={() => void cancel()}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                {isPaused || job.status === 'cancelled' || job.status === 'failed' ? (
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={resume}
                    disabled={needsSource}
                  >
                    {isPaused ? 'Resume job' : 'Continue job'}
                  </button>
                ) : null}
                {failed > 0 ? (
                  <button
                    className="btn"
                    type="button"
                    onClick={() => void retryFailed()}
                    disabled={busyAction === 'retry' || needsSource}
                  >
                    {busyAction === 'retry' ? 'Retrying…' : 'Retry failed chunks'}
                  </button>
                ) : null}
                {completed > 0 ? (
                  <button
                    className="btn"
                    type="button"
                    onClick={exportPartial}
                    title="Download completed chunks; missing chunks are not recovered"
                  >
                    Export partial transcript
                  </button>
                ) : null}
                {isFinished && canOpenTranscript ? (
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={() => onOpenTranscript(jobId)}
                  >
                    Open transcript
                  </button>
                ) : null}
              </>
            )}
          </div>

          {isFinished && job.reviewChunks > 0 ? (
            <Notice tone="warning">
              {job.reviewChunks} chunk join{job.reviewChunks === 1 ? '' : 's'} need review. Both
              spans were kept — check the flagged joins in the editor before exporting.
            </Notice>
          ) : null}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Chunks</h2>
          <span className="muted small">
            Processed sequentially. Each completed chunk is saved before the next starts.
          </span>
        </div>
        {chunks.length === 0 ? (
          <p className="muted">No chunks planned.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Audio range</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Detail</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {chunks.map((chunk) => (
                  <tr key={chunk.id}>
                    <td>{chunk.index + 1}</td>
                    <td className="muted small">
                      {formatDuration(chunk.start)} – {formatDuration(chunk.end)}
                    </td>
                    <td>
                      <ChunkStatusBadge status={chunk.status} />
                    </td>
                    <td>{chunk.attempts}</td>
                    <td className="small">
                      {chunk.error ? (
                        <span style={{ color: 'var(--danger)' }}>{chunk.error.message}</span>
                      ) : chunk.text ? (
                        <span className="muted">
                          {chunk.text.length} chars
                          {chunk.segments?.length ? ` · ${chunk.segments.length} segments` : ''}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {chunk.status === 'failed' || chunk.status === 'unknown' ? (
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={() => void retryChunk(chunk)}
                          disabled={running || busyAction !== null || needsSource}
                          title={
                            chunk.unknownOutcome
                              ? 'Unknown provider outcome — inspect before retrying'
                              : 'Retry only this chunk; completed chunks are kept'
                          }
                        >
                          {busyAction === `retry-${chunk.index}` ? 'Retrying…' : 'Retry'}
                        </button>
                      ) : (
                        <span className="muted small">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Usage (this job, local)</h2>
          <span className="muted small">Quota: unknown</span>
        </div>
        {providerRequests === 0 ? (
          <p className="muted small">
            No provider requests recorded yet. Nothing is counted against any quota until a request
            is sent.
          </p>
        ) : (
          <>
            <p className="muted small">
              {providerRequests} provider request{providerRequests === 1 ? '' : 's'} ·{' '}
              {Math.round(audioSeconds * 10) / 10} audio-seconds sent · {successes} success ·{' '}
              {failures} failed · {retries} retr{retries === 1 ? 'y' : 'ies'} · provider
              {providersUsed.length === 1 ? '' : 's'}: {providersUsed.join(', ')} · model
              {modelsUsed.length === 1 ? '' : 's'}: {modelsUsed.join(', ')}
            </p>
            <p className="muted small">
              Counts are local and per job; no provider quota endpoint is consulted. Remaining quota
              is unknown. Chunk re-transcription may send overlapping audio twice.
            </p>
            <div style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Provider</th>
                    <th>Model</th>
                    <th>Audio s</th>
                    <th>Attempts</th>
                    <th>Result</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.map((item, index) => (
                    <tr key={item.id ?? `${item.jobId}-${item.chunkIndex}-${index}`}>
                      <td className="muted small">{item.chunkIndex + 1}</td>
                      <td className="small">{item.provider}</td>
                      <td className="small muted">{item.model}</td>
                      <td className="small">{Math.round(item.audioSeconds * 10) / 10}</td>
                      <td className="small">{item.attempts}</td>
                      <td className="small">{item.success ? 'ok' : 'failed'}</td>
                      <td className="small" style={{ color: 'var(--danger)' }}>
                        {item.errorCode ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {transcript ? (
        <section className="card">
          <div className="card-head">
            <h2>Transcript</h2>
            <span className="muted small">
              Verbatim: {transcript.verbatim.length.toLocaleString()} chars
              {transcript.clean ? ' · clean version available' : ''}
            </span>
          </div>
          <p className="transcript" dir="auto" style={{ maxHeight: '16rem', overflow: 'auto' }}>
            {transcript.editedVerbatim ?? transcript.verbatim}
          </p>
          <div className="row">
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => onOpenTranscript(jobId)}
            >
              Open editor and exports
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
