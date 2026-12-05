export * from './constants';
export * from './errors';
export * from './api';

/**
 * Version reported by `/api/health`. Kept in the shared package so the Worker
 * and any client display always agree.
 */
export const APP_VERSION = '0.1.0';
