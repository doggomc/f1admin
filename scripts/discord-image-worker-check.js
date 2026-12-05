#!/usr/bin/env node
'use strict';

/* The Discord bot draws its images on a worker thread so the public API in the same process
   never waits for a render. This guards the three things that could silently regress:
   identical bytes, a responsive request thread, and a worker that recovers from failures. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { _test } = require('../bot/discord-bot');
const core = require('../bot/image-render-core');
const render = require('../bot/image-render');
const alert = require('../bot/alert-image');
const grid = require('../bot/grid-image');
const poll = require('../bot/poll-image');
const polls = require('../bot/polls');
const resultsImage = require('../bot/results-image');
const { jolpiRaceResult } = require('../bot/results-service');

const FONTS = ['DejaVuSans-Bold.ttf', 'Archivo-Bold.ttf'].map(f => path.join(root, 'assets', 'fonts', f));
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const event = { name: 'São Paulo Grand Prix', round: 20, locality: 'São Paulo', country: 'Brazil' };
const session = { name: 'Race', ts: Date.parse('2026-11-15T18:00:00Z') };
const race = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-results.json'), 'utf8'));
const raceResult = jolpiRaceResult(race);
const pollObject = polls.createPoll({ guildId: 'guild', channelId: 'channel', event: { name: 'São Paulo Grand Prix' }, session: { name: 'Race', slug: 'race' }, drivers: _test.ALL_DRIVERS });

/* Longest gap between two turns of the request thread while `work` runs. */
async function longestStall(work) {
  let last = performance.now();
  let worst = 0;
  const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 1);
  try {
    const result = await work();
    await new Promise(resolve => setTimeout(resolve, 5)); // let the timer report the final gap
    return { result, worst };
  } finally { clearInterval(timer); }
}

(async () => {
  const cases = [
    ['session alert', alert.alertSvg(event, session, 'end', 1234), undefined, () => alert.renderAlertImage(event, session, 'end', 1234)],
    ['replay announcement', alert.replaySvg(event, session), undefined, () => alert.renderReplayImage(event, session)],
    ['alerts panel', alert.alertsPanelSvg(), undefined, () => alert.renderAlertsPanelImage()],
    ['website card', alert.websiteSvg(), undefined, () => alert.renderWebsiteImage()],
    ['driver grid', grid.gridSvg(_test.TEAMS), undefined, () => grid.renderGridImage(_test.TEAMS)],
    ['team grid', grid.gridSvg(_test.TEAMS, true), undefined, () => grid.renderGridImage(_test.TEAMS, true)],
    ['poll card', poll.pollSvg(pollObject), undefined, () => poll.renderPollImage(pollObject)],
    ['session results', resultsImage.svgForResults(raceResult), 'results', () => resultsImage.renderResultsImage(raceResult)],
  ];

  // 1. The request thread used to be blocked for the whole render; the worker must keep it free.
  const slow = await longestStall(() => Promise.resolve().then(() => core.render(alert.alertSvg(event, session, 'live'), FONTS)));
  const fast = await longestStall(() => alert.renderAlertImage(event, session, 'live'));
  console.log(`request thread held ${slow.worst.toFixed(0)} ms by a direct render, ${fast.worst.toFixed(0)} ms with the worker`);
  assert(slow.worst > 100, 'the direct render must be slow enough for this check to mean something');
  assert(fast.worst < slow.worst / 4, `the worker must keep the request thread free (was ${fast.worst.toFixed(0)} ms)`);
  assert(fast.worst < 120, `no single stall over 120 ms (was ${fast.worst.toFixed(0)} ms)`);
  assert.equal(sha(fast.result), sha(slow.result), 'worker output must equal the direct render');

  // 2. Every image is byte-for-byte what the synchronous code produced.
  for (const [label, svg, mode, run] of cases) {
    const expected = core.render(svg, FONTS, mode);
    const actual = await run();
    assert(Buffer.isBuffer(actual), `${label}: a Buffer comes back`);
    assert.equal(sha(actual), sha(expected), `${label}: identical bytes`);
    assert.equal(actual.length, expected.length, `${label}: identical size`);
    console.log(`  ${label.padEnd(20)} ${actual.length} bytes  ${sha(actual).slice(0, 16)}`);
  }

  // 3. One thread serves overlapping jobs, each with its own answer.
  const together = await Promise.all([
    alert.renderAlertImage(event, session, 'start'),
    alert.renderAlertImage(event, session, 'live'),
    alert.renderAlertImage(event, session, 'end', 7),
    resultsImage.renderResultsImage(raceResult),
  ]);
  assert.equal(sha(together[0]), sha(core.render(alert.alertSvg(event, session, 'start'), FONTS)));
  assert.equal(sha(together[1]), sha(core.render(alert.alertSvg(event, session, 'live'), FONTS)));
  assert.equal(sha(together[2]), sha(core.render(alert.alertSvg(event, session, 'end', 7), FONTS)));
  assert.equal(sha(together[3]), sha(core.render(resultsImage.svgForResults(raceResult), FONTS, 'results')));
  assert.equal(render.stats().pending, 0, 'no job is left waiting');
  assert.equal(render.stats().running, true, 'the worker stays up between jobs');

  // 4. A bad image fails that job only; the thread keeps serving.
  await assert.rejects(() => render.renderPngAsync('<svg', { fonts: FONTS }), /./);
  const afterFailure = await alert.renderAlertImage(event, session, 'live');
  assert.equal(sha(afterFailure), sha(core.render(alert.alertSvg(event, session, 'live'), FONTS)), 'still correct after a failed job');

  // 5. A job caught by a stop fails instead of hanging, and the next job gets a fresh thread.
  const caught = render.renderPngAsync(alert.alertsPanelSvg(), { fonts: FONTS });
  render.shutdown();
  await assert.rejects(() => caught, /stopped/);
  assert.equal(render.stats().running, false);
  assert.equal(render.stats().pending, 0);
  const revived = await alert.renderWebsiteImage();
  assert.equal(sha(revived), sha(core.render(alert.websiteSvg(), FONTS)), 'a fresh thread renders the same bytes');
  const again = await alert.renderAlertsPanelImage();
  assert.equal(sha(again), sha(core.render(alert.alertsPanelSvg(), FONTS)), 'cached panel art is still correct');
  render.shutdown();

  console.log('Discord image worker: identical bytes, free request thread, overlap, failure recovery and restart passed');
})().catch(error => { console.error(error); process.exit(1); });
