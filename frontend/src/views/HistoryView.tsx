import { useCallback, useEffect, useState } from 'react';
import { PROVIDER_CAPABILITIES } from '@alt/shared';
import type { AppDatabase } from '../lib/db/database';
import { deleteJob } from '../lib/jobs/controller';
import type { TranscriptionJob } from '../lib/jobs/types';
import { formatBytes, formatDateTime } from '../lib/format';
import { EmptyState, JobStatusBadge, Notice } from '../components/ui';

export interface HistoryViewProps {
  db: AppDatabase;
  refreshKey: number;
  onOpenJob: (jobId: string) => void;
  onOpenTranscript: (jobId: string) => void;
  onChanged: () => void;
  onNewJob: () => void;
}

export function HistoryView({
  db,
  refreshKey,
  onOpenJob,
  onOpenTranscript,
  onChanged,
  onNewJob,
}: HistoryViewProps) {
  const [jobs, setJobs] = useState<TranscriptionJob[]>([]);
  const [transcripts, setTranscripts] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await db.listJobs();
    setJobs(list);
    const available = new Set<string>();
    for (const job of list) {
      const transcript = await db.getTranscript(job.id);
      if (transcript?.verbatim) available.add(job.id);
    }
    setTranscripts(available);
  }, [db]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const remove = async (job: TranscriptionJob) => {
    if (
      !window.confirm(
        `Delete “${job.source.name}” and all of its local data? This cannot be undone.`,
      )
    ) {
      return;
    }
    setBusyId(job.id);
    setError(null);
    try {
      await deleteJob(db, job.id);
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the job.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="page-grid" dir="auto">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Job history</h2>
            <p className="muted small">
              Stored only in this browser’s IndexedDB. Nothing is synced.
            </p>
          </div>
          <button className="btn btn-primary btn-sm" type="button" onClick={onNewJob}>
            New recording
          </button>
        </div>

        {error ? <Notice tone="error">{error}</Notice> : null}

        {jobs.length === 0 ? (
          <EmptyState title="No saved jobs">
            Jobs you create appear here and survive a reload.
          </EmptyState>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Recording</th>
                  <th>Created</th>
                  <th>Provider</th>
                  <th>Progress</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td>
                      <div className="job-title">{job.source.name}</div>
                      <div className="muted small">
                        {formatBytes(job.source.size)} ·{' '}
                        {Math.round(job.source.durationSeconds / 60)} min
                      </div>
                    </td>
                    <td className="small muted">{formatDateTime(job.createdAt)}</td>
                    <td className="small">{PROVIDER_CAPABILITIES[job.settings.provider].label}</td>
                    <td className="small">
                      {job.completedChunks}/{job.chunkCount}
                      {job.failedChunks ? ` · ${job.failedChunks} failed` : ''}
                    </td>
                    <td>
                      <JobStatusBadge status={job.status} />
                    </td>
                    <td>
                      <div className="row" style={{ gap: '0.3rem' }}>
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={() => onOpenJob(job.id)}
                        >
                          Open
                        </button>
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={() => onOpenTranscript(job.id)}
                          disabled={!transcripts.has(job.id)}
                        >
                          Transcript
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          type="button"
                          onClick={() => void remove(job)}
                          disabled={busyId === job.id}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
