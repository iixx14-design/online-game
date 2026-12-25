const TURNIX_CREDENTIALS_URL = 'https://turnix.io/api/v1/credentials/ice';
const ALLOWED_ICE_SCHEME = /^(stun|stuns|turn|turns):/i;
const TURN_SCHEME = /^turns?:/i;

function normalizeIceServers(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) return null;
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
  timeoutMs = 10_000
} = {}) {
  if (typeof apiToken !== 'string' || apiToken.trim().length < 8 || apiToken.length > 1024) {
    return {
      ok: false,
      status: 503,
      error: 'Voice relay is not configured yet. An admin must add TURNIX_API_TOKEN to the Portal server.'
    };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 502, error: 'Portal could not contact the voice relay service.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(20_000, timeoutMs)));
  timeout.unref?.();
  try {
    const response = await fetchImpl(TURNIX_CREDENTIALS_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ttl: 3600, room: 'portal-admin-voice-lounge' }),
      signal: controller.signal
    });

    if (response.status === 401) {
      return { ok: false, status: 502, error: 'The voice relay server rejected its API token. Check TURNIX_API_TOKEN in Render.' };
    }
    if (response.status === 429) {
      return { ok: false, status: 503, error: 'The free voice relay monthly limit has been reached. Try again after it resets.' };
    }
    if (!response.ok) {
      return { ok: false, status: 502, error: 'The voice relay service could not issue connection credentials.' };
    }

    const data = await response.json().catch(() => null);
    const iceServers = normalizeIceServers(data?.iceServers);
    if (!iceServers) {
      return { ok: false, status: 502, error: 'The voice relay service returned invalid connection details.' };
    }
    const expiresAt = typeof data.expiresAt === 'string' && Number.isFinite(Date.parse(data.expiresAt))
      ? data.expiresAt
      : null;
    return { ok: true, iceServers, expiresAt };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { ok: false, status: 504, error: 'The voice relay service timed out. Please try again.' };
    }
    return { ok: false, status: 502, error: 'Portal could not reach the voice relay service. Please try again.' };
  } finally {
    clearTimeout(timeout);
  }
}
