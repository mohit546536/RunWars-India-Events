const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  middot: '·',
};

export function decodeHtmlEntities(input) {
  return String(input || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const low = entity.toLowerCase();
    if (low.startsWith('#x')) {
      const code = Number.parseInt(low.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (low.startsWith('#')) {
      const code = Number.parseInt(low.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[low] ?? match;
  });
}

export function stripHtmlToText(html) {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const MONTH_MAP = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatValidYmd(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1990 || y > 2100) return null;
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== m - 1 ||
    probe.getUTCDate() !== d
  ) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Parses common Indian federation date formats cleanly into YYYY-MM-DD:
 * - "2027-01-09"
 * - "9 Jan 2027" / "25-Nov-2026" / "10-Nov-26"
 * - "December 26, 2026" / "26 Dec 2026"
 * Explicitly rejects Unix epoch sentinel "01-Jan-70" / "1970-01-01".
 */
export function parseFlexibleDateToYmd(raw) {
  const cleaned = decodeHtmlEntities(String(raw || ''))
    .replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  // Reject Unix epoch sentinel dates like "01-Jan-70"
  if (/^0?1[-/ ]jan[-/ ](?:19)?70$/i.test(cleaned) || cleaned === '1970-01-01') {
    return null;
  }

  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (m) {
    const out = formatValidYmd(m[1], m[2], m[3]);
    return out === '1970-01-01' ? null : out;
  }

  // DD-Mon-YYYY or DD Mon YYYY or DD-Mon-YY
  m = /^(\d{1,2})[-\s/]+([a-zA-Z]+)[-\s/]+(\d{2,4})$/.exec(cleaned);
  if (m) {
    const month = MONTH_MAP[m[2].toLowerCase()];
    if (!month) return null;
    const rawYear = Number(m[3]);
    const year = m[3].length === 2 ? (rawYear >= 70 ? 1900 + rawYear : 2000 + rawYear) : rawYear;
    const out = formatValidYmd(year, month, m[1]);
    return out === '1970-01-01' ? null : out;
  }

  // Mon DD YYYY
  m = /^([a-zA-Z]+)[-\s/]+(\d{1,2})[-\s/]+(\d{4})$/.exec(cleaned);
  if (m) {
    const month = MONTH_MAP[m[1].toLowerCase()];
    if (!month) return null;
    const out = formatValidYmd(m[3], month, m[2]);
    return out === '1970-01-01' ? null : out;
  }

  return null;
}

/**
 * Parses date ranges like:
 * - "26 Dec - 30 Dec 2026"
 * - "16 Dec - 18 Dec 2026"
 * - "2027-01-09 – 2027-01-10"
 * - "9 Jan 2027 – 10 Jan 2027"
 * - "15 Nov 2026"
 */
export function parseFlexibleDateRange(raw) {
  const cleaned = decodeHtmlEntities(String(raw || ''))
    .replace(/[\[\]]/g, ' ')
    .replace(/[–—]/g, '-')
    .replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return { date: null, endDate: null };

  // Two full dates separated by " - "
  const splitParts = cleaned.split(/\s+-\s+/);
  if (splitParts.length === 2) {
    const end = parseFlexibleDateToYmd(splitParts[1]);
    let start = parseFlexibleDateToYmd(splitParts[0]);
    if (!start && end) {
      // Handle "26 Dec - 30 Dec 2026" where start lacks year
      const yearMatch = /^(\d{4})-/.exec(end);
      if (yearMatch) {
        start = parseFlexibleDateToYmd(`${splitParts[0]} ${yearMatch[1]}`);
      }
      // Handle "December 16 - 18 2026"
      if (!start) {
        const mOnly = /^([a-zA-Z]+)\s+(\d{1,2})$/.exec(splitParts[0].trim());
        if (mOnly && yearMatch) {
          start = parseFlexibleDateToYmd(`${mOnly[1]} ${mOnly[2]} ${yearMatch[1]}`);
        }
      }
    }
    if (start) {
      return {
        date: start,
        endDate: end && end > start ? end : null,
      };
    }
  }

  // Single date
  const single = parseFlexibleDateToYmd(cleaned);
  return { date: single, endDate: null };
}

export function slugifyId(input, maxLen = 72) {
  return String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
}
