const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');

const jsFiles = [
  'server.js',
  'automation/checkout.js',
  'scripts/login-setup.js',
  'scripts/check.js',
  'public/app.js',
  'public/sw.js',
  'tests/api.test.js'
];

const jsonFiles = [
  'package.json',
  'config/bundles.json',
  'public/manifest.json'
];

let failed = false;

for (const rel of jsFiles) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) continue;
  try {
    execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
    console.log(`OK   ${rel}`);
  } catch (err) {
    failed = true;
    console.error(`FAIL ${rel}`);
    console.error(err.stderr?.toString() || err.message);
  }
}

for (const rel of jsonFiles) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) continue;
  try {
    JSON.parse(fs.readFileSync(full, 'utf8'));
    console.log(`OK   ${rel}`);
  } catch (err) {
    failed = true;
    console.error(`FAIL ${rel}: ${err.message}`);
  }
}

if (failed) {
  process.exit(1);
}
console.log('All syntax and JSON checks passed.');
