#!/usr/bin/env node
'use strict';

/* Guard the retained Discord companion features while ensuring the optional
   voice relay stays fully removed. */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const botPath = path.join(root, 'bot', 'discord-bot.js');
const bot = fs.readFileSync(botPath, 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
const commandStart = bot.indexOf('const commands = [');
const commandEnd = bot.indexOf('/* ── interactions ── */', commandStart);
const commandBlock = commandStart >= 0 && commandEnd > commandStart
  ? bot.slice(commandStart, commandEnd)
  : '';

const results = [];
const check = (label, pass, detail = '') => results.push({ label, pass: Boolean(pass), detail });
const retainedCommands = ['rolemenu', 'alertsmenu', 'config', 'status', 'live', 'test', 'emojis', 'website'];

const isRegistered = name => commandBlock.includes(`name: '${name}'`);
check('command registration retains every non-relay bot command', Boolean(commandBlock) &&
  retainedCommands.every(isRegistered),
  retainedCommands.filter(name => !isRegistered(name)).join(', '));
check('retained commands still have their interaction handlers',
  retainedCommands.every(name => name === 'website' || bot.includes(`if (cmd === '${name}')`)),
  retainedCommands.filter(name => name !== 'website' && !bot.includes(`if (cmd === '${name}')`)).join(', '));
check('session-alert scheduler and bot presence remain',
  /async function tick\s*\(/.test(bot) && /setInterval\(\(\) => \{ tick\(\)/.test(bot) &&
  /async function syncPresence\s*\(/.test(bot));
check('driver-role and alert-panel interactions remain',
  /async function handleGridButton\s*\(/.test(bot) && /async function handleAlertsButton\s*\(/.test(bot) &&
  /client\.on\(Events\.MessageReactionAdd/.test(bot));
check('website image and session-alert helper remain',
  /function websitePayload\s*\(/.test(bot) && /function sessionEmbed\s*\(/.test(bot));
check('voice relay runtime and slash command are removed',
  !/relayModule|\brelay\.(?:start|stop|status|setPaused|stopAll)|name:\s*['"]watchparty['"]|GuildVoiceStates|VoiceStateUpdate/.test(bot));
check('voice dependencies and deployment settings are removed',
  !/@discordjs\/(?:voice|opus)|ffmpeg-static|FREEF1_AUDIO_URL|FFMPEG_PATH|APEX_AUDIO_URL/.test(
    JSON.stringify(packageJson) + server + envExample));
check('legacy persisted relay state is cleared without replacing other bot settings',
  /delete g\.relay/.test(bot) && /delete g\.config\.audioUrl/.test(bot));
check('Help ticket Message Content intent is requested only behind the explicit feature flag',
  /const ticketFeatureEnabled = deps\.ticketsEnabled === true && Boolean\(deps\.guildId && OWNER_ID\)/.test(bot) &&
  /\.\.\.\(ticketFeatureEnabled \? \[GatewayIntentBits\.MessageContent\] : \[\]\)/.test(bot) &&
  /DISCORD_TICKETS_ENABLED/.test(server));
check('Help tickets create private sequential text channels and expose history/message/delete methods',
  /type: ChannelType\.GuildText/.test(bot) && /name: ticketId/.test(bot) &&
  /deny: \[PermissionFlagsBits\.ViewChannel\]/.test(bot) &&
  /guild\.channels\.create\(options\)/.test(bot) &&
  ['createTicketChannel', 'sendTicketMessage', 'fetchTicketMessages', 'deleteTicketChannel'].every(name => bot.includes(name)));
check('typed private-channel replies are relayed through MessageCreate and server ticket service',
  /client\.on\(Events\.MessageCreate/.test(bot) && /onTicketReply\(\{/.test(bot) &&
  /handleStaffReply\(message\)/.test(server) && /\/api\/help\/events/.test(server));
check('Help API has no upload endpoint and documents required ticket storage and Discord setup',
  /uploadsEnabled:\s*false/.test(server) && /DISCORD_TICKET_CATEGORY_ID/.test(envExample) &&
  /DISCORD_TICKET_STAFF_ROLE_ID/.test(envExample) && /Message Content Intent/.test(fs.readFileSync(path.join(root, 'bot', 'README.md'), 'utf8')) &&
  /persistent disk/.test(fs.readFileSync(path.join(root, 'RENDER.md'), 'utf8')));
check('session-alert scheduler deduplicates across overlapping instances and edits in place by ID',
  /claimAlert\(guildId,\s*keySoon\)/.test(bot) &&
  /claimAlert\(guildId,\s*keyLive\)/.test(bot) &&
  /'NX',\s*'EX'/.test(bot) &&
  /store\.load\(\{\s*refresh:\s*true\s*\}\)/.test(bot) &&
  /channel\.messages\.edit\(soonMsgId/.test(bot) &&
  /10008/.test(bot));
check('session alerts recover the session\'s own message when the stored id is stale',
  (bot.match(/findSessionAlert\(channel, ev, sess/g) || []).length === 3 &&
  /st\.sent\[keyEnded\] = \{ messageId: targetId \|\| 'none', at: now, done,/.test(bot) &&
  /if \(!claim\.acquired\) await store\.load\(\{ refresh: true \}\);/.test(bot));
(async () => {
  const { _test: botTest } = require('../bot/discord-bot');
  const ev = { name: 'Abu Dhabi Grand Prix' }, sess = { name: 'Practice 2' };
  const msg = (id, description, ts, author = 'bot1') => ({ id, author: { id: author }, createdTimestamp: ts, attachments: new Map([['a', { description }]]) });
  const channel = (list, unreadable = false) => ({ messages: { fetch: async () => { if (unreadable) throw Object.assign(new Error('Missing Access'), { code: 50001 }); return new Map(list.map(m => [m.id, m])); } } });
  const found = await botTest.findSessionAlert(channel([
    msg('1', 'Abu Dhabi Grand Prix, Practice 1: starting soon', 10),
    msg('2', 'Abu Dhabi Grand Prix, Practice 2: starting soon', 20),
    msg('3', 'Abu Dhabi Grand Prix, Practice 2: live now', 30),
    msg('4', 'Abu Dhabi Grand Prix, Practice 2: live now', 40, 'someone-else'),
  ]), ev, sess, 'bot1');
  check('recovery picks the newest own alert for that session only', found && found.id === '3');
  check('recovery reports an empty channel as null', await botTest.findSessionAlert(channel([msg('1', 'Abu Dhabi Grand Prix, Practice 1: starting soon', 10)]), ev, sess, 'bot1') === null);
  check('recovery reports an unreadable channel as undefined so the caller retries', await botTest.findSessionAlert(channel([], true), ev, sess, 'bot1') === undefined);
  const failed = results.filter(r => !r.pass);
  for (const r of results) console.log(`${r.pass ? '  ok ' : ' FAIL '} ${r.label}${r.detail ? ' — ' + r.detail : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
const { _test: botTest } = require('../bot/discord-bot');
const grid = botTest.driverPanelEmbed('https://freef1-live.vercel.app');
const gridButtons = botTest.gridRows({ emojiIds: { '51': '123456789012345678' } }).flatMap(row => row.toJSON().components);
check('Haas grid offers Camara 51 instead of Ocon and has a matching emoji asset',
  botTest.ALL_DRIVERS.some(d => d.num === 51 && d.code === 'CAM' && d.team === 'Haas') &&
  !botTest.ALL_DRIVERS.some(d => d.num === 31) && grid.description.includes('51 CAM') &&
  gridButtons.some(b => b.custom_id === 'freef1:grid:51' && b.label === '| CAM' && b.emoji?.id === '123456789012345678') &&
  !gridButtons.some(b => b.custom_id === 'freef1:grid:31') && fs.existsSync(path.join(root, 'assets/emoji/n51.png')));
check('static panels are not checked or edited at startup',
  !/refreshGridPanel|refreshAlertsPanel|gridPanelNeedsUpdate/.test(bot));
check('/website sends a PNG with the existing link buttons',
  /await interaction\.deferReply\(\)/.test(bot) && /interaction\.editReply\(await websitePayload\(/.test(bot) &&
  /freef1-website\.png/.test(bot) && /websiteRow\(siteUrl, inviteUrl\)/.test(bot));
check('ticket staff role 1566540793794134226 is granted access on new and existing ticket channels',
  Array.isArray(botTest.DEFAULT_TICKET_STAFF_ROLE_IDS) &&
  botTest.DEFAULT_TICKET_STAFF_ROLE_IDS.includes('1566540793794134226') &&
  botTest.parseTicketStaffRoleIds('').includes('1566540793794134226') &&
  botTest.parseTicketStaffRoleIds('1566540793794134226, 222222222222222222').length === 2 &&
  /for \(const roleId of ticketStaffRoleIds\)/.test(bot) &&
  /syncTicketChannelPermissions/.test(bot));
check('bot invite permissions now include Manage Channels',
  /permissions=1342262352/.test(fs.readFileSync(path.join(root, 'bot', 'README.md'), 'utf8')));

let failures = 0;
for (const result of results) {
  if (!result.pass) failures++;
  console.log(`  ${result.pass ? 'ok  ' : 'FAIL'}  ${result.label}${result.pass || !result.detail ? '' : `  →  ${result.detail}`}`);
}
console.log(`\n${results.length - failures}/${results.length} checks passed`);
process.exit(failures ? 1 : 0);
