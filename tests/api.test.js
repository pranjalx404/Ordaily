const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { simulateDryRunCheckout } = require('../automation/checkout');

async function startTestServer(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ordaily-test-'));
  const locksPath = path.join(tmpDir, 'locks.json');
  const app = createApp({
    locksPath,
    familyPin: options.familyPin !== undefined ? options.familyPin : '4829',
    dryRun: options.dryRun !== undefined ? options.dryRun : true,
    lockOnDryRun: options.lockOnDryRun !== undefined ? options.lockOnDryRun : true,
    cooldownHours: options.cooldownHours || 12,
    checkoutRunner: options.checkoutRunner || simulateDryRunCheckout
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    locksPath,
    tmpDir,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test('GET /api/health reports dryRun default and hides PIN', async () => {
  const ctx = await startTestServer();
  try {
    const res = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.dryRun, true);
    assert.equal(body.cooldownHours, 12);
    assert.equal(body.pinConfigured, true);
    assert.equal('familyPin' in body, false);
  } finally {
    await ctx.close();
  }
});

test('GET /api/bundles returns BigBasket and Netmeds bundles with cooldown metadata', async () => {
  const ctx = await startTestServer();
  try {
    const res = await fetch(`${ctx.baseUrl}/api/bundles`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.bundles.length >= 2);
    assert.ok(body.bundles.some((b) => b.store === 'bigbasket'));
    assert.ok(body.bundles.some((b) => b.store === 'netmeds'));
    for (const bundle of body.bundles) {
      assert.equal(typeof bundle.id, 'string');
      assert.equal(typeof bundle.title, 'string');
      assert.ok(Array.isArray(bundle.items));
      assert.equal(bundle.cooldown.active, false);
    }
  } finally {
    await ctx.close();
  }
});

test('POST /api/order/:bundleId rejects missing or wrong PIN with 401', async () => {
  const ctx = await startTestServer();
  try {
    const missing = await fetch(`${ctx.baseUrl}/api/order/bb-morning-milk-bread`, {
      method: 'POST'
    });
    assert.equal(missing.status, 401);

    const wrong = await fetch(`${ctx.baseUrl}/api/order/bb-morning-milk-bread`, {
      method: 'POST',
      headers: { 'x-family-pin': '0000' }
    });
    assert.equal(wrong.status, 401);
    const body = await wrong.json();
    assert.equal(body.code, 'INVALID_PIN');
  } finally {
    await ctx.close();
  }
});

test('POST /api/order/:bundleId fails closed with 503 when FAMILY_PIN is unset', async () => {
  const ctx = await startTestServer({ familyPin: '' });
  try {
    const res = await fetch(`${ctx.baseUrl}/api/order/bb-morning-milk-bread`, {
      method: 'POST',
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, 'PIN_NOT_CONFIGURED');
  } finally {
    await ctx.close();
  }
});

test('DRY_RUN order succeeds, persists 12h lock in locks.json, and blocks duplicate taps', async () => {
  const ctx = await startTestServer();
  try {
    const first = await fetch(`${ctx.baseUrl}/api/order/bb-morning-milk-bread`, {
      method: 'POST',
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.code, 'DRY_RUN_COMPLETE');
    assert.equal(firstBody.dryRun, true);
    assert.equal(firstBody.lock.active, true);

    assert.equal(fs.existsSync(ctx.locksPath), true);
    const locksOnDisk = JSON.parse(fs.readFileSync(ctx.locksPath, 'utf8'));
    assert.ok(locksOnDisk['bb-morning-milk-bread']);

    const statusRes = await fetch(`${ctx.baseUrl}/api/order/status`, {
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.status.state, 'dry_run_complete');

    // Immediate duplicate must be blocked with 429
    const duplicate = await fetch(`${ctx.baseUrl}/api/order/bb-morning-milk-bread`, {
      method: 'POST',
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(duplicate.status, 429);
    const dupBody = await duplicate.json();
    assert.equal(dupBody.code, 'COOLDOWN_ACTIVE');

    // Lock must persist across a fresh app instance reading the same locks.json
    const secondApp = createApp({
      locksPath: ctx.locksPath,
      familyPin: '4829',
      dryRun: true
    });
    const secondServer = await new Promise((resolve) => {
      const s = secondApp.listen(0, () => resolve(s));
    });
    try {
      const bundlesRes = await fetch(`http://127.0.0.1:${secondServer.address().port}/api/bundles`);
      const bundlesBody = await bundlesRes.json();
      const locked = bundlesBody.bundles.find((b) => b.id === 'bb-morning-milk-bread');
      assert.equal(locked.cooldown.active, true);
    } finally {
      await new Promise((resolve) => secondServer.close(resolve));
    }

    // Dry-run lock reset clears it
    const resetRes = await fetch(`${ctx.baseUrl}/api/locks/bb-morning-milk-bread`, {
      method: 'DELETE',
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(resetRes.status, 200);
    const resetBody = await resetRes.json();
    assert.equal(resetBody.cleared, true);
  } finally {
    await ctx.close();
  }
});

test('LOGIN_EXPIRED returns 401 and does not lock the bundle', async () => {
  const ctx = await startTestServer({
    checkoutRunner: async ({ bundle, dryRun }) => ({
      ok: false,
      code: 'LOGIN_EXPIRED',
      dryRun,
      bundleId: bundle.id,
      store: bundle.store,
      message: 'Login expired on Netmeds. Run "npm run login" to sign in again.',
      itemsProcessed: [],
      steps: [{ message: 'Detected OTP login redirect', at: new Date().toISOString() }]
    })
  });
  try {
    const res = await fetch(`${ctx.baseUrl}/api/order/nm-monthly-medicines`, {
      method: 'POST',
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.code, 'LOGIN_EXPIRED');
    assert.equal(body.lock.active, false);
  } finally {
    await ctx.close();
  }
});

test('DELETE /api/locks/:bundleId is blocked when DRY_RUN=false', async () => {
  const ctx = await startTestServer({ dryRun: false });
  try {
    const res = await fetch(`${ctx.baseUrl}/api/locks/bb-morning-milk-bread`, {
      method: 'DELETE',
      headers: { 'x-family-pin': '4829' }
    });
    assert.equal(res.status, 403);
  } finally {
    await ctx.close();
  }
});
