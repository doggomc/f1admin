#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const Module = require('node:module');
const path = require('node:path');

const discord = require('discord.js');
const loginTokens = [];
let client;

class FakeClient extends EventEmitter {
  constructor() {
    super();
    this.guilds = { cache: new Map() };
    this.user = null;
    this.ready = false;
    this.destroyed = false;
    client = this;
  }
  async login(token) {
    loginTokens.push(token);
    if (loginTokens.length === 1) throw new Error('temporary gateway failure');
    this.user = {
      tag: 'FreeF1#0001',
      id: 'bot-user',
      setPresence: async () => {},
    };
    this.ready = true;
    queueMicrotask(() => this.emit(discord.Events.ClientReady));
    return token;
  }
  isReady() { return this.ready; }
  async destroy() { this.destroyed = true; }
}

class FakeREST {
  setToken() { return this; }
  async put() { return {}; }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'discord.js') return { ...discord, Client: FakeClient, REST: FakeREST };
  return originalLoad.call(this, request, parent, isMain);
};
const bot = require('../bot/discord-bot');
Module._load = originalLoad;

(async () => {
  const logs = [];
  const instance = bot.start({
    token: '  trimmed-test-token\n',
    ownerId: '915483308522086460',
    guildId: '',
    siteUrl: 'https://www.freef1.online',
    ticketsEnabled: false,
    readLocalJson: () => ({ guilds: {} }),
    writeLocalJson: () => true,
    upstash: null,
    fileKey: path.join(__dirname, 'startup-check.json'),
    log: (...args) => logs.push(args.join(' ')),
  });

  await new Promise(resolve => setTimeout(resolve, 1400));
  assert.deepEqual(loginTokens, ['trimmed-test-token', 'trimmed-test-token']);
  assert(logs.some(line => line.includes('starting Discord gateway connection')));
  assert(logs.some(line => line.includes('login failed: temporary gateway failure')));
  assert(logs.some(line => line.includes('retrying Discord gateway connection')));
  assert(logs.some(line => line.includes('connected as FreeF1#0001')));
  assert.equal(instance.isReady(), true);

  instance.stop();
  assert.equal(client.destroyed, true);

  const emptyLogs = [];
  const empty = bot.start({
    token: ' \n', ownerId: 'owner', ticketsEnabled: false,
    log: (...args) => emptyLogs.push(args.join(' ')),
  });
  assert(emptyLogs.some(line => line.includes('DISCORD_BOT_TOKEN is empty after trimming')));
  empty.stop();
  console.log('Discord startup: token normalization, retry, ready handling and shutdown passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
