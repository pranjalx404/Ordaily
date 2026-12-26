(() => {
  const PIN_STORAGE_KEY = 'ordaily.familyPin';

  const state = {
    dryRun: true,
    cooldownHours: 12,
    bundles: [],
    pin: loadSavedPin(),
    busy: false,
    pollTimer: null,
    tickTimer: null
  };

  const els = {
    modeBadge: document.getElementById('modeBadge'),
    pinToggleBtn: document.getElementById('pinToggleBtn'),
    pinPanel: document.getElementById('pinPanel'),
    pinForm: document.getElementById('pinForm'),
    pinInput: document.getElementById('pinInput'),
    pinError: document.getElementById('pinError'),
    clearPinBtn: document.getElementById('clearPinBtn'),
    statusBanner: document.getElementById('statusBanner'),
    statusTitle: document.getElementById('statusTitle'),
    statusDetail: document.getElementById('statusDetail'),
    bundleList: document.getElementById('bundleList'),
    refreshBtn: document.getElementById('refreshBtn'),
    cooldownNote: document.getElementById('cooldownNote')
  };

  function loadSavedPin() {
    try {
      const value = localStorage.getItem(PIN_STORAGE_KEY) || '';
      return /^\d{4}$/.test(value) ? value : '';
    } catch {
      return '';
    }
  }

  function savePin(pin) {
    try {
      localStorage.setItem(PIN_STORAGE_KEY, pin);
    } catch {
      // Ignore storage quota / private-mode restrictions.
    }
    state.pin = pin;
  }

  function clearPin() {
    try {
      localStorage.removeItem(PIN_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
    state.pin = '';
  }

  function setBanner(variant, title, detail) {
    els.statusBanner.className = `status-banner status-${variant}`;
    els.statusTitle.textContent = title;
    els.statusDetail.textContent = detail;
  }

  function setPinPanelOpen(open) {
    els.pinPanel.hidden = !open;
    els.pinToggleBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      els.pinInput.value = state.pin;
      els.pinError.hidden = true;
      els.pinInput.focus();
    }
  }

  function updatePinButtonLabel() {
    els.pinToggleBtn.textContent = state.pin ? 'PIN Set' : 'Set PIN';
  }

  function formatRemaining(expiresAt) {
    if (!expiresAt) return '';
    const ms = Math.max(0, Date.parse(expiresAt) - Date.now());
    if (ms <= 0) return '';
    const totalMinutes = Math.ceil(ms / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
  }

  function storeLabel(store) {
    if (store === 'bigbasket') return 'BigBasket';
    if (store === 'netmeds') return 'Netmeds';
    return store;
  }

  function renderBundles() {
    els.bundleList.setAttribute('aria-busy', 'false');
    els.bundleList.replaceChildren();

    if (!state.bundles.length) {
      const empty = document.createElement('p');
      empty.className = 'loading-text';
      empty.textContent = 'No baskets configured in config/bundles.json.';
      els.bundleList.appendChild(empty);
      return;
    }

    for (const bundle of state.bundles) {
      const card = document.createElement('div');
      card.className = 'bundle-card';

      const remaining = bundle.cooldown?.active ? formatRemaining(bundle.cooldown.expiresAt) : '';
      const isLocked = Boolean(remaining);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bundle-btn';
      btn.disabled = state.busy || isLocked;
      btn.dataset.bundleId = bundle.id;

      const top = document.createElement('div');
      top.className = 'bundle-top';

      const pill = document.createElement('span');
      pill.className = `store-pill store-${bundle.store}`;
      pill.textContent = storeLabel(bundle.store);

      const cue = document.createElement('span');
      cue.className = isLocked ? 'action-cue is-locked' : 'action-cue';
      cue.textContent = isLocked
        ? `Locked · ${remaining}`
        : state.busy
          ? 'Please wait…'
          : state.dryRun
            ? 'Dry Run Tap →'
            : 'Tap to Order · COD →';

      top.append(pill, cue);

      const title = document.createElement('span');
      title.className = 'bundle-title';
      title.textContent = bundle.title;

      const itemsText = document.createElement('span');
      itemsText.className = 'bundle-items';
      itemsText.textContent = bundle.items.map((item) => `${item.qty}× ${item.name}`).join(' · ');

      btn.append(top, title, itemsText);
      btn.addEventListener('click', () => triggerOrder(bundle));
      card.appendChild(btn);

      if (isLocked && state.dryRun && state.pin) {
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'reset-lock-btn';
        resetBtn.textContent = 'Reset test lock';
        resetBtn.disabled = state.busy;
        resetBtn.addEventListener('click', () => resetDryRunLock(bundle.id));
        card.appendChild(resetBtn);
      }

      els.bundleList.appendChild(card);
    }
  }

  function startStatusPolling() {
    stopStatusPolling();
    if (!state.pin) return;

    state.pollTimer = window.setInterval(async () => {
      try {
        const res = await fetch('/api/order/status', {
          headers: { 'x-family-pin': state.pin }
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.status && data.status.state === 'running' && data.status.message) {
          setBanner('running', 'Working on your order…', data.status.message);
        }
      } catch {
        // Ignore transient polling failures while main POST handles outcome.
      }
    }, 750);
  }

  function stopStatusPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function loadBundles() {
    try {
      const res = await fetch('/api/bundles', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Could not load baskets.');
      }

      state.dryRun = Boolean(data.dryRun);
      state.cooldownHours = Number(data.cooldownHours) || 12;
      state.bundles = Array.isArray(data.bundles) ? data.bundles : [];

      els.modeBadge.hidden = false;
      els.modeBadge.textContent = state.dryRun ? 'DRY RUN' : 'LIVE COD';
      els.modeBadge.className = `mode-badge ${state.dryRun ? 'mode-dry' : 'mode-live'}`;
      els.cooldownNote.textContent = `Each basket locks for ${state.cooldownHours} hours after an order to prevent accidental double-taps.`;

      renderBundles();
    } catch (err) {
      els.bundleList.setAttribute('aria-busy', 'false');
      setBanner('error', 'Could not connect', err.message || 'Please check the server and try Refresh.');
    }
  }

  async function triggerOrder(bundle) {
    if (!state.pin) {
      setBanner('warning', 'PIN needed', 'Enter your 4-digit family PIN once, then tap the basket again.');
      setPinPanelOpen(true);
      return;
    }

    state.busy = true;
    renderBundles();
    setBanner('running', `Ordering ${bundle.title}…`, `Connecting to ${storeLabel(bundle.store)}…`);
    startStatusPolling();

    try {
      const res = await fetch(`/api/order/${encodeURIComponent(bundle.id)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-family-pin': state.pin
        }
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok && data.ok) {
        if (data.dryRun) {
          setBanner('warning', 'Dry Run Complete', data.message || 'Stopped safely before Place Order.');
        } else {
          setBanner('success', 'Order Confirmed — Pay COD', data.message || 'Please keep cash ready for delivery.');
        }
      } else if (data.code === 'INVALID_PIN') {
        setBanner('error', 'Wrong PIN', 'Please re-enter the 4-digit family PIN.');
        setPinPanelOpen(true);
      } else if (data.code === 'LOGIN_EXPIRED') {
        setBanner(
          'error',
          'Needs Attention · Login Expired',
          data.message || 'Store login expired. Ask family to sign in again with npm run login.'
        );
      } else if (data.code === 'COOLDOWN_ACTIVE') {
        setBanner('warning', 'Already Ordered Recently', data.message);
      } else {
        setBanner('error', 'Needs Attention', data.message || 'Could not complete this order.');
      }
    } catch {
      setBanner('error', 'Connection Lost', 'Could not reach the order server. Check your internet and try again.');
    } finally {
      stopStatusPolling();
      state.busy = false;
      await loadBundles();
    }
  }

  async function resetDryRunLock(bundleId) {
    if (!state.pin) return;
    try {
      const res = await fetch(`/api/locks/${encodeURIComponent(bundleId)}`, {
        method: 'DELETE',
        headers: { 'x-family-pin': state.pin }
      });
      if (res.ok) {
        setBanner('idle', 'Test lock cleared', 'You can run another dry-run check on this basket.');
        await loadBundles();
      }
    } catch {
      setBanner('error', 'Could not reset lock', 'Please try again.');
    }
  }

  els.pinToggleBtn.addEventListener('click', () => {
    setPinPanelOpen(els.pinPanel.hidden);
  });

  els.pinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const cleaned = els.pinInput.value.replace(/\D/g, '').slice(0, 4);
    if (cleaned.length !== 4) {
      els.pinError.textContent = 'Please enter all 4 digits.';
      els.pinError.hidden = false;
      return;
    }

    savePin(cleaned);
    updatePinButtonLabel();
    setPinPanelOpen(false);
    setBanner('idle', 'PIN saved', 'You are ready to tap any basket to place a COD order.');
    renderBundles();
  });

  els.clearPinBtn.addEventListener('click', () => {
    clearPin();
    els.pinInput.value = '';
    updatePinButtonLabel();
    setBanner('idle', 'PIN cleared', 'Enter your 4-digit family PIN when you are ready to order.');
    renderBundles();
  });

  els.refreshBtn.addEventListener('click', () => {
    loadBundles();
  });

  updatePinButtonLabel();
  if (!state.pin) {
    setBanner('idle', 'Ready', 'Set your 4-digit family PIN once, then tap any basket.');
  }
  loadBundles();

  state.tickTimer = window.setInterval(() => {
    if (!state.busy && state.bundles.some((b) => b.cooldown?.active)) {
      renderBundles();
    }
  }, 30000);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
})();
