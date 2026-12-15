import { fetchText, verifyOrganizerHttpsUrl, validateHttpsUrl } from '../lib/http.mjs';
import { parseIcsCalendar } from '../lib/ics-parser.mjs';
import { resolveIndianLocation } from '../lib/locations.mjs';

const PUBLIC_ORG_KEYWORDS =
  /\b(academy|foundation|society|trust|association|club|board|council|federation|international|procam|sports|runners|marathon|events|entertainment|pvt|ltd|llp|limited|centre|center|institute|university|college|running|athletics)\b/i;

const STREET_OR_PII_RE =
  /(@|https?:\/\/|www\.|\+?\d{5,}|\b(tel|email|phone|mobile|facebook|instagram|twitter|road|rd\.?|street|st\.?|apt|apartment|floor|flr|block|flat|shop|opp\.?|opposite|near|sector|pocket|unit|no\.?|marg|highway|nagar|colony|plaza|mansion|complex|building|court|heights|park|maharashtra|karnataka|gujarat|rajasthan|bengal|uttarakhand|ladakh|delhi|mumbai|kolkata|bengaluru|jaipur|hyderabad|indore|pune|chennai|vadodara|ahmedabad)\b)/i;

/**
 * Extracts a public organization name (never personal race director names, phones, emails, or street addresses)
 * from an AIMS VEVENT description block.
 */
function extractPublicOrganization(description, eventName) {
  const lines = String(description || '')
    .split('\n')
    .map((l) => l.replace(/^c\/o\s+/i, '').trim())
    .filter(Boolean);

  for (const line of lines) {
    if (line.length < 4 || line.length > 90) continue;
    if (/^(race director|information believed|please confirm)/i.test(line)) continue;
    if (STREET_OR_PII_RE.test(line)) continue;
    if (PUBLIC_ORG_KEYWORDS.test(line)) {
      if (line.toLowerCase() === String(eventName || '').toLowerCase()) continue;
      // Exclude trailing ", ..." fragments
      if (/[;:]/.test(line)) continue;
      return line.replace(/,\s*$/, '').trim();
    }
  }
  return 'AIMS Member Organizer';
}

function classifyRoadRace(name) {
  const low = String(name || '').toLowerCase();
  let category = 'Road Race';
  if (/\bultra\b/.test(low)) category = 'Ultra Marathon';
  else if (/\bhalf marathon\b/.test(low)) category = 'Half Marathon';
  else if (/\bmarathon\b/.test(low)) category = 'Marathon';

  let distance = '';
  const distMatch = /\b(\d+(?:\.\d+)?)\s*(km|k)\b/i.exec(name);
  if (distMatch) {
    distance = `${distMatch[1]}K`;
  } else if (/\bhalf marathon\b/i.test(name)) {
    distance = 'Half Marathon';
  }
  return { category, distance };
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function fetchAimsEvents(source, options = {}) {
  const icsText = await fetchText(source.url, {
    accept: 'text/calendar, text/plain;q=0.9',
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });

  if (!icsText || !icsText.includes('BEGIN:VCALENDAR')) {
    throw new Error('AIMS feed did not return a valid VCALENDAR payload.');
  }

  const parsedEvents = parseIcsCalendar(icsText);
  const indiaEvents = parsedEvents.filter(
    (ev) => ev.startDate && ev.summary && /\bindia\b/i.test(ev.location || '')
  );

  // Filter out obviously old entries before making HTTPS probe requests to keep traffic minimal
  const nowMs = options.nowMs ?? Date.now();
  const activeIndiaEvents = indiaEvents.filter((ev) => {
    const endKey = ev.endDate || ev.startDate;
    const expiryMs = Date.parse(`${endKey}T23:59:59.999+05:30`);
    return !Number.isNaN(expiryMs) && expiryMs >= nowMs;
  });

  const safeDetailsUrl =
    validateHttpsUrl(source.detailsUrl) || 'https://aims-worldrunning.org/calendar.html';

  const shouldVerifyHttps =
    source.verifyOrganizerHttps !== false && options.verifyOrganizerHttps !== false;

  // Deduplicate organizer URL checks within this run so repeated annual editions don't hit the same host twice
  const verifiedUrlCache = new Map();
  const resolveUrl = async (rawUrl) => {
    const key = String(rawUrl || '').trim().toLowerCase();
    if (!key) return null;
    if (verifiedUrlCache.has(key)) return verifiedUrlCache.get(key);
    const verified = await verifyOrganizerHttpsUrl(rawUrl, { fetchImpl: options.fetchImpl });
    verifiedUrlCache.set(key, verified);
    return verified;
  };

  if (shouldVerifyHttps) {
    const uniqueRawUrls = Array.from(
      new Set(activeIndiaEvents.map((ev) => String(ev.url || '').trim()).filter(Boolean))
    );
    await mapWithConcurrency(uniqueRawUrls, 4, async (raw) => resolveUrl(raw));
  }

  const normalized = [];
  for (const ev of activeIndiaEvents) {
    const { city, state } = resolveIndianLocation({ location: ev.location, title: ev.summary });
    const { category, distance } = classifyRoadRace(ev.summary);
    const organizer = extractPublicOrganization(ev.description, ev.summary);
    const rawIdSuffix = String(ev.uid || '')
      .replace(/^aims-worldrunning\.org-/i, '')
      .replace(/[^a-zA-Z0-9_-]/g, '');
    const id = rawIdSuffix ? `aims-${rawIdSuffix}` : `aims-${ev.startDate}-${ev.summary.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;

    const verifiedOrgUrl = shouldVerifyHttps
      ? verifiedUrlCache.get(String(ev.url || '').trim().toLowerCase()) || null
      : validateHttpsUrl(ev.url);

    const registrationUrl = verifiedOrgUrl || safeDetailsUrl;
    const isCancelled = ev.status === 'CANCELLED';

    const locationLabel = state && state.toLowerCase() !== city.toLowerCase() ? `${city}, ${state}` : city;
    const description = isCancelled
      ? `Cancelled: ${ev.summary} (${locationLabel}), as marked in the official AIMS race calendar.`
      : `AIMS-listed ${category.toLowerCase()} in ${locationLabel}. Confirm distances, fees, and registration opening dates on the official website.`;

    normalized.push({
      id,
      name: ev.summary,
      category,
      description,
      date: ev.startDate,
      ...(ev.endDate ? { endDate: ev.endDate } : {}),
      city,
      state,
      venue: '',
      distance,
      registrationFee: '',
      // AIMS iCalendar does not expose registration open/closed status.
      registrationStatus: isCancelled ? 'cancelled' : 'unknown',
      organizer,
      sourceName: source.name,
      sourceUrl: safeDetailsUrl,
      registrationUrl,
      imageUrl: '',
      isVirtual: false,
      _sourceId: source.id,
      _priority: source.priority ?? 90,
      _rawUrlPresent: Boolean(ev.url),
      _organizerUrlVerified: Boolean(verifiedOrgUrl),
    });
  }

  return {
    fetchedCount: indiaEvents.length,
    activeCount: activeIndiaEvents.length,
    events: normalized,
  };
}
