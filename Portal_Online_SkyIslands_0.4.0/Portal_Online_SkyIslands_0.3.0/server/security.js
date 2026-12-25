const DEFAULT_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https:",
  "connect-src 'self' https: wss:",
  "manifest-src 'self'",
  "worker-src 'self'"
].join('; ');

export function applySecurityHeaders(response, env = process.env) {
  const headers = {
    'content-security-policy': env.NODE_ENV === 'production'
      ? `${DEFAULT_CSP}; upgrade-insecure-requests`
      : DEFAULT_CSP,
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'origin-agent-cluster': '?1',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'x-permitted-cross-domain-policies': 'none',
    'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=()'
  };
  if (env.NODE_ENV === 'production') {
    headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  }
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
}

function normalizedOrigin(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isAllowedWebSocketOrigin(request, env = process.env) {
  const origin = request.headers.origin;
  if (typeof origin !== 'string' || !origin.trim()) return env.NODE_ENV !== 'production';
  const parsedOrigin = normalizedOrigin(origin);
  if (!parsedOrigin) return false;

  if (env.NODE_ENV === 'production' && !parsedOrigin.startsWith('https://')) return false;

  const allowedOrigins = String(env.PORTAL_ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => normalizedOrigin(value.trim()))
    .filter(Boolean);
  if (allowedOrigins.includes(parsedOrigin)) return true;

  const requestHost = String(request.headers.host || '').trim().toLowerCase();
  if (!requestHost) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === requestHost;
  } catch {
    return false;
  }
}
