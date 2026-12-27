#!/usr/bin/env node
/**
 * run-startup.mjs — Predeclared Blood React startup latency benchmark harness.
 *
 * Implements the release measurement contract:
 *  - >= 100 measured runs required for release-eligible claims.
 *  - Explicit release_eligible + ineligibility_reasons enforcement:
 *      * cold_page_cache requires warmup === 0 AND a verified --cache-drop-cmd
 *        succeeding before every measured trial.
 *      * warm_page_cache requires warmup >= 1 with zero warmup failures.
 *      * Warmup failures are recorded and fail closed (never discarded).
 *  - Deterministic Fisher-Yates randomized/interleaved trial schedule across
 *    all candidate targets to neutralize thermal and OS cache drift.
 *  - On --ready-marker match: records the exact nanosecond marker timestamp,
 *    then waits for child exit (SIGTERM -> bounded --cleanup-grace-ms -> SIGKILL)
 *    before launching the next trial so processes never overlap.
 *  - All trial/spawn errors are emitted as structured codes + sanitized target
 *    labels so raw filesystem paths never leak into JSON artifacts.
 *
 * Usage:
 *   node benchmarks/harness/run-startup.mjs [options] -- <cmd> [args...]
 *   node benchmarks/harness/run-startup.mjs [options] --target name=cmd [...]
 *   node benchmarks/harness/run-startup.mjs --self-test
 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REQUIRED_RELEASE_RUNS = 100;
const CACHE_STATE_ALIASES = new Map([
  ['cold', 'cold_page_cache'],
  ['cold_page_cache', 'cold_page_cache'],
  ['warm', 'warm_page_cache'],
  ['warm_page_cache', 'warm_page_cache'],
  ['uncontrolled', 'uncontrolled'],
]);

function printUsage(stream = process.stdout) {
  stream.write(`Usage:
  node benchmarks/harness/run-startup.mjs [options] -- <cmd> [args...]
  node benchmarks/harness/run-startup.mjs [options] --target <name>=<cmd> [...]
  node benchmarks/harness/run-startup.mjs --self-test

Options:
  --runs <N>                  Measured runs per target (default: 100; <100 marks smoke)
  --warmup <N>                Warmup runs per target before measurement (default: 0)
  --seed <uint32>             Deterministic PRNG seed for trial randomization (default: 1337)
  --cache-state <state>       cold_page_cache (cold) | warm_page_cache (warm) | uncontrolled
  --cache-drop-cmd <cmd>      Command executed before each measured trial to evict OS caches
  --ready-marker <regex>      Measure time until stdout/stderr matches regex, then wait for exit
  --timeout-ms <ms>           Per-run startup timeout in milliseconds (default: 30000)
  --cleanup-grace-ms <ms>     Grace period after SIGTERM before SIGKILL escalation (default: 2000)
  --target <name>=<cmd>       Add a named target (repeat for interleaved comparison)
  --strict                    Exit non-zero if release_eligible is false or any trial fails
  --out <path>                Write JSON report to file instead of stdout
  --self-test                 Run built-in regression test suite
  -h, --help                  Show this help
`);
}

function sanitizeTargetLabel(raw) {
  const base = path.basename(String(raw || 'target').trim());
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned || 'target';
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
    cacheDropCmd: null,
    readyMarker: null,
    timeoutMs: 30000,
    cleanupGraceMs: 2000,
    strict: false,
    selfTest: false,
    outPath: null,
    targets: [],
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage(process.stdout);
      process.exit(0);
    } else if (arg === '--self-test') {
      opts.selfTest = true;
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
      const normalized = CACHE_STATE_ALIASES.get(argv[i]);
      if (!normalized) {
        throw new Error(
          `--cache-state must be one of: cold_page_cache, warm_page_cache, uncontrolled (got "${argv[i]}")`,
        );
      }
      opts.cacheState = normalized;
    } else if (arg === '--cache-drop-cmd') {
      i += 1;
      if (i >= argv.length) throw new Error('--cache-drop-cmd requires a command');
      const parts = argv[i].trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) {
        throw new Error('--cache-drop-cmd must not be empty');
      }
      opts.cacheDropCmd = { cmd: parts[0], args: parts.slice(1) };
    } else if (arg === '--ready-marker') {
      i += 1;
      if (i >= argv.length) throw new Error('--ready-marker requires a regex');
      opts.readyMarker = new RegExp(argv[i]);
    } else if (arg === '--timeout-ms') {
      i += 1;
      if (i >= argv.length) throw new Error('--timeout-ms requires a value');
      opts.timeoutMs = parseIntArg('--timeout-ms', argv[i], 100);
    } else if (arg === '--cleanup-grace-ms') {
      i += 1;
      if (i >= argv.length) throw new Error('--cleanup-grace-ms requires a value');
      opts.cleanupGraceMs = parseIntArg('--cleanup-grace-ms', argv[i], 20);
    } else if (arg === '--target') {
      i += 1;
      if (i >= argv.length) throw new Error('--target requires <name>=<command>');
      const eq = argv[i].indexOf('=');
      if (eq <= 0 || eq === argv[i].length - 1) {
        throw new Error(`--target must be formatted as <name>=<command>, got "${argv[i]}"`);
      }
      const name = sanitizeTargetLabel(argv[i].slice(0, eq));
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
        name: sanitizeTargetLabel(rest[0]),
        cmd: rest[0],
        args: rest.slice(1),
      });
      break;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      const rest = argv.slice(i);
      opts.targets.push({
        name: sanitizeTargetLabel(rest[0]),
        cmd: rest[0],
        args: rest.slice(1),
      });
      break;
    }
    i += 1;
  }

  if (!opts.selfTest && opts.targets.length === 0) {
    throw new Error('At least one target command is required.');
  }

  if (opts.cacheState === 'auto') {
    opts.cacheState = opts.warmup > 0 ? 'warm_page_cache' : 'uncontrolled';
  }

  // Reject contradictory warm-cache + cache-drop combinations immediately.
  if (opts.cacheDropCmd !== null && opts.cacheState === 'warm_page_cache') {
    throw new Error(
      '--cache-drop-cmd cannot be combined with --cache-state warm_page_cache; use --cache-state cold_page_cache (with --warmup 0) or omit --cache-drop-cmd.',
    );
  }
  if (opts.cacheDropCmd !== null && opts.warmup > 0) {
    throw new Error(
      '--cache-drop-cmd cannot be combined with --warmup > 0; cold-cache measurements must set --warmup 0.',
    );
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

function makeSpawnError(targetName, err) {
  const code =
    err && typeof err === 'object' && typeof err.code === 'string'
      ? err.code
      : 'SPAWN_ERROR';
  return {
    kind: 'spawn_error',
    target: targetName,
    code,
  };
}

function runCacheDrop(cacheDropCmd, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    try {
      child = spawn(cacheDropCmd.cmd, cacheDropCmd.args, {
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    } catch (err) {
      resolve({ ok: false, error: makeSpawnError('cache_drop', err) });
      return;
    }

    const finish = (ok, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, error });
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore if already exited.
      }
      finish(false, {
        kind: 'cache_drop_timeout',
        target: 'cache_drop',
        timeout_ms: timeoutMs,
      });
    }, timeoutMs);

    child.on('error', (err) => {
      finish(false, makeSpawnError('cache_drop', err));
    });

    child.on('close', (code, signal) => {
      if (code === 0) {
        finish(true, null);
      } else {
        finish(false, {
          kind: 'cache_drop_non_zero_exit',
          target: 'cache_drop',
          exit_code: code,
          signal: signal ?? null,
        });
      }
    });
  });
}

function runSingleTrial(target, readyMarker, timeoutMs, cleanupGraceMs) {
  return new Promise((resolve) => {
    const startNs = process.hrtime.bigint();
    let settled = false;
    let markerMatched = false;
    let readyNs = null;
    let escalatedSigkill = false;
    let timedOut = false;
    let outputBuf = '';
    let child;
    let cleanupTimer = null;
    let hardReapTimer = null;

    const clearAllTimers = () => {
      clearTimeout(startupTimer);
      if (cleanupTimer !== null) clearTimeout(cleanupTimer);
      if (hardReapTimer !== null) clearTimeout(hardReapTimer);
    };

    const finish = (ok, durationMs, error = null, cleanupMs = null) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      resolve({
        ok,
        durationMs: ok ? durationMs : null,
        cleanupMs,
        escalatedSigkill,
        error,
      });
    };

    const startCleanup = () => {
      if (cleanupTimer !== null) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore if already exited.
      }
      cleanupTimer = setTimeout(() => {
        if (settled) return;
        escalatedSigkill = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore if already exited.
        }
        hardReapTimer = setTimeout(() => {
          finish(false, null, {
            kind: 'cleanup_reap_timeout',
            target: target.name,
            cleanup_grace_ms: cleanupGraceMs,
          });
        }, 2000);
      }, cleanupGraceMs);
    };

    try {
      child = spawn(target.cmd, target.args, {
        stdio: readyMarker ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'ignore'],
      });
    } catch (err) {
      resolve({
        ok: false,
        durationMs: null,
        cleanupMs: null,
        escalatedSigkill: false,
        error: makeSpawnError(target.name, err),
      });
      return;
    }

    const startupTimer = setTimeout(() => {
      if (settled || markerMatched) return;
      timedOut = true;
      escalatedSigkill = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore if already exited.
      }
      hardReapTimer = setTimeout(() => {
        finish(false, null, {
          kind: 'timeout',
          target: target.name,
          timeout_ms: timeoutMs,
        });
      }, 2000);
    }, timeoutMs);

    if (readyMarker) {
      const onChunk = (chunk) => {
        if (settled || markerMatched || timedOut) return;
        outputBuf += chunk.toString('utf8');
        if (readyMarker.test(outputBuf)) {
          readyNs = process.hrtime.bigint();
          markerMatched = true;
          clearTimeout(startupTimer);
          // Do NOT resolve before process termination: enforce serialized
          // cleanup so consecutive trials never overlap.
          startCleanup();
        }
      };
      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
    }

    child.on('error', (err) => {
      finish(false, null, makeSpawnError(target.name, err));
    });

    child.on('close', (code, signal) => {
      const closeNs = process.hrtime.bigint();
      if (timedOut) {
        finish(false, null, {
          kind: 'timeout',
          target: target.name,
          timeout_ms: timeoutMs,
        });
        return;
      }
      if (readyMarker) {
        if (markerMatched && readyNs !== null) {
          const durationMs = Number(readyNs - startNs) / 1e6;
          const cleanupMs = Number(closeNs - readyNs) / 1e6;
          finish(true, durationMs, null, round3(cleanupMs));
        } else {
          finish(false, null, {
            kind: 'early_exit_before_ready_marker',
            target: target.name,
            exit_code: code,
            signal: signal ?? null,
          });
        }
      } else if (code === 0) {
        const durationMs = Number(closeNs - startNs) / 1e6;
        finish(true, durationMs, null, 0);
      } else {
        finish(false, null, {
          kind: 'non_zero_exit',
          target: target.name,
          exit_code: code,
          signal: signal ?? null,
        });
      }
    });
  });
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

// Nearest-rank percentile on an ascending sorted array.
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

function runSelfTest() {
  const scriptPath = fileURLToPath(import.meta.url);
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'breact-startup-test-'));
  const assert = (cond, msg) => {
    if (!cond) {
      throw new Error(`SELF-TEST FAILED: ${msg}`);
    }
  };

  try {
    process.stdout.write('Running run-startup.mjs self-test...\n');

    // 1. Regression test (Finding #4a): 100 runs with --warmup 2 and --cache-state cold
    //    MUST NOT be release_eligible!
    const r1 = spawnSync(
      process.execPath,
      [
        scriptPath,
        '--runs', '100',
        '--warmup', '2',
        '--cache-state', 'cold',
        '--', process.execPath, '-e', 'process.exit(0)',
      ],
      { encoding: 'utf8' },
    );
    assert(r1.status === 0, `expected exit 0 for non-strict cold+warmup test, got ${r1.status}`);
    const j1 = JSON.parse(r1.stdout);
    assert(j1.release_eligible === false, '100 runs with warmup + cold_page_cache must have release_eligible=false');
    assert(
      Array.isArray(j1.ineligibility_reasons) &&
        j1.ineligibility_reasons.some((s) => s.includes('cold_cache_incompatible_with_warmup')) &&
        j1.ineligibility_reasons.some((s) => s.includes('cold_cache_unverified')),
      `expected concrete cold ineligibility_reasons, got ${JSON.stringify(j1.ineligibility_reasons)}`,
    );
    process.stdout.write('  [ok] Cold cache + warmup release_eligible=false with explicit ineligibility_reasons\n');

    // 2. Regression test (Finding #4b): failing warmup MUST be recorded and fail closed (not discarded).
    const r2 = spawnSync(
      process.execPath,
      [
        scriptPath,
        '--runs', '2',
        '--warmup', '2',
        '--cache-state', 'warm',
        '--', process.execPath, '-e', 'process.exit(1)',
      ],
      { encoding: 'utf8' },
    );
    assert(r2.status !== 0, 'failing warmup must exit non-zero');
    const j2 = JSON.parse(r2.stdout);
    assert(j2.release_eligible === false, 'failing warmup must set release_eligible=false');
    assert(j2.results[0].warmup_runs_failed === 2, `expected warmup_runs_failed=2, got ${j2.results[0].warmup_runs_failed}`);
    assert(
      j2.ineligibility_reasons.includes('warmup_trial_failures_present'),
      `expected warmup_trial_failures_present in ${JSON.stringify(j2.ineligibility_reasons)}`,
    );
    process.stdout.write('  [ok] Failed warmup recorded in JSON and failed closed\n');

    // 3. Regression test (Finding #5a): delayed-exit child after ready-marker MUST NOT overlap across trials.
    const logPath = path.join(tmpDir, 'overlap.log');
    const delayedScript = path.join(tmpDir, 'delayed_ready.mjs');
    writeFileSync(
      delayedScript,
      `import { appendFileSync } from 'node:fs';
const logFile = process.argv[2];
appendFileSync(logFile, 'START ' + process.pid + '\\n');
process.on('SIGTERM', () => {
  setTimeout(() => {
    appendFileSync(logFile, 'EXIT ' + process.pid + '\\n');
    process.exit(0);
  }, 150);
});
process.stdout.write('READY\\n');
setInterval(() => {}, 1000);
`,
      'utf8',
    );
    const r3 = spawnSync(
      process.execPath,
      [
        scriptPath,
        '--runs', '3',
        '--ready-marker', 'READY',
        '--cleanup-grace-ms', '1000',
        '--', process.execPath, delayedScript, logPath,
      ],
      { encoding: 'utf8' },
    );
    assert(r3.status === 0, `delayed-exit test failed with status ${r3.status}: ${r3.stderr}`);
    const events = readFileSync(logPath, 'utf8').trim().split('\n');
    assert(events.length === 6, `expected 6 START/EXIT events, got ${events.length}: ${events.join(', ')}`);
    for (let k = 0; k < 6; k += 2) {
      assert(events[k].startsWith('START ') && events[k + 1].startsWith('EXIT '),
        `processes overlapped! events=${JSON.stringify(events)}`);
      assert(events[k].split(' ')[1] === events[k + 1].split(' ')[1],
        `interleaved PIDs detected! events=${JSON.stringify(events)}`);
    }
    process.stdout.write('  [ok] Delayed-exit ready-marker child: zero overlap across 3 trials (strict START/EXIT pairs)\n');

    // 4. Regression test (Finding #5b): child ignoring SIGTERM escalates to SIGKILL without hanging.
    const ignoreTermScript = path.join(tmpDir, 'ignore_sigterm.mjs');
    writeFileSync(
      ignoreTermScript,
      `process.on('SIGTERM', () => {});
process.stdout.write('READY\\n');
setInterval(() => {}, 1000);
`,
      'utf8',
    );
    const r4 = spawnSync(
      process.execPath,
      [
        scriptPath,
        '--runs', '2',
        '--ready-marker', 'READY',
        '--cleanup-grace-ms', '100',
        '--', process.execPath, ignoreTermScript,
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert(r4.status === 0, `ignore-SIGTERM escalation failed with status ${r4.status}: ${r4.stderr}`);
    const j4 = JSON.parse(r4.stdout);
    assert(j4.results[0].cleanup_sigkill_escalations === 2,
      `expected 2 SIGKILL escalations, got ${j4.results[0].cleanup_sigkill_escalations}`);
    process.stdout.write('  [ok] SIGTERM-ignoring child cleanly escalated to SIGKILL within cleanup grace\n');

    // 5. Regression test (Finding #6): spawn failure on absolute path must NEVER leak raw path into JSON.
    const secretPath = '/nonexistent/private-sentinel-user/secret-build-dir/missing-binary';
    const r5 = spawnSync(
      process.execPath,
      [scriptPath, '--runs', '1', '--', secretPath],
      { encoding: 'utf8' },
    );
    assert(r5.status !== 0, 'missing binary must exit non-zero');
    assert(!r5.stdout.includes('/nonexistent/'), `JSON leaked absolute path prefix: ${r5.stdout}`);
    assert(!r5.stdout.includes('private-sentinel-user'), `JSON leaked username: ${r5.stdout}`);
    assert(!r5.stdout.includes('secret-build-dir'), `JSON leaked build dir: ${r5.stdout}`);
    const j5 = JSON.parse(r5.stdout);
    assert(
      j5.results[0].sample_errors[0]?.code === 'ENOENT' &&
      j5.results[0].sample_errors[0]?.target === 'missing-binary',
      `expected structured ENOENT error with basename target, got ${JSON.stringify(j5.results[0].sample_errors)}`,
    );
    process.stdout.write('  [ok] Spawn error sanitization: structured ENOENT emitted with zero raw filesystem paths\n');

    // 6. Regression test: contradictory --cache-state warm_page_cache + --cache-drop-cmd MUST be rejected.
    const r6 = spawnSync(
      process.execPath,
      [
        scriptPath,
        '--runs', '100',
        '--warmup', '1',
        '--cache-state', 'warm_page_cache',
        '--cache-drop-cmd', 'node -e process.exit(0)',
        '--', process.execPath, '-e', 'process.exit(0)',
      ],
      { encoding: 'utf8' },
    );
    assert(r6.status === 2, `contradictory warm_page_cache + --cache-drop-cmd must exit 2, got ${r6.status}`);
    assert(
      r6.stderr.includes('--cache-drop-cmd cannot be combined with --cache-state warm_page_cache'),
      `expected clear validation message, got: ${r6.stderr}`,
    );
    process.stdout.write('  [ok] Contradictory warm_page_cache + --cache-drop-cmd rejected cleanly (exit 2)\n');

    process.stdout.write('SELF-TEST PASSED: all run-startup.mjs regression checks succeeded.\n');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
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

  if (opts.selfTest) {
    try {
      runSelfTest();
      process.exit(0);
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }

  const buckets = opts.targets.map((target) => ({
    name: target.name,
    warmupSucceeded: 0,
    warmupFailed: 0,
    warmupErrors: [],
    samples: [],
    cleanupSamples: [],
    sigkillEscalations: 0,
    failures: [],
  }));

  // Warmup phase (unmeasured for latency, but failures are ALWAYS recorded).
  for (let t = 0; t < opts.targets.length; t += 1) {
    for (let w = 0; w < opts.warmup; w += 1) {
      const res = await runSingleTrial(
        opts.targets[t],
        opts.readyMarker,
        opts.timeoutMs,
        opts.cleanupGraceMs,
      );
      if (res.ok) {
        buckets[t].warmupSucceeded += 1;
      } else {
        buckets[t].warmupFailed += 1;
        buckets[t].warmupErrors.push(res.error ?? { kind: 'unknown_error', target: opts.targets[t].name });
      }
    }
  }

  // Randomized/interleaved measured phase.
  let cacheDropAttempted = 0;
  let cacheDropSucceeded = 0;
  let cacheDropFailed = 0;
  const cacheDropErrors = [];

  const schedule = buildRandomizedSchedule(opts.targets.length, opts.runs, opts.seed);
  for (const targetIdx of schedule) {
    if (opts.cacheDropCmd) {
      cacheDropAttempted += 1;
      const dropRes = await runCacheDrop(opts.cacheDropCmd, opts.timeoutMs);
      if (dropRes.ok) {
        cacheDropSucceeded += 1;
      } else {
        cacheDropFailed += 1;
        cacheDropErrors.push(dropRes.error ?? { kind: 'cache_drop_error', target: 'cache_drop' });
      }
    }

    const res = await runSingleTrial(
      opts.targets[targetIdx],
      opts.readyMarker,
      opts.timeoutMs,
      opts.cleanupGraceMs,
    );
    if (res.escalatedSigkill) {
      buckets[targetIdx].sigkillEscalations += 1;
    }
    if (res.ok && res.durationMs !== null) {
      buckets[targetIdx].samples.push(res.durationMs);
      if (res.cleanupMs !== null) {
        buckets[targetIdx].cleanupSamples.push(res.cleanupMs);
      }
    } else {
      buckets[targetIdx].failures.push(
        res.error ?? { kind: 'unknown_error', target: opts.targets[targetIdx].name },
      );
    }
  }

  const anyMeasuredFailure = buckets.some((b) => b.failures.length > 0);
  const anyWarmupFailure = buckets.some((b) => b.warmupFailed > 0);
  const anyCacheDropFailure = cacheDropFailed > 0;
  const cacheDropVerified =
    opts.cacheDropCmd !== null &&
    cacheDropAttempted === schedule.length &&
    cacheDropSucceeded === schedule.length &&
    cacheDropFailed === 0;

  const ineligibilityReasons = [];
  if (opts.runs < REQUIRED_RELEASE_RUNS) {
    ineligibilityReasons.push(
      `measured_runs_below_minimum (${opts.runs} < ${REQUIRED_RELEASE_RUNS})`,
    );
  }
  if (anyMeasuredFailure) {
    ineligibilityReasons.push('measured_trial_failures_present');
  }
  if (anyWarmupFailure) {
    ineligibilityReasons.push('warmup_trial_failures_present');
  }
  if (anyCacheDropFailure) {
    ineligibilityReasons.push('cache_drop_command_failures_present');
  }
  if (opts.cacheState === 'uncontrolled') {
    ineligibilityReasons.push('cache_state_uncontrolled');
  }
  if (opts.cacheState === 'cold_page_cache' && opts.warmup > 0) {
    ineligibilityReasons.push(
      `cold_cache_incompatible_with_warmup (warmup must be 0, got ${opts.warmup})`,
    );
  }
  if (opts.cacheState === 'cold_page_cache' && !cacheDropVerified) {
    ineligibilityReasons.push(
      'cold_cache_unverified (requires successful --cache-drop-cmd before every measured trial)',
    );
  }
  if (opts.cacheState === 'warm_page_cache' && opts.warmup === 0) {
    ineligibilityReasons.push('warm_cache_requires_warmup (warmup must be >= 1)');
  }

  const warnings = [];
  if (!opts.readyMarker) {
    warnings.push(
      'Measuring process_exit latency (no --ready-marker set); first-frame desktop claims require an explicit first-present marker.',
    );
  }

  const releaseEligible = ineligibilityReasons.length === 0;

  const report = {
    schema_version: 'blood-react.startup-bench.v1',
    timestamp_utc: new Date().toISOString(),
    mode: opts.runs >= REQUIRED_RELEASE_RUNS ? 'release' : 'smoke',
    release_eligible: releaseEligible,
    ineligibility_reasons: ineligibilityReasons,
    required_release_runs: REQUIRED_RELEASE_RUNS,
    seed: opts.seed,
    randomized_interleaved: true,
    measurement_event: opts.readyMarker ? 'ready_marker' : 'process_exit',
    cache_state: opts.cacheState,
    cache_drop_verified: cacheDropVerified,
    cache_drop_stats: {
      attempted: cacheDropAttempted,
      succeeded: cacheDropSucceeded,
      failed: cacheDropFailed,
      sample_errors: cacheDropErrors.slice(0, 5),
    },
    warmup_runs_per_target: opts.warmup,
    measured_runs_per_target: opts.runs,
    cleanup_grace_ms: opts.cleanupGraceMs,
    hardware: sanitizeHardwareProfile(),
    memory_contract: {
      macos: 'phys_footprint + rss',
      linux: 'pss + private_dirty + rss',
      windows: 'private_working_set + commit + working_set',
      captured_in_this_run: false,
    },
    results: buckets.map((b) => ({
      name: b.name,
      warmup_runs_requested: opts.warmup,
      warmup_runs_succeeded: b.warmupSucceeded,
      warmup_runs_failed: b.warmupFailed,
      warmup_errors: b.warmupErrors.slice(0, 5),
      runs_requested: opts.runs,
      runs_succeeded: b.samples.length,
      runs_failed: b.failures.length,
      cleanup_sigkill_escalations: b.sigkillEscalations,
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

  const anyFailure = anyMeasuredFailure || anyWarmupFailure || anyCacheDropFailure;
  if (anyFailure || (opts.strict && !releaseEligible)) {
    process.exit(1);
  }
}

await main();
