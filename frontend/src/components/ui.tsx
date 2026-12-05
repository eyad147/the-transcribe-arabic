import type { ReactNode } from 'react';
import type { ChunkStatus, JobStatus } from '../lib/jobs/types';

const JOB_LABELS: Record<JobStatus, string> = {
  queued: 'Queued',
  processing: 'Processing',
  paused: 'Paused',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  'needs-review': 'Needs review',
};

const JOB_TONES: Record<JobStatus, string> = {
  queued: 'badge-neutral',
  processing: 'badge-accent',
  paused: 'badge-warning',
  completed: 'badge-success',
  failed: 'badge-danger',
  cancelled: 'badge-neutral',
  'needs-review': 'badge-warning',
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  return <span className={`badge ${JOB_TONES[status]}`}>{JOB_LABELS[status]}</span>;
}

const CHUNK_LABELS: Record<ChunkStatus, string> = {
  pending: 'Pending',
  processing: 'Processing',
  completed: 'Completed',
  failed: 'Failed',
  unknown: 'Check',
};

const CHUNK_TONES: Record<ChunkStatus, string> = {
  pending: 'badge-neutral',
  processing: 'badge-accent',
  completed: 'badge-success',
  failed: 'badge-danger',
  unknown: 'badge-warning',
};

export function ChunkStatusBadge({ status }: { status: ChunkStatus }) {
  return <span className={`badge ${CHUNK_TONES[status]}`}>{CHUNK_LABELS[status]}</span>;
}

export function ProgressBar({
  value,
  unknown = false,
  label = 'Job progress',
}: {
  value: number;
  unknown?: boolean;
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div
      className={`progress${unknown ? ' progress-unknown' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={unknown ? undefined : Math.round(clamped * 100)}
    >
      <span style={unknown ? undefined : { width: `${clamped * 100}%` }} />
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p>
        <strong>{title}</strong>
      </p>
      {children}
    </div>
  );
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'error' | 'success';
  children: ReactNode;
}) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}
