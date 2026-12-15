export const DEFAULT_USER_AGENT =
  'RunWarsIndiaEvents/1.0 (+https://github.com/mohit546536/RunWars-India-Events)';

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_RETRIES = 2;

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Validates that a URL is a clean absolute HTTPS URL without credentials or control chars.
 * Mirrors C:\RunWars\mobile\src\services\indiaEventsService.ts validateHttpsUrl.
 */
export function validateHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
  if (parsed.username || parsed.password) return null;

  return parsed.toString();
}

/**
 * Polite HTTP fetch with identifying User-Agent, timeout, and exponential-backoff retries
 * for transient network failures, 408, 429, and 5xx errors only (never retries 403/404).
 */
export async function fetchWithRetry(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? DEFAULT_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? 700;
  const accept = options.accept ?? '*/*';
  const method = options.method ?? 'GET';

  const safeUrl = validateHttpsUrl(url);
  if (!safeUrl) {
    throw new Error(`Refusing non-HTTPS or invalid URL: ${String(url)}`);
  }

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetchImpl(safeUrl, {
        method,
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': options.userAgent ?? DEFAULT_USER_AGENT,
          Accept: accept,
          ...(options.headers ?? {}),
        },
      });

      if (!response.ok) {
        if (isRetryableStatus(response.status) && attempt < retries) {
          await sleep(baseDelayMs * Math.pow(2, attempt));
          continue;
        }
        const err = new Error(`HTTP ${response.status} from ${safeUrl}`);
        err.status = response.status;
        throw err;
      }

      return response;
    } catch (error) {
      lastError = error;
      if (error && typeof error.status === 'number' && !isRetryableStatus(error.status)) {
        throw error;
      }
      if (attempt < retries) {
        await sleep(baseDelayMs * Math.pow(2, attempt));
        continue;
      }
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${safeUrl}`);
}

export async function fetchText(url, options = {}) {
  const res = await fetchWithRetry(url, {
    accept: options.accept ?? 'text/plain, text/html, text/calendar;q=0.9, */*;q=0.5',
    ...options,
  });
  return res.text();
}

export async function fetchJson(url, options = {}) {
  const res = await fetchWithRetry(url, {
    accept: 'application/json',
    ...options,
  });
  return res.json();
}

/**
 * Converts a raw URL string (including bare domain like "www.example.in" or "http://...")
 * into a candidate HTTPS URL string without claiming it works yet.
 */
export function toCandidateHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  let candidate = rawUrl.trim();
  if (!candidate) return null;
  // Strip accidental trailing punctuation from calendar feeds
  candidate = candidate.replace(/[),;]+$/, '');

  if (/^https:\/\//i.test(candidate)) {
    return validateHttpsUrl(candidate);
  }
  if (/^http:\/\//i.test(candidate)) {
    return validateHttpsUrl(`https://${candidate.slice(7)}`);
  }
  if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/.*)?$/.test(candidate)) {
    return validateHttpsUrl(`https://${candidate}`);
  }
  return null;
}

/**
 * Verifies whether a candidate organizer URL actually supports HTTPS and responds cleanly.
 * Returns the final validated HTTPS URL (never follows to http://), or null if unreachable/invalid.
 */
export async function verifyOrganizerHttpsUrl(rawUrl, options = {}) {
  const candidate = toCandidateHttpsUrl(rawUrl);
  if (!candidate) return null;

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6_000;
  const headers = { 'User-Agent': options.userAgent ?? DEFAULT_USER_AGENT };

  const tryMethod = async (method) => {
    const res = await fetchImpl(candidate, {
      method,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
    });
    // Cancel body immediately if GET so we don't download full pages
    if (res.body && typeof res.body.cancel === 'function') {
      try {
        await res.body.cancel();
      } catch {
        // Ignore cancel failure
      }
    }
    return res;
  };

  try {
    let res = await tryMethod('HEAD');
    // Some servers return 405/403/400 on HEAD while serving GET properly
    if (res.status === 405 || res.status === 403 || res.status === 400 || res.status === 501) {
      res = await tryMethod('GET');
    }
    if (res.status >= 200 && res.status < 400) {
      return validateHttpsUrl(res.url || candidate);
    }
    return null;
  } catch {
    return null;
  }
}
