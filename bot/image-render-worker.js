'use strict';

/* Worker entry for bot/image-render.js: one SVG in, one PNG out. */
const { parentPort } = require('worker_threads');
const { render } = require('./image-render-core');

parentPort.on('message', ({ id, svg, fonts, mode }) => {
  try {
    // A private ArrayBuffer keeps the transfer from detaching anything the worker still uses.
    const png = new Uint8Array(render(svg, fonts, mode));
    parentPort.postMessage({ id, png }, [png.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: String((error && error.message) || error) });
  }
});
