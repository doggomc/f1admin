'use strict';
const assert = require('node:assert/strict');
const { PNG } = require('pngjs');
const { _test } = require('../bot/discord-bot');
const { gridSvg, gridDescription, renderGridImage, NAMES, LOGOS } = require('../bot/grid-image');
const { TEAMS, ALL_DRIVERS, gridPanelPayload } = _test;
(async () => {
const svg = gridSvg(TEAMS);
assert.equal(TEAMS.length, 11);
assert.equal(ALL_DRIVERS.length, 22);
for (const team of TEAMS) {
  assert(LOGOS[team.name]);
  assert(svg.includes('data:image/png;base64,'));
  for (const [, code] of team.drivers) assert(NAMES[code] && gridDescription(TEAMS).includes(NAMES[code]));
}
const image = await renderGridImage(TEAMS);
assert(image.length < 250_000, 'panel image remains small');
const decoded = PNG.sync.read(image);
assert.equal(decoded.width, 1100);
assert(decoded.height > 1000);
assert(svg.includes('16 | </tspan>') && svg.includes('Charles Leclerc'));
const payload = await gridPanelPayload({ emojiIds: {} });
assert.equal(payload.files[0].name, 'freef1-grid-2026-v2.png');
assert(payload.files[0].description.length <= 1024);
const buttons = payload.components.flatMap(row => row.toJSON().components);
assert.equal(buttons.length, 22);
assert(buttons.some(b => b.custom_id === 'freef1:grid:16' && b.label === '16 | LEC'));
const emojiButton = (await gridPanelPayload({ emojiIds: { '16': '123456789012345678' } })).components[0].toJSON().components[0];
assert.equal(emojiButton.label, '| LEC');
assert.equal(emojiButton.emoji.id, '123456789012345678');
assert.deepEqual(payload.allowedMentions, { parse: [] });
console.log(`Discord grid: 11 logos, 22 driver names and buttons, PNG ${image.length} bytes, static panel payload passed`);
})().catch(error => { console.error(error); process.exit(1); });
