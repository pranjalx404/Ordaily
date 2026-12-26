const fs = require('fs');
const path = require('path');

/**
 * Store-specific DOM selectors for BigBasket and Netmeds.
 *
 * IMPORTANT: BigBasket and Netmeds do not offer public consumer checkout APIs
 * and periodically change their markup. Before setting DRY_RUN=false, inspect
 * each live logged-in page with DevTools / Playwright Inspector and verify
 * every selector marked TODO(verify-selector).
 */
const SELECTORS = {
  bigbasket: {
    storeName: 'BigBasket',
    // TODO(verify-selector): Confirm home & cart/checkout URLs for your city/pincode.
    storeHomeUrl: 'https://www.bigbasket.com/',
    cartUrl: 'https://www.bigbasket.com/basket/',
    // TODO(verify-selector): Confirm URL fragments shown when logged out / OTP challenged.
    loginUrlPatterns: ['/auth/', '/login', '/signin', '/otp'],
    // TODO(verify-selector): Confirm visible login button / OTP input selectors on BigBasket.
    loginIndicators: [
      'button:has-text("Login/ Sign Up")',
      'button:has-text("Login / Sign Up")',
      'a:has-text("Login")',
      'input[placeholder*="Mobile" i]',
      'input[placeholder*="OTP" i]'
    ],
    // TODO(verify-selector): Confirm out-of-stock badge / disabled button selectors.
    outOfStockIndicators: [
      'button:has-text("Notify Me")',
      'text=/out of stock/i',
      'text=/currently unavailable/i'
    ],
    // TODO(verify-selector): Confirm Add button and quantity increment/input selectors.
    addToCartButton: 'button:has-text("Add to basket"), button:has-text("Add")',
    qtyIncrementButton: 'button[aria-label*="increase" i], button:has-text("+")',
    qtyInput: 'input[type="number"], input[aria-label*="quantity" i]',
    // TODO(verify-selector): Confirm Checkout button on the basket page.
    checkoutButton: 'button:has-text("Checkout"), a:has-text("Checkout")',
    // TODO(verify-selector): Confirm saved default delivery address indicator on checkout.
    defaultAddressIndicator: '[data-qa*="address" i], text=/Deliver(?:ing)? to/i',
    // TODO(verify-selector): Confirm Cash on Delivery payment option selector.
    codOption: 'label:has-text("Cash on Delivery"), button:has-text("Cash on Delivery"), [role="radio"]:has-text("Cash on Delivery")',
    // TODO(verify-selector): Confirm FINAL Place Order button. NEVER clicked when DRY_RUN=true.
    placeOrderButton: 'button:has-text("Place Order"), button:has-text("Confirm Order")'
  },
  netmeds: {
    storeName: 'Netmeds',
    // TODO(verify-selector): Confirm home & cart/checkout URLs for Netmeds.
    storeHomeUrl: 'https://www.netmeds.com/',
    cartUrl: 'https://www.netmeds.com/checkout/cart',
    // TODO(verify-selector): Confirm URL fragments shown when logged out / OTP challenged.
    loginUrlPatterns: ['/customer/account/login', '/login', '/signin', '/otp'],
    // TODO(verify-selector): Confirm visible login link / OTP input selectors on Netmeds.
    loginIndicators: [
      'a:has-text("Sign in / Sign up")',
      'a:has-text("Sign in")',
      'button:has-text("USE OTP")',
      'input[placeholder*="mobile" i]',
      'input[placeholder*="otp" i]'
    ],
    // TODO(verify-selector): Confirm out-of-stock / unavailable product indicators.
    outOfStockIndicators: [
      'text=/out of stock/i',
      'text=/currently unavailable/i',
      'button:has-text("Notify Me")'
    ],
    // TODO(verify-selector): Confirm Add to Cart button and quantity controls.
    addToCartButton: 'button:has-text("ADD TO CART"), button:has-text("Add to Cart")',
    qtyIncrementButton: 'button[aria-label*="increase" i], .qty-plus, button:has-text("+")',
    qtyInput: 'input[name*="qty" i], input[type="number"]',
    // TODO(verify-selector): Confirm Proceed to Checkout button on Netmeds cart page.
    checkoutButton: 'button:has-text("PROCEED"), button:has-text("Proceed to Checkout"), a:has-text("Proceed")',
    // TODO(verify-selector): Confirm saved default delivery address block on checkout.
    defaultAddressIndicator: '.delivery-address, [class*="address" i], text=/Deliver(?:ing)? to/i',
    // TODO(verify-selector): Confirm Cash on Delivery radio/button selector.
    codOption: 'label:has-text("Cash on Delivery"), input[value*="cod" i], text=/Cash on Delivery/i',
    // TODO(verify-selector): Confirm FINAL Place Order button. NEVER clicked when DRY_RUN=true.
    placeOrderButton: 'button:has-text("PAY"), button:has-text("Place Order"), button:has-text("Confirm Order")'
  }
};

function isPlaceholderUrl(url) {
  return typeof url === 'string' && url.includes('PLACEHOLDER_');
}

async function anyVisible(page, selectors, timeout = 1200) {
  for (const selector of selectors) {
    try {
      const locator = page.locator(selector).first();
      if (await locator.isVisible({ timeout })) {
        return selector;
      }
    } catch {
      // Ignore individual selector timeout/mismatch and keep checking alternatives.
    }
  }
  return null;
}

async function isLoginExpired(page, storeConfig) {
  const currentUrl = (page.url() || '').toLowerCase();
  const matchedPattern = storeConfig.loginUrlPatterns.find((pattern) =>
    currentUrl.includes(pattern.toLowerCase())
  );
  if (matchedPattern) {
    return { expired: true, reason: `Redirected to login/OTP URL (${matchedPattern})` };
  }

  const matchedSelector = await anyVisible(page, storeConfig.loginIndicators, 800);
  if (matchedSelector) {
    return { expired: true, reason: `Detected login prompt (${matchedSelector})` };
  }

  return { expired: false, reason: null };
}

async function setItemQuantity(page, storeConfig, qty, emit) {
  if (!qty || qty <= 1) return;

  // TODO(verify-selector): BigBasket and Netmeds often render qty controls
  // ONLY after the first "Add" click. Verify this sequence on live pages.
  const input = page.locator(storeConfig.qtyInput).first();
  try {
    if (await input.isVisible({ timeout: 1000 })) {
      await input.fill(String(qty));
      emit(`Set quantity to ${qty}`);
      return;
    }
  } catch {
    // Fall through to increment button strategy.
  }

  const plusBtn = page.locator(storeConfig.qtyIncrementButton).first();
  try {
    if (await plusBtn.isVisible({ timeout: 1200 })) {
      for (let i = 1; i < qty; i += 1) {
        await plusBtn.click();
        await page.waitForTimeout(350);
      }
      emit(`Incremented quantity to ${qty}`);
    }
  } catch {
    emit(`Could not verify quantity ${qty}; please double-check cart qty selector`);
  }
}

async function addSingleItem(page, storeConfig, item, emit) {
  const targetUrl = item.url;
  emit(`Opening ${item.name}...`);
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

  const loginCheck = await isLoginExpired(page, storeConfig);
  if (loginCheck.expired) {
    return { ok: false, code: 'LOGIN_EXPIRED', reason: loginCheck.reason };
  }

  const outOfStockMatch = await anyVisible(page, storeConfig.outOfStockIndicators, 1000);
  let usedFallback = false;
  let activeUrl = targetUrl;

  if (outOfStockMatch && item.fallbackUrl) {
    emit(`${item.name} looks out of stock — trying backup option...`);
    usedFallback = true;
    activeUrl = item.fallbackUrl;
    await page.goto(activeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const fallbackLoginCheck = await isLoginExpired(page, storeConfig);
    if (fallbackLoginCheck.expired) {
      return { ok: false, code: 'LOGIN_EXPIRED', reason: fallbackLoginCheck.reason };
    }

    const fallbackOos = await anyVisible(page, storeConfig.outOfStockIndicators, 1000);
    if (fallbackOos) {
      return {
        ok: false,
        code: 'OUT_OF_STOCK',
        reason: `Both primary and fallback items are out of stock for ${item.name}`
      };
    }
  } else if (outOfStockMatch) {
    return {
      ok: false,
      code: 'OUT_OF_STOCK',
      reason: `${item.name} is out of stock and no fallbackUrl is configured`
    };
  }

  const addBtn = page.locator(storeConfig.addToCartButton).first();
  await addBtn.waitFor({ state: 'visible', timeout: 10000 });
  await addBtn.click();
  await page.waitForTimeout(600);
  await setItemQuantity(page, storeConfig, item.qty, emit);

  emit(
    usedFallback
      ? `Added fallback for ${item.name} (qty ${item.qty})`
      : `Added ${item.name} (qty ${item.qty})`
  );

  return {
    ok: true,
    name: item.name,
    qty: item.qty,
    usedFallback,
    url: activeUrl
  };
}

/**
 * Simulated dry-run helper used ONLY when explicitly enabled via
 * DRY_RUN=true AND SIMULATE_DRY_RUN=true (or in automated tests).
 */
async function simulateDryRunCheckout({ bundle, dryRun = true, onProgress = () => {} }) {
  if (!dryRun) {
    throw new Error('simulateDryRunCheckout can only execute when DRY_RUN=true');
  }

  const storeConfig = SELECTORS[bundle.store];
  const storeName = storeConfig ? storeConfig.storeName : bundle.store;
  const steps = [];
  const emit = (message) => {
    steps.push({ message, at: new Date().toISOString() });
    onProgress(message, steps);
  };

  emit(`[SIMULATED DRY RUN] Opening ${storeName}...`);
  emit(`[SIMULATED DRY RUN] Verified saved login session & default address`);

  const itemsProcessed = [];
  for (const item of bundle.items) {
    emit(`[SIMULATED DRY RUN] Adding ${item.qty}x ${item.name}...`);
    itemsProcessed.push({
      name: item.name,
      qty: item.qty,
      usedFallback: false,
      url: item.url,
      simulated: true
    });
  }

  emit(`[SIMULATED DRY RUN] Opening checkout & selecting Cash on Delivery`);
  emit(`[SIMULATED DRY RUN] Stopped safely before clicking "Place Order"`);

  return {
    ok: true,
    code: 'DRY_RUN_COMPLETE',
    dryRun: true,
    simulated: true,
    bundleId: bundle.id,
    store: bundle.store,
    message: `Dry run complete for ${bundle.title} (simulated — no real COD order placed).`,
    itemsProcessed,
    steps
  };
}

/**
 * Real Playwright COD automation using a persistent browser profile.
 * Always defaults dryRun to true so real Cash on Delivery orders cannot fire
 * accidentally during testing.
 */
async function runCheckoutAutomation({
  bundle,
  profileDir,
  headless = true,
  dryRun = true,
  onProgress = () => {}
}) {
  const storeConfig = SELECTORS[bundle.store];
  const steps = [];
  const emit = (message) => {
    steps.push({ message, at: new Date().toISOString() });
    onProgress(message, steps);
  };

  if (!storeConfig) {
    return {
      ok: false,
      code: 'UNSUPPORTED_STORE',
      dryRun,
      bundleId: bundle.id,
      store: bundle.store,
      message: `Store "${bundle.store}" is not configured yet.`,
      itemsProcessed: [],
      steps
    };
  }

  const hasPlaceholders = bundle.items.some((item) => isPlaceholderUrl(item.url));
  if (hasPlaceholders) {
    emit('Placeholder product URLs detected in config/bundles.json');
    return {
      ok: false,
      code: 'PLACEHOLDER_URLS',
      dryRun,
      bundleId: bundle.id,
      store: bundle.store,
      message:
        'Replace PLACEHOLDER_* product URLs in config/bundles.json with real product links before running live Playwright automation.',
      itemsProcessed: [],
      steps
    };
  }

  const resolvedProfileDir = path.resolve(profileDir || './browser-profile');
  fs.mkdirSync(resolvedProfileDir, { recursive: true });

  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (err) {
    return {
      ok: false,
      code: 'PLAYWRIGHT_MISSING',
      dryRun,
      bundleId: bundle.id,
      store: bundle.store,
      message: `Playwright dependency is not installed: ${err.message}`,
      itemsProcessed: [],
      steps
    };
  }

  let context;
  const itemsProcessed = [];
  try {
    emit(`Launching persistent browser profile for ${storeConfig.storeName}...`);
    context = await chromium.launchPersistentContext(resolvedProfileDir, {
      headless,
      viewport: { width: 1280, height: 800 }
    });

    const page = context.pages()[0] || (await context.newPage());

    emit(`Checking ${storeConfig.storeName} login session...`);
    await page.goto(storeConfig.storeHomeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const homeLoginCheck = await isLoginExpired(page, storeConfig);
    if (homeLoginCheck.expired) {
      emit(`Login expired on ${storeConfig.storeName}: ${homeLoginCheck.reason}`);
      return {
        ok: false,
        code: 'LOGIN_EXPIRED',
        dryRun,
        bundleId: bundle.id,
        store: bundle.store,
        message: `Login expired on ${storeConfig.storeName}. Run "npm run login" to sign in again.`,
        itemsProcessed,
        steps
      };
    }

    for (const item of bundle.items) {
      const result = await addSingleItem(page, storeConfig, item, emit);
      if (!result.ok) {
        return {
          ok: false,
          code: result.code,
          dryRun,
          bundleId: bundle.id,
          store: bundle.store,
          message:
            result.code === 'LOGIN_EXPIRED'
              ? `Login expired on ${storeConfig.storeName}. Run "npm run login" to sign in again.`
              : result.reason,
          itemsProcessed,
          steps
        };
      }
      itemsProcessed.push(result);
    }

    emit(`Opening ${storeConfig.storeName} cart...`);
    await page.goto(storeConfig.cartUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const cartLoginCheck = await isLoginExpired(page, storeConfig);
    if (cartLoginCheck.expired) {
      return {
        ok: false,
        code: 'LOGIN_EXPIRED',
        dryRun,
        bundleId: bundle.id,
        store: bundle.store,
        message: `Login expired during checkout on ${storeConfig.storeName}. Run "npm run login" to sign in again.`,
        itemsProcessed,
        steps
      };
    }

    const checkoutBtn = page.locator(storeConfig.checkoutButton).first();
    await checkoutBtn.waitFor({ state: 'visible', timeout: 10000 });
    await checkoutBtn.click();
    await page.waitForLoadState('domcontentloaded', { timeout: 20000 });

    emit('Checking saved default delivery address...');
    const addressMatch = await anyVisible(page, [storeConfig.defaultAddressIndicator], 4000);
    if (!addressMatch) {
      emit('Warning: default delivery address indicator not found — verify TODO selector.');
    }

    emit('Selecting Cash on Delivery...');
    const codOption = page.locator(storeConfig.codOption).first();
    await codOption.waitFor({ state: 'visible', timeout: 10000 });
    await codOption.click();

    if (dryRun !== false) {
      emit('DRY_RUN=true — stopped safely before clicking "Place Order"');
      return {
        ok: true,
        code: 'DRY_RUN_COMPLETE',
        dryRun: true,
        simulated: false,
        bundleId: bundle.id,
        store: bundle.store,
        message: `Dry run complete for ${bundle.title}. Stopped before final Place Order click.`,
        itemsProcessed,
        steps
      };
    }

    emit('Placing Cash on Delivery order...');
    const placeOrderBtn = page.locator(storeConfig.placeOrderButton).first();
    await placeOrderBtn.waitFor({ state: 'visible', timeout: 10000 });
    await placeOrderBtn.click();
    await page.waitForTimeout(2500);

    emit('Order Placed — Pay Cash on Delivery');
    return {
      ok: true,
      code: 'ORDER_PLACED',
      dryRun: false,
      simulated: false,
      bundleId: bundle.id,
      store: bundle.store,
      message: `Order placed for ${bundle.title} — Pay Cash on Delivery.`,
      itemsProcessed,
      steps
    };
  } catch (err) {
    emit(`Automation stopped: ${err.message}`);
    return {
      ok: false,
      code: 'AUTOMATION_ERROR',
      dryRun,
      bundleId: bundle.id,
      store: bundle.store,
      message: `Could not complete automation on ${storeConfig.storeName}: ${err.message}`,
      itemsProcessed,
      steps
    };
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
  }
}

module.exports = {
  SELECTORS,
  isLoginExpired,
  isPlaceholderUrl,
  runCheckoutAutomation,
  simulateDryRunCheckout
};
