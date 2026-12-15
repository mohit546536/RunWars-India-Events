import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateHttpsUrl } from './lib/http.mjs';
import {
  VALID_REGISTRATION_STATUSES,
  buildAppDedupKey,
  getEventExpiryTimestampIst,
  isValidDateString,
} from './normalize-events.mjs';

/**
 * Validates a full catalog JSON object strictly against the mobile app contract
 * in C:\RunWars\mobile\src\services\indiaEventsService.ts.
 */
export function validateCatalog(catalog, { previousCatalog = null, nowMs = Date.now() } = {}) {
  const errors = [];
  const warnings = [];

  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    return { valid: false, errors: ['Catalog root must be a JSON object.'], warnings };
  }

  if (catalog.version === undefined || catalog.version === null) {
    errors.push('Missing catalog.version.');
  }

  if (catalog.updatedAt !== null && catalog.updatedAt !== undefined && !isValidDateString(String(catalog.updatedAt))) {
    errors.push(`Invalid catalog.updatedAt: ${String(catalog.updatedAt)}`);
  }

  if (!Array.isArray(catalog.events)) {
    errors.push('catalog.events must be an array.');
    return { valid: false, errors, warnings };
  }

  const seenIds = new Set();
  const seenDedupKeys = new Set();

  catalog.events.forEach((ev, index) => {
    const prefix = `events[${index}]`;
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
      errors.push(`${prefix}: must be an object.`);
      return;
    }

    for (const field of ['id', 'name', 'date', 'sourceName', 'sourceUrl', 'registrationUrl', 'lastVerifiedAt']) {
      if (typeof ev[field] !== 'string' || !ev[field].trim()) {
        errors.push(`${prefix}: missing required string field "${field}".`);
      }
    }

    if (typeof ev.id === 'string' && ev.id.trim()) {
      if (seenIds.has(ev.id)) errors.push(`${prefix}: duplicate event id "${ev.id}".`);
      seenIds.add(ev.id);
    }

    if (typeof ev.date === 'string' && !isValidDateString(ev.date)) {
      errors.push(`${prefix}: invalid date "${ev.date}".`);
    }

    if (ev.endDate !== undefined) {
      if (typeof ev.endDate !== 'string' || !isValidDateString(ev.endDate)) {
        errors.push(`${prefix}: invalid endDate "${String(ev.endDate)}".`);
      } else if (
        typeof ev.date === 'string' &&
        isValidDateString(ev.date) &&
        getEventExpiryTimestampIst(ev.endDate) < getEventExpiryTimestampIst(ev.date)
      ) {
        errors.push(`${prefix}: endDate "${ev.endDate}" precedes date "${ev.date}".`);
      }
    }

    if (typeof ev.lastVerifiedAt === 'string' && !isValidDateString(ev.lastVerifiedAt)) {
      errors.push(`${prefix}: invalid lastVerifiedAt "${ev.lastVerifiedAt}".`);
    }

    if (ev.sourceUrl && !validateHttpsUrl(ev.sourceUrl)) {
      errors.push(`${prefix}: sourceUrl is not a valid HTTPS URL ("${ev.sourceUrl}").`);
    }

    if (ev.registrationUrl && !validateHttpsUrl(ev.registrationUrl)) {
      errors.push(`${prefix}: registrationUrl is not a valid HTTPS URL ("${ev.registrationUrl}").`);
    }

    if (ev.imageUrl && !validateHttpsUrl(ev.imageUrl)) {
      errors.push(`${prefix}: imageUrl is not a valid HTTPS URL ("${ev.imageUrl}").`);
    }

    if (
      ev.registrationStatus !== undefined &&
      !VALID_REGISTRATION_STATUSES.has(ev.registrationStatus)
    ) {
      errors.push(`${prefix}: invalid registrationStatus "${String(ev.registrationStatus)}".`);
    }

    // Check against mobile app deduplication key so no duplicate card ever ships
    if (typeof ev.name === 'string' && typeof ev.date === 'string') {
      const appKey = buildAppDedupKey(ev);
      if (seenDedupKeys.has(appKey)) {
        errors.push(`${prefix}: duplicate mobile dedup key "${appKey}".`);
      }
      seenDedupKeys.add(appKey);
    }

    // Guard against accidentally leaking email addresses or phone numbers into descriptions
    if (typeof ev.description === 'string' && /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(ev.description)) {
      warnings.push(`${prefix}: description contains an email address.`);
    }
    if (typeof ev.description === 'string') {
      const descWithoutDates = ev.description.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '');
      if (/\+?\d[\d\s-]{8,}\d/.test(descWithoutDates)) {
        warnings.push(`${prefix}: description appears to contain a phone number.`);
      }
    }

    // Warn if an event is expired relative to nowMs
    const expiryTarget = ev.endDate && isValidDateString(ev.endDate) ? ev.endDate : ev.date;
    if (typeof expiryTarget === 'string' && isValidDateString(expiryTarget)) {
      if (getEventExpiryTimestampIst(expiryTarget) < nowMs) {
        warnings.push(`${prefix}: event "${ev.name}" (${expiryTarget}) is already expired.`);
      }
    }
  });

  // Safety guard: never allow an accidental empty catalog to replace a valid non-empty catalog
  if (
    previousCatalog &&
    Array.isArray(previousCatalog.events) &&
    previousCatalog.events.length > 0 &&
    catalog.events.length === 0
  ) {
    const anyStillActive = previousCatalog.events.some((ev) => {
      const target = ev?.endDate && isValidDateString(ev.endDate) ? ev.endDate : ev?.date;
      return typeof target === 'string' && isValidDateString(target) && getEventExpiryTimestampIst(target) >= nowMs;
    });
    if (anyStillActive) {
      errors.push(
        `Refusing to replace non-empty catalog (${previousCatalog.events.length} events with active entries) with an empty catalog.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    eventCount: catalog.events.length,
  };
}

// CLI execution
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const targetPath = path.resolve(process.argv[2] || 'events.json');
  if (!fs.existsSync(targetPath)) {
    console.error(`Validation failed: file not found: ${targetPath}`);
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  } catch (err) {
    console.error(`Validation failed: invalid JSON in ${targetPath}: ${err.message}`);
    process.exit(1);
  }
  const result = validateCatalog(parsed);
  if (result.warnings.length > 0) {
    for (const w of result.warnings) console.warn(`WARN: ${w}`);
  }
  if (!result.valid) {
    for (const e of result.errors) console.error(`ERROR: ${e}`);
    process.exit(1);
  }
  console.log(`OK: ${targetPath} is valid (${result.eventCount} events, ${result.warnings.length} warnings).`);
}
