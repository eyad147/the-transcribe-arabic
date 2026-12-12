import {
  DEFAULT_AI_SYSTEM_PROMPT,
  MAX_CHUNK_SECONDS,
  MAX_CLEAN_PROMPT_CHARS,
  MAX_OVERLAP_SECONDS,
  MIN_CHUNK_SECONDS,
} from '@alt/shared';
import type { AppDatabase } from '../db/database';
import { DEFAULT_SETTINGS, type AppSettings } from '../jobs/types';

const SETTINGS_KEY = 'app';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function clampChunkSeconds(value: number): number {
  return Math.min(MAX_CHUNK_SECONDS, Math.max(MIN_CHUNK_SECONDS, value));
}

/**
 * Clamps the overlap to MAX_OVERLAP_SECONDS and keeps it strictly smaller than
 * the (already clamped) chunk length via a deterministic adjustment.
 */
function clampOverlapSeconds(chunkSeconds: number, value: number): number {
  const overlap = Math.min(Math.max(value, 0), MAX_OVERLAP_SECONDS);
  const maxOverlap = Math.max(0, chunkSeconds - 1);
  return Math.min(overlap, maxOverlap);
}

/** Merges stored values over defaults, ignoring unknown/mistyped fields. */
export function mergeSettings(
  stored: unknown,
  fallback: AppSettings = DEFAULT_SETTINGS,
): AppSettings {
  if (!isRecord(stored)) return { ...fallback };
  const merged: AppSettings = { ...fallback };
  const apiBaseUrl = stored.apiBaseUrl;
  if (typeof apiBaseUrl === 'string' && apiBaseUrl.trim()) merged.apiBaseUrl = apiBaseUrl.trim();
  const chunkSeconds = stored.chunkSeconds;
  if (typeof chunkSeconds === 'number' && Number.isFinite(chunkSeconds)) {
    merged.chunkSeconds = clampChunkSeconds(chunkSeconds);
  }
  const overlapSeconds = stored.overlapSeconds;
  if (typeof overlapSeconds === 'number' && Number.isFinite(overlapSeconds)) {
    merged.overlapSeconds = clampOverlapSeconds(merged.chunkSeconds, overlapSeconds);
  }
  if (
    stored.audioProfile === 'mp3-48' ||
    stored.audioProfile === 'mp3-64' ||
    stored.audioProfile === 'flac-16k'
  ) {
    merged.audioProfile = stored.audioProfile;
  }
  if (stored.language === 'ar' || stored.language === 'en') merged.language = stored.language;
  if (stored.provider === 'cohere' || stored.provider === 'groq') merged.provider = stored.provider;
  const cleanPrompt = stored.cleanPrompt;
  // A blank/missing prompt is invalid: pre-existing users stored '' when it meant
  // "use the built-in prompt", so migrate them to the full default system prompt.
  merged.cleanPrompt =
    typeof cleanPrompt === 'string' && cleanPrompt.trim()
      ? cleanPrompt.trim().slice(0, MAX_CLEAN_PROMPT_CHARS)
      : DEFAULT_AI_SYSTEM_PROMPT;
  if (typeof stored.keepSourceCopy === 'boolean') merged.keepSourceCopy = stored.keepSourceCopy;
  if (stored.direction === 'auto' || stored.direction === 'rtl' || stored.direction === 'ltr') {
    merged.direction = stored.direction;
  }
  return merged;
}

export async function loadSettings(
  db: AppDatabase,
  buildTimeApiUrl?: string,
): Promise<AppSettings> {
  const fallback = buildTimeApiUrl?.trim()
    ? { ...DEFAULT_SETTINGS, apiBaseUrl: buildTimeApiUrl.trim() }
    : { ...DEFAULT_SETTINGS };
  const stored = await db.getSetting<unknown>(SETTINGS_KEY);
  return mergeSettings(stored, fallback);
}

export async function saveSettings(db: AppDatabase, settings: AppSettings): Promise<void> {
  await db.putSetting(SETTINGS_KEY, mergeSettings(settings));
}
