import { validateHttpsUrl } from './lib/http.mjs';

export const VALID_REGISTRATION_STATUSES = new Set([
  'open',
  'upcoming',
  'closed',
  'sold_out',
  'cancelled',
  'unknown',
]);

const GENERIC_CITIES = new Set(['', 'india', 'tbd', 'online']);
const GENERIC_ORGANIZERS = new Set([
  '',
  'aims member organizer',
  'aims official race calendar',
  'athletics federation of india',
  'indian triathlon federation',
  'cycling federation of india',
]);

export function normalizeText(val) {
  return String(val || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isValidDateString(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dayMatch) {
    const year = Number(dayMatch[1]);
    const month = Number(dayMatch[2]);
    const day = Number(dayMatch[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    return (
      probe.getUTCFullYear() === year &&
      probe.getUTCMonth() === month - 1 &&
      probe.getUTCDate() === day
    );
  }
  const parsed = Date.parse(trimmed);
  return !Number.isNaN(parsed);
}

/**
 * Mirrors C:\RunWars\mobile\src\services\indiaEventsService.ts getEventExpiryTimestampIst.
 */
export function getEventExpiryTimestampIst(dateStr) {
  const trimmed = String(dateStr || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return Date.parse(`${trimmed}T23:59:59.999+05:30`);
  }
  return Date.parse(trimmed);
}

/**
 * Mirrors C:\RunWars\mobile\src\services\indiaEventsService.ts getIstDateKey.
 */
export function getIstDateKey(dateStr) {
  const trimmed = String(dateStr || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return '';
  const istDate = new Date(ms + (5 * 60 + 30) * 60 * 1000);
  return `${istDate.getUTCFullYear()}-${String(istDate.getUTCMonth() + 1).padStart(2, '0')}-${String(istDate.getUTCDate()).padStart(2, '0')}`;
}

export function isEventExpired(event, nowMs = Date.now()) {
  const target = event?.endDate && isValidDateString(event.endDate) ? event.endDate : event?.date;
  const expiryMs = getEventExpiryTimestampIst(target);
  if (Number.isNaN(expiryMs)) return true;
  return expiryMs < nowMs;
}

/**
 * Conservative registration status normalization.
 * Unlike permissive display parsing, ingestion NEVER promotes vague words to 'open'
 * unless explicitly confirmed as 'open' (or 'cancelled'/'sold_out'/'closed'/'upcoming').
 */
export function normalizeRegistrationStatus(raw) {
  const val = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (VALID_REGISTRATION_STATUSES.has(val)) return val;
  if (val === 'canceled') return 'cancelled';
  if (val === 'soldout') return 'sold_out';
  return 'unknown';
}

function asCleanString(val, fallback = '') {
  return typeof val === 'string' ? val.replace(/\s+/g, ' ').trim() : fallback;
}

/**
 * Normalizes a raw event candidate (from adapter or manual-events.json) into the exact
 * mobile app schema. Returns null if required fields or HTTPS URLs are missing/invalid.
 */
export function normalizeEvent(raw, { nowIso = new Date().toISOString() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const id = asCleanString(raw.id);
  const name = asCleanString(raw.name);
  const dateRaw = asCleanString(raw.date);
  const sourceName = asCleanString(raw.sourceName);
  const lastVerifiedAtRaw = asCleanString(raw.lastVerifiedAt) || nowIso;

  if (!id || !name || !isValidDateString(dateRaw) || !sourceName || !isValidDateString(lastVerifiedAtRaw)) {
    return null;
  }

  const sourceUrl = validateHttpsUrl(raw.sourceUrl);
  const registrationUrl = validateHttpsUrl(raw.registrationUrl);
  if (!sourceUrl || !registrationUrl) {
    return null;
  }

  // Normalize full ISO date timestamps to IST YYYY-MM-DD for uniform catalog sorting & expiry
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : getIstDateKey(dateRaw);
  if (!isValidDateString(date)) return null;

  let endDate;
  const rawEndDate = asCleanString(raw.endDate);
  if (rawEndDate && isValidDateString(rawEndDate)) {
    const endKey = /^\d{4}-\d{2}-\d{2}$/.test(rawEndDate) ? rawEndDate : getIstDateKey(rawEndDate);
    if (isValidDateString(endKey) && endKey > date) {
      endDate = endKey;
    }
  }

  const isVirtual =
    typeof raw.isVirtual === 'boolean'
      ? raw.isVirtual
      : /\bvirtual\b/i.test(`${raw.category || ''} ${raw.city || ''} ${raw.venue || ''}`);

  const city = asCleanString(raw.city) || (isVirtual ? 'Online' : 'India');
  const state = asCleanString(raw.state);
  const venue = asCleanString(raw.venue) || (isVirtual ? 'Virtual / Anywhere' : '');
  const category = asCleanString(raw.category, 'Fitness Event');
  const organizer = asCleanString(raw.organizer) || sourceName;
  const description =
    asCleanString(raw.description) || `${name} listed by ${sourceName}. Verify details on the official website.`;
  const distance = asCleanString(
    Array.isArray(raw.distance) ? raw.distance.filter(Boolean).join(', ') : raw.distance
  );
  const registrationFee =
    typeof raw.registrationFee === 'number' && Number.isFinite(raw.registrationFee)
      ? raw.registrationFee === 0
        ? 'Free'
        : `₹${raw.registrationFee.toLocaleString('en-IN')}`
      : asCleanString(raw.registrationFee);
  const imageUrl = raw.imageUrl ? validateHttpsUrl(raw.imageUrl) || '' : '';
  const registrationStatus = normalizeRegistrationStatus(raw.registrationStatus);

  const normalized = {
    id,
    name,
    category,
    description,
    date,
    ...(endDate ? { endDate } : {}),
    city,
    state,
    venue,
    distance,
    registrationFee,
    registrationStatus,
    organizer,
    sourceName,
    sourceUrl,
    registrationUrl,
    imageUrl,
    lastVerifiedAt: lastVerifiedAtRaw,
    ...(typeof raw.featured === 'boolean' ? { featured: raw.featured } : {}),
    ...(typeof raw.trending === 'boolean' ? { trending: raw.trending } : {}),
    isVirtual,
  };

  // Attach internal merge metadata as non-enumerable properties so JSON.stringify omits them cleanly
  Object.defineProperty(normalized, '_manual', {
    value: Boolean(raw._manual),
    enumerable: false,
  });
  Object.defineProperty(normalized, '_priority', {
    value: typeof raw._priority === 'number' ? raw._priority : raw._manual ? 1000 : 50,
    enumerable: false,
  });

  return normalized;
}

function isUrlDifferentFromSource(event) {
  return Boolean(event.registrationUrl && event.sourceUrl && event.registrationUrl !== event.sourceUrl);
}

/**
 * Primary dedup key matching prompt requirement (name + date + city + organizer)
 * and secondary app-aligned key (name + date + city) so the mobile app never receives duplicates.
 */
export function buildFullDedupKey(event) {
  return `${normalizeText(event.name)}|${getIstDateKey(event.date)}|${normalizeText(event.city)}|${normalizeText(event.organizer)}`;
}

export function buildAppDedupKey(event) {
  return `${normalizeText(event.name)}|${getIstDateKey(event.date)}|${normalizeText(event.city)}`;
}

function mergeTwoEvents(a, b) {
  const aManual = Boolean(a._manual);
  const bManual = Boolean(b._manual);
  const aPriority = aManual ? 1000 : (a._priority ?? 50);
  const bPriority = bManual ? 1000 : (b._priority ?? 50);

  const primary = bPriority > aPriority ? b : a;
  const secondary = primary === a ? b : a;

  // Prefer a dedicated official registration URL over a generic source calendar URL
  let registrationUrl = primary.registrationUrl;
  if (!isUrlDifferentFromSource(primary) && isUrlDifferentFromSource(secondary)) {
    registrationUrl = secondary.registrationUrl;
  }

  // Merge factual fields without inventing or losing richer non-generic details
  const city = !GENERIC_CITIES.has(normalizeText(primary.city))
    ? primary.city
    : !GENERIC_CITIES.has(normalizeText(secondary.city))
      ? secondary.city
      : primary.city;

  const organizer = !GENERIC_ORGANIZERS.has(normalizeText(primary.organizer))
    ? primary.organizer
    : !GENERIC_ORGANIZERS.has(normalizeText(secondary.organizer))
      ? secondary.organizer
      : primary.organizer;

  // Preserve confirmed cancellation unless a higher-priority MANUAL override explicitly changed it
  let registrationStatus = primary.registrationStatus;
  if (
    !primary._manual &&
    (primary.registrationStatus === 'unknown' || primary.registrationStatus === 'upcoming')
  ) {
    if (secondary.registrationStatus === 'cancelled') {
      registrationStatus = 'cancelled';
    } else if (
      secondary.registrationStatus === 'open' ||
      secondary.registrationStatus === 'closed' ||
      secondary.registrationStatus === 'sold_out'
    ) {
      registrationStatus = secondary.registrationStatus;
    }
  }

  const verifiedA = Date.parse(a.lastVerifiedAt) || 0;
  const verifiedB = Date.parse(b.lastVerifiedAt) || 0;
  const lastVerifiedAt = verifiedB > verifiedA ? b.lastVerifiedAt : a.lastVerifiedAt;

  const merged = {
    id: primary.id,
    name: primary.name,
    category: primary.category || secondary.category,
    description: primary.description || secondary.description,
    date: primary.date,
    ...(primary.endDate || secondary.endDate ? { endDate: primary.endDate || secondary.endDate } : {}),
    city,
    state: primary.state || secondary.state,
    venue: primary.venue || secondary.venue,
    distance: primary.distance || secondary.distance,
    registrationFee: primary.registrationFee || secondary.registrationFee,
    registrationStatus,
    organizer,
    sourceName: primary.sourceName,
    sourceUrl: primary.sourceUrl,
    registrationUrl,
    imageUrl: primary.imageUrl || secondary.imageUrl,
    lastVerifiedAt,
    ...(typeof (primary.featured ?? secondary.featured) === 'boolean'
      ? { featured: primary.featured ?? secondary.featured }
      : {}),
    ...(typeof (primary.trending ?? secondary.trending) === 'boolean'
      ? { trending: primary.trending ?? secondary.trending }
      : {}),
    isVirtual: Boolean(primary.isVirtual || secondary.isVirtual),
  };

  Object.defineProperty(merged, '_manual', {
    value: aManual || bManual,
    enumerable: false,
  });
  Object.defineProperty(merged, '_priority', {
    value: Math.max(aPriority, bPriority),
    enumerable: false,
  });

  return merged;
}

/**
 * Deduplicates and merges events across sources and manual overrides.
 */
export function deduplicateAndMergeEvents(events) {
  // Pass 1: exact (name + date + city + organizer)
  const fullMap = new Map();
  for (const ev of events) {
    const key = buildFullDedupKey(ev);
    const existing = fullMap.get(key);
    fullMap.set(key, existing ? mergeTwoEvents(existing, ev) : ev);
  }

  // Pass 2: align with mobile app dedup key (name + date + city) so zero duplicates slip through
  const appMap = new Map();
  for (const ev of fullMap.values()) {
    const key = buildAppDedupKey(ev);
    const existing = appMap.get(key);
    appMap.set(key, existing ? mergeTwoEvents(existing, ev) : ev);
  }

  // Pass 3: sort chronologically by IST date, then id
  return Array.from(appMap.values()).sort((a, b) => {
    const aMs = getEventExpiryTimestampIst(a.date);
    const bMs = getEventExpiryTimestampIst(b.date);
    if (aMs !== bMs) return aMs - bMs;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}

/**
 * Strips volatile timestamps so we can tell if actual event data changed.
 */
export function eventContentFingerprint(event) {
  const { lastVerifiedAt: _ignored, ...rest } = event;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

/**
 * Preserves existing `lastVerifiedAt` for unchanged events to avoid noisy no-op commits.
 */
export function reconcileTimestamps(nextEvents, previousEvents, nowIso) {
  const prevById = new Map();
  for (const ev of previousEvents || []) {
    if (ev && ev.id) prevById.set(ev.id, ev);
  }

  let hasDataChange = nextEvents.length !== (previousEvents || []).length;
  const reconciled = nextEvents.map((ev) => {
    const prev = prevById.get(ev.id);
    if (prev && eventContentFingerprint(prev) === eventContentFingerprint(ev)) {
      return { ...ev, lastVerifiedAt: prev.lastVerifiedAt };
    }
    hasDataChange = true;
    return { ...ev, lastVerifiedAt: nowIso };
  });

  if (!hasDataChange && Array.isArray(previousEvents)) {
    const nextIds = new Set(reconciled.map((e) => e.id));
    for (const prev of previousEvents) {
      if (!nextIds.has(prev.id)) {
        hasDataChange = true;
        break;
      }
    }
  }

  return { events: reconciled, hasDataChange };
}

export function buildCatalog({
  automatedEvents = [],
  manualEvents = [],
  previousCatalog = null,
  nowMs = Date.now(),
  nowIso = new Date(nowMs).toISOString(),
  version = 1,
}) {
  const normalizedManual = manualEvents
    .map((raw) => normalizeEvent({ ...raw, _manual: true, _priority: 1000 }, { nowIso }))
    .filter(Boolean);

  const normalizedAuto = automatedEvents
    .map((raw) => normalizeEvent(raw, { nowIso }))
    .filter(Boolean);

  const combined = deduplicateAndMergeEvents([...normalizedAuto, ...normalizedManual]);
  const active = combined.filter((ev) => !isEventExpired(ev, nowMs));

  const prevEvents = Array.isArray(previousCatalog?.events) ? previousCatalog.events : [];
  const { events, hasDataChange } = reconcileTimestamps(active, prevEvents, nowIso);

  const updatedAt = hasDataChange
    ? nowIso
    : previousCatalog?.updatedAt || nowIso;

  return {
    catalog: {
      version: previousCatalog?.version ?? version,
      updatedAt,
      events,
    },
    stats: {
      manualInput: manualEvents.length,
      manualValid: normalizedManual.length,
      automatedInput: automatedEvents.length,
      automatedValid: normalizedAuto.length,
      mergedActive: events.length,
      droppedExpired: combined.length - active.length,
      hasDataChange,
    },
  };
}
