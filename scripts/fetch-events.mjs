import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchAimsEvents } from './adapters/aims-ics.mjs';
import { fetchAfiEvents } from './adapters/afi-wp-json.mjs';
import { fetchItfEvents } from './adapters/itf-calendar.mjs';
import { fetchCfiEvents } from './adapters/cfi-events.mjs';
import { buildCatalog, isEventExpired } from './normalize-events.mjs';
import { validateCatalog } from './validate-events.mjs';

const ADAPTERS = {
  'aims-ics': fetchAimsEvents,
  'afi-wp-json': fetchAfiEvents,
  'itf-calendar': fetchItfEvents,
  'cfi-events': fetchCfiEvents,
};

function readJsonFile(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Runs the full multi-source event ingestion pipeline with partial-failure resilience.
 * Exported for unit testing with mock adapters and catalogs.
 */
export async function runPipeline({
  sources = [],
  manualEvents = [],
  previousCatalog = null,
  adapters = ADAPTERS,
  nowMs = Date.now(),
  adapterOptions = {},
} = {}) {
  const nowIso = new Date(nowMs).toISOString();
  const sourceStatuses = [];
  const collectedEvents = [];
  const failedSourceNames = new Set();

  let enabledCount = 0;
  let succeededCount = 0;

  for (const source of sources) {
    if (!source?.enabled) {
      sourceStatuses.push({
        id: source?.id || 'unknown',
        name: source?.name || source?.id || 'unknown',
        status: 'skipped',
        fetched: 0,
        active: 0,
        durationMs: 0,
        note: source?.rejectionReason || 'Disabled in sources.json',
      });
      continue;
    }

    enabledCount++;
    const adapter = adapters[source.id];
    if (!adapter) {
      failedSourceNames.add(source.name);
      sourceStatuses.push({
        id: source.id,
        name: source.name,
        status: 'error',
        fetched: 0,
        active: 0,
        durationMs: 0,
        note: `No adapter registered for source id "${source.id}"`,
      });
      continue;
    }

    const startedAt = Date.now();
    try {
      const result = await adapter(source, { ...adapterOptions, nowMs });
      const durationMs = Date.now() - startedAt;
      const evs = Array.isArray(result?.events) ? result.events : [];
      if (evs.length === 0) {
        sourceStatuses.push({
          id: source.id,
          name: source.name,
          status: 'empty',
          fetched: result?.fetchedCount ?? 0,
          active: 0,
          durationMs,
          note: 'No active upcoming India events returned.',
        });
      } else {
        collectedEvents.push(...evs);
        sourceStatuses.push({
          id: source.id,
          name: source.name,
          status: 'ok',
          fetched: result?.fetchedCount ?? evs.length,
          active: evs.length,
          durationMs,
          note: '',
        });
      }
      succeededCount++;
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      failedSourceNames.add(source.name);
      sourceStatuses.push({
        id: source.id,
        name: source.name,
        status: 'error',
        fetched: 0,
        active: 0,
        durationMs,
        note: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // If ALL enabled sources failed, preserve previous valid catalog untouched.
  if (enabledCount > 0 && succeededCount === 0) {
    return {
      ok: false,
      preservedPrevious: true,
      hasDataChange: false,
      catalog: previousCatalog,
      sourceStatuses,
      stats: {
        enabledSources: enabledCount,
        succeededSources: 0,
        failedSources: failedSourceNames.size,
        mergedActive: Array.isArray(previousCatalog?.events) ? previousCatalog.events.length : 0,
      },
      validation: {
        valid: Boolean(previousCatalog),
        errors: ['All enabled sources failed; preserved previous valid events.json.'],
        warnings: [],
      },
    };
  }

  // If only SOME sources failed, retain non-expired previously verified events from those failed sources
  // so transient source outages do not wipe valid listings from the catalog.
  const retainedFromFailedSources = [];
  if (failedSourceNames.size > 0 && Array.isArray(previousCatalog?.events)) {
    for (const prev of previousCatalog.events) {
      if (failedSourceNames.has(prev.sourceName) && !isEventExpired(prev, nowMs)) {
        retainedFromFailedSources.push(prev);
      }
    }
  }

  const { catalog, stats } = buildCatalog({
    automatedEvents: [...collectedEvents, ...retainedFromFailedSources],
    manualEvents,
    previousCatalog,
    nowMs,
    nowIso,
  });

  const validation = validateCatalog(catalog, { previousCatalog, nowMs });
  if (!validation.valid) {
    return {
      ok: false,
      preservedPrevious: true,
      hasDataChange: false,
      catalog: previousCatalog,
      sourceStatuses,
      stats: {
        ...stats,
        enabledSources: enabledCount,
        succeededSources: succeededCount,
        failedSources: failedSourceNames.size,
        retainedFromFailedSources: retainedFromFailedSources.length,
      },
      validation,
    };
  }

  return {
    ok: true,
    preservedPrevious: false,
    hasDataChange: stats.hasDataChange,
    catalog,
    sourceStatuses,
    stats: {
      ...stats,
      enabledSources: enabledCount,
      succeededSources: succeededCount,
      failedSources: failedSourceNames.size,
      retainedFromFailedSources: retainedFromFailedSources.length,
    },
    validation,
  };
}

function formatSummaryMarkdown(result, nowIso, dryRun) {
  const lines = [
    `## RunWars India Events Sync${dryRun ? ' (Dry Run)' : ''}`,
    '',
    `- **Checked at (UTC):** ${nowIso}`,
    `- **Catalog changed:** ${result.hasDataChange ? 'Yes' : 'No'}`,
    `- **Preserved previous catalog:** ${result.preservedPrevious ? 'Yes' : 'No'}`,
    `- **Active validated events:** ${result.stats.mergedActive}`,
    `- **Sources succeeded:** ${result.stats.succeededSources}/${result.stats.enabledSources}`,
    '',
    '| Source | Status | Fetched | Active | Duration | Note |',
    '|---|---:|---:|---:|---:|---|',
  ];
  for (const s of result.sourceStatuses) {
    lines.push(
      `| ${s.name} | ${s.status} | ${s.fetched} | ${s.active} | ${s.durationMs}ms | ${(s.note || '').replace(/\|/g, '\\|')} |`
    );
  }
  if (result.validation?.warnings?.length) {
    lines.push('', '### Warnings');
    for (const w of result.validation.warnings) lines.push(`- ${w}`);
  }
  if (result.validation?.errors?.length) {
    lines.push('', '### Errors');
    for (const e of result.validation.errors) lines.push(`- ${e}`);
  }
  return lines.join('\n') + '\n';
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  const rootDir = process.cwd();
  const sourcesPath = path.join(rootDir, 'sources', 'sources.json');
  const manualPath = path.join(rootDir, 'sources', 'manual-events.json');
  const eventsPath = path.join(rootDir, 'events.json');

  const sourcesFile = readJsonFile(sourcesPath, { sources: [] });
  const manualFile = readJsonFile(manualPath, { events: [] });
  const previousCatalog = readJsonFile(eventsPath, { version: 1, updatedAt: null, events: [] });

  const nowMs = Date.now();
  const result = await runPipeline({
    sources: sourcesFile.sources || [],
    manualEvents: manualFile.events || [],
    previousCatalog,
    nowMs,
  });

  const summary = formatSummaryMarkdown(result, new Date(nowMs).toISOString(), dryRun);
  console.log(summary);

  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (stepSummaryPath) {
    fs.appendFileSync(stepSummaryPath, summary, 'utf8');
  }

  if (!result.ok) {
    console.error('Pipeline failed safety/source checks; events.json was NOT overwritten.');
    process.exit(1);
  }

  if (dryRun) {
    console.log('Dry run complete; events.json was NOT modified.');
    process.exit(0);
  }

  if (result.hasDataChange) {
    const tmpPath = `${eventsPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(result.catalog, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, eventsPath);
    console.log(`Updated ${eventsPath} with ${result.catalog.events.length} validated events.`);
  } else {
    console.log('No factual event changes detected; events.json left untouched.');
  }
}
