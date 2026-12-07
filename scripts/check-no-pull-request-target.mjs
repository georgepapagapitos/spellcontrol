#!/usr/bin/env node
// Guard: no workflow under .github/workflows triggers on `pull_request_target`.
//
// GitHub's default Actions event policy blocks `pull_request_target` on public
// repositories, enforced from 2026-12-02. A workflow that uses it never starts:
// every run ends in `startup_failure`, with no job log and no failed check on
// the PR, so nothing says it stopped. dependabot-auto-merge.yml did exactly
// that from 2026-12-04 until it moved to `workflow_run`. Allowing the event
// back would take a repo Actions policy, and the event is the classic "pwn
// request" hazard besides, so the answer is a different trigger: see the
// header of .github/workflows/dependabot-auto-merge.yml.
//
// Run by CI's `shared packages — registration` job. Run it locally with
// `node scripts/check-no-pull-request-target.mjs`.

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIR = join(ROOT, '.github', 'workflows');
const EVENT = 'pull_request_target';

/** The event names a workflow's `on:` lists, in any of its three shapes. */
function events(on) {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (on && typeof on === 'object') return Object.keys(on);
  return [];
}

const offenders = [];
const unreadable = [];
for (const name of readdirSync(DIR).sort()) {
  if (!/\.ya?ml$/i.test(name)) continue;
  let doc;
  try {
    doc = parse(readFileSync(join(DIR, name), 'utf8'));
  } catch (err) {
    unreadable.push(`.github/workflows/${name}: ${err.message.split('\n')[0]}`);
    continue;
  }
  // YAML 1.1 readers turn a bare `on` key into `true`; accept either.
  const on = doc?.on ?? doc?.true;
  if (events(on).includes(EVENT)) offenders.push(`.github/workflows/${name}`);
}

if (unreadable.length) {
  console.error(
    `${unreadable.join('\n')}\n\nThese workflow files do not parse as YAML, so ` +
      `this check cannot tell whether they trigger on \`${EVENT}\`. Fix the YAML.`
  );
}
if (offenders.length) {
  console.error(
    `${offenders.join('\n')}\n\n` +
      `These workflows trigger on \`${EVENT}\`. GitHub's default Actions event policy ` +
      `blocks that event on public repositories (enforced from 2026-12-02), so the ` +
      `workflow never starts: each run ends in startup_failure, silently. Use ` +
      `\`pull_request\`, or \`workflow_run\` when the job needs secrets, the way ` +
      `dependabot-auto-merge.yml does (its header explains why). Do not add an ` +
      `Actions policy to allow the event back.`
  );
}
if (unreadable.length || offenders.length) process.exit(1);
console.log(`No workflow triggers on ${EVENT}.`);
