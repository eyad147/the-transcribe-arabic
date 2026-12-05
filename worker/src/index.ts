import type { HealthResponse } from '@alt/shared';

interface Env {
  COHERE_API_KEY?: string;
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  DEV_SESSION_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
  ALLOW_DEV_UPSTREAM?: string;
  UPSTREAM_BASE?: string;
}

const health: HealthResponse = {
  ok: true,
  service: 'arabic-lecture-transcriber',
  version: '0.0.0',
};

export default {
  async fetch(request: Request, _env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return new Response(JSON.stringify(health), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: false, error: { code: 'not_found' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  },
};
