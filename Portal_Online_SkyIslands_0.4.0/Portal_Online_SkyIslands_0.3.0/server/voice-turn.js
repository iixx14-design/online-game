const ALLOWED_ICE_SCHEME = /^(stun|stuns|turn|turns):/i;
const TURN_SCHEME = /^turns?:/i;
const TURNIX_CREDENTIALS_URL = 'https://turnix.io/api/v1/credentials/ice';

function normalizeIceServers(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) return null;
  const normalized = [];
  let hasAuthenticatedTurn = false;

  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rawUrls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const urls = [...new Set(rawUrls.filter((url) =>
      typeof url === 'string' && url.length <= 512 && ALLOWED_ICE_SCHEME.test(url)
    ))];
    if (!urls.length) continue;

    const turnUrls = urls.filter((url) => TURN_SCHEME.test(url));
    if (turnUrls.length) {
      const username = typeof entry.username === 'string' && entry.username.length <= 512 ? entry.username : '';
      const credential = typeof entry.credential === 'string' && entry.credential.length <= 1024 ? entry.credential : '';
      if (!username || !credential) continue;
      hasAuthenticatedTurn = true;
      normalized.push({ urls, username, credential });
    } else {
      normalized.push({ urls });
    }
  }

  return hasAuthenticatedTurn ? normalized : null;
}

export async function generateVoiceTurnCredentials(apiToken, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
  ttlSeconds = 3600
} = {}) {
  if (typeof apiToken !== 'string' || apiToken.trim().length < 8 || apiToken.length > 4096) {
    return {
      ok: false,
      status: 503,
      error: 'Voice relay is not configured. Add TURNIX_API_TOKEN to the Portal server in Render.'
    };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 502, error: 'Portal could not contact the voice relay service.' };
  }

  const safeTtl = Number.isInteger(ttlSeconds) ? Math.max(300, Math.min(86_400, ttlSeconds)) : 3600;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(20_000, timeoutMs)));
  timeout.unref?.();
  try {
    const response = await fetchImpl(TURNIX_CREDENTIALS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ ttl: safeTtl }),
      signal: controller.signal
    });

    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: 502, error: 'Turnix rejected the API token. Check TURNIX_API_TOKEN in Render.' };
    }
    if (response.status === 429) {
      return {
        ok: false,
        status: 503,
        error: 'The Turnix free relay allowance may have been reached. Check usage in your Turnix dashboard; new relay credentials will be available when the allowance resets.'
      };
    }
    if (response.status === 422) {
      return { ok: false, status: 503, error: 'Turnix could not issue voice credentials for the current project or region.' };
    }
    if (!response.ok) {
      return { ok: false, status: 502, error: 'Turnix could not issue voice connection details.' };
    }

    const data = await response.json().catch(() => null);
    const iceServers = normalizeIceServers(data?.iceServers);
    if (!iceServers) {
      return { ok: false, status: 502, error: 'Turnix returned invalid connection details. Check the Turnix project and API token.' };
    }
    const expiresAt = typeof data?.expiresAt === 'string' && Number.isFinite(Date.parse(data.expiresAt))
      ? data.expiresAt
      : null;
    return { ok: true, iceServers, expiresAt };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { ok: false, status: 504, error: 'Turnix did not respond in time. Please try again.' };
    }
    return { ok: false, status: 502, error: 'Portal could not reach Turnix. Please try again.' };
  } finally {
    clearTimeout(timeout);
  }
}
