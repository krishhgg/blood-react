#!/usr/bin/env node
/**
 * run-startup.mjs — Predeclared Blood React startup latency benchmark harness.
 *
 * Implements the release measurement contract:
 *  - >= 100 measured runs required for release-eligible claims (fewer runs are
 *    explicitly tagged mode="smoke", release_eligible=false).
 *  - Deterministic Fisher-Yates randomized/interleaved trial schedule across
 *    all candidate targets to neutralize thermal and OS cache drift.
 *  - Nanosecond monotonic clock (process.hrtime.bigint()), reporting min, p50,
 *    p95, p99, max, mean, stddev, IQR, sample count, failure count, cache state,
 *    and sanitized hardware profile (no hostnames or private user paths).
 *
 * Usage:
 *   node benchmarks/harness/run-startup.mjs [options] -- <cmd> [args...]
 *   node benchmarks/harness/run-startup.mjs [options] --target name=cmd[:arg1:arg2] [...]
 */

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const REQUIRED_RELEASE_RUNS = 100;
const VALID_CACHE_STATES = new Set([
  'cold_page_cache',
  'warm_page_cache',
  'uncontrolled',
]);

function printUsage(stream = process.stdout) {
  stream.write(`Usage:
  node benchmarks/harness/run-startup.mjs [options] -- <cmd> [args...]
  node benchmarks/harness/run-startup.mjs [options] --target <name>=<cmd> [...]

Options:
  --runs <N>                  Measured runs per target (default: 100; <100 marks smoke)
  --warmup <N>                Warmup runs per target before measurement (default: 0)
  --seed <uint32>             Deterministic PRNG seed for trial randomization (default: 1337)
  --cache-state <state>       cold_page_cache | warm_page_cache | uncontrolled (default: auto)
  --ready-marker <regex>      Measure time until stdout/stderr matches regex instead of exit
  --timeout-ms <ms>           Per-run timeout in milliseconds (default: 30000)
  --target <name>=<cmd>       Add a named target (split args with spaces or repeat --target)
  --strict                    Exit non-zero if runs < 100 or any trial fails
  --out <path>                Write JSON report to file instead of stdout
  -h, --help                  Show this help
`);
}

function parseIntArg(flag, raw, minValue) {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${flag} must be a non-negative integer, got "${raw}"`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < minValue) {
    throw new Error(`${flag} must be >= ${minValue}, got ${raw}`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    runs: REQUIRED_RELEASE_RUNS,
    warmup: 0,
    seed: 1337,
    cacheState: 'auto',
    readyMarker: null,
    timeoutMs: 30000,
    strict: false,
    outPath: null,
    targets: [],
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage(process.stdout);
      process.exit(0);
    } else if (arg === '--runs') {
      i += 1;
      if (i >= argv.length) throw new Error('--runs requires a value');
      opts.runs = parseIntArg('--runs', argv[i], 1);
    } else if (arg === '--warmup') {
      i += 1;
      if (i >= argv.length) throw new Error('--warmup requires a value');
      opts.warmup = parseIntArg('--warmup', argv[i], 0);
    } else if (arg === '--seed') {
      i += 1;
      if (i >= argv.length) throw new Error('--seed requires a value');
      opts.seed = parseIntArg('--seed', argv[i], 0) >>> 0;
    } else if (arg === '--cache-state') {
      i += 1;
      if (i >= argv.length) throw new Error('--cache-state requires a value');
      if (!VALID_CACHE_STATES.has(argv[i])) {
        throw new Error(
          `--cache-state must be one of: ${Array.from(VALID_CACHE_STATES).join(', ')}`,
        );
      }
      opts.cacheState = argv[i];
    } else if (arg === '--ready-marker') {
      i += 1;
      if (i >= argv.length) throw new Error('--ready-marker requires a regex');
      opts.readyMarker = new RegExp(argv[i]);
    } else if (arg === '--timeout-ms') {
      i += 1;
      if (i >= argv.length) throw new Error('--timeout-ms requires a value');
      opts.timeoutMs = parseIntArg('--timeout-ms', argv[i], 100);
    } else if (arg === '--target') {
      i += 1;
      if (i >= argv.length) throw new Error('--target requires <name>=<command>');
      const eq = argv[i].indexOf('=');
      if (eq <= 0 || eq === argv[i].length - 1) {
        throw new Error(`--target must be formatted as <name>=<command>, got "${argv[i]}"`);
      }
      const name = argv[i].slice(0, eq).trim();
      const parts = argv[i].slice(eq + 1).trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) {
        throw new Error(`--target "${name}" has an empty command`);
      }
      opts.targets.push({ name, cmd: parts[0], args: parts.slice(1) });
    } else if (arg === '--strict') {
      opts.strict = true;
    } else if (arg === '--out') {
      i += 1;
      if (i >= argv.length) throw new Error('--out requires a path');
      opts.outPath = argv[i];
    } else if (arg === '--') {
      const rest = argv.slice(i + 1);
      if (rest.length === 0) {
        throw new Error('Expected a command after "--"');
      }
      opts.targets.push({
        name: path.basename(rest[0]),
        cmd: rest[0],
        args: rest.slice(1),
      });
      break;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      const rest = argv.slice(i);
      opts.targets.push({
        name: path.basename(rest[0]),
        cmd: rest[0],
        args: rest.slice(1),
      });
      break;
    }
    i += 1;
  }

  if (opts.targets.length === 0) {
    throw new Error('At least one target command is required.');
  }

  if (opts.cacheState === 'auto') {
    opts.cacheState = opts.warmup > 0 ? 'warm_page_cache' : 'uncontrolled';
  }

  return opts;
}

// Mulberry32 deterministic PRNG for reproducible Fisher-Yates schedule shuffling.
function makePrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRandomizedSchedule(targetCount, runsPerTarget, seed) {
  const schedule = [];
  for (let t = 0; t < targetCount; t += 1) {
    for (let r = 0; r < runsPerTarget; r += 1) {
      schedule.push(t);
    }
  }
  const rand = makePrng(seed);
  for (let i = schedule.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = schedule[i];
    schedule[i] = schedule[j];
    schedule[j] = tmp;
  }
  return schedule;
}

function runSingleTrial(target, readyMarker, timeoutMs) {
  return new Promise((resolve) => {
    const startNs = process.hrtime.bigint();
    let settled = false;
    let outputBuf = '';
    let child;

    try {
      child = spawn(target.cmd, target.args, {
        stdio: readyMarker ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'ignore'],
      });
    } catch (err) {
      resolve({
        ok: false,
        durationMs: null,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const finish = (ok, endNs, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Number(endNs - startNs) / 1e6;
      resolve({ ok, durationMs: ok ? durationMs : null, error });
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill error if process already exited.
      }
      finish(false, process.hrtime.bigint(), `timeout after ${timeoutMs}ms`);
    }, timeoutMs);

    if (readyMarker) {
      const onChunk = (chunk) => {
        if (settled) return;
        outputBuf += chunk.toString('utf8');
        if (readyMarker.test(outputBuf)) {
          const hitNs = process.hrtime.bigint();
          try {
            child.kill('SIGTERM');
          } catch {
            // Ignore if already exiting.
          }
          finish(true, hitNs);
        }
      };
      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
    }

    child.on('error', (err) => {
      finish(false, process.hrtime.bigint(), err.message);
    });

    child.on('close', (code, signal) => {
      const endNs = process.hrtime.bigint();
      if (readyMarker) {
        finish(
          false,
          endNs,
          `exited before ready marker (code=${code}, signal=${signal ?? 'none'})`,
        );
      } else if (code === 0) {
        finish(true, endNs);
      } else {
        finish(false, endNs, `non-zero exit (code=${code}, signal=${signal ?? 'none'})`);
      }
    });
  });
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

// Nearest-rank percentile on an ascending sorted array (matches NIST / standard
// benchmark reporting without extrapolating beyond observed samples).
function nearestRankPercentile(sorted, p) {
  const n = sorted.length;
  if (n === 0) return null;
  const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
  return sorted[idx];
}

function summarize(samples) {
  if (samples.length === 0) {
    return null;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const variance =
    n > 1
      ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1)
      : 0;
  const p25 = nearestRankPercentile(sorted, 25);
  const p75 = nearestRankPercentile(sorted, 75);

  return {
    min: round3(sorted[0]),
    p50: round3(nearestRankPercentile(sorted, 50)),
    p95: round3(nearestRankPercentile(sorted, 95)),
    p99: round3(nearestRankPercentile(sorted, 99)),
    max: round3(sorted[n - 1]),
    mean: round3(mean),
    stddev: round3(Math.sqrt(variance)),
    iqr: round3(p75 - p25),
  };
}

function sanitizeHardwareProfile() {
  const cpus = os.cpus();
  const rawModel = cpus[0]?.model ? cpus[0].model.trim() : 'unknown';
  return {
    platform: process.platform,
    arch: process.arch,
    os_release: os.release(),
    cpu_model: rawModel || 'unknown',
    cpu_count: cpus.length,
    total_memory_mb: Math.round(os.totalmem() / 1_000_000),
    node_version: process.version,
  };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    printUsage(process.stderr);
    process.exit(2);
  }

  // Warmup phase (unmeasured).
  for (const target of opts.targets) {
    for (let w = 0; w < opts.warmup; w += 1) {
      await runSingleTrial(target, opts.readyMarker, opts.timeoutMs);
    }
  }

  // Randomized/interleaved measured phase.
  const buckets = opts.targets.map((target) => ({
    name: target.name,
    samples: [],
    failures: [],
  }));

  const schedule = buildRandomizedSchedule(opts.targets.length, opts.runs, opts.seed);
  for (const targetIdx of schedule) {
    const res = await runSingleTrial(
      opts.targets[targetIdx],
      opts.readyMarker,
      opts.timeoutMs,
    );
    if (res.ok && res.durationMs !== null) {
      buckets[targetIdx].samples.push(res.durationMs);
    } else {
      buckets[targetIdx].failures.push(res.error ?? 'unknown failure');
    }
  }

  const warnings = [];
  const releaseEligible = opts.runs >= REQUIRED_RELEASE_RUNS &&
    buckets.every((b) => b.failures.length === 0) &&
    opts.cacheState !== 'uncontrolled';

  if (opts.runs < REQUIRED_RELEASE_RUNS) {
    warnings.push(
      `Smoke run only (${opts.runs} < ${REQUIRED_RELEASE_RUNS} required release runs).`,
    );
  }
  if (opts.cacheState === 'uncontrolled') {
    warnings.push(
      'Cache state is uncontrolled; specify --cache-state warm_page_cache or cold_page_cache for release claims.',
    );
  }
  if (!opts.readyMarker) {
    warnings.push(
      'Measuring process_exit latency (no --ready-marker set); first-frame desktop claims require an explicit first-present marker.',
    );
  }

  const report = {
    schema_version: 'blood-react.startup-bench.v1',
    timestamp_utc: new Date().toISOString(),
    mode: opts.runs >= REQUIRED_RELEASE_RUNS ? 'release' : 'smoke',
    release_eligible: releaseEligible,
    required_release_runs: REQUIRED_RELEASE_RUNS,
    seed: opts.seed,
    randomized_interleaved: true,
    measurement_event: opts.readyMarker ? 'ready_marker' : 'process_exit',
    cache_state: opts.cacheState,
    warmup_runs_per_target: opts.warmup,
    measured_runs_per_target: opts.runs,
    hardware: sanitizeHardwareProfile(),
    memory_contract: {
      macos: 'phys_footprint + rss',
      linux: 'pss + private_dirty + rss',
      windows: 'private_working_set + commit + working_set',
      captured_in_this_run: false,
    },
    results: buckets.map((b) => ({
      name: b.name,
      runs_requested: opts.runs,
      runs_succeeded: b.samples.length,
      runs_failed: b.failures.length,
      unit: 'ms',
      percentile_method: 'nearest_rank',
      stats: summarize(b.samples),
      sample_errors: b.failures.slice(0, 5),
    })),
    contract_warnings: warnings,
  };

  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.outPath) {
    writeFileSync(opts.outPath, jsonText, 'utf8');
  } else {
    process.stdout.write(jsonText);
  }

  const anyFailure = buckets.some((b) => b.failures.length > 0);
  if (anyFailure || (opts.strict && !releaseEligible)) {
    process.exit(1);
  }
}

await main();
