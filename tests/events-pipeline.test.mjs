import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { parseIcsCalendar, parseIcsDateValue } from '../scripts/lib/ics-parser.mjs';
import { parseFlexibleDateRange, parseFlexibleDateToYmd } from '../scripts/lib/html-utils.mjs';
import { resolveIndianLocation } from '../scripts/lib/locations.mjs';
import {
  buildCatalog,
  deduplicateAndMergeEvents,
  getEventExpiryTimestampIst,
  getIstDateKey,
  normalizeEvent,
  normalizeRegistrationStatus,
} from '../scripts/normalize-events.mjs';
import { validateCatalog } from '../scripts/validate-events.mjs';
import { runPipeline } from '../scripts/fetch-events.mjs';
import { parseItfCalendarHtml, parseItfEventDetailHtml } from '../scripts/adapters/itf-calendar.mjs';
import { parseCfiEventsHtml } from '../scripts/adapters/cfi-events.mjs';

const FIXED_NOW_ISO = '2026-12-15T10:00:00.000Z';
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);

function makeSampleEvent(overrides = {}) {
  return {
    id: 'test-1',
    name: 'Sample Mumbai Marathon',
    category: 'Marathon',
    description: 'Factual test event description.',
    date: '2027-01-17',
    city: 'Mumbai',
    state: 'Maharashtra',
    venue: '',
    distance: '42.2K',
    registrationFee: '',
    registrationStatus: 'unknown',
    organizer: 'Procam International',
    sourceName: 'AIMS Official Race Calendar',
    sourceUrl: 'https://aims-worldrunning.org/calendar.html',
    registrationUrl: 'https://tatamumbaimarathon.procam.in/',
    imageUrl: '',
    lastVerifiedAt: FIXED_NOW_ISO,
    isVirtual: false,
    ...overrides,
  };
}

test('schema compatibility: valid catalog passes strict validator with zero errors', () => {
  const { catalog } = buildCatalog({
    automatedEvents: [makeSampleEvent()],
    manualEvents: [],
    previousCatalog: { version: 1, updatedAt: '2026-12-15', events: [] },
    nowMs: FIXED_NOW_MS,
    nowIso: FIXED_NOW_ISO,
  });

  const result = validateCatalog(catalog, { nowMs: FIXED_NOW_MS });
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
  assert.equal(catalog.version, 1);
  assert.equal(catalog.events.length, 1);
  assert.equal(catalog.events[0].sourceUrl, 'https://aims-worldrunning.org/calendar.html');
  assert.equal(catalog.events[0].registrationUrl, 'https://tatamumbaimarathon.procam.in/');
  // Ensure internal merge metadata is never serialized into JSON output
  const json = JSON.stringify(catalog);
  assert.equal(json.includes('_priority'), false);
  assert.equal(json.includes('_manual'), false);
});

test('date parsing & IST timezone conversion: handles UTC rollover, RFC 5545 exclusive DTEND, and epoch sentinel', () => {
  // 2027-01-16T20:00:00Z is 2027-01-17T01:30:00+05:30 in IST
  assert.equal(getIstDateKey('2027-01-16T20:00:00Z'), '2027-01-17');
  assert.equal(parseIcsDateValue('20270116T200000Z').dateKey, '2027-01-17');

  // All-day expiry in IST is 23:59:59.999+05:30 = 18:29:59.999Z
  assert.equal(
    getEventExpiryTimestampIst('2026-12-15'),
    Date.parse('2026-12-15T18:29:59.999Z')
  );

  // Single-day iCal event (DTSTART:20261220, DTEND:20261221) must NOT produce endDate
  const singleDayIcs = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:aims-worldrunning.org-7142',
    'SUMMARY:Tata Steel World 25K Kolkata',
    'DTSTART:20261220',
    'DTEND:20261221',
    'LOCATION:Kolkata\\, India',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const [single] = parseIcsCalendar(singleDayIcs);
  assert.equal(single.startDate, '2026-12-20');
  assert.equal(single.endDate, null);

  // Multi-day iCal event (20270909 -> 20270913 exclusive = 2027-09-09..2027-09-12)
  const multiDayIcs = singleDayIcs
    .replace('DTSTART:20261220', 'DTSTART:20270909')
    .replace('DTEND:20261221', 'DTEND:20270913');
  const [multi] = parseIcsCalendar(multiDayIcs);
  assert.equal(multi.startDate, '2027-09-09');
  assert.equal(multi.endDate, '2027-09-12');

  // Flexible Indian date range + Unix epoch sentinel rejection
  assert.deepEqual(parseFlexibleDateRange('[ 26 Dec - 30 Dec 2026 ]'), {
    date: '2026-12-26',
    endDate: '2026-12-30',
  });
  assert.equal(parseFlexibleDateToYmd('01-Jan-70'), null);
  assert.equal(parseFlexibleDateToYmd('1970-01-01'), null);
});

test('location hygiene: resolves city from event location or title only, never guessing office address', () => {
  assert.deepEqual(
    resolveIndianLocation({ location: 'Dehrahun, India', title: 'Sarmang Dehradun Marathon' }),
    { city: 'Dehradun', state: 'Uttarakhand' }
  );
  assert.deepEqual(
    resolveIndianLocation({ location: 'India', title: 'Run Bhopal Run' }),
    { city: 'Bhopal', state: 'Madhya Pradesh' }
  );
  assert.deepEqual(
    resolveIndianLocation({ location: 'India', title: 'Vedanta Zinc City Half Marathon' }),
    { city: 'India', state: '' }
  );
});

test('duplicate detection & event merging: keeps one record and preserves official registration URL', () => {
  const genericSource = normalizeEvent(
    makeSampleEvent({
      id: 'src-generic',
      name: 'Tata Mumbai Marathon',
      city: 'India',
      state: '',
      organizer: 'AIMS Member Organizer',
      sourceUrl: 'https://aims-worldrunning.org/calendar.html',
      registrationUrl: 'https://aims-worldrunning.org/calendar.html',
      _priority: 90,
    }),
    { nowIso: FIXED_NOW_ISO }
  );

  const richerSource = normalizeEvent(
    makeSampleEvent({
      id: 'src-rich',
      name: 'Tata Mumbai Marathon',
      city: 'Mumbai',
      state: 'Maharashtra',
      organizer: 'Procam International',
      sourceUrl: 'https://official-feed.example.org/events',
      registrationUrl: 'https://tatamumbaimarathon.procam.in/',
      _priority: 75,
    }),
    { nowIso: FIXED_NOW_ISO }
  );

  const sameCityDup = normalizeEvent(
    makeSampleEvent({
      id: 'src-dup-2',
      name: 'Tata Mumbai Marathon!',
      city: 'Mumbai',
      state: 'Maharashtra',
      organizer: 'Procam International',
      registrationUrl: 'https://tatamumbaimarathon.procam.in/',
      _priority: 60,
    }),
    { nowIso: FIXED_NOW_ISO }
  );

  // Also test exact same city/name/date merge
  const merged = deduplicateAndMergeEvents([
    makeSampleEvent({
      id: 'a',
      name: 'City Half Marathon',
      city: 'Pune',
      organizer: 'Pune Runners',
      sourceUrl: 'https://source-a.example.org/cal',
      registrationUrl: 'https://source-a.example.org/cal',
      _priority: 90,
    }),
    makeSampleEvent({
      id: 'b',
      name: 'City Half Marathon',
      city: 'Pune',
      organizer: 'Pune Runners',
      sourceUrl: 'https://source-b.example.org/cal',
      registrationUrl: 'https://cityhalf.example.in/register',
      _priority: 70,
    }),
    genericSource,
    richerSource,
    sameCityDup,
  ].map((e) => normalizeEvent(e, { nowIso: FIXED_NOW_ISO })).filter(Boolean));

  const cityHalf = merged.find((e) => e.name === 'City Half Marathon');
  assert.ok(cityHalf);
  assert.equal(cityHalf.registrationUrl, 'https://cityhalf.example.in/register');
  assert.equal(cityHalf.sourceUrl, 'https://source-a.example.org/cal');

  const tmmEntries = merged.filter((e) => e.name.startsWith('Tata Mumbai Marathon'));
  // Ensure mobile-facing normalized entries with same city/name/date collapse cleanly
  assert.equal(tmmEntries.filter((e) => e.city === 'Mumbai').length, 1);
  assert.equal(tmmEntries.find((e) => e.city === 'Mumbai').registrationUrl, 'https://tatamumbaimarathon.procam.in/');
});

test('registration status validation: never promotes vague labels to open', () => {
  assert.equal(normalizeRegistrationStatus('live'), 'unknown');
  assert.equal(normalizeRegistrationStatus('active'), 'unknown');
  assert.equal(normalizeRegistrationStatus('register'), 'unknown');
  assert.equal(normalizeRegistrationStatus(''), 'unknown');
  assert.equal(normalizeRegistrationStatus('open'), 'open');
  assert.equal(normalizeRegistrationStatus('canceled'), 'cancelled');
  assert.equal(normalizeRegistrationStatus('soldout'), 'sold_out');
  assert.equal(normalizeRegistrationStatus('closed'), 'closed');
});

test('cancellation handling: marks cancelled only on explicit confirmation and preserves across merges', () => {
  const icsText = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:aims-worldrunning.org-9999',
    'SUMMARY:Example Cancelled Run',
    'DTSTART:20270310',
    'DTEND:20270311',
    'LOCATION:Bengaluru\\, India',
    'STATUS:CANCELLED',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const [parsed] = parseIcsCalendar(icsText);
  assert.equal(parsed.status, 'CANCELLED');

  const merged = deduplicateAndMergeEvents([
    normalizeEvent(makeSampleEvent({ id: 'e1', registrationStatus: 'unknown', _priority: 90 }), { nowIso: FIXED_NOW_ISO }),
    normalizeEvent(makeSampleEvent({ id: 'e2', registrationStatus: 'cancelled', _priority: 70 }), { nowIso: FIXED_NOW_ISO }),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].registrationStatus, 'cancelled');
});

test('invalid URLs and missing required fields are rejected cleanly', () => {
  assert.equal(normalizeEvent(makeSampleEvent({ sourceUrl: 'http://example.com' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ registrationUrl: 'javascript:alert(1)' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ registrationUrl: 'https://user:pass@example.com/reg' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ registrationUrl: 'not-a-url' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ id: '' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ name: '   ' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ date: '2027-02-30' })), null);
  assert.equal(normalizeEvent(makeSampleEvent({ sourceName: '' })), null);

  // Unsafe imageUrl is stripped without dropping a valid event
  const stripped = normalizeEvent(makeSampleEvent({ imageUrl: 'http://insecure.example/img.jpg' }));
  assert.ok(stripped);
  assert.equal(stripped.imageUrl, '');
});

test('source failure resilience: continues processing healthy sources and retains failed source active events', async () => {
  const previousCatalog = {
    version: 1,
    updatedAt: '2026-12-14T00:00:00.000Z',
    events: [
      makeSampleEvent({
        id: 'failing-src-event',
        name: 'Retained Healthy Future Event',
        sourceName: 'Source A',
        date: '2027-05-01',
      }),
    ],
  };

  const result = await runPipeline({
    sources: [
      { id: 'src-a', name: 'Source A', enabled: true },
      { id: 'src-b', name: 'Source B', enabled: true },
    ],
    manualEvents: [],
    previousCatalog,
    nowMs: FIXED_NOW_MS,
    adapters: {
      'src-a': async () => {
        throw new Error('HTTP 503 Service Unavailable');
      },
      'src-b': async () => ({
        fetchedCount: 1,
        events: [
          makeSampleEvent({
            id: 'ok-src-event',
            name: 'Healthy Source Event',
            sourceName: 'Source B',
            date: '2027-06-01',
          }),
        ],
      }),
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.stats.succeededSources, 1);
  assert.equal(result.stats.failedSources, 1);
  assert.equal(result.catalog.events.length, 2);
  assert.ok(result.catalog.events.some((e) => e.id === 'failing-src-event'));
  assert.ok(result.catalog.events.some((e) => e.id === 'ok-src-event'));
});

test('all sources failing preserves previous valid catalog untouched', async () => {
  const previousCatalog = {
    version: 1,
    updatedAt: '2026-12-14T00:00:00.000Z',
    events: [makeSampleEvent({ id: 'prev-1', date: '2027-04-01' })],
  };

  const result = await runPipeline({
    sources: [{ id: 'src-a', name: 'Source A', enabled: true }],
    previousCatalog,
    nowMs: FIXED_NOW_MS,
    adapters: {
      'src-a': async () => {
        throw new Error('Network timeout');
      },
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.preservedPrevious, true);
  assert.deepEqual(result.catalog, previousCatalog);
});

test('empty source response guard refuses to replace non-empty active catalog with empty catalog', async () => {
  const previousCatalog = {
    version: 1,
    updatedAt: '2026-12-14T00:00:00.000Z',
    events: [makeSampleEvent({ id: 'active-1', date: '2027-04-01' })],
  };

  const result = await runPipeline({
    sources: [{ id: 'src-a', name: 'Source A', enabled: true }],
    manualEvents: [],
    previousCatalog,
    nowMs: FIXED_NOW_MS,
    adapters: {
      'src-a': async () => ({ fetchedCount: 0, events: [] }),
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.preservedPrevious, true);
  assert.deepEqual(result.catalog, previousCatalog);
  assert.match(result.validation.errors[0], /empty catalog/i);
});

test('manual event preservation: manual entries survive empty/conflicting automated runs and take precedence', async () => {
  const manualEvents = [
    makeSampleEvent({
      id: 'manual-1',
      name: 'Sample Mumbai Marathon',
      date: '2027-01-17',
      city: 'Mumbai',
      registrationFee: '₹2,000',
      registrationStatus: 'open',
      sourceName: 'Manual Review',
      sourceUrl: 'https://official.example.in/',
      registrationUrl: 'https://official.example.in/register',
    }),
  ];

  const result = await runPipeline({
    sources: [{ id: 'src-a', name: 'Source A', enabled: true }],
    manualEvents,
    previousCatalog: { version: 1, updatedAt: '2026-12-14', events: [] },
    nowMs: FIXED_NOW_MS,
    adapters: {
      'src-a': async () => ({
        fetchedCount: 1,
        events: [
          makeSampleEvent({
            id: 'auto-1',
            name: 'Sample Mumbai Marathon',
            date: '2027-01-17',
            city: 'Mumbai',
            registrationFee: '',
            registrationStatus: 'unknown',
            _priority: 90,
          }),
        ],
      }),
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.catalog.events.length, 1);
  assert.equal(result.catalog.events[0].id, 'manual-1');
  assert.equal(result.catalog.events[0].registrationFee, '₹2,000');
  assert.equal(result.catalog.events[0].registrationStatus, 'open');
  assert.equal(result.catalog.events[0].registrationUrl, 'https://official.example.in/register');
});

test('HTML adapter parsers extract structured facts cleanly without prose or PII', () => {
  const itfCalHtml = `
    <a class="row" href="/event/sample-tri">
      <img src="/itf-api/uploads/events/secret.webp" />
      <div><h3>Sample ITF Triathlon</h3><span>Register</span></div>
      <p>2027-01-09 – 2027-01-10 · Marina Beach, Chennai</p>
    </a>
  `;
  const itfCards = parseItfCalendarHtml(itfCalHtml);
  assert.equal(itfCards.length, 1);
  assert.equal(itfCards[0].title, 'Sample ITF Triathlon');
  assert.equal(itfCards[0].date, '2027-01-09');
  assert.equal(itfCards[0].endDate, '2027-01-10');
  assert.equal(itfCards[0].badge, 'Register');

  const itfDetailHtml = `
    <dt>Dates</dt><dd><span>9 Jan 2027 – 10 Jan 2027</span></dd>
    <dt>Registration closing date</dt><dd><span>23 Dec 2026</span></dd>
    <dt>Venue</dt><dd><span>Marina Beach, Chennai · Tamil Nadu</span></dd>
    <dt>Host</dt><dd><span>Tamilnadu Triathlon Association</span></dd>
    <button>Register</button>
    <p>Contact +919999999999 private phone must never be parsed.</p>
  `;
  const detail = parseItfEventDetailHtml(itfDetailHtml);
  assert.equal(detail.closingDate, '2026-12-23');
  assert.equal(detail.stateHint, 'Tamil Nadu');
  assert.equal(detail.host, 'Tamilnadu Triathlon Association');
  assert.equal(detail.hasRegisterButton, true);

  const cfiHtml = `
    <div class="post_footer"><div class="post_content">
      <h6>31st National Road Cycling Championships</h6>
      <div class="event-flash-line">
        <span class="pr_flash1 flashtag">Road</span>
        <span class="event-organiser"><strong>Organised by :</strong> Tamil Nadu Cycling Association</span>
      </div>
      <p class="small news-date"><strong>Date :</strong> [ 26 Dec - 30 Dec 2026 ]</p>
      <p class="venue"><strong>Venue :</strong> Coimbatore, Tamil Nadu</p>
    </div></div>
  `;
  const cfiCards = parseCfiEventsHtml(cfiHtml);
  assert.equal(cfiCards.length, 1);
  assert.equal(cfiCards[0].title, '31st National Road Cycling Championships');
  assert.equal(cfiCards[0].tag, 'Road');
  assert.equal(cfiCards[0].date, '2026-12-26');
  assert.equal(cfiCards[0].endDate, '2026-12-30');
  assert.equal(cfiCards[0].organizer, 'Tamil Nadu Cycling Association');
});

test('compliance guard: disabled sources are never fetched even if an adapter is registered', async () => {
  let calledDisabled = false;
  let calledEnabled = false;

  const result = await runPipeline({
    sources: [
      { id: 'aims-ics', name: 'AIMS Official Race Calendar', enabled: false, rejectionReason: 'Disabled' },
      { id: 'itf-calendar', name: 'Indian Triathlon Federation', enabled: false, rejectionReason: 'Disabled' },
      { id: 'cfi-events', name: 'Cycling Federation of India', enabled: false, rejectionReason: 'Disabled' },
      { id: 'afi-wp-json', name: 'Athletics Federation of India', enabled: true },
    ],
    manualEvents: [
      makeSampleEvent({
        id: 'manual-keep-1',
        date: '2027-02-01',
        curationStatus: 'manual-review',
        reviewNote: 'Internal audit note must not leak',
      }),
    ],
    previousCatalog: { version: 1, updatedAt: '2026-12-15', events: [] },
    nowMs: FIXED_NOW_MS,
    adapters: {
      'aims-ics': async () => {
        calledDisabled = true;
        throw new Error('Should never be called');
      },
      'itf-calendar': async () => {
        calledDisabled = true;
        throw new Error('Should never be called');
      },
      'cfi-events': async () => {
        calledDisabled = true;
        throw new Error('Should never be called');
      },
      'afi-wp-json': async () => {
        calledEnabled = true;
        return { fetchedCount: 200, events: [] };
      },
    },
  });

  assert.equal(calledDisabled, false);
  assert.equal(calledEnabled, true);
  assert.equal(result.ok, true);
  assert.equal(result.catalog.events.length, 1);
  assert.equal(result.catalog.events[0].id, 'manual-keep-1');
  const serialized = JSON.stringify(result.catalog);
  assert.equal(serialized.includes('curationStatus'), false);
  assert.equal(serialized.includes('reviewNote'), false);
});

test('repository sources.json enables only AFI and keeps AIMS/ITF/CFI disabled', () => {
  const sourcesFile = JSON.parse(fs.readFileSync(new URL('../sources/sources.json', import.meta.url), 'utf8'));
  const enabledIds = sourcesFile.sources.filter((s) => s.enabled).map((s) => s.id);
  assert.deepEqual(enabledIds, ['afi-wp-json']);
  for (const disabledId of ['aims-ics', 'itf-calendar', 'cfi-events']) {
    const entry = sourcesFile.sources.find((s) => s.id === disabledId);
    assert.ok(entry, `Missing ${disabledId} in sources.json`);
    assert.equal(entry.enabled, false);
    assert.ok(entry.rejectionReason && entry.rejectionReason.length > 20);
  }
});
