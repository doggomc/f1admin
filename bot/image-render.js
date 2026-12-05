'use strict';

/* Off-thread image rendering for the Discord bot.
   The bot runs inside the public API process, so a rasterise + PNG re-encode on the main
   thread would hold every visitor request for the length of the render. Every image goes
   through one worker thread instead, which is stopped again after a minute without work.
   Output is byte-for-byte what the synchronous code produced. */
const path = require('path');
const { Worker } = require('worker_threads');
const { indexedPng } = require('./image-render-core');

const IDLE_STOP_MS = 60_000;
let worker = null;
let idleTimer = null;
let nextId = 0;
const pending = new Map();

function clearIdleTimer() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

/* Only the jobs that were sent to `thread` fail: a thread that is being replaced must
   never take down the jobs of its successor. */
function failThread(thread, error) {
  for (const [id, job] of [...pending]) {
    if (job.thread !== thread) continue;
    pending.delete(id);
    job.reject(error);
  }
  if (worker === thread) { worker = null; clearIdleTimer(); }
}

function armIdleStop() {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pending.size || !worker) return;
    const idle = worker;
    worker = null; // a job posted from here on starts a fresh thread
    idle.terminate();
  }, IDLE_STOP_MS);
  idleTimer.unref();
}

function ensureWorker() {
  if (worker) return worker;
  const created = new Worker(path.join(__dirname, 'image-render-worker.js'));
  created.on('message', message => {
    const job = pending.get(message.id);
    if (!job || job.thread !== created) return;
    pending.delete(message.id);
    if (message.error) job.reject(new Error(message.error));
    else job.resolve(Buffer.from(message.png.buffer));
    if (!pending.size && worker === created) { created.unref(); armIdleStop(); }
  });
  created.on('error', error => failThread(created, error));
  created.on('exit', code => failThread(created, new Error(`image render worker exited (${code})`)));
  worker = created;
  return created;
}

function renderPngAsync(svg, { fonts, mode } = {}) {
  return new Promise((resolve, reject) => {
    const thread = ensureWorker();
    const id = ++nextId;
    pending.set(id, { resolve, reject, thread });
    clearIdleTimer();
    thread.ref(); // the process must stay alive until the picture is back
    try { thread.postMessage({ id, svg, fonts, mode }); }
    catch (error) { pending.delete(id); reject(error); }
  });
}

function shutdown() {
  const running = worker;
  if (!running) return;
  failThread(running, new Error('image render worker stopped'));
  running.terminate();
}

function stats() { return { running: Boolean(worker), pending: pending.size }; }

module.exports = { renderPngAsync, shutdown, stats, indexedPng };
