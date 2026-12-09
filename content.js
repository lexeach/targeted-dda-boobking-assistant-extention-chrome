const LOOP_DELAY_MS = 1800;
const RELOAD_GAP_MS = 2500;
const RATE_LIMIT_COOLDOWN_MS = 10000;

let isCycleRunning = false;
let loopTimeoutId = null;
let reloadTimerId = null;
let lastSavedSignature = "";
let lastHighlightedEl = null;
let lastClickedSignature = "";
let lastFocusedCaptchaSignature = "";
let watchedCaptchaEl = null;
let instantCaptchaHandler = null;
let captchaObserver = null;
let reserveObserver = null;
let postCaptchaObserver = null;
let hasTriggeredReload = false;

function clearScheduledCycle() {
  if (loopTimeoutId !== null) {
    clearTimeout(loopTimeoutId);
    loopTimeoutId = null;
  }
}

function clearReloadTimer() {
  if (reloadTimerId !== null) {
    clearTimeout(reloadTimerId);
    reloadTimerId = null;
  }
}

function scheduleNextCycle(delayMs = LOOP_DELAY_MS) {
  clearScheduledCycle();
  loopTimeoutId = setTimeout(() => {
    loopTimeoutId = null;
    runStepCycle();
  }, delayMs);
}

function isFlatSelectionPage() {
  const href = String(location.href || "").toLowerCase();
  const pathname = String(location.pathname || "").toLowerCase();
  return href.includes("step2_form") || pathname.includes("/step2");
}

async function updateStatusIfChanged(processState, detailMessage, currentStep = null) {
  const sig = `${processState}|${detailMessage}|${currentStep}`;
  if (sig === lastSavedSignature) return;
  lastSavedSignature = sig;

  const payload = { processState, detailMessage };
  if (currentStep !== null) {
    payload.currentStep = currentStep;
  }
  await chrome.storage.local.set(payload);
}

function isVisibleFast(el) {
  if (!el) return false;
  if (el.offsetParent === null && window.getComputedStyle(el).position !== "fixed") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function extractFlatNumber(flatEl) {
  if (!flatEl) return Number.POSITIVE_INFINITY;

  const spans = flatEl.querySelectorAll(":scope > span");
  for (let i = 0; i < spans.length; i++) {
    const cleaned = (spans[i].textContent || "").replace(/\(.*?\)/g, "").trim();
    const match = cleaned.match(/\d+/);
    if (match) {
      const num = parseInt(match[0], 10);
      if (!Number.isNaN(num)) return num;
    }
  }

  return Number.POSITIVE_INFINITY;
}

/**
 * Supports:
 * - Range: "25-45"
 * - Comma-separated list: "5,9,12,52,78"
 * - Combined: "5,9,25-45,78"
 * - Empty / blank: matches any flat number
 */
function parseFlatFilter(filterStr) {
  const raw = String(filterStr || "").trim();
  if (!raw) {
    return { hasFilter: false, match: () => true };
  }

  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  const exactSet = new Set();
  const ranges = [];

  for (const part of parts) {
    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const a = parseInt(rangeMatch[1], 10);
      const b = parseInt(rangeMatch[2], 10);
      if (!Number.isNaN(a) && !Number.isNaN(b)) {
        ranges.push([Math.min(a, b), Math.max(a, b)]);
      }
      continue;
    }

    const numMatch = part.match(/^\d+$/);
    if (numMatch) {
      exactSet.add(parseInt(numMatch[0], 10));
    }
  }

  if (exactSet.size === 0 && ranges.length === 0) {
    return { hasFilter: false, match: () => true };
  }

  return {
    hasFilter: true,
    match: (flatNum) => {
      if (!Number.isFinite(flatNum)) return false;
      if (exactSet.has(flatNum)) return true;
      for (let i = 0; i < ranges.length; i++) {
        if (flatNum >= ranges[i][0] && flatNum <= ranges[i][1]) return true;
      }
      return false;
    }
  };
}

function findAvailableFlat(filterStr = "") {
  const nodes = document.querySelectorAll(".building.available");
  if (!nodes.length) return null;

  const parsedFilter = parseFlatFilter(filterStr);

  let lowestFlat = null;
  let lowestNumber = Number.POSITIVE_INFINITY;

  for (let i = 0; i < nodes.length; i++) {
    const flat = nodes[i];
    if (!isVisibleFast(flat)) continue;

    const flatNum = extractFlatNumber(flat);
    if (!parsedFilter.match(flatNum)) continue;

    if (flatNum < lowestNumber) {
      lowestNumber = flatNum;
      lowestFlat = flat;
    }
  }

  return lowestFlat;
}

function scheduleReloadWithFixedGap(
  reasonMessage = "No flat available. Reloading after fixed gap...",
  gapMs = RELOAD_GAP_MS
) {
  if (!isFlatSelectionPage()) {
    clearReloadTimer();
    return;
  }
  if (hasTriggeredReload) return;
  hasTriggeredReload = true;

  cleanupAllWatchers();
  clearScheduledCycle();
  clearReloadTimer();

  chrome.storage.local.set({
    currentStep: 1,
    processState: "Reload gap wait",
    detailMessage: `${reasonMessage} (${gapMs}ms)`
  }).catch(() => {});

  reloadTimerId = setTimeout(() => {
    reloadTimerId = null;
    if (!isFlatSelectionPage()) return;
    chrome.storage.local.set({
      currentStep: 1,
      processState: "Reloading page",
      detailMessage: "Reloading page now..."
    }).catch(() => {});
    window.location.reload();
  }, gapMs);
}

function findSelectTarget(flatContainer) {
  const scope = flatContainer || document;
  const radio = scope.querySelector('input[type="radio"]#radio, input[type="radio"][name="radio"]');
  if (radio && isVisibleFast(radio)) return radio;

  const checkmark = scope.querySelector(".masking-container .checkmark, .checkmark");
  if (checkmark && isVisibleFast(checkmark)) return checkmark;

  return null;
}

function findReserveButton() {
  const btn = document.querySelector("#submitareabtn, button.reserve#submitareabtn, button.reserve");
  if (btn && isVisibleFast(btn) && !btn.disabled) {
    return btn;
  }
  return null;
}

function detachReserveWatcher() {
  if (reserveObserver) {
    reserveObserver.disconnect();
    reserveObserver = null;
  }
}

function tryInstantClickReserveButton() {
  const reserveBtn = findReserveButton();
  if (!reserveBtn) return false;

  const clickSig = `${location.href}|step3|submitareabtn`;
  if (lastClickedSignature === clickSig) return true;
  lastClickedSignature = clickSig;

  detachReserveWatcher();

  requestAnimationFrame(() => {
    reserveBtn.click();
    const captchaInput = findCaptchaInput();
    if (captchaInput) {
      focusCaptchaInstant(captchaInput);
    }
  });

  chrome.storage.local.set({
    processState: "Processing for next step",
    detailMessage: "Step 3: 'Click here to Reserve Flat' instantly clicked. Moving to Step 4...",
    currentStep: 4
  }).catch(() => {});

  return true;
}

function attachReserveWatcher() {
  if (tryInstantClickReserveButton()) return;

  if (!reserveObserver && document.body) {
    reserveObserver = new MutationObserver(() => {
      tryInstantClickReserveButton();
    });
    reserveObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "disabled"]
    });
  }
}

function findCaptchaInput() {
  const input = document.querySelector('input#captcha[name="captcha"], #captcha');
  if (input && isVisibleFast(input) && !input.disabled && !input.readOnly) {
    return input;
  }
  return null;
}

function findCaptchaSubmitButton() {
  const btn = document.querySelector("button#captchabutton.capreserve, #captchabutton");
  if (btn && isVisibleFast(btn) && !btn.disabled) {
    return btn;
  }
  return null;
}

function isTwoDigitCaptcha(val) {
  return /^\d{2}$/.test(String(val || "").trim());
}

function findPostCaptchaPopupButton() {
  const popupSelectors = [
    ".modal.show",
    ".modal.in",
    ".modal[style*='display: block']",
    "[role='dialog']",
    "[role='alertdialog']",
    ".swal2-popup",
    ".ui-dialog",
    ".popup.show",
    ".popup.active"
  ];

  const popups = Array.from(document.querySelectorAll(popupSelectors.join(","))).filter((el) =>
    isVisibleFast(el)
  );
  if (!popups.length) return null;

  const activePopup = popups[popups.length - 1];
  const popupText = (activePopup.textContent || "").trim().toLowerCase();

  const candidates = Array.from(
    activePopup.querySelectorAll("button, input[type='button'], input[type='submit'], a.btn")
  ).filter((btn) => {
    if (!isVisibleFast(btn) || btn.disabled) return false;
    if (btn.id === "captchabutton" || btn.id === "submitareabtn") return false;
    const txt = (btn.textContent || btn.value || "").trim().toLowerCase();
    const ariaLabel = (btn.getAttribute("aria-label") || "").toLowerCase();
    if (ariaLabel === "close" || txt === "×" || txt === "x") return false;
    return true;
  });

  if (!candidates.length) return null;

  const preferred = candidates.find((btn) => {
    const txt = (btn.textContent || btn.value || "").trim().toLowerCase();
    return (
      txt.includes("pay") ||
      txt.includes("payment") ||
      txt.includes("proceed") ||
      txt.includes("ok") ||
      txt.includes("confirm") ||
      txt.includes("yes") ||
      txt.includes("retry") ||
      txt.includes("refresh") ||
      txt.includes("continue") ||
      txt.includes("submit") ||
      btn.classList.contains("btn-primary") ||
      btn.classList.contains("btn-success")
    );
  });

  const chosen = preferred || candidates[0];
  const btnLabel = (chosen.textContent || chosen.value || chosen.id || "action").trim();
  const modeHint = popupText.includes("pay") || popupText.includes("hold")
    ? "hold-payment"
    : "status-action";

  return {
    button: chosen,
    signatureKey: `${modeHint}|${btnLabel}|${popupText.slice(0, 40)}`,
    label: btnLabel
  };
}

function detachPostCaptchaWatcher() {
  if (postCaptchaObserver) {
    postCaptchaObserver.disconnect();
    postCaptchaObserver = null;
  }
}

function tryInstantClickPostCaptchaPopupButton() {
  const found = findPostCaptchaPopupButton();
  if (!found) return false;

  const clickSig = `${location.href}|step5|popup|${found.signatureKey}`;
  if (lastClickedSignature === clickSig) return true;
  lastClickedSignature = clickSig;

  detachPostCaptchaWatcher();

  requestAnimationFrame(() => {
    found.button.click();
  });

  chrome.storage.local.set({
    processState: "Popup Action Clicked",
    detailMessage: `Step 5: Popup button ("${found.label}") instantly clicked. Assistant remains active.`,
    currentStep: 5
  }).catch(() => {});

  return true;
}

function attachPostCaptchaWatcher() {
  if (tryInstantClickPostCaptchaPopupButton()) return;

  if (!postCaptchaObserver && document.body) {
    postCaptchaObserver = new MutationObserver(() => {
      tryInstantClickPostCaptchaPopupButton();
    });
    postCaptchaObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "disabled", "aria-hidden"]
    });
  }
}

function triggerClickFast(el) {
  el.scrollIntoView({ behavior: "auto", block: "center" });
  el.click();
}

function tryInstantSubmitCaptcha(captchaInput) {
  const val = (captchaInput.value || "").trim();
  if (!isTwoDigitCaptcha(val)) return false;

  const submitBtn = findCaptchaSubmitButton();
  if (!submitBtn) return false;

  const clickSig = `${location.href}|step4|captchabutton|${val}`;
  if (lastClickedSignature === clickSig) return true;
  lastClickedSignature = clickSig;

  attachPostCaptchaWatcher();

  requestAnimationFrame(() => {
    submitBtn.click();
    tryInstantClickPostCaptchaPopupButton();
  });

  chrome.storage.local.set({
    processState: "Submitting CAPTCHA",
    detailMessage: `Step 4: 2-digit CAPTCHA (${val}) detected. Instant Submit triggered...`,
    currentStep: 5
  }).catch(() => {});

  return true;
}

function focusCaptchaInstant(captchaEl) {
  if (!captchaEl) return;
  const focusSig = `${location.href}|step4|captcha-focus`;
  if (lastFocusedCaptchaSignature === focusSig && document.activeElement === captchaEl) {
    return;
  }

  requestAnimationFrame(() => {
    if (!isVisibleFast(captchaEl) || captchaEl.disabled || captchaEl.readOnly) return;
    if (document.activeElement !== captchaEl) {
      try {
        captchaEl.focus({ preventScroll: false });
      } catch {
        captchaEl.focus();
      }
    }
    if (document.activeElement === captchaEl) {
      lastFocusedCaptchaSignature = focusSig;
    }
  });
}

function detachCaptchaWatcher() {
  if (watchedCaptchaEl && instantCaptchaHandler) {
    watchedCaptchaEl.removeEventListener("input", instantCaptchaHandler);
    watchedCaptchaEl.removeEventListener("keyup", instantCaptchaHandler);
    watchedCaptchaEl.removeEventListener("change", instantCaptchaHandler);
  }
  watchedCaptchaEl = null;
  instantCaptchaHandler = null;

  if (captchaObserver) {
    captchaObserver.disconnect();
    captchaObserver = null;
  }
}

function attachCaptchaWatcher(captchaInput) {
  if (captchaInput) {
    focusCaptchaInstant(captchaInput);

    if (watchedCaptchaEl !== captchaInput) {
      if (watchedCaptchaEl && instantCaptchaHandler) {
        watchedCaptchaEl.removeEventListener("input", instantCaptchaHandler);
        watchedCaptchaEl.removeEventListener("keyup", instantCaptchaHandler);
        watchedCaptchaEl.removeEventListener("change", instantCaptchaHandler);
      }
      watchedCaptchaEl = captchaInput;
      instantCaptchaHandler = () => {
        tryInstantSubmitCaptcha(captchaInput);
      };
      captchaInput.addEventListener("input", instantCaptchaHandler, { passive: true });
      captchaInput.addEventListener("keyup", instantCaptchaHandler, { passive: true });
      captchaInput.addEventListener("change", instantCaptchaHandler, { passive: true });
    }

    tryInstantSubmitCaptcha(captchaInput);
  }

  if (!captchaObserver && document.body) {
    captchaObserver = new MutationObserver(() => {
      const el = findCaptchaInput();
      if (el) {
        attachCaptchaWatcher(el);
      }
    });
    captchaObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "disabled", "readonly"]
    });
  }
}

function cleanupAllWatchers() {
  detachReserveWatcher();
  detachCaptchaWatcher();
  detachPostCaptchaWatcher();
}

function highlightFlatOnce(flatEl) {
  if (lastHighlightedEl && lastHighlightedEl !== flatEl) {
    lastHighlightedEl.style.outline = "";
  }
  if (flatEl && flatEl !== lastHighlightedEl) {
    flatEl.style.outline = "2px solid #16a34a";
    lastHighlightedEl = flatEl;
  }
}

async function runStepCycle() {
  if (isCycleRunning) return;
  isCycleRunning = true;

  let shouldContinue = false;

  try {
    const data = await chrome.storage.local.get([
      "assistantEnabled",
      "currentStep",
      "flatFilter"
    ]);

    if (!data.assistantEnabled) {
      cleanupAllWatchers();
      clearScheduledCycle();
      clearReloadTimer();
      return;
    }

    shouldContinue = true;

    if (document.readyState === "loading") {
      await updateStatusIfChanged(
        "Page loading",
        "Waiting for DOM parse to complete..."
      );
      return;
    }

    const bodyTextUpper = (document.body?.innerText || "").toUpperCase();
    if (bodyTextUpper.includes("429") && bodyTextUpper.includes("TOO MANY REQUESTS")) {
      await updateStatusIfChanged(
        "Rate limited (429)",
        "429 Too Many Requests detected. Cooling down before next check...",
        1
      );
      scheduleNextCycle(RATE_LIMIT_COOLDOWN_MS);
      return;
    }

    const step = data.currentStep || 1;
    const flatFilter = data.flatFilter || "";

    if (step !== 3) {
      detachReserveWatcher();
    }
    if (step !== 4) {
      detachCaptchaWatcher();
    }
    if (step < 4) {
      detachPostCaptchaWatcher();
    }

    if (step === 1) {
      const flat = findAvailableFlat(flatFilter);
      if (!flat) {
        if (!isFlatSelectionPage()) {
          await updateStatusIfChanged(
            "Outside Step 2 page",
            "Not on Step 2 flat selection page. Reload skipped; assistant active.",
            1
          );
          return;
        }

        shouldContinue = false;
        const filterNote = flatFilter.trim() ? ` for filter "${flatFilter.trim()}"` : "";
        scheduleReloadWithFixedGap(
          `Step 1: No available flat${filterNote}. Waiting fixed gap before reload...`,
          RELOAD_GAP_MS
        );
        return;
      }

      const flatNo = extractFlatNumber(flat);
      highlightFlatOnce(flat);
      await updateStatusIfChanged(
        "Processing for next step",
        `Step 1: Lowest matching flat #${flatNo} selected. Moving to Step 2...`,
        2
      );
    } else if (step === 2) {
      const flat = findAvailableFlat(flatFilter);
      const selectEl = findSelectTarget(flat);
      if (!selectEl) {
        await updateStatusIfChanged(
          "Processing for next step",
          "Step 2: Waiting for select button...",
          2
        );
        return;
      }

      const flatNo = extractFlatNumber(flat);
      const clickSig = `${location.href}|${flatNo}|step2`;
      if (lastClickedSignature !== clickSig) {
        lastClickedSignature = clickSig;
        await updateStatusIfChanged(
          "Processing for next step",
          `Step 2: Clicking select for flat #${flatNo}...`,
          2
        );
        triggerClickFast(selectEl);
      }

      await updateStatusIfChanged(
        "Processing for next step",
        "Step 2 completed (Select clicked). Moving to Step 3...",
        3
      );
      attachReserveWatcher();
    } else if (step === 3) {
      attachReserveWatcher();
      if (tryInstantClickReserveButton()) {
        return;
      }

      await updateStatusIfChanged(
        "Processing for next step",
        "Step 3: Watching for 'Click here to Reserve Flat' to become visible...",
        3
      );
    } else if (step === 4) {
      const captchaInput = findCaptchaInput();
      attachCaptchaWatcher(captchaInput);

      if (!captchaInput) {
        await updateStatusIfChanged(
          "Waiting for CAPTCHA",
          "Step 4: Watching DOM for CAPTCHA input box...",
          4
        );
        return;
      }

      const val = (captchaInput.value || "").trim();
      if (!isTwoDigitCaptcha(val)) {
        await updateStatusIfChanged(
          "Waiting for 2-digit CAPTCHA",
          "Step 4: Cursor active in CAPTCHA. Enter 2 digits for instant submit...",
          4
        );
        return;
      }

      tryInstantSubmitCaptcha(captchaInput);
    } else if (step === 5) {
      attachPostCaptchaWatcher();
      if (tryInstantClickPostCaptchaPopupButton()) {
        return;
      }

      await updateStatusIfChanged(
        "Waiting for Next Popup",
        "Step 5: Watching for next popup button after CAPTCHA submit...",
        5
      );
    }
  } finally {
    isCycleRunning = false;
    if (shouldContinue && !hasTriggeredReload) {
      scheduleNextCycle(LOOP_DELAY_MS);
    } else {
      clearScheduledCycle();
    }
  }
}

async function syncWithStorageState(resetSignatures = false) {
  const data = await chrome.storage.local.get(["assistantEnabled"]);
  if (resetSignatures) {
    lastClickedSignature = "";
    lastFocusedCaptchaSignature = "";
    lastSavedSignature = "";
    hasTriggeredReload = false;
    clearReloadTimer();
    cleanupAllWatchers();
  }
  if (data.assistantEnabled) {
    scheduleNextCycle(100);
  } else {
    clearReloadTimer();
    cleanupAllWatchers();
    clearScheduledCycle();
  }
}

(async () => {
  hasTriggeredReload = false;
  clearReloadTimer();
  const data = await chrome.storage.local.get(["assistantEnabled"]);
  if (data.assistantEnabled) {
    lastClickedSignature = "";
    lastFocusedCaptchaSignature = "";
    lastSavedSignature = "";
    cleanupAllWatchers();
    await chrome.storage.local.set({
      currentStep: 1,
      processState: "Page loading",
      detailMessage: "Page refreshed / loading content..."
    });
    scheduleNextCycle(500);
  } else {
    clearScheduledCycle();
  }
})();

window.addEventListener("beforeunload", () => {
  lastClickedSignature = "";
  lastFocusedCaptchaSignature = "";
  clearReloadTimer();
  cleanupAllWatchers();
  clearScheduledCycle();
  chrome.storage.local.get(["assistantEnabled"], (data) => {
    if (data?.assistantEnabled) {
      chrome.storage.local.set({
        currentStep: 1,
        processState: "Page loading",
        detailMessage: "Page is refreshing..."
      });
    }
  });
});

document.addEventListener("DOMContentLoaded", () => {
  syncWithStorageState(false);
});

window.addEventListener("load", () => {
  syncWithStorageState(false);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.assistantEnabled) {
    if (changes.assistantEnabled.newValue) {
      hasTriggeredReload = false;
      lastClickedSignature = "";
      lastFocusedCaptchaSignature = "";
      lastSavedSignature = "";
      scheduleNextCycle(100);
    } else {
      clearReloadTimer();
      cleanupAllWatchers();
      clearScheduledCycle();
    }
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_UPDATED") {
    syncWithStorageState(true);
  }
});