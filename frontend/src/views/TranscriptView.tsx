import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CapabilitiesResponse, CleanRequest } from '@alt/shared';
import type { ApiClient } from '../lib/api/client';
import type { AppDatabase } from '../lib/db/database';
import type { AppSettings, ChunkRecord, TranscriptRecord, TranscriptionJob } from '../lib/jobs/types';
import { cleanupTranscript } from '../lib/text/cleanup';
import { buildTxt, exportFileName } from '../lib/export/txt';
import { buildDocxBlob, type Direction } from '../lib/export/docx';
import { buildSrt, canBuildSrt } from '../lib/export/srt';
import { formatDateTime } from '../lib/format';
import { formatDuration } from '../lib/audio/metadata';
import { Notice } from '../components/ui';

export interface TranscriptViewProps {
  db: AppDatabase;
  api: ApiClient;
  capabilities: CapabilitiesResponse | null;
  settings: AppSettings;
  jobId: string;
  onBack: () => void;
  onOpenJob: (jobId: string) => void;
}

type Tab = 'verbatim' | 'clean';
type DirectionChoice = 'auto' | 'rtl' | 'ltr';

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function baseName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

export function TranscriptView({
  db,
  api,
  capabilities,
  settings,
  jobId,
  onBack,
  onOpenJob,
}: TranscriptViewProps) {
  const [job, setJob] = useState<TranscriptionJob | null>(null);
  const [chunks, setChunks] = useState<ChunkRecord[]>([]);
  const [transcript, setTranscript] = useState<TranscriptRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('verbatim');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [direction, setDirection] = useState<DirectionChoice>(settings.direction);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [cleanProgress, setCleanProgress] = useState<{ done: number; total: number } | null>(null);

  const load = useCallback(async () => {
    const [loadedJob, loadedChunks, loadedTranscript] = await Promise.all([
      db.getJob(jobId),
      db.listChunks(jobId),
      db.getTranscript(jobId),
    ]);
    setJob(loadedJob ?? null);
    setChunks(loadedChunks);
    setTranscript(loadedTranscript ?? null);
    setLoading(false);
  }, [db, jobId]);

  useEffect(() => {
    void load();
  }, [load]);

  const verbatimText = transcript?.editedVerbatim ?? transcript?.verbatim ?? '';
  const cleanText = transcript?.clean ?? '';

  const prefixRemoved = useMemo(() => {
    const map = new Map<number, number>();
    for (const diagnostic of transcript?.diagnostics ?? []) {
      if (diagnostic.decision === 'deduplicated') {
        map.set(diagnostic.pair[1], diagnostic.removedPrefixChars);
      }
    }
    return map;
  }, [transcript]);

  const srtAvailable = canBuildSrt(chunks);
  const cleanupConfigured = capabilities?.cleanup.configured ?? false;

  const saveEdits = async () => {
    if (!transcript) return;
    const value = draft.trim();
    if (!value) {
      setError('The edited transcript cannot be empty. Use “Revert edits” to restore the verbatim text.');
      return;
    }
    await db.putTranscript({
      ...transcript,
      editedVerbatim: value,
      updatedAt: Date.now(),
    });
    setEditing(false);
    setNotice('Edits saved. The original verbatim text is preserved separately.');
    setError(null);
    await load();
  };

  const revertEdits = async () => {
    if (!transcript) return;
    await db.putTranscript({ ...transcript, editedVerbatim: null, updatedAt: Date.now() });
    setEditing(false);
    setNotice('Reverted to the original verbatim transcript.');
    await load();
  };

  const runCleanup = async () => {
    if (!transcript || cleaning) return;
    if (!cleanupConfigured) {
      setError('Text clean-up is not configured on the Worker (GEMINI_API_KEY is missing).');
      return;
    }
    setCleaning(true);
    setError(null);
    setNotice(null);
    try {
      const result = await cleanupTranscript(
        {
          clean: async (request: CleanRequest) => {
            const response = await api.clean(request);
            return { text: response.text, model: response.model, meta: response.meta };
          },
        },
        verbatimText,
        {
          onProgress: (done, total) => setCleanProgress({ done, total }),
        },
      );
      await db.putTranscript({
        ...transcript,
        clean: result.text,
        cleanModel: result.model,
        cleanUpdatedAt: Date.now(),
        updatedAt: Date.now(),
      });
      setNotice(
        `Clean transcript saved (${result.sectionCount} section${result.sectionCount === 1 ? '' : 's'}), model ${result.model}. The verbatim text is unchanged.`,
      );
      if (result.truncated) {
        setError('At least one clean-up section was truncated by the provider. Review the end of that section.');
      }
      await load();
      setTab('clean');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Clean-up failed.');
    } finally {
      setCleaning(false);
      setCleanProgress(null);
    }
  };

  const exportTxt = (kind: 'verbatim' | 'clean') => {
    const text = kind === 'verbatim' ? verbatimText : cleanText;
    if (!text) return;
    const content = buildTxt({
      title: job?.source.name,
      text,
      footer:
        kind === 'verbatim'
          ? 'Verbatim transcript (provider wording preserved).'
          : `Clean transcript${transcript?.cleanModel ? ` (${transcript.cleanModel})` : ''}.`,
    });
    download(
      new Blob([content], { type: 'text/plain;charset=utf-8' }),
      exportFileName(baseName(job?.source.name ?? 'transcript'), kind, 'txt'),
    );
  };

  const exportDocx = async (kind: 'verbatim' | 'clean') => {
    const text = kind === 'verbatim' ? verbatimText : cleanText;
    if (!text) return;
    try {
      const blob = await buildDocxBlob({
        title: job?.source.name,
        text,
        direction: direction as Direction,
        footer:
          kind === 'verbatim'
            ? 'Verbatim transcript'
            : `Clean transcript${transcript?.cleanModel ? ` — ${transcript.cleanModel}` : ''}`,
      });
      download(blob, exportFileName(baseName(job?.source.name ?? 'transcript'), kind, 'docx'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'DOCX export failed.');
    }
  };

  const exportSrt = () => {
    if (!srtAvailable) return;
    const content = buildSrt(
      chunks
        .filter((chunk) => (chunk.segments?.length ?? 0) > 0)
        .map((chunk) => ({
          index: chunk.index,
          startOffset: chunk.start,
          segments: chunk.segments ?? [],
          ...(prefixRemoved.has(chunk.index) ? { prefixCharsRemoved: prefixRemoved.get(chunk.index) } : {}),
        })),
    );
    download(
      new Blob([content], { type: 'application/x-subrip;charset=utf-8' }),
      exportFileName(baseName(job?.source.name ?? 'transcript'), 'timestamps', 'srt'),
    );
  };

  if (loading) return <p className="muted">Loading transcript…</p>;
  if (!job || !transcript) {
    return (
      <div className="card">
        <p>No transcript is available for this job yet.</p>
        <div className="row">
          <button className="btn" type="button" onClick={onBack}>
            Back to dashboard
          </button>
          <button className="btn" type="button" onClick={() => onOpenJob(jobId)}>
            Open job
          </button>
        </div>
      </div>
    );
  }

  const shownText = tab === 'verbatim' ? verbatimText : cleanText;
  const dir = direction === 'auto' ? 'auto' : direction;

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const order: Tab[] = ['verbatim', 'clean'];
    const current = order.indexOf(tab);
    const delta = event.key === 'ArrowRight' ? 1 : order.length - 1;
    const nextIndex = (current + delta) % order.length;
    setTab(order[nextIndex] ?? 'verbatim');
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button');
    buttons?.[nextIndex]?.focus();
  };

  return (
    <div className="page-grid" dir="auto">
      <div className="row">
        <button className="btn btn-ghost btn-sm" type="button" onClick={onBack}>
          ← Dashboard
        </button>
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => onOpenJob(jobId)}>
          Job progress
        </button>
        <span className="spacer" />
        <span className="muted small">
          Updated {formatDateTime(transcript.updatedAt)}
          {transcript.cleanModel ? ` · clean: ${transcript.cleanModel}` : ''}
        </span>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2 style={{ overflowWrap: 'anywhere' }}>{job.source.name}</h2>
            <p className="muted small">
              {formatDuration(job.source.durationSeconds)} · {chunks.length} chunks ·{' '}
              {transcript.verbatim.length.toLocaleString()} characters verbatim
            </p>
          </div>
          <div className="row">
            <label className="field" style={{ minWidth: '9rem' }}>
              Text direction
              <select
                value={direction}
                onChange={(event) => setDirection(event.target.value as DirectionChoice)}
              >
                <option value="auto">Automatic</option>
                <option value="rtl">Right-to-left</option>
                <option value="ltr">Left-to-right</option>
              </select>
            </label>
          </div>
        </div>

        <div className="transcript-toolbar">
          <div className="tabs" role="tablist" aria-label="Transcript version">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'verbatim'}
              onClick={() => setTab('verbatim')}
              onKeyDown={onTabKeyDown}
            >
              Verbatim
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'clean'}
              onClick={() => setTab('clean')}
              onKeyDown={onTabKeyDown}
            >
              Clean
            </button>
          </div>
          <span className="spacer" />
          <button
            className="btn btn-sm"
            type="button"
            onClick={() => exportTxt(tab)}
            disabled={!shownText}
          >
            Export TXT
          </button>
          <button
            className="btn btn-sm"
            type="button"
            onClick={() => void exportDocx(tab)}
            disabled={!shownText}
          >
            Export DOCX
          </button>
          <button
            className="btn btn-sm"
            type="button"
            onClick={exportSrt}
            disabled={!srtAvailable}
            title={
              srtAvailable
                ? 'Export timestamps from the provider segments'
                : 'SRT needs a timestamp-capable provider (Groq) for every chunk'
            }
          >
            Export SRT
          </button>
        </div>

        {error ? <Notice tone="error">{error}</Notice> : null}
        {notice ? <Notice tone="success">{notice}</Notice> : null}

        {!srtAvailable ? (
          <p className="muted small">
            SRT is unavailable because not every chunk has timestamps. Cohere output never gets
            fabricated timestamps; rerun the job with Groq to export SRT.
          </p>
        ) : null}

        {tab === 'verbatim' ? (
          <div className="row" style={{ marginBottom: '0.6rem' }}>
            {editing ? (
              <>
                <button className="btn btn-primary btn-sm" type="button" onClick={() => void saveEdits()}>
                  Save edits
                </button>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => {
                    setDraft(verbatimText);
                    setEditing(false);
                  }}
                >
                  Discard
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => {
                    setDraft(verbatimText);
                    setEditing(true);
                  }}
                >
                  Edit transcript
                </button>
                {transcript.editedVerbatim ? (
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => void revertEdits()}>
                    Revert to original verbatim
                  </button>
                ) : null}
              </>
            )}
            {transcript.editedVerbatim ? (
              <span className="badge badge-warning">Showing saved edits</span>
            ) : (
              <span className="badge badge-neutral">Original verbatim</span>
            )}
          </div>
        ) : null}

        {editing && tab === 'verbatim' ? (
          <textarea
            className="transcript"
            dir={dir}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={18}
            spellCheck={false}
          />
        ) : (
          <div className="transcript" dir={dir}>
            {shownText || (
              <span className="muted">
                {tab === 'clean'
                  ? 'No clean transcript yet. Run clean-up below; the verbatim text is never changed.'
                  : 'This transcript is empty.'}
              </span>
            )}
          </div>
        )}

        {tab === 'clean' ? (
          <div className="row" style={{ marginTop: '0.8rem' }}>
            <button className="btn" type="button" onClick={() => void runCleanup()} disabled={cleaning}>
              {cleaning ? 'Cleaning…' : cleanText ? 'Re-run clean-up' : 'Clean with Gemini'}
            </button>
            {cleaning && cleanProgress ? (
              <span className="muted small">
                Section {cleanProgress.done} of {cleanProgress.total}
              </span>
            ) : null}
            {!cleanupConfigured ? (
              <span className="muted small">Requires GEMINI_API_KEY on the Worker.</span>
            ) : null}
          </div>
        ) : null}
      </section>

      {transcript.mergeFlags.length > 0 ? (
        <section className="card">
          <div className="card-head">
            <h2>Joins that need review</h2>
            <span className="badge badge-warning">{transcript.mergeFlags.length}</span>
          </div>
          <p className="muted small">
            Both spans were kept at these joins. Check for repeated or missing speech before relying on
            the transcript.
          </p>
          <div className="flags">
            {transcript.mergeFlags.map((flag, index) => (
              <div key={`${flag.chunks[0]}-${flag.chunks[1]}-${index}`} className="flag">
                <strong>
                  Chunks {flag.chunks[0] + 1} → {flag.chunks[1] + 1}
                </strong>{' '}
                <span className="badge badge-warning">{flag.type.replaceAll('_', ' ')}</span>
                <div className="small">{flag.message}</div>
                <div className="muted small">
                  matched {flag.matchedTokens} tokens · confidence {Math.round(flag.score * 100)}%
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <p className="muted small">
        Verbatim text preserves the recognizer’s wording. Edits and clean-up are stored separately and
        never overwrite it.
      </p>
    </div>
  );
}
