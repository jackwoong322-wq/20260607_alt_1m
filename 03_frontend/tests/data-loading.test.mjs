import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const vercelJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf-8')
);
const legacyAnalyzerTsx = fs.readFileSync(
  path.join(rootDir, '03_frontend/src/LegacyAnalyzerApp.tsx'),
  'utf-8'
);
const chartShellHtml = fs.readFileSync(
  path.join(rootDir, '03_frontend/public/legacy/chart-shell-v2.html'),
  'utf-8'
);

test('vercel.json should proxy /api requests to Render backend', () => {
  assert.ok(Array.isArray(vercelJson.rewrites), 'vercel.json must have rewrites array');
  const apiRewrite = vercelJson.rewrites.find((r) => r.source === '/api/:path*');
  assert.ok(apiRewrite, 'must have rewrite for /api/:path*');
  assert.equal(apiRewrite.destination, 'https://two0260317-alt.onrender.com/api/:path*');
});

test('LegacyAnalyzerApp.tsx must expose __fetchCycleData_frontend to window', () => {
  assert.match(
    legacyAnalyzerTsx,
    /__fetchCycleData_frontend\s*=\s*fetchCycleData/,
    'LegacyAnalyzerApp.tsx must expose __fetchCycleData_frontend'
  );
});

test('chart-shell-v2.html retains the OPTIONS dropdown button and checkboxes', () => {
  assert.match(
    chartShellHtml,
    /id="showDropdownBtn"[^>]*onclick="toggleShowDropdown\(\)"/,
    'OPTIONS ▾ dropdown button must be present with toggleShowDropdown onclick'
  );
  assert.match(chartShellHtml, /id="chkRange"/, 'HIGH/LOW checkbox must exist');
  assert.match(chartShellHtml, /id="chkBox"/, 'BOX ZONE checkbox must exist');
  assert.match(chartShellHtml, /id="chkBearBull"/, 'PREDICT checkbox must exist');
  assert.match(chartShellHtml, /id="chkExtendedForecast"/, 'EXTENDED checkbox must exist');
  assert.match(chartShellHtml, /id="chkSubBox"/, 'SUB-BOX checkbox must exist');
  assert.match(chartShellHtml, /id="chkBB"/, 'BB checkbox must exist');
});
