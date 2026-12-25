const ALLOWED_ICE_SCHEME = /^(stun|stuns|turn|turns):/i;
const TURN_SCHEME = /^turns?:/i;
const METERED_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.metered\\.live$/i;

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

export async function generateVoiceTurnCredentials(domain, apiKey, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000
} = {}) {
  const cleanDomain = typeof domain === 'string' ? domain.trim().toLowerCase() : '';
  if (!METERED_DOMAIN_PATTERN.test(cleanDomain)
    || typeof apiKey !== 'string' || apiKey.trim().length < 8 || apiKey.length > 1024) {
    return {
      ok: false,
      status: 503,
      error: 'Voice relay is not configured. Add METERED_DOMAIN and METERED_TURN_API_KEY to the Portal server in Render.'
    };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 502, error: 'Portal could not contact the voice relay service.' };
  }

  const endpoint = new URL(`https://${cleanDomain}/api/v1/turn/credentials`);
  endpoint.searchParams.set('apiKey', apiKey);
  endpoint.searchParams.set('region', 'europe');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(20_000, timeoutMs)));
  timeout.unref?.();
  try {
    const response = await fetchImpl(endpoint.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });

    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: 502, error: 'Metered rejected the TURN credential API key. Check METERED_TURN_API_KEY in Render.' };
    }
    if (response.status === 429) {
      return { ok: false, status: 503, error: 'Metered rate-limited the request or the monthly relay allowance has been reached. Check the Metered usage page.' };
    }
    if (response.status === 400) {
      return { ok: false, status: 503, error: 'Metered could not provide TURN details. Check that the TURN credential and plan are active.' };
    }
    if (!response.ok) {
      return { ok: false, status: 502, error: 'Metered could not issue voice connection details.' };
    }

    const data = await response.json().catch(() => null);
    const iceServers = normalizeIceServers(Array.isArray(data) ? data : data?.iceServers);
    if (!iceServers) {
      return { ok: false, status: 502, error: 'Metered returned invalid connection details. Check the TURN credential in its dashboard.' };
    }
    return { ok: true, iceServers, expiresAt: null };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { ok: false, status: 504, error: 'Metered did not respond in time. Please try again.' };
    }
    return { ok: false, status: 502, error: 'Portal could not reach Metered. Please try again.' };
  } finally {
    clearTimeout(timeout);
  }
}
