require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { SELECTORS } = require('../automation/checkout');

async function main() {
  const profileDir = path.resolve(process.env.PLAYWRIGHT_PROFILE_DIR || './browser-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  console.log('Opening persistent Playwright browser profile at:', profileDir);
  console.log('1. Sign in manually to BigBasket and Netmeds (including any OTP).');
  console.log('2. Select and save the default delivery address on both stores.');
  console.log('3. Close the browser window when finished — your session stays saved locally.');

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    viewport: { width: 1280, height: 800 }
  });

  const bbPage = context.pages()[0] || (await context.newPage());
  await bbPage.goto(SELECTORS.bigbasket.storeHomeUrl, { waitUntil: 'domcontentloaded' });

  const nmPage = await context.newPage();
  await nmPage.goto(SELECTORS.netmeds.storeHomeUrl, { waitUntil: 'domcontentloaded' });

  await new Promise((resolve) => {
    context.on('close', resolve);
  });

  console.log('Browser closed. Persistent profile saved.');
}

main().catch((err) => {
  console.error('Login setup failed:', err.message);
  console.error('Make sure Chromium is installed: npx playwright install chromium');
  process.exit(1);
});
