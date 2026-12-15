import { fetchText, sleep, validateHttpsUrl } from '../lib/http.mjs';
import {
  decodeHtmlEntities,
  parseFlexibleDateRange,
  parseFlexibleDateToYmd,
  stripHtmlToText,
} from '../lib/html-utils.mjs';
import { resolveIndianLocation } from '../lib/locations.mjs';

const MAX_DETAIL_PAGES = 20;
const ITF_ORIGIN = 'https://www.triathlonindia.com';

function classifyItfCategory(title) {
  const low = String(title || '').toLowerCase();
  if (/aquathlon/.test(low)) return 'Aquathlon';
  if (/duathlon/.test(low)) return 'Duathlon';
  return 'Triathlon';
}

function extractDefinitionValue(html, labelRegex) {
  const re = new RegExp(
    `<dt[^>]*>[\\s\\S]*?${labelRegex.source}[\\s\\S]*?<\\/dt>\\s*<dd[^>]*>([\\s\\S]*?)<\\/dd>`,
    'i'
  );
  const m = re.exec(html);
  if (!m) return '';
  return stripHtmlToText(m[1]);
}

function getTodayIstDateKey(nowMs) {
  const ist = new Date(nowMs + (5 * 60 + 30) * 60 * 1000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Parses public SSR HTML from https://www.triathlonindia.com/events/event-calendar
 * Strictly obeys robots.txt: NEVER calls /itf-api/*, NEVER copies /itf-api/uploads/* images,
 * and never copies copyrighted overview prose or contact phone numbers.
 */
export function parseItfCalendarHtml(html) {
  const cards = [];
  const seenSlugs = new Set();
  const anchorRe = /<a\b[^>]*href="(\/event\/[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(String(html || ''))) !== null) {
    const relPath = m[1];
    const slug = relPath.replace(/^\/event\//, '');
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);

    const inner = m[2];
    const titleMatch = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(inner);
    const title = titleMatch ? stripHtmlToText(titleMatch[1]) : '';
    const subMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(inner);
    const subLine = subMatch ? stripHtmlToText(subMatch[1]) : '';
    const badgeText = (inner.match(/<span[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const badge = stripHtmlToText(badgeText);

    const [datePart = '', ...venueParts] = subLine.split('·');
    const { date, endDate } = parseFlexibleDateRange(datePart);
    const venue = venueParts.join(' · ').trim();

    if (!title || !date) continue;

    cards.push({
      slug,
      url: `${ITF_ORIGIN}${relPath}`,
      title: decodeHtmlEntities(title).trim(),
      date,
      endDate,
      venue,
      badge,
    });
  }
  return cards;
}

export function parseItfEventDetailHtml(html) {
  const datesRaw = extractDefinitionValue(html, /Dates/i);
  const closingRaw = extractDefinitionValue(html, /Registration closing date/i);
  const venueRaw = extractDefinitionValue(html, /Venue/i);
  const hostRaw = extractDefinitionValue(html, /Host/i);

  const { date, endDate } = parseFlexibleDateRange(datesRaw);
  const closingDate = parseFlexibleDateToYmd(closingRaw);

  // Extract explicit state suffix if formatted as "Venue Name · Tamil Nadu"
  const venueParts = venueRaw.split('·').map((p) => p.trim()).filter(Boolean);
  const stateHint = venueParts.length >= 2 ? venueParts[venueParts.length - 1] : '';
  const venue = venueParts.length >= 2 ? venueParts.slice(0, -1).join(', ') : venueRaw;

  const hasRegisterButton = /<(?:a|button)[^>]*>\s*Register\s*<\/(?:a|button)>/i.test(html);
  const hasCancelledBadge = /\b(cancelled|canceled)\b/i.test(
    (html.match(/<span[^>]*>[\s\S]{0,40}?(?:cancelled|canceled)[\s\S]{0,40}?<\/span>/i) || [''])[0]
  );
  const hasSoldOutBadge = /\bsold\s*out\b/i.test(
    (html.match(/<span[^>]*>[\s\S]{0,40}?sold\s*out[\s\S]{0,40}?<\/span>/i) || [''])[0]
  );
  const hasClosedBadge = /\b(?:registration\s*)?closed\b/i.test(
    (html.match(/<span[^>]*>[\s\S]{0,40}?(?:registration\s*)?closed[\s\S]{0,40}?<\/span>/i) || [''])[0]
  );

  return {
    date,
    endDate,
    closingDate,
    venue,
    stateHint,
    host: hostRaw,
    hasRegisterButton,
    hasCancelledBadge,
    hasSoldOutBadge,
    hasClosedBadge,
  };
}

export async function fetchItfEvents(source, options = {}) {
  const calendarUrl =
    validateHttpsUrl(source.url) || `${ITF_ORIGIN}/events/event-calendar`;
  const calendarHtml = await fetchText(calendarUrl, {
    accept: 'text/html',
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });

  const cards = parseItfCalendarHtml(calendarHtml).slice(0, MAX_DETAIL_PAGES);
  const nowMs = options.nowMs ?? Date.now();
  const todayIst = getTodayIstDateKey(nowMs);
  const events = [];

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    // Never fetch /itf-api/* paths
    const safeEventUrl = validateHttpsUrl(card.url);
    if (!safeEventUrl || safeEventUrl.includes('/itf-api')) continue;

    let detail = null;
    if (options.fetchDetails !== false) {
      if (i > 0 && (options.politeDelayMs ?? 450) > 0) {
        await sleep(options.politeDelayMs ?? 450);
      }
      try {
        const detailHtml = await fetchText(safeEventUrl, {
          accept: 'text/html',
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
        });
        detail = parseItfEventDetailHtml(detailHtml);
      } catch {
        detail = null;
      }
    }

    const date = detail?.date || card.date;
    const endDate = detail?.endDate || card.endDate;
    const venue = detail?.venue || card.venue;
    const { city, state } = resolveIndianLocation({
      location: venue,
      title: card.title,
      stateHint: detail?.stateHint || '',
    });

    const isCancelled =
      Boolean(detail?.hasCancelledBadge) || /\b(cancelled|canceled)\b/i.test(card.badge);

    // Conservative registration status: mark 'open' ONLY when official page confirms
    // active Register button/badge AND a non-past closing date.
    let registrationStatus = 'unknown';
    if (isCancelled) {
      registrationStatus = 'cancelled';
    } else if (detail?.hasSoldOutBadge || /\bsold\s*out\b/i.test(card.badge)) {
      registrationStatus = 'sold_out';
    } else if (detail?.hasClosedBadge || /\bclosed\b/i.test(card.badge)) {
      registrationStatus = 'closed';
    } else if (detail?.closingDate && detail.closingDate < todayIst) {
      registrationStatus = 'closed';
    } else if (
      (detail?.hasRegisterButton || /^register$/i.test(card.badge)) &&
      detail?.closingDate &&
      detail.closingDate >= todayIst
    ) {
      registrationStatus = 'open';
    }

    const category = classifyItfCategory(card.title);
    const organizer = detail?.host || 'Indian Triathlon Federation';
    const closingNote = detail?.closingDate ? ` Listed closing date: ${detail.closingDate}.` : '';
    const locationLabel = state ? `${city}, ${state}` : city;

    events.push({
      id: `itf-${card.slug}`,
      name: card.title,
      category,
      description: `Official Indian Triathlon Federation calendar listing (${locationLabel}).${closingNote} Check eligibility, state endorsement rules, and fees on triathlonindia.com.`,
      date,
      ...(endDate ? { endDate } : {}),
      city,
      state,
      venue,
      distance: '',
      registrationFee: '',
      registrationStatus,
      organizer,
      sourceName: source.name,
      sourceUrl: safeEventUrl,
      registrationUrl: safeEventUrl,
      // Explicitly never reuse /itf-api/uploads/* images.
      imageUrl: '',
      isVirtual: false,
      _sourceId: source.id,
      _priority: source.priority ?? 80,
    });
  }

  return {
    fetchedCount: cards.length,
    activeCount: events.length,
    events,
  };
}
