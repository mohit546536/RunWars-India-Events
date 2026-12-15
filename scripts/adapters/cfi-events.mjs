import { fetchText, validateHttpsUrl } from '../lib/http.mjs';
import {
  parseFlexibleDateRange,
  slugifyId,
  stripHtmlToText,
} from '../lib/html-utils.mjs';
import { resolveIndianLocation } from '../lib/locations.mjs';

function mapCyclingCategory(tag) {
  const low = String(tag || '').toLowerCase();
  if (low.includes('road')) return 'Road Cycling';
  if (low.includes('track')) return 'Track Cycling';
  if (low.includes('mtb') || low.includes('mountain')) return 'MTB Cycling';
  return 'Cycling';
}

/**
 * Parses public SSR HTML cards from https://www.cfiindia.in/events.
 * robots.txt allows / (disallows /admin/). Copies zero images or prose.
 */
export function parseCfiEventsHtml(html) {
  const items = [];
  const parts = String(html || '').split(/<div\s+class="post_content">/i).slice(1);

  for (const chunk of parts) {
    // Stop at closing wrapper boundary to avoid bleeding into adjacent sections
    const block = chunk.split(/<div\s+class="post_footer"|<\/section|<\/main/i)[0] || chunk;
    const titleMatch = /<h6[^>]*>([\s\S]*?)<\/h6>/i.exec(block);
    const title = titleMatch ? stripHtmlToText(titleMatch[1]) : '';
    const tagMatch = /class="[^"]*flashtag[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(block);
    const tag = tagMatch ? stripHtmlToText(tagMatch[1]) : '';
    const orgMatch = /class="event-organiser"[^>]*>([\s\S]*?)<\/span>/i.exec(block);
    const orgRaw = orgMatch ? stripHtmlToText(orgMatch[1]).replace(/^Organised by\s*:\s*/i, '').trim() : '';
    const dateMatch = /class="[^"]*news-date[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const dateRaw = dateMatch ? stripHtmlToText(dateMatch[1]).replace(/^Date\s*:\s*/i, '').trim() : '';
    const venueMatch = /class="venue"[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const venue = venueMatch ? stripHtmlToText(venueMatch[1]).replace(/^Venue\s*:\s*/i, '').trim() : '';

    const { date, endDate } = parseFlexibleDateRange(dateRaw);
    if (!title || !date) continue;

    items.push({
      title,
      tag,
      organizer: orgRaw,
      date,
      endDate,
      venue,
    });
  }

  return items;
}

export async function fetchCfiEvents(source, options = {}) {
  const eventsUrl = validateHttpsUrl(source.url) || 'https://www.cfiindia.in/events';
  const html = await fetchText(eventsUrl, {
    accept: 'text/html',
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });

  const parsed = parseCfiEventsHtml(html);
  const nowMs = options.nowMs ?? Date.now();
  const events = [];

  for (const item of parsed) {
    const endKey = item.endDate || item.date;
    const expiryMs = Date.parse(`${endKey}T23:59:59.999+05:30`);
    if (Number.isNaN(expiryMs) || expiryMs < nowMs) continue;

    const { city, state } = resolveIndianLocation({
      location: item.venue,
      title: item.title,
    });
    const category = mapCyclingCategory(item.tag);
    const isCancelled = /\b(cancelled|canceled)\b/i.test(item.title);
    const locationLabel = state ? `${city}, ${state}` : city;

    events.push({
      id: `cfi-${slugifyId(item.title, 48)}-${item.date}`,
      name: item.title,
      category,
      description: `Official Cycling Federation of India calendar listing (${locationLabel}). Check licensing and entry procedure on cfiindia.in.`,
      date: item.date,
      ...(item.endDate ? { endDate: item.endDate } : {}),
      city,
      state,
      venue: item.venue,
      distance: '',
      registrationFee: '',
      // Listing page does not expose online registration open/closed status.
      registrationStatus: isCancelled ? 'cancelled' : 'unknown',
      organizer: item.organizer || 'Cycling Federation of India',
      sourceName: source.name,
      sourceUrl: eventsUrl,
      registrationUrl: eventsUrl,
      imageUrl: '',
      isVirtual: false,
      _sourceId: source.id,
      _priority: source.priority ?? 75,
    });
  }

  return {
    fetchedCount: parsed.length,
    activeCount: events.length,
    events,
  };
}
