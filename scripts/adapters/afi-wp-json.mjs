import { fetchJson, validateHttpsUrl } from '../lib/http.mjs';
import { decodeHtmlEntities, parseFlexibleDateToYmd } from '../lib/html-utils.mjs';
import { isIndiaCountryValue, resolveIndianLocation } from '../lib/locations.mjs';

const MAX_PAGES_TO_SCAN = 2;

export async function fetchAfiEvents(source, options = {}) {
  const detailsUrl = validateHttpsUrl(source.detailsUrl) || 'https://indianathletics.in/afi-events/';
  const baseUrl = validateHttpsUrl(source.url);
  if (!baseUrl) {
    throw new Error('Invalid AFI endpoint URL.');
  }

  const page1Url = `${baseUrl}?per_page=100&page=1`;
  const firstPayload = await fetchJson(page1Url, {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });

  if (!firstPayload || !Array.isArray(firstPayload.data)) {
    throw new Error('AFI API returned unexpected payload structure.');
  }

  const totalPages = Math.max(1, Number(firstPayload.pagination?.total_pages) || 1);
  const allItems = [];

  // AFI sorts oldest-first, so scan from the newest page backward (polite cap: MAX_PAGES_TO_SCAN pages)
  const startPage = totalPages;
  const minPage = Math.max(1, totalPages - (MAX_PAGES_TO_SCAN - 1));
  for (let p = startPage; p >= minPage; p--) {
    const payload =
      p === 1
        ? firstPayload
        : await fetchJson(`${baseUrl}?per_page=100&page=${p}`, {
            fetchImpl: options.fetchImpl,
            timeoutMs: options.timeoutMs,
          });
    if (Array.isArray(payload?.data)) {
      allItems.push(...payload.data);
    }
  }

  const nowMs = options.nowMs ?? Date.now();
  const events = [];

  for (const item of allItems) {
    if (!item || typeof item !== 'object') continue;
    const title = decodeHtmlEntities(String(item.title || '')).replace(/\s+/g, ' ').trim();
    const date = parseFlexibleDateToYmd(item.date_published);
    if (!title || !date) continue;

    // Exclude overseas international meets (e.g., country = "SEN", "CHN")
    if (!isIndiaCountryValue(item.country, { allowEmpty: true })) continue;

    // Skip already-expired meets before normalizing
    const expiryMs = Date.parse(`${date}T23:59:59.999+05:30`);
    if (Number.isNaN(expiryMs) || expiryMs < nowMs) continue;

    const { city, state } = resolveIndianLocation({
      location: item.place || '',
      title,
      stateHint: item.state || '',
    });

    const pageLink = validateHttpsUrl(item.event_page_link);
    const officialUrl = pageLink || detailsUrl;
    const isCancelled = /\b(cancelled|canceled)\b/i.test(title);
    const categories = Array.isArray(item.categories) ? item.categories.map(String) : [];
    const category = categories.some((c) => /marathon|road/i.test(c)) ? 'Road Race' : 'Athletics';

    const closingDate = parseFlexibleDateToYmd(item.event_closing_date);
    const closingNote = closingDate ? ` Entry closing date listed: ${closingDate}.` : '';

    events.push({
      id: `afi-${String(item.id || `${date}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`)}`,
      name: title,
      category,
      description: `Official Athletics Federation of India calendar listing.${closingNote} Check eligibility and nomination rules on the AFI portal.`,
      date,
      city,
      state,
      venue: decodeHtmlEntities(String(item.place || '')).replace(/\s+/g, ' ').trim(),
      distance: '',
      registrationFee: '',
      // Federation meets often require state-unit nomination; never assume open registration.
      registrationStatus: isCancelled ? 'cancelled' : 'unknown',
      organizer: 'Athletics Federation of India',
      sourceName: source.name,
      sourceUrl: detailsUrl,
      registrationUrl: officialUrl,
      imageUrl: '',
      isVirtual: false,
      _sourceId: source.id,
      _priority: source.priority ?? 85,
    });
  }

  return {
    fetchedCount: allItems.length,
    activeCount: events.length,
    events,
  };
}
