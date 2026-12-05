import type { Env } from './env';
import { handleRequest } from './router';

/**
 * The only export in the Worker entry point is the default handler object.
 * workerd rejects module exports that are not functions or handlers (learned
 * from the Phase 0 boot failure), so all other modules stay import-only.
 */
export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
