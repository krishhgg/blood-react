/**
 * The differences from Chrome that we know of, for the scripts that compare text on the Mac. Each script has a list in
 * `scripts/known-differences/`, with the versions of macOS and Chrome that it was recorded with.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_ROOT } from './style-contract.mjs';

/** Reads `CHROME [DIR] [--record]`, or ends the script. DIR is only for scripts that write pictures. */
export function readArguments(script, takesDir) {
  const all = process.argv.slice(2);
  const [chrome, dir, ...rest] = all.filter((each) => each !== '--record');
  if (chrome === undefined || rest.length > 0 || (dir !== undefined && !takesDir)) {
    console.error(`Usage: node scripts/${script}.mjs CHROME ${takesDir ? '[DIR] ' : ''}[--record]`);
    process.exit(2);
  }
  return { chrome, dir, isRecording: all.includes('--record') };
}

/**
 * `found` is a Map from the name of each case that differs to how it differs. Prints what is not in the list, or is
 * there in another way, and returns the exit code: 1 if there is any. When recording, `found` becomes the list.
 */
export function judge(script, chrome, found, isRecording) {
  const file = path.join(REPO_ROOT, 'scripts/known-differences', `${script}.json`);
  const versionOf = (program, option) => execFileSync(program, [option], { encoding: 'utf8' }).trim();
  const versions = { macOS: versionOf('sw_vers', '-productVersion'), chrome: versionOf(chrome, '--version') };
  if (isRecording) {
    fs.writeFileSync(file, `${JSON.stringify({ ...versions, differences: Object.fromEntries(found) }, null, 2)}\n`);
    console.log(`Recorded ${found.size} differences`);
    return 0;
  }
  const { differences, ...recorded } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const known = new Map(Object.entries(differences));
  for (const [name, version] of Object.entries(versions)) {
    if (version !== recorded[name]) console.log(`The known differences are of ${name} ${recorded[name]}, and this is ${version}`);
  }
  const changed = [...found].filter(([name, how]) => known.get(name) !== how);
  for (const [name, how] of changed) console.log(`NEW ${name}: ${how}${known.has(name) ? `. Known was: ${known.get(name)}` : ''}`);
  const gone = [...known.keys()].filter((name) => !found.has(name));
  for (const name of gone) console.log(`No longer differs: ${name}`);
  console.log(`${found.size - changed.length} known differences, ${changed.length} new or changed, ${gone.length} gone${gone.length > 0 ? '. Record the list again with --record' : ''}`);
  return changed.length === 0 ? 0 : 1;
}
