import type { AppDatabase } from '../db/database';
import { DEFAULT_SETTINGS, type AppSettings } from '../jobs/types';

const SETTINGS_KEY = 'app';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Merges stored values over defaults, ignoring unknown/mistyped fields. */
export function mergeSettings(stored: unknown, fallback: AppSettings = DEFAULT_SETTINGS): AppSettings {
  if (!isRecord(stored)) return { ...fallback };
  const merged: AppSettings = { ...fallback };
  const apiBaseUrl = stored.apiBaseUrl;
  if (typeof apiBaseUrl === 'string' && apiBaseUrl.trim()) merged.apiBaseUrl = apiBaseUrl.trim();
  const chunkSeconds = stored.chunkSeconds;
  if (typeof chunkSeconds === 'number' && Number.isFinite(chunkSeconds)) merged.chunkSeconds = chunkSeconds;
  const overlapSeconds = stored.overlapSeconds;
  if (typeof overlapSeconds === 'number' && Number.isFinite(overlapSeconds)) {
    merged.overlapSeconds = overlapSeconds;
  }
  if (stored.audioProfile === 'mp3-48' || stored.audioProfile === 'mp3-64' || stored.audioProfile === 'flac-16k') {
    merged.audioProfile = stored.audioProfile;
  }
  if (stored.language === 'ar' || stored.language === 'en') merged.language = stored.language;
  if (stored.provider === 'cohere' || stored.provider === 'groq') merged.provider = stored.provider;
  if (typeof stored.keepSourceCopy === 'boolean') merged.keepSourceCopy = stored.keepSourceCopy;
  if (stored.direction === 'auto' || stored.direction === 'rtl' || stored.direction === 'ltr') {
    merged.direction = stored.direction;
  }
  return merged;
}

export async function loadSettings(db: AppDatabase, buildTimeApiUrl?: string): Promise<AppSettings> {
  const fallback = buildTimeApiUrl?.trim()
    ? { ...DEFAULT_SETTINGS, apiBaseUrl: buildTimeApiUrl.trim() }
    : { ...DEFAULT_SETTINGS };
  const stored = await db.getSetting<unknown>(SETTINGS_KEY);
  return mergeSettings(stored, fallback);
}

export async function saveSettings(db: AppDatabase, settings: AppSettings): Promise<void> {
  await db.putSetting(SETTINGS_KEY, settings);
}
