'use strict';
const fs = require('fs');
const path = require('path');
const { renderPngAsync, indexedPng } = require('./image-render');
const FONT = path.join(__dirname, '..', 'assets/fonts/DejaVuSans-Bold.ttf');
const BRAND = path.join(__dirname, '..', 'assets/fonts/Archivo-Bold.ttf');
const { LOGOS } = require('./grid-image');
const aliases = { 'McLaren':'Mclaren', 'Red Bull Racing':'Red Bull', 'Aston Martin Aramco':'Aston Martin', 'Haas F1 Team':'Haas', 'Audi F1 Team':'Audi', 'Alpine F1 Team':'Alpine', 'Racing Bulls F1 Team':'Racing Bulls', 'RB F1 Team':'Racing Bulls', 'Cadillac F1 Team':'Cadillac' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function logoFor(name) { return LOGOS[aliases[name] || name]; }
// Keep long provider names within their columns without truncating the result.
// DejaVu Sans Bold averages under 0.7em for the characters used here.
function fitFont(value, maxSize, width, minSize = 12, averageWidth = 0.72) {
  const length = [...String(value ?? '')].length;
  return Math.max(minSize, Math.min(maxSize, Math.floor(width / (Math.max(length, 1) * averageWidth))));
}
function svgForResults(result) {
  const rowH = 74, y0 = 338, height = y0 + rowH * result.rows.length + 139;
  const heading = esc(`${result.session} Results`);
  const event = esc(result.event);
  const session = esc(result.session);
  const rows = result.rows.map((r, i) => {
    const y = y0 + i * rowH, slug = logoFor(r.team);
    const file = slug && path.join(__dirname, '..', 'assets/team-logos', `${slug}.png`);
    const logo = file && fs.existsSync(file) ? `<image x="525" y="${y+8}" width="50" height="50" href="data:image/png;base64,${fs.readFileSync(file).toString('base64')}"/>` : '';
    const color = /^#[\da-f]{6}$/i.test(r.color || '') ? r.color : '#8c929e';
    const displayTeam = r.team === 'McLaren' ? r.team : (aliases[r.team] || r.team);
    const nameSize = fitFont(r.name, 28, 300);
    const teamSize = fitFont(displayTeam, 23, 183);
    const timeSize = fitFont(r.time, 25, 167, 12, 0.64);
    return `<rect x="130" y="${y}" width="840" height="66" rx="11" fill="#212227" stroke="#fff" stroke-opacity=".07"/><rect x="130" y="${y+9}" width="5" height="48" rx="2.5" fill="${color}"/><text x="151" y="${y+42}" font-family="DejaVu Sans" font-size="25" font-weight="700" fill="${i<3?'#fff':'#d6d9df'}">${esc(r.position)}</text><text x="210" y="${y+43}" font-family="DejaVu Sans" font-size="${nameSize}" font-weight="700" fill="#f5f5f7">${esc(r.name)}</text>${logo}<text x="587" y="${y+42}" font-family="DejaVu Sans" font-size="${teamSize}" font-weight="700" fill="#e0e2e7">${esc(displayTeam)}</text><text x="945" y="${y+42}" text-anchor="end" font-family="DejaVu Sans" font-size="${timeSize}" font-weight="700" fill="#f1f2f5">${esc(r.time)}</text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="${height}" viewBox="0 0 1100 ${height}"><defs><radialGradient id="bg" cx="50%" cy="0%" r="85%"><stop stop-color="#1b1e24"/><stop offset=".65" stop-color="#0e0f12"/><stop offset="1" stop-color="#0b0c0f"/></radialGradient><radialGradient id="card" cx="50%" cy="0%" r="80%"><stop stop-color="#212329"/><stop offset=".72" stop-color="#18191d"/><stop offset="1" stop-color="#18191d"/></radialGradient><clipPath id="clip"><rect width="1100" height="${height}" rx="26"/></clipPath></defs><g clip-path="url(#clip)"><rect width="1100" height="${height}" fill="url(#bg)"/><rect x="80" y="55" width="940" height="${height-110}" rx="24" fill="url(#card)" stroke="#fff" stroke-opacity=".12"/>
<text x="130" y="149" fill="#fff" font-family="Archivo" font-size="55" font-weight="700">${heading}</text><text x="132" y="197" fill="#e4e5e9" font-family="DejaVu Sans" font-size="23" font-weight="700">${event}</text><text x="132" y="230" fill="#a9abaf" font-family="DejaVu Sans" font-size="16" font-weight="700">${session}</text><rect x="130" y="253" width="220" height="38" rx="19" fill="#22c55e" fill-opacity=".12" stroke="#22c55e" stroke-opacity=".35"/><circle cx="151" cy="272" r="5" fill="#4ade80"/><text x="166" y="278" fill="#86efac" font-family="DejaVu Sans" font-size="14" font-weight="700">Session results</text>
<path d="M130 305H970" stroke="#fff" stroke-opacity=".09"/><g fill="#9ca3af" font-family="DejaVu Sans" font-size="15" font-weight="700"><text x="151" y="326">POS</text><text x="210" y="326">DRIVER</text><text x="525" y="326">TEAM</text><text x="945" y="326" text-anchor="end">${result.kind === 'race' ? 'TIME / GAP' : 'BEST TIME'}</text></g>${rows}
<path d="M130 ${height-120}H970" stroke="#fff" stroke-opacity=".08"/><rect x="130" y="${height-101}" width="28" height="28" rx="8" fill="#d70600"/><svg x="136" y="${height-95}" width="16" height="16" viewBox="0 0 24 24"><path d="M2 17.5L7.5 6.5h5.2l-2 4h4.6l-1.6 3.2H8.9l-1.7 3.8H2z" fill="#fff"/><path d="M14.5 6.5H22l-1.7 3.4h-7.5l1.7-3.4z" fill="#fff" opacity=".72"/></svg><text x="170" y="${height-81}" fill="#dddfe4" font-family="Archivo" font-size="19" font-weight="700">FreeF1</text><text x="970" y="${height-82}" text-anchor="end" fill="#a9abaf" font-family="DejaVu Sans" font-size="13" font-weight="700">Results may be subject to change  ·  freef1-live.vercel.app</text></g></svg>`;
}

async function renderResultsImage(result) {
  return renderPngAsync(svgForResults(result), { fonts: [FONT, BRAND], mode: 'results' });
}
module.exports = { renderResultsImage, svgForResults, indexedPng, logoFor };
