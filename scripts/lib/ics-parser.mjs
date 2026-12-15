/**
 * Minimal, standards-compliant RFC 5545 iCalendar (.ics) parser.
 * Handles line unfolding, property parameters, text unescaping, all-day inclusive/exclusive
 * DTEND adjustment, and STATUS:CANCELLED detection.
 */

export function unfoldIcsLines(rawText) {
  return String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');
}

export function unescapeIcsText(value) {
  return String(value || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Parses an iCalendar date/datetime value into a YYYY-MM-DD date string normalized to IST (Asia/Kolkata).
 * Returns { dateKey: string | null, isDateOnly: boolean }.
 */
export function parseIcsDateValue(rawValue, params = {}) {
  const value = String(rawValue || '').trim();
  if (!value) return { dateKey: null, isDateOnly: false };

  const valueType = (params.VALUE || '').toUpperCase();
  const dateOnlyMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (dateOnlyMatch || valueType === 'DATE') {
    if (!dateOnlyMatch) return { dateKey: null, isDateOnly: true };
    const y = Number(dateOnlyMatch[1]);
    const m = Number(dateOnlyMatch[2]);
    const d = Number(dateOnlyMatch[3]);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (
      probe.getUTCFullYear() !== y ||
      probe.getUTCMonth() !== m - 1 ||
      probe.getUTCDate() !== d
    ) {
      return { dateKey: null, isDateOnly: true };
    }
    return {
      dateKey: `${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}`,
      isDateOnly: true,
    };
  }

  const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (dtMatch) {
    const [, yy, mm, dd, hh, mi, ss, z] = dtMatch;
    const utcMs = Date.UTC(
      Number(yy),
      Number(mm) - 1,
      Number(dd),
      Number(hh),
      Number(mi),
      Number(ss)
    );
    if (Number.isNaN(utcMs)) return { dateKey: null, isDateOnly: false };

    if (z === 'Z') {
      // Convert UTC instant to Asia/Kolkata (+05:30)
      const ist = new Date(utcMs + (5 * 60 + 30) * 60 * 1000);
      return {
        dateKey: `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`,
        isDateOnly: false,
      };
    }

    // Floating or TZID datetime: if explicit TZID=Asia/Kolkata keep date; otherwise preserve calendar date
    return {
      dateKey: `${yy}-${mm}-${dd}`,
      isDateOnly: false,
    };
  }

  return { dateKey: null, isDateOnly: false };
}

function addDaysToDateKey(dateKey, deltaDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function parseIcsCalendar(rawText) {
  const unfolded = unfoldIcsLines(rawText);
  const lines = unfolded.split('\n');
  const events = [];
  let current = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const left = line.slice(0, colonIdx);
    const rawValue = line.slice(colonIdx + 1);
    const parts = left.split(';');
    const key = parts[0].toUpperCase();
    const params = {};
    for (let i = 1; i < parts.length; i++) {
      const eqIdx = parts[i].indexOf('=');
      if (eqIdx !== -1) {
        params[parts[i].slice(0, eqIdx).toUpperCase()] = parts[i].slice(eqIdx + 1);
      }
    }

    current[key] = { value: rawValue, params };
  }

  return events.map((ev) => {
    const startParsed = parseIcsDateValue(ev.DTSTART?.value, ev.DTSTART?.params);
    const endParsed = parseIcsDateValue(ev.DTEND?.value, ev.DTEND?.params);

    // Per RFC 5545 §3.6.1, DTEND on VALUE=DATE events is exclusive (e.g., 20261220 -> 20261221 is 1 day).
    let endDate = null;
    if (startParsed.dateKey && endParsed.dateKey) {
      const inclusiveEnd = endParsed.isDateOnly
        ? addDaysToDateKey(endParsed.dateKey, -1)
        : endParsed.dateKey;
      if (inclusiveEnd && inclusiveEnd > startParsed.dateKey) {
        endDate = inclusiveEnd;
      }
    }

    return {
      uid: unescapeIcsText(ev.UID?.value),
      summary: unescapeIcsText(ev.SUMMARY?.value),
      startDate: startParsed.dateKey,
      endDate,
      location: unescapeIcsText(ev.LOCATION?.value),
      description: unescapeIcsText(ev.DESCRIPTION?.value),
      organizer: unescapeIcsText(ev.ORGANIZER?.value),
      url: unescapeIcsText(ev.URL?.value),
      status: unescapeIcsText(ev.STATUS?.value).toUpperCase(),
      sequence: Number.parseInt(ev.SEQUENCE?.value || '0', 10) || 0,
      lastModified: unescapeIcsText(ev['LAST-MODIFIED']?.value),
    };
  });
}
