require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { runCheckoutAutomation, simulateDryRunCheckout } = require('./automation/checkout');

const DEFAULT_BUNDLES_PATH = path.resolve(__dirname, 'config', 'bundles.json');
const DEFAULT_LOCKS_PATH = path.resolve(__dirname, 'data', 'locks.json');
const PUBLIC_DIR = path.resolve(__dirname, 'public');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function pinsMatch(provided, expected) {
  if (!provided || !expected) return false;
  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Failed to read JSON at ${filePath}:`, err.message);
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function parsePositiveNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function getCooldownInfo(lockEntry, cooldownMs, nowMs = Date.now()) {
  if (!lockEntry || !lockEntry.expiresAt) {
    return {
      active: false,
      lastOrderAt: null,
      expiresAt: null,
      remainingMs: 0,
      lastStatus: null,
      lastMode: null
    };
  }

  const expiresMs = Date.parse(lockEntry.expiresAt);
  const remainingMs = Number.isFinite(expiresMs) ? Math.max(0, expiresMs - nowMs) : 0;
  return {
    active: remainingMs > 0,
    lastOrderAt: lockEntry.lastOrderAt || null,
    expiresAt: lockEntry.expiresAt,
    remainingMs,
    lastStatus: lockEntry.status || null,
    lastMode: lockEntry.mode || null
  };
}

function createApp(options = {}) {
  const bundlesPath = options.bundlesPath || DEFAULT_BUNDLES_PATH;
  const locksPath = options.locksPath || DEFAULT_LOCKS_PATH;
  const dryRun = options.dryRun !== undefined ? Boolean(options.dryRun) : process.env.DRY_RUN !== 'false';
  const lockOnDryRun =
    options.lockOnDryRun !== undefined
      ? Boolean(options.lockOnDryRun)
      : process.env.LOCK_ON_DRY_RUN !== 'false';
  const simulateDryRun =
    options.simulateDryRun !== undefined
      ? Boolean(options.simulateDryRun)
      : process.env.SIMULATE_DRY_RUN === 'true';
  const cooldownHours = parsePositiveNumber(
    options.cooldownHours !== undefined ? options.cooldownHours : process.env.COOLDOWN_HOURS,
    12
  );
  const cooldownMs = cooldownHours * 60 * 60 * 1000;
  const familyPin =
    options.familyPin !== undefined
      ? String(options.familyPin).trim()
      : String(process.env.FAMILY_PIN || '').trim();
  const profileDir = options.profileDir || process.env.PLAYWRIGHT_PROFILE_DIR || './browser-profile';
  const headless =
    options.headless !== undefined ? Boolean(options.headless) : process.env.HEADLESS !== 'false';
  const checkoutRunner = options.checkoutRunner || null;

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  let activeOrder = null;
  let lastOrderStatus = {
    state: 'idle',
    bundleId: null,
    bundleTitle: null,
    store: null,
    dryRun,
    message: dryRun
      ? 'Ready (Dry Run enabled — no real COD orders will be placed).'
      : 'Ready to place Cash on Delivery orders.',
    steps: [],
    updatedAt: new Date().toISOString()
  };

  function loadBundles() {
    const data = readJsonFile(bundlesPath, []);
    return Array.isArray(data) ? data : [];
  }

  function loadLocks() {
    const data = readJsonFile(locksPath, {});
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  function saveLocks(locks) {
    writeJsonAtomic(locksPath, locks);
  }

  function updateStatus(patch) {
    lastOrderStatus = {
      ...lastOrderStatus,
      ...patch,
      updatedAt: new Date().toISOString()
    };
  }

  function requirePin(req, res, next) {
    if (!familyPin || familyPin === 'REPLACE_WITH_4_DIGIT_PIN') {
      return res.status(503).json({
        ok: false,
        code: 'PIN_NOT_CONFIGURED',
        message: 'Server FAMILY_PIN is not configured. Set FAMILY_PIN in .env before placing orders.'
      });
    }

    const providedPin = String(req.get('x-family-pin') || '').trim();
    if (!pinsMatch(providedPin, familyPin)) {
      return res.status(401).json({
        ok: false,
        code: 'INVALID_PIN',
        message: 'Incorrect or missing family PIN.'
      });
    }

    return next();
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      dryRun,
      simulateDryRun: dryRun && simulateDryRun,
      cooldownHours,
      lockOnDryRun,
      pinConfigured: Boolean(familyPin && familyPin !== 'REPLACE_WITH_4_DIGIT_PIN')
    });
  });

  app.get('/api/bundles', (_req, res) => {
    const bundles = loadBundles();
    const locks = loadLocks();
    const nowMs = Date.now();

    const enriched = bundles.map((bundle) => ({
      ...bundle,
      cooldown: getCooldownInfo(locks[bundle.id], cooldownMs, nowMs)
    }));

    res.json({
      ok: true,
      dryRun,
      cooldownHours,
      bundles: enriched
    });
  });

  app.get('/api/order/status', requirePin, (_req, res) => {
    res.json({
      ok: true,
      inFlight: Boolean(activeOrder),
      status: lastOrderStatus
    });
  });

  app.post('/api/order/:bundleId', requirePin, async (req, res) => {
    const { bundleId } = req.params;
    const bundles = loadBundles();
    const bundle = bundles.find((entry) => entry.id === bundleId);

    if (!bundle) {
      return res.status(404).json({
        ok: false,
        code: 'BUNDLE_NOT_FOUND',
        message: `Bundle "${bundleId}" was not found.`
      });
    }

    if (activeOrder) {
      return res.status(409).json({
        ok: false,
        code: 'ORDER_IN_PROGRESS',
        message: `Another order ("${activeOrder.title}") is currently running. Please wait.`
      });
    }

    const locks = loadLocks();
    const cooldown = getCooldownInfo(locks[bundle.id], cooldownMs);
    if (cooldown.active) {
      const remainingMinutes = Math.ceil(cooldown.remainingMs / 60000);
      const hours = Math.floor(remainingMinutes / 60);
      const mins = remainingMinutes % 60;
      const waitLabel = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
      return res.status(429).json({
        ok: false,
        code: 'COOLDOWN_ACTIVE',
        bundleId: bundle.id,
        expiresAt: cooldown.expiresAt,
        remainingMs: cooldown.remainingMs,
        message: `Already ordered recently. Locked for ${waitLabel} to prevent duplicate COD orders.`
      });
    }

    activeOrder = { id: bundle.id, title: bundle.title };
    updateStatus({
      state: 'running',
      bundleId: bundle.id,
      bundleTitle: bundle.title,
      store: bundle.store,
      dryRun,
      message: `Starting ${bundle.title}...`,
      steps: [{ message: `Starting ${bundle.title}...`, at: new Date().toISOString() }]
    });

    const onProgress = (message, steps) => {
      updateStatus({ message, steps: [...steps] });
    };

    try {
      const runner =
        checkoutRunner ||
        (dryRun && simulateDryRun ? simulateDryRunCheckout : runCheckoutAutomation);

      const result = await runner({
        bundle,
        profileDir,
        headless,
        dryRun,
        onProgress
      });

      if (result.ok) {
        let lockInfo = getCooldownInfo(locks[bundle.id], cooldownMs);
        const shouldLock = !dryRun || lockOnDryRun;

        if (shouldLock) {
          const now = Date.now();
          const lockEntry = {
            lastOrderAt: new Date(now).toISOString(),
            expiresAt: new Date(now + cooldownMs).toISOString(),
            mode: dryRun ? 'DRY_RUN' : 'LIVE_COD',
            status: result.code,
            message: result.message
          };
          const freshLocks = loadLocks();
          freshLocks[bundle.id] = lockEntry;
          saveLocks(freshLocks);
          lockInfo = getCooldownInfo(lockEntry, cooldownMs, now);
        }

        // TODO(hook): Optional WhatsApp / SMS confirmation alert after live ORDER_PLACED.

        updateStatus({
          state: dryRun ? 'dry_run_complete' : 'confirmed',
          message: result.message,
          steps: result.steps || []
        });

        return res.status(200).json({
          ...result,
          bundleTitle: bundle.title,
          lock: lockInfo
        });
      }

      const statusCode = result.code === 'LOGIN_EXPIRED' ? 401 : result.code === 'PLACEHOLDER_URLS' ? 400 : 502;
      updateStatus({
        state: result.code === 'LOGIN_EXPIRED' ? 'login_expired' : 'error',
        message: result.message,
        steps: result.steps || []
      });

      return res.status(statusCode).json({
        ...result,
        bundleTitle: bundle.title,
        lock: getCooldownInfo(locks[bundle.id], cooldownMs)
      });
    } catch (err) {
      updateStatus({
        state: 'error',
        message: `Unexpected server error: ${err.message}`
      });
      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        dryRun,
        bundleId: bundle.id,
        store: bundle.store,
        message: `Unexpected server error: ${err.message}`
      });
    } finally {
      activeOrder = null;
    }
  });

  // Safe testing helper: only enabled when DRY_RUN=true.
  app.delete('/api/locks/:bundleId', requirePin, (req, res) => {
    if (!dryRun) {
      return res.status(403).json({
        ok: false,
        code: 'RESET_DISABLED_IN_LIVE_MODE',
        message: 'Cooldown lock resets are disabled when DRY_RUN=false.'
      });
    }

    const { bundleId } = req.params;
    const locks = loadLocks();
    if (!locks[bundleId]) {
      return res.status(200).json({ ok: true, cleared: false, bundleId });
    }

    delete locks[bundleId];
    saveLocks(locks);
    return res.status(200).json({ ok: true, cleared: true, bundleId });
  });

  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  // Fallback for unmatched API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'API endpoint not found.' });
  });

  return app;
}

if (require.main === module) {
  const port = parsePositiveNumber(process.env.PORT, 3000);
  const dryRun = process.env.DRY_RUN !== 'false';
  const pin = String(process.env.FAMILY_PIN || '').trim();
  const app = createApp();

  app.listen(port, () => {
    console.log(`One-Tap COD Orders listening at http://localhost:${port}`);
    console.log(`Mode: DRY_RUN=${dryRun} | Cooldown: ${parsePositiveNumber(process.env.COOLDOWN_HOURS, 12)}h`);
    if (!pin || pin === 'REPLACE_WITH_4_DIGIT_PIN') {
      console.warn('WARNING: FAMILY_PIN is not set. Protected API endpoints will return 503 until configured in .env.');
    }
  });
}

module.exports = {
  createApp,
  getCooldownInfo
};
