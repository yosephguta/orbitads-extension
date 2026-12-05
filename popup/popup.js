/**
 * DealersOrbit Popup
 * ───────────────
 * Handles three states:
 *   1. Not logged in → show login form
 *   2. Logged in, queue empty → show empty state
 *   3. Logged in, queue has items → show queue with progress
 *
 * Reads queue from chrome.storage.local (set by background.js)
 * Polls for updates every 2 seconds while popup is open
 */

// ── Config ────────────────────────────────────────────────────
// Change to https://api.dealersorbit.com when deployed
// ── Config ────────────────────────────────────────────────────
// Automatically use localhost when loaded as an unpacked (dev) extension.
// Published Chrome Web Store builds always have update_url in the manifest.
const IS_DEV = !("update_url" in chrome.runtime.getManifest());
const API_BASE = IS_DEV
  ? "http://localhost:8000/api/v1"
  : "https://api.dealersorbit.com/api/v1";

const EXTENSION_VERSION = chrome.runtime.getManifest().version;

// ── Elements ──────────────────────────────────────────────────
const dashboardScreen = document.getElementById("dashboardScreen");
const reviewQueueContainer = document.getElementById("reviewQueueCards") || document.createElement("div"); const settingsScreen = document.getElementById("settingsScreen");
const dealershipScreen = document.getElementById("dealershipScreen");
const mainTabs = document.getElementById("mainTabs");
const settingsBackBtn = document.getElementById("settingsBackBtn");
const settingsBtn = document.getElementById("settingsBtn");
const helpBtn = document.getElementById("helpBtn");
const siteBtn = document.getElementById("siteBtn");
const signOutBtn = document.getElementById("signOutBtn");
const statAdsToday = document.getElementById("statAdsToday");
const statAdsWeek = document.getElementById("statAdsWeek");
const statAdsTotal = document.getElementById("statAdsTotal");
const statFbPosted = document.getElementById("statFbPosted");
const queueEmpty = document.getElementById("queueEmpty");
const recentAds = document.getElementById("recentAds");
const videoTypeSelectDash = document.getElementById("videoTypeSelectDash");
const loginScreen = document.getElementById("loginScreen");
const emptyScreen = document.getElementById("emptyScreen");
const userInfo = document.getElementById("userInfo");
const userName = document.getElementById("userName");
const loginError = document.getElementById("loginError");
const loginBtn = document.getElementById("loginBtn");
const logoutBtn = document.getElementById("logoutBtn") || document.createElement("button");
const clearDoneBtn = document.getElementById("clearDoneBtn");
const jobList = document.getElementById("jobList");
const queueCount = document.getElementById("queueCount");
const backBtn = document.getElementById("backBtn");
const reviewScreen = document.getElementById("reviewScreen");
const reviewTitle = document.getElementById("reviewTitle");
const reviewMeta = document.getElementById("reviewMeta");
const reviewStatus = document.getElementById("reviewStatus");
const reviewSections = document.getElementById("reviewSections");
const generateBtn = document.getElementById("generateBtn") || document.createElement("button");
const uploadInput = document.getElementById("uploadInput");
const facebookBtn = document.getElementById("facebookBtn") || document.createElement("button");
const fbSuccessBanner = document.getElementById("fbSuccessBanner");
const fbListingScreen = document.getElementById("fbListingScreen") || document.createElement("div");
const fbBackBtn = document.getElementById("fbBackBtn") || document.createElement("button");
const fbListingTitle = document.getElementById("fbListingTitle") || document.createElement("div");
const fbListingMeta = document.getElementById("fbListingMeta") || document.createElement("div");
const fbTitleText = document.getElementById("fbTitleText") || document.createElement("div");
const fbPriceText = document.getElementById("fbPriceText") || document.createElement("div");
const fbDescText = document.getElementById("fbDescText") || document.createElement("div");
const fbTagsWrap = document.getElementById("fbTagsWrap") || document.createElement("div");
const fbPostingStatus = document.getElementById("fbPostingStatus") || document.createElement("div");
const fbStatusLabel = document.getElementById("fbStatusLabel") || document.createElement("div");
const fbQueueList = document.getElementById("fbQueueList") || document.createElement("div");
const openFbBtn = document.getElementById("openFbBtn") || document.createElement("button");
const copyAllBtn = document.getElementById("copyAllBtn") || document.createElement("button");
const generateModal = document.getElementById("generateModal");
const closeModal = document.getElementById("closeModal");
const modalStep1 = document.getElementById("modalStep1");
const modalStep2 = document.getElementById("modalStep2");
const modalStep3 = document.getElementById("modalStep3");
const modalStep4 = document.getElementById("modalStep4");
const modalStepOutro = document.getElementById("modalStepOutro");
const modalVehicleTitle = document.getElementById("modalVehicleTitle");
const soldModal = document.getElementById("soldModal");
const soldCheckerStat = document.getElementById("soldCheckerStat");
const statSoldCount = document.getElementById("statSoldCount");

// ── Session helpers ───────────────────────────────────────────
async function handleSessionExpired() {
  if (isLoggingIn) return;
  if (queueInterval) { clearInterval(queueInterval); queueInterval = null; }
  await chrome.storage.local.remove(["token", "user"]);
  userInfo.style.display = "none";
  loginError.textContent = "Your session has expired. Please sign in again.";
  showScreen(loginScreen);
}

// Drop-in replacement for fetch() on authenticated calls.
// Intercepts 401 responses and logs the user out automatically, and
// auto-injects the X-Extension-Version header so the backend can track
// which extension version each user is running. Takes a full URL (callers
// pass `${API_BASE}/...`), matching the existing call-site convention.
async function apiFetch(url, options = {}) {
  const headers = {
    ...(options.headers || {}),
    "X-Extension-Version": EXTENSION_VERSION,
  };
  const resp = await fetch(url, { ...options, headers });
  if (resp.status === 401) {
    await handleSessionExpired();
    throw new Error("session_expired");
  }
  return resp;
}

// ── Subscription ──────────────────────────────────────────────
async function checkSubscriptionStatus() {
  const { token, subscription_cache } =
    await chrome.storage.local.get(["token", "subscription_cache"]);

  if (!token) return null;

  const ONE_HOUR = 60 * 60 * 1000;
  if (subscription_cache && Date.now() - subscription_cache.cached_at < ONE_HOUR) {
    return subscription_cache;
  }

  try {
    const resp = await fetch(`${API_BASE}/auth/me`, {
      headers: { "Authorization": `Bearer ${token}` },
    });

    if (resp.status === 401) return null;
    if (!resp.ok) return null;

    const user = await resp.json();

    const cache = {
      is_blocked:           user.is_blocked || false,
      subscription_message: user.subscription_message || null,
      subscription_status:  user.subscription_status,
      purchased_plan:       user.purchased_plan || null,
      trial_video_count:    user.trial_video_count || 0,
      trial_ends_at:        user.trial_ends_at || null,
      cached_at:            Date.now(),
    };

    // Refresh the stored user too, so plan/entitlement reads (purchased_plan,
    // subscription_status) reflect Stripe upgrades without requiring a re-login.
    await chrome.storage.local.set({ subscription_cache: cache, user });
    return cache;

  } catch (err) {
    console.error("Subscription check failed:", err);
    return null;
  }
}

let currentBlockReason = null;  // remembers why the subscription overlay is showing

function showSubscriptionOverlay(message_type) {
  const overlay = document.getElementById("subscriptionOverlay");
  const icon    = document.getElementById("overlayIcon");
  const title   = document.getElementById("overlayTitle");
  const message = document.getElementById("overlayMessage");

  if (!overlay) return;

  currentBlockReason = message_type;

  const content = {
    trial_expired: {
      icon:    "⏰",
      title:   "Your Free Trial Has Ended",
      message: "Your free trial has expired. Upgrade to a paid plan to continue generating video ads and posting to Facebook.",
    },
    past_due: {
      icon:    "💳",
      title:   "Payment Failed",
      message: "We couldn't process your last payment. Please update your payment method to restore access to DealersOrbit.",
    },
    cancelled: {
      icon:    "🔒",
      title:   "Subscription Cancelled",
      message: "Your DealersOrbit subscription has been cancelled. Reactivate your subscription to continue generating ads.",
    },
    dealership_inactive: {
      icon:    "🏢",
      title:   "Dealership Subscription Inactive",
      message: "Your dealership's DealersOrbit subscription is no longer active. Ask your manager to renew it, or subscribe individually to continue.",
    },
  };

  const c = content[message_type] || content["cancelled"];
  if (icon)    icon.textContent    = c.icon;
  if (title)   title.textContent   = c.title;
  if (message) message.textContent = c.message;

  overlay.style.display = "flex";

  document.getElementById("settingsBtn")?.addEventListener("click", () => {
    overlay.style.display = "none";
  });

  document.getElementById("settingsBackBtn")?.addEventListener("click", async () => {
    const subStatus = await checkSubscriptionStatus();
    if (subStatus?.is_blocked) {
      overlay.style.display = "flex";
    }
  });
}

// ── State ──────────────────────────────────────────────────────
let isLoggingIn = false;
let currentFbListing = null;
let userLanguage = 'en';
let queueInterval = null;
const fbGeneratingJobs = new Set(); // job IDs currently being processed for FB listing
let reviewPhotos = { exterior: [], interior: [], additional: [], other: [] };
let reviewVehicle = null;
let activeJobPolling = false;
let modalSelectedType = null;
let modalSelectedTheme = null;
let modalVehicle = null;
let modalSelectedOutroId = null;
let modalQueueItemId = null;
let savedScripts          = [];
let selectedSavedScript   = null;
let currentGeneratedPrompt = null;
let quickLaunchUrls = {
  cars_com: null,
  cargurus: null,
  dealer:   null,
};

// Onboarding state
let onboardingState = {
  step:              'welcome',
  cardSelector:      null,
  detailUrl:         null,
  scrapedData:       null,
  priceOptions:      [],
  selectedPrice:     null,
  photoSelector:     null,
  exteriorClicked:   null,
  interiorClicked:   null,
  validationResults: {},
  attemptCount:      0,
  configForNewCars:  false,
};

// ... rest of the file (all functions and event listeners)
// ... init() call stays at the very bottom

// "Check listings" stat click — opens the modal to a START screen (does NOT
// auto-run; the user clicks "Check Listings" to begin).
soldCheckerStat?.addEventListener("click", async () => {
  const modal = document.getElementById("soldModal");
  if (!modal) return;
  modal.style.display = "flex";
  document.getElementById("closeSoldModal").onclick = () => {
    // Closing the modal does NOT stop an in-progress check — it keeps running
    // in the background window; reopen to see results.
    modal.style.display = "none";
  };
  await renderCheckStart();
});

// Can also open the modal from the dashboard reminder "Check now" button.
function openCheckListingsModal() {
  const modal = document.getElementById("soldModal");
  if (!modal) return;
  modal.style.display = "flex";
  document.getElementById("closeSoldModal").onclick = () => { modal.style.display = "none"; };
  renderCheckStart();
}

// Live progress during a run ("Checking 3 of 12…").
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "CHECK_LISTINGS_PROGRESS") {
    const t = document.getElementById("checkProgressText");
    const s = document.getElementById("checkProgressSub");
    if (t) t.textContent = `Checking ${msg.current_index} of ${msg.total}…`;
    if (s) s.textContent = msg.current || "";
  }
});

// Delegated handler for every button inside the Check Listings modal.
document.getElementById("soldModalContent")?.addEventListener("click", async (e) => {
  const { token } = await chrome.storage.local.get("token");

  // Start the check
  if (e.target.closest("#startCheckBtn")) {
    await runCheckFlow();
    return;
  }
  // Cancel a running check
  if (e.target.closest("#cancelCheckBtn")) {
    const b = e.target.closest("#cancelCheckBtn");
    b.textContent = "Cancelling…"; b.disabled = true;
    chrome.runtime.sendMessage({ type: "CHECK_LISTINGS_CANCEL" });
    return;
  }
  // Run again / back to start
  if (e.target.closest("#runAgainBtn")) {
    await renderCheckStart();
    return;
  }

  // "Done" — I've removed it from Facebook (stops checking it).
  const clearBtn = e.target.closest(".clear-sold-btn");
  if (clearBtn && token) {
    const id = clearBtn.dataset.listingId;
    clearBtn.textContent = "…"; clearBtn.disabled = true;
    try {
      const r = await apiFetch(`${API_BASE}/listings/${id}/clear-sold`, {
        method: "PATCH", headers: { "Authorization": `Bearer ${token}` },
      });
      if (!r.ok) throw new Error();
      await removeNotif("sold_notifications", id);
      await renderCheckStart();
    } catch { clearBtn.textContent = "✓ Done"; clearBtn.disabled = false; }
    return;
  }

  // "Not sold" — the checker got it wrong; move back to active + resume checking.
  const notSoldBtn = e.target.closest(".not-sold-btn");
  if (notSoldBtn && token) {
    const id = notSoldBtn.dataset.listingId;
    notSoldBtn.textContent = "…"; notSoldBtn.disabled = true;
    try {
      const r = await apiFetch(`${API_BASE}/listings/${id}/not-sold`, {
        method: "PATCH", headers: { "Authorization": `Bearer ${token}` },
      });
      if (!r.ok) throw new Error();
      await removeNotif("sold_notifications", id);
      await renderCheckStart();
    } catch { notSoldBtn.textContent = "Not sold"; notSoldBtn.disabled = false; }
    return;
  }

  // "Got it" — dismiss a price-change notification (baseline already updated).
  const dismissPriceBtn = e.target.closest(".dismiss-price-btn");
  if (dismissPriceBtn) {
    await removeNotif("price_notifications", dismissPriceBtn.dataset.listingId);
    await renderCheckStart();
    return;
  }

  // "Wrong price" — correct a mis-scraped price (manual override).
  const wrongPriceBtn = e.target.closest(".wrong-price-btn");
  if (wrongPriceBtn && token) {
    const id = wrongPriceBtn.dataset.listingId;
    const entered = window.prompt("Enter the correct price for this vehicle (e.g. 30995):");
    if (entered == null) return;
    const clean = entered.trim();
    if (!clean) return;
    const formatted = clean.startsWith("$") ? clean : "$" + clean.replace(/[^\d.,]/g, "");
    try {
      const r = await apiFetch(`${API_BASE}/listings/${id}/price`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
        body: JSON.stringify({ price: formatted }),
      });
      if (!r.ok) throw new Error();
      await removeNotif("price_notifications", id);
      await renderCheckStart();
    } catch { /* leave as-is */ }
    return;
  }
});

// Remove one id from a local notification array in chrome.storage.local.
async function removeNotif(key, id) {
  const data = await chrome.storage.local.get(key);
  const arr = data[key] || [];
  const filtered = key === "price_notifications"
    ? arr.filter(p => String(p.id) !== String(id))
    : arr.filter(x => String(x) !== String(id));
  await chrome.storage.local.set({ [key]: filtered });
  if (key === "sold_notifications" && filtered.length === 0) {
    chrome.action.setBadgeText({ text: "" });
  }
}


// START screen: explains the run (N listings, est time, background window) and
// shows the latest results below. Does NOT auto-run.
async function renderCheckStart() {
  const content = document.getElementById("soldModalContent");
  content.innerHTML = `<p style="color:#6b7280;font-size:13px;text-align:center">Loading…</p>`;

  const { token } = await chrome.storage.local.get("token");
  if (!token) { content.innerHTML = `<p style="color:#dc2626">Please sign in first.</p>`; return; }

  let listings = [];
  try {
    const resp = await apiFetch(`${API_BASE}/listings/`, { headers: { "Authorization": `Bearer ${token}` } });
    if (!resp.ok) throw new Error();
    listings = await resp.json();
  } catch {
    content.innerHTML = `<p style="color:#dc2626;font-size:13px">Couldn't load your listings. Please try again.</p>`;
    return;
  }
  updateSoldStat(listings);

  const { price_notifications = [] } = await chrome.storage.local.get("price_notifications");
  const toCheck = listings.filter(l => l.fb_posted && !l.is_sold && l.listing_url);
  const n = toCheck.length;
  const resultsHtml = buildResultsHtml(listings, price_notifications);

  if (n === 0) {
    const hasPosted = listings.some(l => l.fb_posted);
    content.innerHTML = hasPosted
      ? (resultsHtml || `<p style="font-size:13px;color:#6b7280;text-align:center;padding:16px">All caught up — nothing to check.</p>`)
      : `<p style="font-size:13px;color:#6b7280;text-align:center;padding:16px">No Facebook listings yet.<br>Post a vehicle to Facebook first.</p>`;
    return;
  }

  // Each run checks up to MAX_PER_RUN (least-recently-checked first) to keep the
  // request burst small. Run again to work through the rest.
  const MAX_PER_RUN = 10;
  const runCount = Math.min(n, MAX_PER_RUN);
  // ~9s per listing (navigate + Cloudflare wait + scrape + delay).
  const estSecs = Math.max(5, Math.round(runCount * 9));
  const estTxt = estSecs >= 120 ? `about ${Math.round(estSecs / 60)} minutes` : `about ${estSecs} seconds`;
  const intro = n > MAX_PER_RUN
    ? `DealersOrbit will check <b>${runCount}</b> of your <b>${n}</b> listings (the ones checked longest ago) for sold status and price changes. Run it again to check the rest.`
    : `DealersOrbit will check your <b>${n}</b> listing${n > 1 ? "s" : ""} for sold status and price changes.`;

  content.innerHTML = `
    <div style="font-size:13px;color:#374151;line-height:1.5;margin-bottom:12px">
      ${intro}<br>
      This takes <b>${estTxt}</b>. A background tab will open in this window —
      <b>please don't close it</b> until the check finishes.
    </div>
    <button id="startCheckBtn"
      style="width:100%;background:#0d1f3c;color:#fff;border:none;border-radius:8px;
             padding:10px;font-size:14px;font-weight:600;cursor:pointer;margin-bottom:14px">
      🔍 Check Listings
    </button>
    ${resultsHtml}
  `;
}

// RUN screen: progress + Cancel. Kicks off the background run and shows results.
async function runCheckFlow() {
  const content = document.getElementById("soldModalContent");
  content.innerHTML = `
    <div style="text-align:center;padding:14px">
      <div id="checkProgressText" style="font-size:14px;color:#374151;margin-bottom:6px">Starting…</div>
      <div id="checkProgressSub" style="font-size:12px;color:#9ca3af;margin-bottom:14px;min-height:16px"></div>
      <div style="font-size:11px;color:#9ca3af;margin-bottom:12px">A background tab is open — please don't close it.</div>
      <button id="cancelCheckBtn"
        style="background:#6b7280;color:#fff;border:none;border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer">
        Cancel
      </button>
    </div>`;

  let result;
  try {
    result = await new Promise(resolve => chrome.runtime.sendMessage({ type: "CHECK_LISTINGS_START" }, resolve));
  } catch { result = { error: "exception" }; }

  // Re-render results (fresh listings + notifications).
  const { token } = await chrome.storage.local.get("token");
  let listings = [];
  try {
    const r = await apiFetch(`${API_BASE}/listings/`, { headers: { "Authorization": `Bearer ${token}` } });
    if (r.ok) listings = await r.json();
  } catch {}
  updateSoldStat(listings);
  const { price_notifications = [] } = await chrome.storage.local.get("price_notifications");

  let summary = "";
  if (result?.error) {
    summary = `<div style="color:#dc2626;font-size:12px;margin-bottom:10px">Check couldn't run (${result.error}).</div>`;
  } else {
    const parts = [];
    if (result?.sold?.length) parts.push(`${result.sold.length} sold`);
    if (result?.price_changes?.length) parts.push(`${result.price_changes.length} price change${result.price_changes.length > 1 ? "s" : ""}`);
    if (result?.couldnt_check?.length) parts.push(`${result.couldnt_check.length} couldn't be checked`);
    const headline = result?.cancelled ? "Check cancelled." : "Check complete.";
    let tail = parts.length ? " " + parts.join(" · ") + "." : " No changes found.";
    if (result?.remaining > 0) tail += ` ${result.remaining} more to check — run again.`;
    summary = `<div style="font-size:12px;color:#374151;margin-bottom:10px">${headline}${tail}</div>`;
  }

  content.innerHTML = summary + buildResultsHtml(listings, price_notifications) + `
    <button id="runAgainBtn"
      style="width:100%;background:#f3f4f6;color:#374151;border:1px solid #d1d5db;border-radius:8px;
             padding:8px;font-size:13px;font-weight:600;cursor:pointer;margin-top:10px">
      Check again
    </button>`;
}

// Parse a price string ("$30,995") to an int for up/down comparison.
function _priceInt(p) {
  const m = String(p || "").match(/[\d,]+/);
  if (!m) return null;
  const n = parseInt(m[0].replace(/,/g, ""), 10);
  return Number.isFinite(n) ? n : null;
}

// Build the results body: Sold (Not sold / Done) + Price changes (Wrong price / Got it)
// + a count of couldn't-check + an active summary.
function buildResultsHtml(listings, priceNotifs) {
  const sold   = listings.filter(l => l.is_sold);
  const active = listings.filter(l => l.fb_posted && !l.is_sold);
  const notChecked = active.filter(l => !l.last_checked_at).length;
  let html = "";

  if (sold.length > 0) {
    html += `<div style="margin-bottom:14px">
      <div style="font-size:12px;font-weight:700;color:#dc2626;text-transform:uppercase;margin-bottom:4px">Sold (${sold.length})</div>
      <div style="font-size:12px;color:#6b7280;margin-bottom:8px">These vehicles appear sold. Make sure they're removed from Facebook.</div>`;
    sold.forEach(l => {
      const title = [l.year, l.make?.toUpperCase(), l.model].filter(Boolean).join(" ") || `Listing ${l.id}`;
      html += `<div class="recent-ad-card" style="border-left:3px solid #dc2626">
        <div class="recent-ad-info">
          <div class="recent-ad-title">${title}</div>
          <div class="recent-ad-meta">${l.price || ""}</div>
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          <button class="btn-small not-sold-btn" data-listing-id="${l.id}"
            style="background:#dc2626;color:#fff;font-size:11px;padding:4px 10px;font-weight:600;border:none;border-radius:6px;cursor:pointer" title="Not sold — resume checking it">Not sold</button>
          <button class="btn-small clear-sold-btn" data-listing-id="${l.id}"
            style="background:#16a34a;color:#fff;font-size:11px;padding:4px 10px;font-weight:600;border:none;border-radius:6px;cursor:pointer" title="I've removed it from Facebook">✓ Done</button>
        </div>
      </div>`;
    });
    html += `</div>`;
  }

  if (priceNotifs.length > 0) {
    html += `<div style="margin-bottom:14px">
      <div style="font-size:12px;font-weight:700;color:#d97706;text-transform:uppercase;margin-bottom:6px">
        Price changes (${priceNotifs.length}) · <span style="font-weight:600;text-transform:none">update your Facebook listing${priceNotifs.length > 1 ? "s" : ""}</span>
      </div>`;
    priceNotifs.forEach(p => {
      const dir = (_priceInt(p.new) != null && _priceInt(p.old) != null)
        ? (_priceInt(p.new) < _priceInt(p.old) ? "down" : "up") : null;
      const arrowColor = dir === "down" ? "#16a34a" : "#dc2626"; // drop = green, increase = red
      html += `<div class="recent-ad-card" style="border-left:3px solid #d97706">
        <div class="recent-ad-info" style="flex:1;min-width:0">
          <div class="recent-ad-title">${p.title || ("Listing " + p.id)}</div>
          <div style="font-size:15px;font-weight:700;margin-top:3px;white-space:nowrap">
            <span style="color:#9ca3af;text-decoration:line-through;font-weight:500">${p.old}</span>
            <span style="color:${arrowColor};margin:0 4px">→</span>
            <span style="color:${arrowColor}">${p.new}</span>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
          <button class="btn-small wrong-price-btn" data-listing-id="${p.id}"
            style="background:#dc2626;color:#fff;font-size:11px;padding:4px 10px;font-weight:600;border:none;border-radius:6px;cursor:pointer" title="Fix an incorrect price">Wrong price</button>
          <button class="btn-small dismiss-price-btn" data-listing-id="${p.id}"
            style="background:#16a34a;color:#fff;font-size:11px;padding:4px 10px;font-weight:600;border:none;border-radius:6px;cursor:pointer">Got it</button>
        </div>
      </div>`;
    });
    html += `</div>`;
  }

  if (active.length > 0) {
    html += `<div style="font-size:11px;color:#16a34a;margin-bottom:2px">✓ ${active.length} active listing${active.length > 1 ? "s" : ""}</div>`;
  }
  if (notChecked > 0) {
    html += `<div style="font-size:11px;color:#9ca3af">${notChecked} not yet checked — run a check to update.</div>`;
  }
  if (sold.length === 0 && priceNotifs.length === 0 && active.length === 0) {
    html += `<p style="font-size:13px;color:#6b7280;text-align:center;padding:12px">No posted listings to check.</p>`;
  }
  return html;
}

function updateSoldStat(listings) {
  const soldCount = listings.filter(l => l.is_sold).length;
  if (statSoldCount) {
    statSoldCount.textContent = soldCount > 0 ? soldCount : "✓";
  }
  if (soldCheckerStat) {
    soldCheckerStat.classList.toggle("has-sold", soldCount > 0);
  }
  // Clear badge if no sold
  if (soldCount === 0) {
    chrome.action.setBadgeText({ text: "" });
  }
}

// Delegated click handler for job list — handles dynamically rendered cards
document.getElementById("jobList")?.addEventListener("click", async (e) => {
  // Upgrade prompt from a trial-limited failed card → in-extension plan picker
  if (e.target.closest(".upgrade-from-card-btn")) {
    e.stopPropagation();
    openUpgradeModal("TRIAL_VIDEO_LIMIT");
    return;
  }

  // Retry a Cars.com import that came back incomplete
  const retryBtn = e.target.closest(".retry-import-btn");
  if (retryBtn) {
    e.stopPropagation();
    const queueItemId = retryBtn.dataset.queueItemId;

    const { pending_review_queue = [] } =
      await chrome.storage.local.get("pending_review_queue");
    const item = pending_review_queue.find(i => i.queue_item_id === queueItemId);
    if (!item) return;

    retryBtn.textContent = "Retrying...";
    retryBtn.disabled = true;
    chrome.runtime.sendMessage({
      type: "RETRY_ENRICHMENT",
      vehicle: item.vehicle,
      queue_item_id: queueItemId,
    });
    return;
  }

  // Generate Ad button
  const generateBtn = e.target.closest(".generate-btn");
  if (generateBtn && !generateBtn.disabled) {
    const vin = generateBtn.dataset.vin;
    const model = generateBtn.dataset.model;
    const queueItemId = generateBtn.dataset.queueItemId;

    const { pending_review_queue = [] } =
      await chrome.storage.local.get("pending_review_queue");

    const item = pending_review_queue.find(i =>
      (queueItemId && i.queue_item_id === queueItemId) ||
      (vin && i.vehicle?.vin === vin)
    );

    if (!item) return;

    reviewVehicle = item.vehicle;
    modalQueueItemId = item.queue_item_id || null;

    if (item.review_photos) {
      reviewPhotos = item.review_photos;
    } else if (item.classified) {
      reviewPhotos = buildReviewPhotos(
        item.classified,
        item.photos_all || item.vehicle?.photos || [],
        item.blocked_photos || [],
        item.explicit_other || []
      );
    } else {
      reviewPhotos = { exterior: [], interior: [], additional: [], other: [] };
    }

    console.log("DealersOrbit: reviewPhotos for modal:", {
      exterior: reviewPhotos.exterior?.length,
      interior: reviewPhotos.interior?.length,
      additional: reviewPhotos.additional?.length,
    });
    showGenerateModal(item.vehicle);
    return;
  }

  // Post to Marketplace button
  const postFbBtn = e.target.closest(".post-marketplace-btn");
  if (postFbBtn && !postFbBtn.disabled) {
    e.stopPropagation();
    const jobId = postFbBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    const job = queue.find(j => j.id === jobId);
    if (!job) return;
    openMarketplaceModal(job);
    return;
  }

  // FB Post button
  const fbPostBtn = e.target.closest(".post-fb-post-btn");
  if (fbPostBtn && !fbPostBtn.disabled) {
    e.stopPropagation();
    const jobId = fbPostBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    const job = queue.find(j => j.id === jobId);
    if (!job) return;
    openFbPostModal(job);
    return;
  }

  // Post to Groups button
  const postGroupsBtn = e.target.closest(".post-groups-btn");
  if (postGroupsBtn && !postGroupsBtn.disabled) {
    e.stopPropagation();
    const jobId = postGroupsBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    const job = queue.find(j => j.id === jobId);
    if (!job) return;
    openFbPostModal(job, 'groups');
    return;
  }

  // Reel button
  const reelBtn = e.target.closest(".post-reel-btn");
  if (reelBtn && !reelBtn.disabled) {
    e.stopPropagation();
    const jobId = reelBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    const job = queue.find(j => j.id === jobId);
    if (!job) return;
    openReelModal(job);
    return;
  }

  // View Ad button — fetch a FRESH signed URL at click time (stored one may be >7d stale)
  const viewAdBtn = e.target.closest(".view-ad-btn");
  if (viewAdBtn) {
    e.stopPropagation();
    const jobId = viewAdBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    const job = queue.find(j => j.id === jobId);
    if (!job) return;
    openViewAd(job);
    return;
  }

  // Send video button — request the optional `notifications` permission on this gesture
  const sendVideoBtn = e.target.closest(".send-video-btn");
  if (sendVideoBtn && !sendVideoBtn.disabled) {
    e.stopPropagation();
    try { chrome.permissions.request({ permissions: ['notifications'] }); } catch (_) {}
    const jobId = sendVideoBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    const job = queue.find(j => j.id === jobId);
    if (!job) return;
    openSendVideoModal(job);
    return;
  }

  // Remove failed button
  const removeBtn = e.target.closest(".remove-failed-btn");
  if (removeBtn) {
    const jobId = removeBtn.dataset.jobId;
    const { queue = [] } = await chrome.storage.local.get("queue");
    await chrome.storage.local.set({ queue: queue.filter(j => j.id !== jobId) });
    renderQueue();
    return;
  }

  // Per-card clear button
  const clearBtn = e.target.closest(".clear-card-btn");
  if (clearBtn) {
    const card = clearBtn.closest(".job-card");
    if (!card) return;
    const type = card.dataset.type;
    const jobId = card.dataset.jobId;
    const vin = card.dataset.vin;
    const model = card.dataset.model;

    if (type === "review") {
      const { pending_review_queue = [] } = await chrome.storage.local.get("pending_review_queue");
      const updated = pending_review_queue.filter(i =>
        vin ? i.vehicle?.vin !== vin : i.vehicle?.model !== model
      );
      await chrome.storage.local.set({ pending_review_queue: updated });
      chrome.action.setBadgeText({ text: updated.length > 0 ? String(updated.length) : "" });
    } else {
      const { queue = [] } = await chrome.storage.local.get("queue");
      await chrome.storage.local.set({ queue: queue.filter(j => j.id !== jobId) });
    }
    renderQueue();
    return;
  }

  // Card body click — open review screen
  const card = e.target.closest(".job-card");
  if (card && e.target.tagName !== "BUTTON" && e.target.tagName !== "A") {
    const type = card.dataset.type;
    const vin = card.dataset.vin;
    const model = card.dataset.model;
    const jobId = card.dataset.jobId;
    const queueItemId = card.dataset.queueItemId;

    if (type === "review") {
      const { pending_review_queue = [] } =
        await chrome.storage.local.get("pending_review_queue");
      // Match by queue_item_id first (exact), then VIN, never by model alone
      const item = pending_review_queue.find(i =>
        (queueItemId && i.queue_item_id === queueItemId) ||
        (vin && i.vehicle?.vin === vin)
      );
      if (item) {
        reviewVehicle = item.vehicle;
        reviewPhotos = item.review_photos || {
          exterior: item.classified?.exterior || [],
          interior: item.classified?.interior || [],
          additional: item.classified?.additional || [],
          other: item.classified?.other || [],
        };
        showReviewScreen(item);
      }
    } else if (type === "job") {
      // Show completed job photos
      const { queue = [] } = await chrome.storage.local.get("queue");
      const job = queue.find(j => j.id === jobId);
      if (!job) return;

      const photosForVideo = job.vehicle.photos_for_video || [];
      const allPhotos = job.vehicle.photos || [];
      const videoPhotoSet = new Set(photosForVideo);
      const remainingPhotos = allPhotos.filter(url => !videoPhotoSet.has(url));

      // Restore the actual exterior/interior buckets saved at generate time.
      // Fallback to a positional split only for old jobs that predate the fields.
      const photoExterior  = job.vehicle.photos_exterior || photosForVideo.slice(0, 6);
      const photoInterior  = job.vehicle.photos_interior || photosForVideo.slice(6, 8);
      const usedSet        = new Set([...photoExterior, ...photoInterior]);
      const photoAdditional = photosForVideo.filter(url => !usedSet.has(url));

      reviewVehicle = job.vehicle;
      reviewPhotos = {
        exterior:   photoExterior,
        interior:   photoInterior,
        additional: photoAdditional,
        other:      remainingPhotos,
      };

      showReviewScreen({
        vehicle: job.vehicle,
        photos_all: allPhotos,
        view_only: true,
        completed_job: job,
        classified: { exterior: photoExterior, interior: photoInterior, additional: photoAdditional, other: [] },
        review_photos: reviewPhotos,
      });
    }
  }
});

settingsBackBtn?.addEventListener("click", () => { dlrGoHome(); });
document.getElementById("tutorialBtn")?.addEventListener("click", () => {
  chrome.tabs.create({ url: "https://dealersorbit.com/tutorial" });
});
helpBtn?.addEventListener("click", () => {
  showScreen(helpScreen);
});
document.getElementById("helpBackBtn")?.addEventListener("click", () => {
  dlrGoHome();
});

document.getElementById("supportForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();

  const btn = document.getElementById("supportSubmitBtn");
  const errorEl = document.getElementById("supportError");
  const successEl = document.getElementById("supportSuccess");

  btn.textContent = "Sending...";
  btn.disabled = true;
  errorEl.style.display = "none";
  successEl.style.display = "none";

  try {
    const { token } = await chrome.storage.local.get("token");
    const resp = await apiFetch(`${API_BASE}/auth/support/contact`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({
        subject: document.getElementById("supportSubjectInput").value,
        message: document.getElementById("supportMessageInput").value,
      }),
    });

    if (!resp.ok) throw new Error("Failed to send");

    successEl.style.display = "block";
    document.getElementById("supportForm").reset();
    btn.textContent = "Send Message";
    btn.disabled = false;

  } catch (err) {
    if (err.message === "session_expired") return;
    errorEl.textContent = "Failed to send. Please email mail@dealersorbit.com directly.";
    errorEl.style.display = "block";
    btn.textContent = "Send Message";
    btn.disabled = false;
  }
});
siteBtn?.addEventListener("click", () => {
  chrome.tabs.create({ url: "https://dealersorbit.com" });
});
signOutBtn?.addEventListener("click", async () => {
  if (queueInterval) {
    clearInterval(queueInterval);
    queueInterval = null;
  }
  // Archive queue + activity flag under a user-specific key so the same user's
  // queue and welcome-screen state survive a logout/re-login (bug #4 fix).
  const { user: currentUser, pending_review_queue = [], queue = [], has_imported_vehicle } =
    await chrome.storage.local.get(['user', 'pending_review_queue', 'queue', 'has_imported_vehicle']);
  if (currentUser?.email) {
    await chrome.storage.local.set({
      [`user_archive_${currentUser.email}`]: {
        pending_review_queue,
        queue,
        has_imported_vehicle: !!has_imported_vehicle,
      }
    });
  }
  await chrome.storage.local.remove([
    'token', 'user', 'subscription_cache',
    'pending_review_queue', 'queue',
    'fb_listing', 'fb_post', 'fb_groups_post', 'fb_reel_post', 'fb_posting_history',
    'sold_notifications', 'last_sold_check', 'notified_config_platform_id',
    'dealer_configured', 'config_status',
    'onboarding_card_selector', 'onboarding_detail_url',
    'onboarding_prices', 'onboarding_waiting_detail',
    'current_generating_vin', 'userLanguage', 'dealersorbit_migrated',
    'has_imported_vehicle', 'last_main_tab', 'dealership_tab_seen',
    'share_events_cursor',
  ]);
  userInfo.style.display = "none";
  showScreen(loginScreen);
  console.log('DealersOrbit: Signed out, storage cleared');
});

// ── Billing / Stripe Customer Portal ─────────────────────────
// Returns the Stripe Customer Portal URL, or throws if the user has no
// billing account (backend returns 400 when stripe_customer_id is unset).
async function openStripePortal() {
  const { token } = await chrome.storage.local.get('token');
  const resp = await apiFetch(`${API_BASE}/billing/portal`, {
    method:  'POST',
    headers: { 'Authorization': `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error('Could not open billing portal');
  const data = await resp.json();
  return data.url;
}

// ── Upgrade / plan picker modal ──────────────────────────────
// Individual signups pick Pro ($99) or Elite ($129); dealership signups get a
// single Dealership ($799) card. Selecting a plan → Stripe checkout via Part 2's
// POST /billing/checkout/{plan} (returns {url}).
let selectedUpgradePlan = null;

async function openUpgradeModal(reason = null) {
  selectedUpgradePlan = null;

  const { user } = await chrome.storage.local.get('user');
  const isDealershipSignup = user?.signup_plan === 'dealership';

  const modal          = document.getElementById('upgradeModal');
  const subtitle       = document.getElementById('upgradeModalSubtitle');
  const proceedBtn     = document.getElementById('upgradeProceedBtn');
  const errorEl        = document.getElementById('upgradeModalError');
  const plansContainer = document.getElementById('upgradePlansContainer');

  if (!modal) return;

  // Subtitle based on why the modal opened
  const subtitles = {
    'TRIAL_VIDEO_LIMIT': "You've used all 5 free videos — upgrade to continue",
    'TRIAL_EXPIRED':     "Your 7-day trial has ended — upgrade to continue",
    'past_due':          'Update your payment to restore access',
    'outro_upsell':      'Personal outros are available on Elite',
  };
  subtitle.textContent = subtitles[reason] || 'Choose a plan to unlock unlimited ads';

  if (isDealershipSignup) {
    plansContainer.innerHTML = `
      <div style="
        background:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;
        padding:16px;margin-bottom:12px;text-align:center;
      ">
        <div style="font-size:14px;font-weight:700;color:#111827">DealersOrbit Dealership</div>
        <div style="font-size:24px;font-weight:800;color:#1a56db;margin:6px 0">$799<span style="font-size:13px;color:#9ca3af">/mo</span></div>
        <div style="font-size:12px;color:#6b7280;margin-bottom:14px">Full team access, manager dashboard, dealer site config</div>
        <button id="purchaseDealershipBtn" class="btn-primary" style="margin-bottom:8px">
          Purchase Now →
        </button>
        <button id="contactForDealershipBtn" class="btn-secondary">
          Email Us to Get Started
        </button>
      </div>
    `;

    document.getElementById('purchaseDealershipBtn')?.addEventListener('click', () => {
      startCheckout('dealership');
    });
    document.getElementById('contactForDealershipBtn')?.addEventListener('click', () => {
      chrome.tabs.create({ url: 'mailto:mail@dealersorbit.com?subject=Ready to upgrade my Dealership plan' });
    });

    proceedBtn.style.display = 'none';

  } else {
    // Individual — Pro and Elite
    plansContainer.innerHTML = `
      <div class="upgrade-plan-option" data-plan="pro">
        <div style="flex:1">
          <div style="font-size:14px;font-weight:700;color:#111827">Pro</div>
          <div style="font-size:12px;color:#6b7280">Photos & slideshow videos</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:16px;font-weight:700;color:#1a56db">$99</div>
          <div style="font-size:11px;color:#9ca3af">/month</div>
        </div>
      </div>
      <div class="upgrade-plan-option" data-plan="elite">
        <div style="flex:1">
          <div style="font-size:14px;font-weight:700;color:#111827">Elite</div>
          <div style="font-size:12px;color:#6b7280">+ Personal video outros</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:16px;font-weight:700;color:#1a56db">$129</div>
          <div style="font-size:11px;color:#9ca3af">/month</div>
        </div>
      </div>
    `;

    document.querySelectorAll('.upgrade-plan-option').forEach(option => {
      option.addEventListener('click', () => {
        document.querySelectorAll('.upgrade-plan-option')
                .forEach(o => o.classList.remove('selected'));
        option.classList.add('selected');
        selectedUpgradePlan = option.dataset.plan;
        proceedBtn.disabled = false;
      });
    });

    proceedBtn.style.display = 'block';
    proceedBtn.disabled      = true;
    proceedBtn.textContent   = 'Continue to Payment →';
  }

  if (errorEl) errorEl.style.display = 'none';
  modal.style.display = 'flex';

  // .onclick (not addEventListener) so repeated opens don't stack handlers
  proceedBtn.onclick = async () => {
    if (!selectedUpgradePlan) return;
    await startCheckout(selectedUpgradePlan);
  };
  document.getElementById('upgradeModalCloseBtn').onclick = () => {
    modal.style.display = 'none';
  };
}

async function startCheckout(plan) {
  const proceedBtn = document.getElementById('upgradeProceedBtn') ||
                     document.getElementById('purchaseDealershipBtn');
  const errorEl    = document.getElementById('upgradeModalError');

  if (proceedBtn) {
    proceedBtn.textContent = 'Opening checkout...';
    proceedBtn.disabled    = true;
  }
  if (errorEl) errorEl.style.display = 'none';

  try {
    const { token } = await chrome.storage.local.get('token');
    const resp = await apiFetch(`${API_BASE}/billing/checkout/${plan}`, {
      method:  'POST',
      headers: { 'Authorization': `Bearer ${token}` },
    });

    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || 'Could not create checkout session');
    }

    const data = await resp.json();
    chrome.tabs.create({ url: data.url });
    document.getElementById('upgradeModal').style.display = 'none';

  } catch (err) {
    if (errorEl) {
      errorEl.textContent   = err.message;
      errorEl.style.display = 'block';
    }
    if (proceedBtn) {
      proceedBtn.textContent = 'Continue to Payment →';
      proceedBtn.disabled    = false;
    }
  }
}

// ── Outro upsell (Pro users clicking Slideshow + Outro) ──────
function showOutroUpsellModal() {
  const modal = document.getElementById('outroUpsellModal');
  if (modal) modal.style.display = 'flex';
}

document.getElementById('upgradeToEliteBtn')?.addEventListener('click', () => {
  document.getElementById('outroUpsellModal').style.display = 'none';
  openUpgradeModal('outro_upsell');
});

document.getElementById('outroUpsellCloseBtn')?.addEventListener('click', () => {
  document.getElementById('outroUpsellModal').style.display = 'none';
});

// Settings → Manage Subscription (paid users) → open the Stripe portal.
document.getElementById('manageSubscriptionBtn')?.addEventListener('click', async () => {
  // Trial users have no subscription to manage yet — the Stripe portal would be
  // empty. Send them to the in-extension plan picker to choose Pro/Elite instead.
  const { user } = await chrome.storage.local.get('user');
  if (user?.subscription_status === 'trial') {
    openUpgradeModal();
    return;
  }

  const btn = document.getElementById('manageSubscriptionBtn');
  const originalText = btn.textContent;
  btn.textContent = 'Loading...';
  btn.disabled    = true;
  try {
    const url = await openStripePortal();
    chrome.tabs.create({ url });
  } catch (err) {
    // No billing account / portal error — fall back to the in-extension plan picker.
    openUpgradeModal();
  } finally {
    btn.textContent = originalText;
    btn.disabled    = false;
  }
});

// Subscription overlay → Upgrade to Continue. Existing customers (cancelled /
// past_due) get the Stripe portal; new users with no billing account fall back
// to the website billing page.
document.getElementById('overlayUpgradeBtn')?.addEventListener('click', async () => {
  // Trial-expired users AND dealership team members (whose dealership sub lapsed)
  // have no billing account yet — send them to the in-extension plan picker so they
  // can subscribe individually (which decouples them from the dealership). Existing
  // individual customers (past_due / cancelled) go to the Stripe portal.
  if (currentBlockReason === 'trial_expired' || currentBlockReason === 'dealership_inactive') {
    openUpgradeModal(currentBlockReason === 'dealership_inactive' ? 'dealership_inactive' : 'TRIAL_EXPIRED');
    return;
  }

  const btn = document.getElementById('overlayUpgradeBtn');
  const originalText = btn.textContent;
  btn.textContent = 'Loading...';
  btn.disabled    = true;
  try {
    const url = await openStripePortal();
    chrome.tabs.create({ url });
  } catch (err) {
    openUpgradeModal();
  } finally {
    btn.textContent = originalText;
    btn.disabled    = false;
  }
});

// ── Onboarding ────────────────────────────────────────────────
const ADMIN_EMAILS = ['yoseph@jbakia.com', 'yosephfl@gmail.com'];

function showReviewBanner() {
  const banner = document.getElementById('reviewBanner');
  if (banner) banner.style.display = 'block';
}

async function checkAndStartOnboarding(user) {
  // Skip for admins
  if (ADMIN_EMAILS.includes(user?.email?.toLowerCase())) return;

  // Skip if already configured
  const { dealer_configured, config_status } =
    await chrome.storage.local.get(['dealer_configured', 'config_status']);
  if (dealer_configured) {
    if (config_status === 'pending_review') showReviewBanner();
    return;
  }

  // Skip if no dealership URL set
  if (!user?.dealership_url) return;

  showOnboardingStep('welcome');
}

// ── First-import welcome prompt (replaces the old onboarding wizard) ──
async function checkShowWelcome(user) {
  // Never show for admins
  if (ADMIN_EMAILS.includes(user?.email?.toLowerCase())) return;

  // Already imported something — never show again
  const { has_imported_vehicle } = await chrome.storage.local.get('has_imported_vehicle');
  if (has_imported_vehicle) return;

  // Any existing queue/review items also mean the product has been used
  const { pending_review_queue = [], queue = [] } =
    await chrome.storage.local.get(['pending_review_queue', 'queue']);
  if (pending_review_queue.length > 0 || queue.length > 0) {
    await chrome.storage.local.set({ has_imported_vehicle: true });
    return;
  }

  const overlay = document.getElementById('welcomeOverlay');
  if (!overlay) return;
  overlay.style.display = 'flex';

  // Use onclick (not addEventListener) so repeated popup opens don't stack listeners
  document.getElementById('welcomeOpenCarsBtn').onclick = () => {
    chrome.tabs.create({ url: 'https://www.cars.com/shopping/results/' });
    hideWelcome();
  };
  document.getElementById('welcomeOpenCgBtn').onclick = () => {
    chrome.tabs.create({ url: 'https://www.cargurus.com/Cars/new/nl/d-Used-Cars' });
    hideWelcome();
  };
  document.getElementById('welcomeDismissBtn').onclick = () => {
    hideWelcome();
  };
}

function hideWelcome() {
  const overlay = document.getElementById('welcomeOverlay');
  if (overlay) overlay.style.display = 'none';
}

function showOnboardingStep(stepName, data = {}) {
  onboardingState.step = stepName;
  const overlay  = document.getElementById('onboardingOverlay');
  const content  = document.getElementById('onboardingStepContent');
  const progress = document.getElementById('onboardingProgress');
  if (!overlay || !content) return;

  const steps = {
    'welcome':          0,
    'go_to_inventory':  15,
    'click_vehicle':    25,
    'go_to_detail':     35,
    'click_photos':     50,
    'select_price':     65,
    'validating':       75,
    'validation':       85,
    'new_car_prompt':   88,
    'new_car_go':       90,
    'new_car_detail':   93,
    'new_car_price':    96,
    'complete':         100,
    'manual_needed':    100,
  };

  if (progress) {
    progress.style.width = (steps[stepName] || 0) + '%';
  }

  overlay.style.display = 'flex';
  content.innerHTML = renderOnboardingStep(stepName, data);
  attachOnboardingHandlers(stepName, data);
}

function hideOnboarding() {
  const overlay = document.getElementById('onboardingOverlay');
  if (overlay) overlay.style.display = 'none';
}

// Receive messages from content script / background during onboarding
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'ONBOARDING_ON_DETAIL_PAGE') {
    showOnboardingStep('click_photos');
  }
  if (message.type === 'SHOW_PRICE_SELECTION') {
    showOnboardingStep('select_price', { prices: message.prices });
  }
});

function renderOnboardingStep(stepName, data = {}) {
  switch (stepName) {

    case 'welcome':
      return `
        <div style='text-align:center;margin-bottom:20px'>
          <div style='font-size:48px;margin-bottom:12px'>🚗</div>
          <h2 class='onboarding-step-title'>Let's set up your inventory</h2>
          <p class='onboarding-step-desc'>
            DealersOrbit needs to learn your dealership's website so it can
            import vehicles automatically. This takes about 2 minutes.
          </p>
        </div>
        <button class='onboarding-action-btn' id='onboardingStartBtn'>
          Get Started →
        </button>
        <button class='onboarding-skip-btn' id='onboardingSkipBtn'>
          Skip for now
        </button>`;

    case 'go_to_inventory':
      return `
        <div style='text-align:center;margin-bottom:16px'>
          <div style='font-size:36px;margin-bottom:10px'>📋</div>
          <h2 class='onboarding-step-title'>Go to your used car inventory</h2>
          <p class='onboarding-step-desc'>
            Open a new tab and navigate to your dealership's
            <strong>used car inventory page</strong> — the page that lists
            all your pre-owned vehicles.
          </p>
          <div style='
            background:#f0fdf4;
            border:1px solid #bbf7d0;
            border-radius:8px;
            padding:10px 12px;
            font-size:12px;
            color:#15803d;
            margin-bottom:16px;
            text-align:left;
          '>
            💡 Tip: This is usually a page like<br>
            <strong>yourdealer.com/used-inventory</strong>
          </div>
        </div>
        <button class='onboarding-action-btn' id='onboardingImOnInventoryBtn'>
          I'm on the inventory page ✓
        </button>
        <button class='onboarding-skip-btn' id='onboardingSkipBtn'>
          Skip for now
        </button>`;

    case 'click_vehicle':
      return `
        <div style='text-align:center;margin-bottom:16px'>
          <div style='font-size:36px;margin-bottom:10px'>👆</div>
          <h2 class='onboarding-step-title'>Click any vehicle</h2>
          <p class='onboarding-step-desc'>
            Click on any vehicle on the inventory page to open
            its detail page. DealersOrbit is watching and will
            learn from your click.
          </p>
          <div style='
            background:#f0fdf4;
            border:1px solid #bbf7d0;
            border-radius:8px;
            padding:10px 12px;
            font-size:12px;
            color:#15803d;
            text-align:left;
            margin-bottom:10px;
          '>
            💡 Pick a vehicle with <strong>real photos</strong> — not a
            new arrival with a stock image. The more photos it has, the
            better DealersOrbit will learn your site.
          </div>
          <div style='
            background:#eff6ff;
            border:1px solid #bfdbfe;
            border-radius:8px;
            padding:10px 12px;
            font-size:12px;
            color:#1e40af;
            text-align:left;
          '>
            🔍 DealersOrbit is ready and watching...
          </div>
        </div>
        <button class='onboarding-skip-btn' id='onboardingSkipBtn'>
          Skip for now
        </button>`;

    case 'click_photos':
      return `
        <div style='text-align:center;margin-bottom:16px'>
          <div style='font-size:36px;margin-bottom:10px'>📸</div>
          <h2 class='onboarding-step-title'>Click one exterior photo</h2>
          <p class='onboarding-step-desc'>
            On the vehicle detail page, click on any
            <strong>exterior photo</strong> of the car.
          </p>
          <div id='photoClickStatus' style='
            background:#eff6ff;
            border:1px solid #bfdbfe;
            border-radius:8px;
            padding:10px 12px;
            font-size:12px;
            color:#1e40af;
            text-align:left;
          '>
            🔍 Waiting for you to click an exterior photo...
          </div>
        </div>
        <button class='onboarding-skip-btn' id='onboardingSkipPhotosBtn'>
          Skip photo selection
        </button>`;

    case 'select_price': {
      const isNewCar = onboardingState.configForNewCars;
      const title = isNewCar
        ? 'Which price do you advertise for new cars?'
        : 'Which price does your dealership advertise?';
      const subtitle = isNewCar
        ? 'New cars often show MSRP, dealer discount, rebates, and incentives. Select the final price your dealership uses in ads.'
        : 'We found these prices on the vehicle page. Select the one your dealership uses in advertisements.';
      const prices = data.prices || [];
      const priceRows = prices.map((p, i) => `
        <div class='onboarding-price-option' data-price-index='${i}'>
          <div style='flex:1'>
            <div class='onboarding-price-label'>${p.label || 'Price'}</div>
            <div class='onboarding-price-value'>${p.value}</div>
          </div>
          <div style='font-size:20px'>○</div>
        </div>
      `).join('');
      return `
        <h2 class='onboarding-step-title'>${title}</h2>
        <p class='onboarding-step-desc'>${subtitle}</p>
        <div style='max-height:220px;overflow-y:auto;margin-bottom:16px'>
          ${priceRows || '<p style="color:#9ca3af;font-size:13px">No prices found — we\'ll use the best available</p>'}
        </div>
        <button class='onboarding-action-btn' id='onboardingConfirmPriceBtn' disabled>
          Confirm Price →
        </button>
        <button class='onboarding-skip-btn' id='onboardingSkipPriceBtn'>
          Not sure — use best guess
        </button>`;
    }

    case 'validating':
      return `
        <div style='text-align:center;padding:20px 0'>
          <div style='font-size:48px;margin-bottom:16px'>⚙️</div>
          <h2 class='onboarding-step-title'>Learning your site...</h2>
          <p class='onboarding-step-desc'>
            DealersOrbit is analyzing the vehicle data
            and building your configuration.
          </p>
          <div style='
            display:flex;
            align-items:center;
            gap:8px;
            justify-content:center;
            color:#1a56db;
            font-size:13px;
          '>
            <div style='
              width:16px;height:16px;
              border:2px solid #1a56db;
              border-top-color:transparent;
              border-radius:50%;
              animation:spin360 1s linear infinite;
            '></div>
            Analyzing...
          </div>
        </div>`;

    case 'validation': {
      const fields = data.fields || [];
      const rows = fields.map(f => `
        <div class='onboarding-field-row'>
          <div class='onboarding-field-label'>${f.label}</div>
          <div class='onboarding-field-value' title='${f.value || ''}'>${f.value || '—'}</div>
          <div class='onboarding-field-status' data-field='${f.key}'>
            ${f.value ? '✅' : '❓'}
          </div>
          ${f.value ? `
            <button class='onboarding-wrong-btn' data-field='${f.key}'
                    style='font-size:11px;background:none;border:1px solid #e5e7eb;
                           border-radius:4px;padding:3px 8px;cursor:pointer;color:#6b7280'>
              Wrong
            </button>` : ''}
        </div>
      `).join('');
      return `
        <h2 class='onboarding-step-title'>Does this look right?</h2>
        <p class='onboarding-step-desc'>
          We scraped this vehicle. Check that the details are correct.
        </p>
        <div style='margin-bottom:16px'>${rows}</div>
        <button class='onboarding-action-btn' id='onboardingValidationOkBtn'>
          Looks good! →
        </button>
        <button class='onboarding-skip-btn' id='onboardingSkipBtn'>
          Something is wrong — skip for now
        </button>`;
    }

    case 'new_car_prompt':
      return `
        <div style='text-align:center;margin-bottom:16px'>
          <div style='font-size:36px;margin-bottom:10px'>✨</div>
          <h2 class='onboarding-step-title'>Used cars ✓ Now let's do new cars</h2>
          <p class='onboarding-step-desc'>
            Great! Your used car inventory is configured.
            Now navigate to your <strong>new car inventory page</strong>
            so we can set that up too.
          </p>
          <p style='font-size:12px;color:#9ca3af'>
            New cars have different pricing (MSRP, rebates, dealer discount)
            so we need to set them up separately.
          </p>
        </div>
        <button class='onboarding-action-btn' id='onboardingDoNewCarsBtn'>
          Set Up New Cars →
        </button>
        <button class='onboarding-skip-btn' id='onboardingSkipNewCarsBtn'>
          Skip — I only sell used cars
        </button>`;

    case 'complete':
      return `
        <div style='text-align:center;padding:10px 0'>
          <div style='font-size:48px;margin-bottom:16px'>🎉</div>
          <h2 class='onboarding-step-title'>You're all set!</h2>
          <p class='onboarding-step-desc'>
            DealersOrbit has learned your inventory site.
            ${data.pendingReview ?
              'Your configuration is being reviewed and will be active within 24 hours.' :
              'Import buttons will appear on your vehicle listings right away.'}
          </p>
        </div>
        <button class='onboarding-action-btn' id='onboardingDoneBtn'>
          Start Importing Vehicles →
        </button>`;

    case 'manual_needed':
      return `
        <div style='text-align:center;padding:10px 0'>
          <div style='font-size:48px;margin-bottom:16px'>🛠️</div>
          <h2 class='onboarding-step-title'>Your site needs manual setup</h2>
          <p class='onboarding-step-desc'>
            Your dealership's website has a unique structure that
            requires manual configuration. Our team will set it up
            for you within <strong>24 hours</strong>.
          </p>
          <p style='font-size:12px;color:#9ca3af;margin-bottom:16px'>
            You'll receive an email when your configuration is ready.
          </p>
        </div>
        <button class='onboarding-action-btn' id='onboardingDoneBtn'>
          OK, got it
        </button>`;

    default:
      return '<p style="color:#9ca3af;font-size:13px;text-align:center">Loading...</p>';
  }
}

function attachOnboardingHandlers(stepName, data = {}) {
  // Universal skip handler
  document.getElementById('onboardingSkipBtn')?.addEventListener('click', async () => {
    hideOnboarding();
    await chrome.storage.local.set({ dealer_configured: true });
  });

  switch (stepName) {

    case 'welcome':
      document.getElementById('onboardingStartBtn')?.addEventListener('click', () => {
        showOnboardingStep('go_to_inventory');
      });
      break;

    case 'go_to_inventory':
      document.getElementById('onboardingImOnInventoryBtn')?.addEventListener('click', async () => {
        const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
        const activeTab = tabs.find(t => t.active) || tabs[0];
        if (!activeTab) {
          alert('Please open your inventory page in a browser tab first.');
          return;
        }
        try {
          await chrome.tabs.sendMessage(activeTab.id, { type: 'START_CARD_DETECTION' });
        } catch (e) {
          // Content script may not be injected on this page yet — advance anyway
          console.log('[Onboarding] START_CARD_DETECTION send failed:', e.message);
        }
        showOnboardingStep('click_vehicle');
      });
      break;

    case 'click_vehicle':
      // Content script messages us when a card is clicked — handled in chrome.runtime.onMessage
      break;

    case 'click_photos':
      document.getElementById('onboardingSkipPhotosBtn')?.addEventListener('click', () => {
        onboardingState.photoSelector = null;
        // TODO Phase 5: proceedToPriceSelection()
      });
      break;

    case 'select_price':
      document.querySelectorAll('.onboarding-price-option').forEach((option, idx) => {
        option.addEventListener('click', () => {
          document.querySelectorAll('.onboarding-price-option').forEach(o => {
            o.classList.remove('selected');
            o.querySelector('div:last-child').textContent = '○';
          });
          option.classList.add('selected');
          option.querySelector('div:last-child').textContent = '●';
          onboardingState.selectedPrice = data.prices[idx];
          const confirmBtn = document.getElementById('onboardingConfirmPriceBtn');
          if (confirmBtn) confirmBtn.disabled = false;
        });
      });

      document.getElementById('onboardingConfirmPriceBtn')?.addEventListener('click', async () => {
        await submitOnboardingConfig();
      });

      document.getElementById('onboardingSkipPriceBtn')?.addEventListener('click', async () => {
        onboardingState.selectedPrice = data.prices?.[0] || null;
        await submitOnboardingConfig();
      });
      break;

    case 'validation': {
      let wrongCount = 0;

      document.getElementById('onboardingValidationOkBtn')?.addEventListener('click', () => {
        if (onboardingState.configForNewCars) {
          finishOnboarding(true);
        } else {
          showOnboardingStep('new_car_prompt');
        }
      });

      document.querySelectorAll('.onboarding-wrong-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          wrongCount++;
          onboardingState.attemptCount++;
          const field    = btn.dataset.field;
          const statusEl = document.querySelector(`[data-field='${field}']`);
          if (statusEl) statusEl.textContent = '❌';
          btn.textContent = 'Marked';
          btn.disabled    = true;

          if (wrongCount >= 3 || onboardingState.attemptCount >= 5) {
            await chrome.runtime.sendMessage({ type: 'FLAG_FOR_MANUAL_REVIEW' });
            showOnboardingStep('manual_needed');
          }
        });
      });
      break;
    }

    case 'new_car_prompt':
      document.getElementById('onboardingDoNewCarsBtn')?.addEventListener('click', async () => {
        onboardingState.configForNewCars  = true;
        onboardingState.cardSelector      = null;
        onboardingState.detailUrl         = null;
        onboardingState.exteriorClicked   = null;
        onboardingState.interiorClicked   = null;
        onboardingState.selectedPrice     = null;
        await chrome.storage.local.remove([
          'onboarding_card_selector',
          'onboarding_detail_url',
          'onboarding_prices',
          'onboarding_waiting_detail',
        ]);
        showOnboardingStep('go_to_inventory');
      });
      document.getElementById('onboardingSkipNewCarsBtn')?.addEventListener('click', () => {
        finishOnboarding(true);
      });
      break;

    case 'complete':
    case 'manual_needed':
      document.getElementById('onboardingDoneBtn')?.addEventListener('click', async () => {
        hideOnboarding();
        await chrome.storage.local.set({ dealer_configured: true });
        const { config_status } = await chrome.storage.local.get('config_status');
        if (config_status === 'pending_review') showReviewBanner();
        renderQueue();
      });
      break;
  }
}

async function finishOnboarding(pendingReview = false) {
  await chrome.storage.local.remove([
    'onboarding_card_selector',
    'onboarding_detail_url',
    'onboarding_prices',
    'onboarding_waiting_detail',
  ]);
  await chrome.storage.local.set({
    dealer_configured: true,
    config_status: pendingReview ? 'pending_review' : 'active',
  });
  if (pendingReview) showReviewBanner();
  showOnboardingStep('complete', { pendingReview });
}

async function submitOnboardingConfig() {
  showOnboardingStep('validating');
  await new Promise(r => setTimeout(r, 50)); // let browser paint the spinner

  const { token } = await chrome.storage.local.get('token');

  try {
    const {
      onboarding_card_selector,
      onboarding_detail_url,
      onboarding_prices,
    } = await chrome.storage.local.get([
      'onboarding_card_selector',
      'onboarding_detail_url',
      'onboarding_prices',
    ]);

    // Find the detail page tab by matching stored URL (most reliable)
    const allTabs = await chrome.tabs.query({});
    let detailTab = null;
    if (onboarding_detail_url) {
      try {
        const stored = new URL(onboarding_detail_url);
        detailTab = allTabs.find(t => {
          try {
            const tu = new URL(t.url || '');
            return tu.hostname === stored.hostname && tu.pathname === stored.pathname;
          } catch (_) { return false; }
        });
      } catch (_) {}
    }
    // Fallback: active tab in last focused window
    if (!detailTab) {
      const winTabs = await chrome.tabs.query({ lastFocusedWindow: true });
      detailTab = winTabs.find(t => t.active);
    }

    // Capture price/spec/gallery HTML fragments from the detail page
    let detailHtml = null;
    if (detailTab) {
      try {
        const htmlResults = await chrome.scripting.executeScript({
          target: { tabId: detailTab.id },
          func:   captureDetailHtmlFragments,
        });
        detailHtml = htmlResults?.[0]?.result || null;
      } catch (e) {
        console.log('[Onboarding] captureDetailHtml failed:', e.message);
      }
    }

    // Build payload — card_selector and selected_price come from user interaction
    const payload = {
      source_url:              onboarding_detail_url || detailTab?.url || '',
      card_selector:           onboarding_card_selector,
      selected_price:          onboardingState.selectedPrice,
      exterior_photo_selector: onboardingState.exteriorClicked?.selector || null,
      interior_photo_selector: onboardingState.interiorClicked?.selector || null,
      detail_html:             detailHtml,
      for_new_cars:            onboardingState.configForNewCars,
    };

    const resp = await fetch(`${API_BASE}/dealer-configs/generate-from-html`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    // 409 = active config already exists — store it locally so buttons appear immediately
    if (resp.status === 409) {
      try {
        const errData = await resp.json();
        const existingConfig = errData?.detail?.config;
        if (existingConfig && onboarding_detail_url) {
          const srcDomain = new URL(onboarding_detail_url).hostname;
          await chrome.storage.local.set({
            onboarding_pending_config: {
              config:      existingConfig,
              domain:      srcDomain,
              price_label: onboardingState.selectedPrice?.label || null,
            },
          });
        }
      } catch (_) {}
      await finishOnboarding(false);
      return;
    }

    if (!resp.ok) {
      const errBody = await resp.text();
      throw new Error(`Config generation failed (${resp.status}): ${errBody}`);
    }

    const configData = await resp.json();
    await chrome.storage.local.set({ onboarding_config_id: configData.config_id });

    // Store config locally so import buttons work immediately (without waiting for approval)
    if (configData.config) {
      try {
        const srcDomain = new URL(onboarding_detail_url || '').hostname;
        await chrome.storage.local.set({
          onboarding_pending_config: {
            config:       configData.config,
            domain:       srcDomain,
            price_label:  onboardingState.selectedPrice?.label || null,
          },
        });
      } catch (_) {}
    }

    // Validate by scraping the detail tab with the returned config
    let scrapeResult = {};
    if (detailTab && configData.config) {
      try {
        const scrapeResults = await chrome.scripting.executeScript({
          target: { tabId: detailTab.id },
          func:   scrapeVehicleForValidation,
          args:   [configData.config.detail_page || {}],
        });
        scrapeResult = scrapeResults?.[0]?.result || {};
      } catch (e) {
        console.log('[Onboarding] scrape validation failed:', e.message);
      }
    }

    // If user picked a price, trust that over what we scraped
    const displayPrice = onboardingState.selectedPrice?.value || scrapeResult.price || null;

    showOnboardingStep('validation', {
      fields: [
        { key: 'title',  label: 'Vehicle',  value: scrapeResult.rawTitle || null },
        { key: 'vin',    label: 'VIN',      value: scrapeResult.vin      || null },
        { key: 'price',  label: 'Price',    value: displayPrice                  },
        { key: 'photos', label: 'Photos',   value: scrapeResult.photoCount ? `${scrapeResult.photoCount} found` : null },
      ],
    });

  } catch (err) {
    console.error('[Onboarding] submitOnboardingConfig failed:', err);
    onboardingState.attemptCount++;
    if (onboardingState.attemptCount >= 5) {
      showOnboardingStep('manual_needed');
    } else {
      showOnboardingStep('validation', {
        fields: [],
        error:  err.message,
      });
    }
  }
}

// Standalone — serialized and injected into the detail page tab
function captureDetailHtmlFragments() {
  const tryCapture = (selectors, label) => {
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) return `<!-- ${label} -->\n${el.outerHTML.substring(0, 3000)}`;
      } catch (_) {}
    }
    return null;
  };

  const fragments = [
    tryCapture(['dl.pricing-detail', '#price-box', '.vdp-price-box', '.price-box',
                '.vehicle-pricing', '[class*="pricing"]'], 'PRICES'),
    tryCapture(['dl.dl-horizontal', '.basic-info-component', '.vehicle-details',
                '.specs-table', '[class*="spec"]', '.vehicle-info'], 'SPECS'),
    tryCapture(['.vdp-gallery', '.media-gallery', '[class*="gallery"]',
                '.vehicle-photos', '.photo-gallery'], 'GALLERY'),
  ].filter(Boolean);

  return fragments.join('\n\n');
}

// Standalone — serialized and injected into the detail page tab
function scrapeVehicleForValidation(selectors) {
  const safeQuery = (sel) => {
    try { return document.querySelector(sel)?.textContent?.trim() || null; }
    catch (_) { return null; }
  };

  const bodyText = document.body?.innerText || '';
  const title    = document.querySelector('h1')?.textContent?.trim() ||
                   document.title?.replace(/ [-|].*/, '') || '';

  // VIN — 17-char alphanum pattern in page text
  const vinMatch = bodyText.match(/\b[A-HJ-NPR-Z0-9]{17}\b/);

  // Price — from selector first, then any prominent price element
  let price = null;
  if (selectors?.sale_price) {
    const el = safeQuery(selectors.sale_price);
    if (el) { const m = el.match(/\$[\d,]+/); if (m) price = m[0]; }
  }
  if (!price) {
    const els = document.querySelectorAll('[class*="price"],[class*="Price"]');
    for (const el of els) {
      const m = el.textContent?.match(/\$[\d,]+/);
      if (m && parseInt(m[0].replace(/[$,]/g, '')) > 1000) { price = m[0]; break; }
    }
  }

  // Photos — count visible images larger than thumbnails
  const photoSel = selectors?.photos || 'img';
  let photoCount = 0;
  try {
    document.querySelectorAll(photoSel).forEach(img => {
      if ((img.naturalWidth || img.width) > 100) photoCount++;
    });
  } catch (_) {}

  return {
    rawTitle:   title.substring(0, 60),
    vin:        vinMatch?.[0] || null,
    price:      price,
    photoCount: photoCount,
  };
}

async function loadTaglineSettings() {
  const { token } = await chrome.storage.local.get("token");
  if (!token) return;

  try {
    const resp = await fetch(`${API_BASE}/auth/me`, {
      headers: { "Authorization": `Bearer ${token}` },
    });
    if (!resp.ok) return;
    const user = await resp.json();

    const lockedDisplay = document.getElementById("lockedTaglineDisplay");
    const customDisplay = document.getElementById("customTaglineDisplay");
    const lockedText    = document.getElementById("lockedTaglineText");
    const customInput   = document.getElementById("customTaglineInput");

    const isSpanish     = userLanguage === 'es';
    const lockedTagline = isSpanish
      ? user.dealership_required_tagline_es
      : user.dealership_required_tagline;
    const customTagline = isSpanish
      ? user.custom_tagline_es
      : user.custom_tagline;

    if (lockedTagline) {
      if (lockedDisplay) lockedDisplay.style.display = "block";
      if (customDisplay) customDisplay.style.display = "none";
      if (lockedText)    lockedText.textContent = lockedTagline;
    } else {
      if (lockedDisplay) lockedDisplay.style.display = "none";
      if (customDisplay) customDisplay.style.display = "block";
      if (customInput)   customInput.value = customTagline || '';
      if (customInput)   customInput.placeholder = isSpanish
        ? 'ej. Sin cargos adicionales del distribuidor'
        : 'e.g. No additional dealer fees';
    }
  } catch (err) {
    console.error("Could not load tagline settings:", err);
  }
}

async function autoTranslateTagline() {
  const { token } = await chrome.storage.local.get('token');
  if (!token) return;

  const meResp = await fetch(`${API_BASE}/auth/me`, {
    headers: { 'Authorization': `Bearer ${token}` },
  });
  if (!meResp.ok) return;
  const user = await meResp.json();

  // Use English tagline as source
  const englishTagline = user.custom_tagline || user.dealership_required_tagline || '';
  if (!englishTagline) return;

  // If a Spanish tagline already exists, show it without overwriting
  const existingEs = user.custom_tagline_es || user.dealership_required_tagline_es;

  const customInput = document.getElementById('customTaglineInput');
  if (!customInput) return;

  if (existingEs) {
    customInput.value = existingEs;
    return;
  }

  customInput.placeholder = 'Translating...';
  customInput.disabled    = true;

  try {
    const resp = await fetch(`${API_BASE}/listings/translate-tagline`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body:    JSON.stringify({ text: englishTagline, target_language: 'es' }),
    });
    if (!resp.ok) throw new Error('Translation failed');
    const data = await resp.json();

    customInput.value = data.translated;

    // Auto-save the translation
    const saveResp = await apiFetch(`${API_BASE}/auth/me`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body:    JSON.stringify({ custom_tagline_es: data.translated }),
    });
    if (!saveResp.ok) throw new Error('Auto-save failed');

    const { user: storedUser = {} } = await chrome.storage.local.get('user');
    storedUser.custom_tagline_es = data.translated;
    await chrome.storage.local.set({ user: storedUser });

  } catch (err) {
    console.error('Auto-translate failed:', err);
  } finally {
    customInput.disabled    = false;
    customInput.placeholder = 'ej. Sin cargos adicionales del distribuidor';
  }
}

document.getElementById("saveTaglineBtn")?.addEventListener("click", async () => {
  const saveBtn  = document.getElementById("saveTaglineBtn");
  const savedMsg = document.getElementById("taglineSaved");
  const tagline  = document.getElementById("customTaglineInput")?.value.trim();

  saveBtn.disabled    = true;
  saveBtn.textContent = "Saving...";

  try {
    const { token } = await chrome.storage.local.get("token");
    const taglineField = userLanguage === 'es' ? 'custom_tagline_es' : 'custom_tagline';
    const resp = await fetch(`${API_BASE}/auth/me`, {
      method:  "PATCH",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({ [taglineField]: tagline || null }),
    });

    if (!resp.ok) throw new Error("Save failed");

    if (savedMsg) {
      savedMsg.style.display = "block";
      setTimeout(() => savedMsg.style.display = "none", 2000);
    }
  } catch (err) {
    alert("Failed to save tagline. Please try again.");
  } finally {
    saveBtn.disabled    = false;
    saveBtn.textContent = "Save Tagline";
  }
});

// ── Video Style settings section ─────────────────────────────
function loadVideoStyleSettings(user) {
  const orientation = document.getElementById("videoOrientation");
  const colorInput  = document.getElementById("videoBandColorInput");
  const colorHex    = document.getElementById("videoBandColorHex");
  const topMode     = document.getElementById("videoTopTextMode");
  const topCustom   = document.getElementById("videoTopCustomText");
  const ctaMode     = document.getElementById("videoCtaMode");
  const ctaCustom   = document.getElementById("videoCtaCustomText");
  const phoneNote   = document.getElementById("videoCtaPhoneNote");
  if (!colorInput) return;

  if (orientation) orientation.value = user?.video_orientation || "vertical";

  const color = user?.video_band_color || "#0d1f3c";
  colorInput.value = color;
  if (colorHex) colorHex.textContent = color;

  if (topMode) topMode.value = user?.video_top_text_mode || "hook_then_vehicle";
  if (topCustom) topCustom.value = user?.video_top_custom_text || "";
  if (ctaMode) ctaMode.value = user?.video_cta_mode || "phone";
  if (ctaCustom) ctaCustom.value = user?.video_cta_custom_text || "";

  // Phone-aware note under the CTA selector
  if (phoneNote) {
    const hasPhone = !!(user?.phone_number && String(user.phone_number).trim());
    phoneNote.textContent = hasPhone
      ? `Your number (${user.phone_number}) will be shown.`
      : "No phone number saved — \"Call or text\" falls back to \"DM me\". Add a phone number under Account.";
  }

  // Toggle custom text fields based on mode
  const syncTopCustom = () => {
    if (topCustom) topCustom.style.display = topMode?.value === "custom" ? "block" : "none";
  };
  const syncCtaCustom = () => {
    if (ctaCustom) ctaCustom.style.display = ctaMode?.value === "custom" ? "block" : "none";
  };
  syncTopCustom();
  syncCtaCustom();

  // Bind once (dataset guard) — showSettingsScreen calls this on every open
  if (!colorInput.dataset.vsBound) {
    colorInput.dataset.vsBound = "1";
    colorInput.addEventListener("input", () => {
      if (colorHex) colorHex.textContent = colorInput.value;
    });
    document.getElementById("videoBandColorReset")?.addEventListener("click", () => {
      colorInput.value = "#0d1f3c";
      if (colorHex) colorHex.textContent = "#0d1f3c";
    });
    topMode?.addEventListener("change", syncTopCustom);
    ctaMode?.addEventListener("change", syncCtaCustom);
  }
}

document.getElementById("saveVideoStyleBtn")?.addEventListener("click", async () => {
  const saveBtn  = document.getElementById("saveVideoStyleBtn");
  const savedMsg = document.getElementById("videoStyleSaved");
  const orientation = document.getElementById("videoOrientation");
  const colorInput = document.getElementById("videoBandColorInput");
  const topMode    = document.getElementById("videoTopTextMode");
  const topCustom  = document.getElementById("videoTopCustomText");
  const ctaMode    = document.getElementById("videoCtaMode");
  const ctaCustom  = document.getElementById("videoCtaCustomText");

  saveBtn.disabled    = true;
  saveBtn.textContent = "Saving...";

  try {
    const { token } = await chrome.storage.local.get("token");
    const body = {
      video_orientation:     orientation?.value || "vertical",
      video_band_color:      colorInput?.value || "#0d1f3c",
      video_top_text_mode:   topMode?.value || "hook_then_vehicle",
      video_top_custom_text: (topCustom?.value || "").trim(),
      video_cta_mode:        ctaMode?.value || "phone",
      video_cta_custom_text: (ctaCustom?.value || "").trim(),
    };
    const resp = await fetch(`${API_BASE}/auth/me`, {
      method:  "PATCH",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new Error("Save failed");

    // Keep the stored user in sync so a reopen reflects the saved values
    const updated = await resp.json();
    const { user } = await chrome.storage.local.get("user");
    if (user) {
      user.video_orientation     = updated.video_orientation;
      user.video_band_color      = updated.video_band_color;
      user.video_top_text_mode   = updated.video_top_text_mode;
      user.video_top_custom_text = updated.video_top_custom_text;
      user.video_cta_mode        = updated.video_cta_mode;
      user.video_cta_custom_text = updated.video_cta_custom_text;
      await chrome.storage.local.set({ user });
    }

    if (savedMsg) {
      savedMsg.style.display = "block";
      setTimeout(() => savedMsg.style.display = "none", 2000);
    }
  } catch (err) {
    alert("Failed to save video style. Please try again.");
  } finally {
    saveBtn.disabled    = false;
    saveBtn.textContent = "Save Video Style";
  }
});

// Settings screen populate
// Human-readable plan label for the Settings subscription box.
function planLabel(user) {
  const PLANS = {
    pro:        "Pro — $99/month",
    elite:      "Elite — $129/month",
    dealership: "Dealership — $799/month",
  };
  if (user?.subscription_status === "trial") {
    const end = parseUtcDate(user.trial_ends_at);
    const daysLeft = end
      ? Math.max(0, Math.ceil((end - Date.now()) / (1000 * 60 * 60 * 24)))
      : 0;
    return `Free Trial — ${daysLeft} day${daysLeft !== 1 ? "s" : ""} left`;
  }
  // Team member inheriting the dealership's plan — show "Dealership plan" with no
  // price (they don't pay; the manager's account holds the subscription).
  if (user?.plan_source === "dealership") return "Dealership plan";
  const base = PLANS[user?.purchased_plan] || "Active plan";
  if (user?.subscription_status === "cancelled") return `${base} (cancelled)`;
  if (user?.subscription_status === "past_due")  return `${base} (payment due)`;
  return base;
}

async function showSettingsScreen() {
  const { user } = await chrome.storage.local.get("user");
  if (user) {
    document.getElementById("settingsEmail").textContent = user.email || "";
    document.getElementById("settingsDealership").textContent = user.dealership_name || "";
    document.getElementById("phoneInput").value = user.phone_number || "";
    const planEl = document.getElementById("settingsPlanValue");
    if (planEl) planEl.textContent = planLabel(user);
  }
  showScreen(settingsScreen);
  // Sync language buttons to current state
  document.querySelectorAll('.lang-btn').forEach(b => {
    const isSelected = b.dataset.lang === userLanguage;
    b.classList.toggle('selected', isSelected);
    b.style.borderColor = isSelected ? '#1a56db' : '#e5e7eb';
    b.style.background  = isSelected ? '#eff6ff' : 'white';
    b.style.color       = isSelected ? '#1a56db' : '#374151';
  });
  loadOutroSettings();
  loadVoiceSettings();
  loadTaglineSettings();
  loadQuickLaunchSettings(user);
  loadVideoStyleSettings(user);
  try { await dlrRefreshSettingsSection(); } catch (e) { console.warn("DealersOrbit: dlrRefreshSettingsSection failed:", e); }
}

settingsBtn?.addEventListener("click", showSettingsScreen);

// ── Quick Launch settings section ────────────────────────────
let quickLaunchHandlersBound = false;

async function loadQuickLaunchSettings(user) {
  const carsInput   = document.getElementById('carsComUrlInput');
  const cgInput     = document.getElementById('cargurusUrlInput');
  const dealerInput = document.getElementById('dealerInventoryUrlInput');

  if (carsInput)   carsInput.value   = user?.cars_com_url         || '';
  if (cgInput)     cgInput.value     = user?.cargurus_url         || '';
  if (dealerInput) dealerInput.value = user?.dealer_inventory_url || '';

  // Dealer-site configuration is a paid feature — only active subscribers can
  // request it (matches the backend gate). Everyone else sees the upgrade note.
  const canConfigure = user?.subscription_status === 'active';
  const freeMsg = document.getElementById('dealerSiteFreeMsg');
  const paidSec = document.getElementById('dealerSitePaidSection');
  if (freeMsg) freeMsg.style.display = canConfigure ? 'none'  : 'block';
  if (paidSec) paidSec.style.display = canConfigure ? 'block' : 'none';

  // Already-requested state
  const reqMsg = document.getElementById('dealerConfigRequestedMsg');
  const reqBtn = document.getElementById('requestDealerConfigBtn');
  if (user?.dealer_config_requested) {
    if (reqMsg) reqMsg.style.display = 'block';
    if (reqBtn) { reqBtn.textContent = 'Request Submitted ✓'; reqBtn.disabled = true; }
  } else {
    if (reqMsg) reqMsg.style.display = 'none';
    if (reqBtn) { reqBtn.textContent = 'Request Configuration'; reqBtn.disabled = false; }
  }

  if (quickLaunchHandlersBound) return;   // bind click handlers once
  quickLaunchHandlersBound = true;

  document.getElementById('openCarsComBtn')?.addEventListener('click', () => {
    const url = document.getElementById('carsComUrlInput')?.value.trim();
    if (url) chrome.tabs.create({ url });
  });
  document.getElementById('openCargurusBtn')?.addEventListener('click', () => {
    const url = document.getElementById('cargurusUrlInput')?.value.trim();
    if (url) chrome.tabs.create({ url });
  });
  document.getElementById('upgradeForDealerSiteBtn')?.addEventListener('click', () => {
    openUpgradeModal();
  });

  // Request dealer configuration
  document.getElementById('requestDealerConfigBtn')?.addEventListener('click', async () => {
    const url = document.getElementById('dealerInventoryUrlInput')?.value.trim();
    if (!url) { alert('Please enter your dealer inventory URL first.'); return; }

    const btn = document.getElementById('requestDealerConfigBtn');
    btn.textContent = 'Submitting...';
    btn.disabled    = true;

    try {
      const { token } = await chrome.storage.local.get('token');
      // Save the URL first
      const saveResp = await apiFetch(`${API_BASE}/auth/me`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body:    JSON.stringify({ dealer_inventory_url: url }),
      });
      if (!saveResp.ok) throw new Error('Failed to save URL');
      // Then request config
      const resp = await fetch(`${API_BASE}/auth/request-dealer-config`, {
        method:  'POST',
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || 'Request failed');
      }

      const reqMsgEl = document.getElementById('dealerConfigRequestedMsg');
      if (reqMsgEl) reqMsgEl.style.display = 'block';
      btn.textContent = 'Request Submitted ✓';

      // Update local user cache
      const { user: cached = {} } = await chrome.storage.local.get('user');
      cached.dealer_config_requested = true;
      cached.dealer_inventory_url    = url;
      await chrome.storage.local.set({ user: cached });

    } catch (err) {
      alert(err.message);
      btn.textContent = 'Request Configuration';
      btn.disabled    = false;
    }
  });

  // Save quick launch links
  document.getElementById('saveQuickLaunchBtn')?.addEventListener('click', async () => {
    const saveBtn  = document.getElementById('saveQuickLaunchBtn');
    const savedMsg = document.getElementById('quickLaunchSaved');
    const carsUrl  = document.getElementById('carsComUrlInput')?.value.trim();
    const cgUrl    = document.getElementById('cargurusUrlInput')?.value.trim();
    const dlrUrl   = document.getElementById('dealerInventoryUrlInput')?.value.trim();

    saveBtn.disabled    = true;
    saveBtn.textContent = 'Saving...';

    try {
      const { token } = await chrome.storage.local.get('token');
      const saveResp = await apiFetch(`${API_BASE}/auth/me`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          cars_com_url:         carsUrl || null,
          cargurus_url:         cgUrl   || null,
          dealer_inventory_url: dlrUrl  || null,
        }),
      });
      if (!saveResp.ok) throw new Error('Save failed');

      // Update in-memory + cached user, then refresh dashboard buttons
      quickLaunchUrls.cars_com = carsUrl || null;
      quickLaunchUrls.cargurus = cgUrl   || null;
      quickLaunchUrls.dealer   = dlrUrl  || null;

      const { user: cached = {} } = await chrome.storage.local.get('user');
      cached.cars_com_url         = carsUrl || null;
      cached.cargurus_url         = cgUrl   || null;
      cached.dealer_inventory_url = dlrUrl  || null;
      await chrome.storage.local.set({ user: cached });

      await loadQuickLaunch(cached);

      if (savedMsg) {
        savedMsg.style.display = 'block';
        setTimeout(() => { savedMsg.style.display = 'none'; }, 2000);
      }
    } catch (err) {
      alert('Failed to save. Please try again.');
    } finally {
      saveBtn.disabled    = false;
      saveBtn.textContent = 'Save Quick Launch Links';
    }
  });
}

document.getElementById("saveSettingsBtn")?.addEventListener("click", async () => {
  const { token } = await chrome.storage.local.get("token");
  const phone = document.getElementById("phoneInput")?.value.trim();

  const resp = await apiFetch(`${API_BASE}/auth/me`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`,
    },
    body: JSON.stringify({
      phone_number: phone || null,
    }),
  });

  if (resp.ok) {
    // Merge only what changed — PATCH /auth/me returns the raw row (no effective-plan
    // overlay), so storing it wholesale would blank an inheriting rep's plan.
    const { user: cur } = await chrome.storage.local.get("user");
    await chrome.storage.local.set({ user: { ...(cur || {}), phone_number: phone || null } });
    document.getElementById("settingsSaved").style.display = "block";
    setTimeout(() => {
      document.getElementById("settingsSaved").style.display = "none";
    }, 2000);
  }
});


document.getElementById("saveVoiceBtn")?.addEventListener("click", async () => {
  const saveBtn  = document.getElementById("saveVoiceBtn");
  const savedMsg = document.getElementById("voiceSaved");

  const voiceIdToSave = selectedVoiceId;
  if (!voiceIdToSave) {
    alert("Please select a voice or enter your voice ID.");
    return;
  }

  saveBtn.disabled    = true;
  saveBtn.textContent = "Saving...";

  try {
    const { token } = await chrome.storage.local.get("token");
    const voiceField = userLanguage === 'es' ? 'elevenlabs_voice_id_es' : 'elevenlabs_voice_id';
    const resp = await apiFetch(`${API_BASE}/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({ [voiceField]: voiceIdToSave }),
    });

    if (!resp.ok) throw new Error("Save failed");

    // Merge only the changed voice field — PATCH /auth/me returns the raw row (no
    // effective-plan overlay), so storing it wholesale would blank an inheriting
    // rep's plan (locks the Dealership tab / mis-gates outro) until the next open.
    const { user: cur } = await chrome.storage.local.get("user");
    await chrome.storage.local.set({ user: { ...(cur || {}), [voiceField]: voiceIdToSave } });

    // Persist custom voice ID locally (English only)
    if (userLanguage !== 'es' && !PRELOADED_VOICES.find(v => v.id === voiceIdToSave)) {
      customVoiceId = voiceIdToSave;
      await chrome.storage.local.set({ custom_voice_id: voiceIdToSave });
    }

    if (savedMsg) {
      savedMsg.style.display = "block";
      setTimeout(() => { savedMsg.style.display = "none"; }, 2000);
    }

    const voices = userLanguage === 'es' ? SPANISH_VOICES : PRELOADED_VOICES;
    renderVoiceList(voices, voiceIdToSave);
  } catch (err) {
    alert("Failed to save. Please try again.");
  } finally {
    saveBtn.disabled    = false;
    saveBtn.textContent = "Save Voice Settings";
  }
});

document.getElementById("voiceIdInput")?.addEventListener("input", (e) => {
  const val      = e.target.value.trim();
  const statusEl = document.getElementById("myVoiceStatus");
  if (val) {
    customVoiceId   = val;
    selectedVoiceId = val;
    if (statusEl) statusEl.style.display = "block";
    renderVoiceList();
  } else {
    customVoiceId = null;
    // Revert selection to Brian default if nothing else is selected
    if (!PRELOADED_VOICES.find(v => v.id === selectedVoiceId)) {
      selectedVoiceId = 'Gubgw9l4dtIoQA9YZHgx';
    }
    if (statusEl) statusEl.style.display = "none";
    renderVoiceList();
  }
});

// ── Voice settings ────────────────────────────────────────────
let selectedVoiceId  = 'Gubgw9l4dtIoQA9YZHgx'; // Brian default
let customVoiceId    = null;                     // user's cloned voice ID, persisted separately
let voicePreviewUrls = {};
let currentAudio     = null;

const PRELOADED_VOICES = [
  { id: 'Gubgw9l4dtIoQA9YZHgx', name: 'Brian',   desc: 'Deep and Comforting',    default: true },
  { id: 'onwK4e9ZLuTAKqWW03F9', name: 'Daniel',  desc: 'Steady Broadcaster' },
  { id: 'FGY2WhTYpPnrIDTdsKH5', name: 'Laura',   desc: 'Narration Voice' },
  { id: 'OYTbf65OHHFELVut7v2H', name: 'Hope',    desc: 'Natural and Clear' },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam',    desc: 'Engaging and Firm' },
  { id: 'cjVigY5qzO86Huf0OWal', name: 'Eric',    desc: 'Smooth, Trustworthy' },
  { id: 'TX3LPaxmHKxFdv7VOQHJ', name: 'Liam',    desc: 'Energetic' },
  { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George',  desc: 'Warm, Captivating' },
  { id: 'IKne3meq5aSn9XLyUdCD', name: 'Charlie', desc: 'Deep and Confident' },
  { id: 'bIHbv24MWmeRgasZH58o', name: 'Will',    desc: 'Relaxed Optimist' },
  { id: 'pqHfZKP75CvOlQylNhV4', name: 'Bill',    desc: 'Wise and Mature' },
  { id: 'iP95p4xoKVk53GoZ742B', name: 'Chris',   desc: 'Charming, Down-to-Earth' },
];

const SPANISH_VOICES = [
  { id: 'zDMHo7CPscBTgfDtPOWl', name: 'Claus',     desc: 'Natural Spanish',        default: true },
  { id: 'G4IAP30yc6c1gK0csDfu', name: 'Juan',      desc: 'Warm and Conversational' },
  { id: 'k8cFOyAg7B9qwBlDDNTC', name: 'Miguel',    desc: 'Clear and Confident' },
  { id: '9F4C8ztpNUmXkdDDbz3J', name: 'Dan',       desc: 'Professional' },
  { id: '8mBRP99B2Ng2QwsJMFQl', name: 'El Faraon', desc: 'Deep and Powerful' },
  { id: '22VndfJPBU7AZORAZZTT', name: 'Valeria',   desc: 'Bright and Energetic' },
  { id: 'iqH5zmD4xxyGBHUsZ4Gt', name: 'Lis',       desc: 'Warm and Natural' },
];

async function loadVoiceSettings() {
  const { token, user, custom_voice_id } = await chrome.storage.local.get(['token', 'user', 'custom_voice_id']);
  if (!token) return;

  const isSpanish = userLanguage === 'es';
  const voices    = isSpanish ? SPANISH_VOICES : PRELOADED_VOICES;

  const currentVoiceId = isSpanish
    ? (user?.elevenlabs_voice_id_es || 'zDMHo7CPscBTgfDtPOWl')
    : (user?.elevenlabs_voice_id    || 'Gubgw9l4dtIoQA9YZHgx');

  selectedVoiceId = currentVoiceId;

  // customVoiceId only applies to English (cloned voice)
  if (!isSpanish) {
    const savedIsCustom = selectedVoiceId && !PRELOADED_VOICES.find(v => v.id === selectedVoiceId);
    customVoiceId = savedIsCustom ? selectedVoiceId : (custom_voice_id || null);
  } else {
    customVoiceId = null;
  }

  try {
    const resp = await apiFetch(`${API_BASE}/auth/voices/preloaded`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (resp.ok) {
      const data       = await resp.json();
      voicePreviewUrls = data.preview_urls || {};
    }
  } catch (err) {
    console.log('Could not load voice previews:', err);
  }

  renderVoiceList(voices, currentVoiceId);
}

function renderVoiceList(voices = PRELOADED_VOICES, currentVoiceId = null) {
  const container = document.getElementById('voiceDropdownContainer');
  if (!container) return;

  const activeId = currentVoiceId || selectedVoiceId;

  // Build select options
  let options = voices.map(v =>
    `<option value="${v.id}" ${activeId === v.id ? 'selected' : ''}>${v.name} — ${v.desc}</option>`
  ).join('');

  if (customVoiceId && userLanguage !== 'es') {
    options += `<option value="${customVoiceId}" ${activeId === customVoiceId ? 'selected' : ''}>🎤 My Voice — Your cloned voice</option>`;
  }

  const initialHasPreview = !!voicePreviewUrls[activeId];
  container.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center">
      <select id="voiceSelect" style="flex:1;font-size:13px;padding:7px 8px;border:1px solid #d1d5db;border-radius:6px;background:white;color:#111827;cursor:pointer">
        ${options}
      </select>
      <button id="voicePreviewBtn" title="${initialHasPreview ? 'Preview selected voice' : 'No preview available'}"
              ${initialHasPreview ? '' : 'disabled'}
              style="flex-shrink:0;background:none;border:1px solid ${initialHasPreview ? '#d1d5db' : '#e5e7eb'};border-radius:6px;padding:6px 10px;font-size:16px;cursor:${initialHasPreview ? 'pointer' : 'default'};color:${initialHasPreview ? '#6b7280' : '#d1d5db'};transition:color 0.15s,border-color 0.15s">▶️</button>
    </div>`;

  const select = container.querySelector('#voiceSelect');
  const previewBtn = container.querySelector('#voicePreviewBtn');

  select.addEventListener('change', () => {
    selectedVoiceId = select.value;
    if (currentAudio) {
      currentAudio.pause();
      currentAudio = null;
      previewBtn.textContent = '▶️';
    }
    const hasPreview = !!voicePreviewUrls[selectedVoiceId];
    previewBtn.disabled       = !hasPreview;
    previewBtn.title          = hasPreview ? 'Preview selected voice' : 'No preview available';
    previewBtn.style.cursor   = hasPreview ? 'pointer' : 'default';
    previewBtn.style.color    = hasPreview ? '#6b7280' : '#d1d5db';
    previewBtn.style.borderColor = hasPreview ? '#d1d5db' : '#e5e7eb';
  });

  previewBtn.addEventListener('click', () => {
    const previewUrl = voicePreviewUrls[selectedVoiceId];

    if (currentAudio) {
      currentAudio.pause();
      currentAudio = null;
      previewBtn.textContent = '▶️';
      previewBtn.classList.remove('playing');
      if (!previewUrl) return;
    }

    if (!previewUrl) return;

    previewBtn.textContent = '⏸️';
    previewBtn.classList.add('playing');
    previewBtn.style.color = '#1a56db';
    previewBtn.style.borderColor = '#1a56db';

    currentAudio = new Audio(previewUrl);
    currentAudio.play();
    currentAudio.onended = () => {
      previewBtn.textContent = '▶️';
      previewBtn.classList.remove('playing');
      previewBtn.style.color = '#6b7280';
      previewBtn.style.borderColor = '#d1d5db';
      currentAudio = null;
    };
    currentAudio.onerror = () => {
      previewBtn.textContent = '▶️';
      previewBtn.classList.remove('playing');
      previewBtn.style.color = '#6b7280';
      previewBtn.style.borderColor = '#d1d5db';
      currentAudio = null;
    };
  });

  // Keep own-voice input in sync with customVoiceId
  const voiceIdInput = document.getElementById('voiceIdInput');
  const statusEl     = document.getElementById('myVoiceStatus');
  if (voiceIdInput) voiceIdInput.value = customVoiceId || '';
  if (statusEl) statusEl.style.display = customVoiceId ? 'block' : 'none';
}

// ── Outro settings ────────────────────────────────────────────
async function loadOutroSettings() {
  const list = document.getElementById("outroSettingsList");
  if (!list) return;
  list.innerHTML = `<p style="color:#9ca3af;font-size:12px;text-align:center;padding:8px">Loading...</p>`;

  const { token } = await chrome.storage.local.get("token");
  try {
    const resp = await apiFetch(`${API_BASE}/outros/`, {
      headers: { "Authorization": `Bearer ${token}` },
    });
    if (!resp.ok) throw new Error("Failed");
    const outros = await resp.json();

    if (outros.length === 0) {
      list.innerHTML = `<p style="color:#9ca3af;font-size:12px;text-align:center;padding:8px">No outro videos yet.</p>`;
      return;
    }

    list.innerHTML = outros.map(o => `
      <div class="outro-saved-item">
        <span class="outro-saved-name">${o.name}</span>
        <div class="outro-saved-actions">
          <a href="${o.url}" target="_blank" class="btn-small">Preview</a>
          <button class="btn-small outro-delete-btn" data-id="${o.id}"
                  style="background:#fee2e2;color:#dc2626">Delete</button>
        </div>
      </div>`).join("");

  } catch (err) {
    if (err.message === "session_expired") return;
    list.innerHTML = `<p style="color:#dc2626;font-size:12px">Failed to load. Please try again.</p>`;
  }
}

// Read a video file's real duration (seconds) via a hidden <video> element.
// Resolves null if the browser can't read the metadata.
function getVideoDuration(file) {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(video.src);
      resolve(video.duration);
    };
    video.onerror = () => resolve(null);
    video.src = URL.createObjectURL(file);
  });
}

document.getElementById("uploadOutroBtn")?.addEventListener("click", async () => {
  const fileInput = document.getElementById("outroFileInput");
  const nameInput = document.getElementById("outroNameInput");
  const statusEl = document.getElementById("outroUploadStatus");
  const btn = document.getElementById("uploadOutroBtn");

  const file = fileInput?.files?.[0];
  const name = nameInput?.value.trim();

  if (!name) {
    statusEl.style.display = "block";
    statusEl.style.color = "#dc2626";
    statusEl.textContent = "Please enter a name for this outro.";
    return;
  }
  if (!file) {
    statusEl.style.display = "block";
    statusEl.style.color = "#dc2626";
    statusEl.textContent = "Please select a video file.";
    return;
  }

  // Measure the real duration before uploading so the backend stores the
  // actual length (fixes outros getting cut off by the hardcoded fallback).
  const duration = await getVideoDuration(file);

  if (duration && duration > 20) {
    statusEl.style.display = "block";
    statusEl.style.color = "#dc2626";
    statusEl.textContent =
      "Your outro video is too long. Please keep it under 10 seconds (max 20).";
    return;
  }

  if (duration && duration > 10) {
    const proceed = confirm(
      `Your outro is ${Math.round(duration)}s. We recommend keeping it under ` +
      `10 seconds for best results. Continue anyway?`
    );
    if (!proceed) return;
  }

  btn.textContent = "Uploading...";
  btn.disabled = true;
  statusEl.style.display = "none";

  try {
    const { token } = await chrome.storage.local.get("token");
    const formData = new FormData();
    formData.append("file", file);
    formData.append("name", name);
    if (duration) formData.append("duration_seconds", String(duration));

    const resp = await apiFetch(`${API_BASE}/outros/upload`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}` },
      body: formData,
    });

    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || "Upload failed");
    }

    fileInput.value = "";
    nameInput.value = "";
    statusEl.style.display = "block";
    statusEl.style.color = "#16a34a";
    statusEl.textContent = "✓ Uploaded!";
    setTimeout(() => { statusEl.style.display = "none"; }, 3000);
    await loadOutroSettings();

  } catch (err) {
    if (err.message === "session_expired") return;
    statusEl.style.display = "block";
    statusEl.style.color = "#dc2626";
    statusEl.textContent = err.message || "Upload failed. Please try again.";
  } finally {
    btn.textContent = "+ Upload Outro";
    btn.disabled = false;
  }
});

document.getElementById("outroSettingsList")?.addEventListener("click", async (e) => {
  const deleteBtn = e.target.closest(".outro-delete-btn");
  if (!deleteBtn) return;

  const outroId = deleteBtn.dataset.id;
  deleteBtn.textContent = "Deleting...";
  deleteBtn.disabled = true;

  try {
    const { token } = await chrome.storage.local.get("token");
    const resp = await apiFetch(`${API_BASE}/outros/${outroId}`, {
      method: "DELETE",
      headers: { "Authorization": `Bearer ${token}` },
    });
    if (!resp.ok) throw new Error("Delete failed");
    await loadOutroSettings();
  } catch (err) {
    if (err.message === "session_expired") return;
    deleteBtn.textContent = "Delete";
    deleteBtn.disabled = false;
    // Show inline error so the user knows the deletion didn't happen.
    const item = deleteBtn.closest(".outro-saved-item");
    if (item) {
      const existing = item.querySelector(".outro-delete-error");
      if (!existing) {
        const errEl = document.createElement("p");
        errEl.className = "outro-delete-error";
        errEl.style.cssText = "color:#dc2626;font-size:11px;margin:4px 0 0";
        errEl.textContent = "Failed to delete. Please try again.";
        item.appendChild(errEl);
        setTimeout(() => errEl.remove(), 5000);
      }
    }
  }
});

// Copy button handlers — work for any btn-copy button
document.addEventListener("click", async (e) => {
  if (!e.target.classList.contains("btn-copy")) return;
  const targetId = e.target.dataset.target;
  const el = document.getElementById(targetId);
  if (!el) return;

  await navigator.clipboard.writeText(el.textContent);
  e.target.textContent = "Copied!";
  e.target.classList.add("copied");
  setTimeout(() => {
    e.target.textContent = "Copy";
    e.target.classList.remove("copied");
  }, 2000);
});


backBtn.addEventListener("click", async () => {
  // Save any unsaved arrangement changes before leaving the review screen.
  // Each individual edit (drag, remove, upload) already saves, so this is
  // a safety net for any path that might have been missed.
  if (reviewVehicle) {
    try { await saveReviewPhotos(); } catch (err) { console.error('saveReviewPhotos failed on back:', err); }
  }
  // Don't remove pending_review — just go back to queue
  // User can return to review by clicking the extension icon
  chrome.action.setBadgeText({ text: "!" });  // keep badge to remind them
  showScreen(dashboardScreen);
  renderQueue();
  if (queueInterval) clearInterval(queueInterval);
  queueInterval = setInterval(renderQueue, 2000);
});

fbBackBtn.addEventListener("click", () => {
  showScreen(reviewScreen);
});

// ── FB Post Modal ─────────────────────────────────────────────
let fbPostModalJob = null;
let fbPostSelectedPhotos = new Set();
let fbPostCurrentTheme = 'hype';
let fbPostModalMode = 'post';

function openFbPostModal(job, mode = 'post') {
  fbPostModalJob = job;
  fbPostModalMode = mode;
  fbPostSelectedPhotos = new Set();
  fbPostCurrentTheme = 'hype';

  const modal = document.getElementById('fbPostModal');
  if (!modal) return;

  // Fresh signed video URL before the submit stores it (stale after 7 days).
  refreshJobVideoUrl(job).catch(() => {});

  const v = job.vehicle || {};

  // Build photo list ordered: exterior → interior → additional → unclassified
  // vehicle.photos_exterior/interior are the classified buckets saved at review time
  // vehicle.photos_for_video is the curated selection (ext + int + additional)
  // vehicle.photos is the full scrape — unclassified = in photos but not in photos_for_video
  const parseArr = raw => Array.isArray(raw)
    ? raw
    : (() => { try { return JSON.parse(raw || '[]'); } catch { return []; } })();

  const exterior    = parseArr(v.photos_exterior);
  const interior    = parseArr(v.photos_interior);
  const forVideo    = parseArr(v.photos_for_video);
  const allOriginal = parseArr(v.photos || v.car_photo_urls || []);

  const extSet = new Set(exterior);
  const intSet = new Set(interior);
  const forVideoSet = new Set(forVideo);

  const additional    = forVideo.filter(url => !extSet.has(url) && !intSet.has(url));
  const unclassified  = allOriginal.filter(url => !forVideoSet.has(url));

  let allPhotos = [...exterior, ...interior, ...additional, ...unclassified];

  // Fallback if nothing came through
  if (allPhotos.length === 0) allPhotos = forVideo.length ? forVideo : allOriginal;

  // Pre-select first 6
  allPhotos.slice(0, 6).forEach(url => fbPostSelectedPhotos.add(url));

  // Render photo grid
  const grid = document.getElementById('fbPostPhotoGrid');
  if (grid) {
    grid.innerHTML = allPhotos.map((url, i) => {
      const sel = fbPostSelectedPhotos.has(url);
      const num = sel ? [...fbPostSelectedPhotos].indexOf(url) + 1 : '';
      return `<div class='fb-post-photo ${sel ? 'selected' : ''}' data-url='${url}' data-index='${i}'>
        <img src='${url}' loading='lazy' alt='Photo ${i + 1}'>
        <div class='photo-check'>✓</div>
        <div class='photo-num'>${num}</div>
      </div>`;
    }).join('');

    grid.querySelectorAll('.fb-post-photo').forEach(photo => {
      photo.addEventListener('click', () => {
        const url = photo.dataset.url;
        if (fbPostSelectedPhotos.has(url)) {
          fbPostSelectedPhotos.delete(url);
        } else {
          fbPostSelectedPhotos.add(url);
        }
        updateFbPostSelectionUI();
      });
    });
  }

  // Reset theme buttons (scoped to this modal so marketplace buttons aren't touched)
  document.querySelectorAll('#fbPostModal .fb-caption-theme-btn').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.theme === 'hype');
  });
  const fbCustomPanel = document.getElementById('fbCustomPromptPanel');
  if (fbCustomPanel) { fbCustomPanel.style.display = 'none'; fbCustomPanel.innerHTML = ''; }

  updateFbPostSelectionUI();

  // Update title and submit button based on mode
  const modalTitle = modal.querySelector('.modal-title');
  if (modalTitle) {
    modalTitle.textContent = mode === 'groups'
      ? '👥 Post to Facebook Groups'
      : '📘 Create Facebook Post';
  }
  const submitBtn = document.getElementById('fbPostSubmitBtn');
  if (submitBtn) {
    submitBtn.textContent = mode === 'groups'
      ? '👥 Post to Groups'
      : '📘 Post to Facebook';
    submitBtn.disabled = false;
  }

  modal.style.display = 'flex';

  // Auto-generate caption with default theme
  generateFbPostCaption(job, fbPostCurrentTheme);
}

async function generateFbPostCaption(job, theme, customPrompt = null) {
  const loadingEl = document.getElementById('fbCaptionLoading');
  const captionEl = document.getElementById('fbPostCaption');
  if (!captionEl) return;

  if (loadingEl) loadingEl.style.display = 'block';
  captionEl.style.display = 'none';
  captionEl.value = '';

  try {
    const { token } = await chrome.storage.local.get('token');
    const v = job.vehicle || {};
    const res = await fetch(`${API_BASE}/listings/generate-fb-post-caption`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        year:     v.year    || null,
        make:     v.make    || null,
        model:    v.model   || null,
        trim:     v.trim    || null,
        price:    v.price   || null,
        mileage:  v.mileage || null,
        theme:    theme || 'hype',
        custom_prompt: customPrompt || null,
        language: userLanguage,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      captionEl.value = data.caption || '';
    }
  } catch {
    // leave textarea empty — user can type manually
  } finally {
    if (loadingEl) loadingEl.style.display = 'none';
    captionEl.style.display = 'block';
  }
}

function updateFbPostSelectionUI() {
  const countEl = document.getElementById('fbPostSelectedCount');
  if (countEl) countEl.textContent = fbPostSelectedPhotos.size;

  const grid = document.getElementById('fbPostPhotoGrid');
  if (!grid) return;

  let selIndex = 1;
  const selectedArr = [...fbPostSelectedPhotos];
  grid.querySelectorAll('.fb-post-photo').forEach(photo => {
    const url = photo.dataset.url;
    const numEl = photo.querySelector('.photo-num');
    if (fbPostSelectedPhotos.has(url)) {
      photo.classList.add('selected');
      if (numEl) numEl.textContent = selectedArr.indexOf(url) + 1;
    } else {
      photo.classList.remove('selected');
      if (numEl) numEl.textContent = '';
    }
  });
}

// ── Shared custom-prompt panel for caption/description modals ──────
// Reuses the same look/classes as the video-script Custom flow, scoped to the
// content_type='caption' saved-prompt pool (shared by FB Post, Groups, Marketplace).
let captionSavedScripts = [];

async function loadCaptionScripts() {
  const { token } = await chrome.storage.local.get('token');
  if (!token) return [];
  try {
    const resp = await apiFetch(`${API_BASE}/saved-scripts/?content_type=caption`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    captionSavedScripts = data.scripts || [];
    return captionSavedScripts;
  } catch (err) {
    console.error('Could not load caption prompts:', err);
    return [];
  }
}

// panelEl: the container div. generateFn: async (customPrompt) => fills the modal's
// caption/description textarea. Loads the caption pool then renders the panel.
async function openCaptionCustomPanel(panelEl, generateFn) {
  if (!panelEl) return;
  panelEl.style.display = 'block';
  panelEl.innerHTML = `<p style='font-size:12px;color:#6b7280;margin:0'>Loading…</p>`;
  await loadCaptionScripts();
  renderCaptionCustomPanel(panelEl, generateFn);
}

function renderCaptionCustomPanel(panelEl, generateFn) {
  let currentPrompt = '';

  const savedHtml = captionSavedScripts.length ? `
    <div style='margin-top:12px'>
      <p style='font-size:12px;font-weight:700;color:#374151;margin:0 0 8px'>Your saved prompts</p>
      <div>
        ${captionSavedScripts.map(s => `
          <div class='saved-script-option' data-script-id='${s.id}'>
            <div style='flex:1;min-width:0'>
              <div class='saved-script-name'>${s.name}</div>
              <div class='saved-script-meta'>Used ${s.use_count} times</div>
            </div>
            <button class='saved-script-delete' data-delete-id='${s.id}' title='Delete'>✕</button>
          </div>`).join('')}
      </div>
    </div>` : '';

  panelEl.innerHTML = `
    <button type='button' class='write-new-prompt-btn cc-write-new'>✏️ Write a new prompt</button>
    ${savedHtml}
    <div class='cc-input' style='display:none;margin-top:12px'>
      <textarea class='custom-prompt-input cc-prompt'
        placeholder='Describe the style — e.g. write it like an urgent limited-time offer'></textarea>
      <button type='button' class='btn-primary cc-generate' style='width:100%'>Generate →</button>
    </div>
    <div class='cc-save' style='display:none;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px;margin-top:12px'>
      <p style='font-size:12px;font-weight:700;color:#374151;margin:0 0 8px'>💾 Save this prompt for future use?</p>
      <div style='display:flex;gap:8px'>
        <input type='text' class='cc-save-name' placeholder='Name this prompt'
          style='flex:1;padding:8px;border:1px solid #d1d5db;border-radius:6px;font-size:12px;outline:none'>
        <button type='button' class='btn-small cc-save-btn' style='background:#16a34a;white-space:nowrap;padding:8px 12px'>Save</button>
      </div>
      <div class='cc-save-success' style='display:none;font-size:11px;color:#16a34a;margin-top:6px;font-weight:600'>✓ Prompt saved!</div>
    </div>
  `;

  const inputSec = panelEl.querySelector('.cc-input');
  const promptTa = panelEl.querySelector('.cc-prompt');
  const genBtn   = panelEl.querySelector('.cc-generate');
  const saveSec  = panelEl.querySelector('.cc-save');
  const saveName = panelEl.querySelector('.cc-save-name');
  const saveBtn  = panelEl.querySelector('.cc-save-btn');
  const saveOk   = panelEl.querySelector('.cc-save-success');

  panelEl.querySelector('.cc-write-new')?.addEventListener('click', () => {
    promptTa.value = '';
    inputSec.style.display = 'block';
    saveSec.style.display = 'none';
    promptTa.focus();
  });

  panelEl.querySelectorAll('.saved-script-option').forEach(option => {
    option.addEventListener('click', async (e) => {
      if (e.target.closest('.saved-script-delete')) return;
      const id = parseInt(option.dataset.scriptId);
      const s  = captionSavedScripts.find(x => x.id === id);
      if (!s) return;
      panelEl.querySelectorAll('.saved-script-option').forEach(o => o.classList.remove('selected'));
      option.classList.add('selected');
      promptTa.value = s.prompt_text;
      inputSec.style.display = 'block';
      saveSec.style.display = 'none';
      promptTa.focus();
      const { token } = await chrome.storage.local.get('token');
      apiFetch(`${API_BASE}/saved-scripts/${id}/use`, {
        method: 'POST', headers: { 'Authorization': `Bearer ${token}` },
      }).catch(() => {});
    });
  });

  panelEl.querySelectorAll('.saved-script-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = parseInt(btn.dataset.deleteId);
      const { token } = await chrome.storage.local.get('token');
      try {
        await apiFetch(`${API_BASE}/saved-scripts/${id}`, {
          method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` },
        });
        captionSavedScripts = captionSavedScripts.filter(x => x.id !== id);
        renderCaptionCustomPanel(panelEl, generateFn);
      } catch (err) { console.error('Delete failed:', err); }
    });
  });

  genBtn?.addEventListener('click', async () => {
    const prompt = promptTa.value.trim();
    if (!prompt) { promptTa.focus(); return; }
    currentPrompt = prompt;
    genBtn.textContent = 'Generating…';
    genBtn.disabled = true;
    try {
      await generateFn(prompt);
      saveName.value = '';
      saveOk.style.display = 'none';
      saveBtn.textContent = 'Save';
      saveBtn.disabled = false;
      saveSec.style.display = 'block';
    } catch (err) {
      // generateFn logs its own errors; leave panel open for a retry
    } finally {
      genBtn.textContent = 'Generate →';
      genBtn.disabled = false;
    }
  });

  saveBtn?.addEventListener('click', async () => {
    const name = saveName.value.trim();
    if (!name) { saveName.focus(); return; }
    if (!currentPrompt) return;
    saveBtn.textContent = 'Saving…';
    saveBtn.disabled = true;
    try {
      const { token } = await chrome.storage.local.get('token');
      const resp = await apiFetch(`${API_BASE}/saved-scripts/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ name, prompt_text: currentPrompt, content_type: 'caption' }),
      });
      if (!resp.ok) { const err = await resp.json(); throw new Error(err.detail || 'Save failed'); }
      const saved = await resp.json();
      captionSavedScripts.push(saved);
      saveOk.style.display = 'block';
      saveBtn.textContent = '✓ Saved';
      setTimeout(() => { saveBtn.textContent = 'Save'; saveBtn.disabled = false; }, 2000);
    } catch (err) {
      alert(err.message || 'Failed to save. Please try again.');
      saveBtn.textContent = 'Save';
      saveBtn.disabled = false;
    }
  });
}

// Theme button handlers — scoped to the FB Post modal so they don't also fire
// for the marketplace buttons (which share the .fb-caption-theme-btn class).
document.querySelectorAll('#fbPostModal .fb-caption-theme-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    fbPostCurrentTheme = btn.dataset.theme;
    document.querySelectorAll('#fbPostModal .fb-caption-theme-btn').forEach(b =>
      b.classList.toggle('selected', b === btn)
    );
    const panel = document.getElementById('fbCustomPromptPanel');
    if (fbPostCurrentTheme === 'custom') {
      openCaptionCustomPanel(panel, (prompt) =>
        generateFbPostCaption(fbPostModalJob, null, prompt));
    } else {
      if (panel) panel.style.display = 'none';
      if (fbPostModalJob) generateFbPostCaption(fbPostModalJob, fbPostCurrentTheme);
    }
  });
});

// ── Send Video (customer share links) ─────────────────────────
// sharesApi mirrors dealership.js's dlrApi: prepend API_BASE, inject the token,
// reuse popup apiFetch (401 handling + version header). API_BASE only (bug #23).
async function sharesApi(path, options = {}) {
  const { token } = await chrome.storage.local.get("token");
  const headers = { ...(options.headers || {}) };
  if (token && !headers["Authorization"]) headers["Authorization"] = `Bearer ${token}`;
  return apiFetch(`${API_BASE}${path}`, { ...options, headers });
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function timeAgo(date) {
  if (!date || isNaN(date.getTime())) return "";
  const s = Math.floor((Date.now() - date.getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24); return `${d}d ago`;
}

// Fetch a FRESH signed video URL for a completed job. The stored result_url is
// signed at upload and goes stale after 7 days (old View-Ad "Request has expired"
// bug); the backend re-signs on read and returns video_expired once the 90-day
// lifecycle deleted the file. Mutates job.result_url/video_expired and persists
// the merged fields to the queue (bug #82 pattern). Returns {ok, expired, url}.
async function refreshJobVideoUrl(job) {
  if (!job || !job.api_job_id) {
    return { ok: true, expired: !!(job && job.video_expired), url: (job && job.result_url) || null };
  }
  try {
    const { token } = await chrome.storage.local.get("token");
    const resp = await apiFetch(`${API_BASE}/jobs/${job.api_job_id}`, {
      headers: { "Authorization": `Bearer ${token}` },
    });
    if (!resp.ok) return { ok: false, expired: false, url: job.result_url || null };
    const data = await resp.json();
    const expired = !!data.video_expired;
    job.video_expired = expired;
    job.result_url = expired ? null : (data.final_video_url || null);
    const { queue = [] } = await chrome.storage.local.get("queue");
    const idx = queue.findIndex(j => j.id === job.id);
    if (idx >= 0) {
      queue[idx] = { ...queue[idx], result_url: job.result_url, video_expired: expired };
      await chrome.storage.local.set({ queue });
    }
    return { ok: true, expired, url: job.result_url };
  } catch (e) {
    if (e.message === "session_expired") throw e;
    return { ok: false, expired: false, url: job.result_url || null };
  }
}

// View Ad — fetch a fresh URL at click time, then open it (bug fix: never open the
// stored result_url, which may be >7 days stale).
async function openViewAd(job) {
  try {
    const r = await refreshJobVideoUrl(job);
    if (r.expired) { alert("Video expired (kept 90 days)."); return; }
    const url = r.url || (job && job.result_url);
    if (!url) { alert("Video isn't ready yet — try again in a moment."); return; }
    chrome.tabs.create({ url });
  } catch (e) { /* session_expired already handled by apiFetch */ }
}

// Open a video by backend job id with a fresh URL (used by the Recent Ads strip,
// where we only have an id + a possibly-stale stored URL as fallback).
async function openViewAdById(apiJobId, fallbackUrl) {
  if (!apiJobId) { if (fallbackUrl) chrome.tabs.create({ url: fallbackUrl }); return; }
  try {
    const { token } = await chrome.storage.local.get("token");
    const resp = await apiFetch(`${API_BASE}/jobs/${apiJobId}`, {
      headers: { "Authorization": `Bearer ${token}` },
    });
    if (!resp.ok) { if (fallbackUrl) chrome.tabs.create({ url: fallbackUrl }); return; }
    const data = await resp.json();
    if (data.video_expired) { alert("Video expired (kept 90 days)."); return; }
    const url = data.final_video_url || fallbackUrl;
    if (url) chrome.tabs.create({ url });
  } catch (e) {
    if (e.message !== "session_expired" && fallbackUrl) chrome.tabs.create({ url: fallbackUrl });
  }
}

// ── Send-video modal ──
let sendVideoJob = null;

async function openSendVideoModal(job) {
  sendVideoJob = job;
  const modal = document.getElementById("sendVideoModal");
  if (!modal) return;

  document.getElementById("sendVideoTitle").textContent = vehicleTitle(job.vehicle) || "Your video";
  const nameInput = document.getElementById("sendVideoName");
  if (nameInput) nameInput.value = "";
  const err = document.getElementById("sendVideoError");
  if (err) { err.style.display = "none"; err.textContent = ""; }
  const linkRow = document.getElementById("sendVideoLinkRow");
  if (linkRow) linkRow.style.display = "none";

  modal.style.display = "flex";
  loadSendVideoList(job);
}

function sendVideoEmpty() {
  return `<div class='empty-hint' style='text-align:center;padding:8px;color:#9ca3af;font-size:12px'>No links yet</div>`;
}

async function loadSendVideoList(job) {
  const listEl = document.getElementById("sendVideoList");
  if (!listEl || !job || !job.api_job_id) { if (listEl) listEl.innerHTML = sendVideoEmpty(); return; }
  listEl.innerHTML = `<div class='empty-hint' style='text-align:center;padding:8px;color:#9ca3af;font-size:12px'>Loading…</div>`;
  try {
    const resp = await sharesApi(`/shares?job_id=${job.api_job_id}`);
    if (!resp.ok) { listEl.innerHTML = sendVideoEmpty(); return; }
    const shares = await resp.json();
    listEl.innerHTML = shares.length ? shares.map(renderShareRow).join("") : sendVideoEmpty();
  } catch (e) {
    if (e.message !== "session_expired") listEl.innerHTML = sendVideoEmpty();
  }
}

function renderShareRow(s) {
  const statusText = s.expired ? "Expired"
    : s.status === "watched" ? `Watched${s.watch_count > 1 ? " ×" + s.watch_count : ""}`
      : s.status === "opened" ? "Opened" : "Not opened";
  const statusColor = s.expired ? "#9ca3af"
    : s.status === "watched" ? "#059669"
      : s.status === "opened" ? "#2563eb" : "#6b7280";
  const last = s.last_event_at ? timeAgo(parseUtcDate(s.last_event_at)) : "";
  const exp = s.expires_at ? parseUtcDate(s.expires_at) : null;
  const expLabel = s.expired ? "expired" : (exp ? ("expires " + exp.toLocaleDateString()) : "");
  const metaBits = [last ? ("Last activity " + last) : "", expLabel].filter(Boolean).join(" · ");
  return `
    <div class='share-row' style='border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;margin-bottom:6px'>
      <div style='display:flex;justify-content:space-between;align-items:center;gap:8px'>
        <div style='font-size:13px;font-weight:600;color:#111827'>${escapeHtml(s.customer_name)}</div>
        <div style='font-size:11px;font-weight:700;color:${statusColor}'>${statusText}</div>
      </div>
      <div style='font-size:11px;color:#9ca3af;margin-top:2px'>${metaBits}</div>
      <div style='display:flex;gap:6px;margin-top:6px'>
        <button class='btn-small share-copy-btn' data-url='${escapeHtml(s.url)}' style='flex:1;background:#2563eb'>📋 Copy</button>
        ${s.expired ? "" : `<button class='btn-small share-revoke-btn' data-id='${s.id}' style='flex:1;background:#9ca3af'>Revoke</button>`}
      </div>
    </div>`;
}

async function copyShareLink(url, btn) {
  try {
    await navigator.clipboard.writeText(url);
    if (btn) { const t = btn.textContent; btn.textContent = "✓ Copied"; setTimeout(() => { btn.textContent = t; }, 1500); }
  } catch (e) { alert("Couldn't copy — long-press to copy:\n" + url); }
}

// Wire the Send-video modal's one-time handlers. Called once during init.
function wireSendVideoModal() {
  const close = () => { document.getElementById("sendVideoModal").style.display = "none"; };
  document.getElementById("closeSendVideoModal")?.addEventListener("click", close);
  document.getElementById("closeSendVideoModal2")?.addEventListener("click", close);

  // Create link
  document.getElementById("sendVideoCreateBtn")?.addEventListener("click", async () => {
    const job = sendVideoJob;
    if (!job || !job.api_job_id) return;
    const err = document.getElementById("sendVideoError");
    const name = (document.getElementById("sendVideoName").value || "").trim();
    err.style.display = "none"; err.textContent = "";
    if (name.length < 1 || name.length > 100) {
      err.textContent = "Enter the customer's name (1–100 characters)."; err.style.display = "block"; return;
    }
    const btn = document.getElementById("sendVideoCreateBtn");
    const orig = btn.textContent; btn.textContent = "Creating…"; btn.disabled = true;
    try {
      const resp = await sharesApi(`/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: job.api_job_id, customer_name: name }),
      });
      if (resp.status === 403) {
        // Blocked (trial expired / no active sub) → existing upgrade/blocked flow.
        document.getElementById("sendVideoModal").style.display = "none";
        showSubscriptionOverlay("cancelled");
        return;
      }
      if (resp.status === 400) {
        const d = await resp.json().catch(() => ({}));
        err.textContent = /expired/i.test(d.detail || "") ? "This video has expired (videos are kept 90 days)." : (d.detail || "Couldn't create the link.");
        err.style.display = "block"; return;
      }
      if (!resp.ok) { err.textContent = "Couldn't create the link. Try again."; err.style.display = "block"; return; }
      const data = await resp.json();
      const row = document.getElementById("sendVideoLinkRow");
      document.getElementById("sendVideoLinkText").textContent = data.url;
      document.getElementById("sendVideoCopyBtn").dataset.url = data.url;
      document.getElementById("sendVideoPreviewBtn").dataset.url = data.url;
      row.style.display = "block";
      document.getElementById("sendVideoName").value = "";
      await copyShareLink(data.url);  // copy immediately — the rep is about to paste it
      loadSendVideoList(job);
    } catch (e) {
      if (e.message !== "session_expired") { err.textContent = "Couldn't create the link. Try again."; err.style.display = "block"; }
    } finally {
      btn.textContent = orig; btn.disabled = false;
    }
  });

  // Copy / Preview the just-created link
  document.getElementById("sendVideoCopyBtn")?.addEventListener("click", (e) => copyShareLink(e.currentTarget.dataset.url, e.currentTarget));
  document.getElementById("sendVideoPreviewBtn")?.addEventListener("click", (e) => {
    const url = e.currentTarget.dataset.url;
    if (url) chrome.tabs.create({ url: url + (url.includes("?") ? "&" : "?") + "preview=1" });
  });

  // Sent-to list: copy / revoke (delegated)
  document.getElementById("sendVideoList")?.addEventListener("click", async (e) => {
    const copyBtn = e.target.closest(".share-copy-btn");
    if (copyBtn) { copyShareLink(copyBtn.dataset.url, copyBtn); return; }
    const revokeBtn = e.target.closest(".share-revoke-btn");
    if (revokeBtn) {
      if (!confirm("Revoke this link? The customer's link will stop working.")) return;
      try {
        const resp = await sharesApi(`/shares/${revokeBtn.dataset.id}`, { method: "DELETE" });
        if (resp.ok || resp.status === 404) loadSendVideoList(sendVideoJob);
      } catch (err) { /* session_expired handled */ }
    }
  });

  // Recent Ads strip: ▶ Video opens with a fresh URL (stored one may be stale)
  document.getElementById("recentAds")?.addEventListener("click", (e) => {
    const vb = e.target.closest(".recent-view-btn");
    if (vb) { e.stopPropagation(); openViewAdById(vb.dataset.apiJobId, vb.dataset.url); }
  });
}

// ── Reel Modal ────────────────────────────────────────────────
// Like the FB Post modal but no photo picker — only the video is posted.
// Facebook turns a standalone video into a Reel automatically.
let reelModalJob     = null;
let reelCurrentTheme = 'hype';

function openReelModal(job) {
  reelModalJob     = job;
  reelCurrentTheme = 'hype';

  const modal = document.getElementById('reelModal');
  if (!modal) return;

  // Video preview
  const videoEl = document.getElementById('reelVideoPreview');
  if (videoEl) {
    videoEl.src = job.result_url || '';
  }

  // Horizontal (16:9) videos still post as Reels, but Facebook Reels are
  // vertical — warn (per-video, from the job's stored orientation).
  const orientationWarning = document.getElementById('reelOrientationWarning');
  if (orientationWarning) {
    orientationWarning.style.display =
      job.video_orientation === 'horizontal' ? 'block' : 'none';
  }

  // Reset theme buttons (scoped to this modal)
  document.querySelectorAll('#reelModal .reel-caption-theme-btn').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.theme === 'hype');
  });
  const customPanel = document.getElementById('reelCustomPromptPanel');
  if (customPanel) { customPanel.style.display = 'none'; customPanel.innerHTML = ''; }

  const submitBtn = document.getElementById('reelSubmitBtn');
  if (submitBtn) submitBtn.disabled = false;

  modal.style.display = 'flex';

  // Fresh signed video URL (stored result_url goes stale after 7 days) — update the
  // preview + the stored job so the submit posts a valid URL.
  refreshJobVideoUrl(job).then(() => {
    const ve = document.getElementById('reelVideoPreview');
    if (ve && reelModalJob === job) ve.src = job.result_url || '';
  }).catch(() => {});

  // Auto-generate caption with default theme
  generateReelCaption(job, reelCurrentTheme);
}

async function generateReelCaption(job, theme, customPrompt = null) {
  const loadingEl = document.getElementById('reelCaptionLoading');
  const captionEl = document.getElementById('reelCaption');
  if (!captionEl) return;

  if (loadingEl) loadingEl.style.display = 'block';
  captionEl.style.display = 'none';
  captionEl.value = '';

  try {
    const { token } = await chrome.storage.local.get('token');
    const v = job.vehicle || {};
    const res = await fetch(`${API_BASE}/listings/generate-fb-post-caption`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        year:     v.year    || null,
        make:     v.make    || null,
        model:    v.model   || null,
        trim:     v.trim    || null,
        price:    v.price   || null,
        mileage:  v.mileage || null,
        theme:    theme || 'hype',
        custom_prompt: customPrompt || null,
        language: userLanguage,
        post_type: 'reel',
      }),
    });
    if (res.ok) {
      const data = await res.json();
      captionEl.value = data.caption || '';
    }
  } catch {
    // leave textarea empty — user can type manually
  } finally {
    if (loadingEl) loadingEl.style.display = 'none';
    captionEl.style.display = 'block';
  }
}

// Theme button handlers — scoped to the Reel modal.
document.querySelectorAll('#reelModal .reel-caption-theme-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    reelCurrentTheme = btn.dataset.theme;
    document.querySelectorAll('#reelModal .reel-caption-theme-btn').forEach(b =>
      b.classList.toggle('selected', b === btn)
    );
    const panel = document.getElementById('reelCustomPromptPanel');
    if (reelCurrentTheme === 'custom') {
      openCaptionCustomPanel(panel, (prompt) =>
        generateReelCaption(reelModalJob, null, prompt));
    } else {
      if (panel) panel.style.display = 'none';
      if (reelModalJob) generateReelCaption(reelModalJob, reelCurrentTheme);
    }
  });
});

// ── Marketplace Modal ─────────────────────────────────────────
let mpModalJob       = null;
let mpSelectedPhotos = new Set();
let mpCurrentTheme   = 'value';

function openMarketplaceModal(job) {
  mpModalJob       = job;
  mpSelectedPhotos = new Set();
  mpCurrentTheme   = 'value';

  const modal = document.getElementById('marketplaceModal');
  if (!modal) return;

  // Fresh signed video URL before the submit stores it (stale after 7 days).
  refreshJobVideoUrl(job).catch(() => {});

  const allPhotos      = job.vehicle.photos || [];
  const photosForVideo = job.vehicle.photos_for_video || [];
  const ordered        = [
    ...photosForVideo,
    ...allPhotos.filter(p => !photosForVideo.includes(p)),
  ];

  ordered.slice(0, 20).forEach(url => mpSelectedPhotos.add(url));

  const grid = document.getElementById('mpPhotoGrid');
  if (grid) {
    grid.innerHTML = ordered.map((url, i) => {
      const isSelected = mpSelectedPhotos.has(url);
      return `<div class='fb-post-photo ${isSelected ? 'selected' : ''}'
                   data-url='${url}' data-mp-index='${i}'>
                <img src='${url}' loading='lazy' alt='Photo ${i + 1}'>
                <div class='photo-check'>✓</div>
                <div class='photo-num'>${isSelected ? i + 1 : ''}</div>
              </div>`;
    }).join('');

    grid.querySelectorAll('.fb-post-photo').forEach(photo => {
      photo.addEventListener('click', () => {
        const url = photo.dataset.url;
        if (mpSelectedPhotos.has(url)) {
          mpSelectedPhotos.delete(url);
        } else {
          if (mpSelectedPhotos.size >= 20) return;
          mpSelectedPhotos.add(url);
        }
        updateMpSelectionUI();
      });
    });
  }

  document.querySelectorAll('.mp-theme-btn').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.theme === 'value');
  });
  const mpCustomPanel = document.getElementById('mpCustomPromptPanel');
  if (mpCustomPanel) { mpCustomPanel.style.display = 'none'; mpCustomPanel.innerHTML = ''; }

  updateMpSelectionUI();

  const descEl = document.getElementById('mpDescription');
  if (descEl) descEl.value = '';

  modal.style.display = 'flex';

  generateMarketplaceDescription('value');
}

function updateMpSelectionUI() {
  const countEl = document.getElementById('mpSelectedCount');
  if (countEl) countEl.textContent = mpSelectedPhotos.size;

  let selIndex = 1;
  document.querySelectorAll('#mpPhotoGrid .fb-post-photo').forEach(photo => {
    const url   = photo.dataset.url;
    const numEl = photo.querySelector('.photo-num');
    if (mpSelectedPhotos.has(url)) {
      photo.classList.add('selected');
      if (numEl) numEl.textContent = selIndex++;
    } else {
      photo.classList.remove('selected');
      if (numEl) numEl.textContent = '';
    }
  });
}

async function generateMarketplaceDescription(theme, customPrompt = null) {
  if (!mpModalJob) return;

  const loadingEl = document.getElementById('mpCaptionLoading');
  const descEl    = document.getElementById('mpDescription');

  if (loadingEl) loadingEl.style.display = 'block';
  if (descEl)    descEl.style.display    = 'none';

  try {
    const { token } = await chrome.storage.local.get('token');
    const v          = mpModalJob.vehicle;

    const resp = await fetch(`${API_BASE}/listings/generate`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        year:        v.year,
        make:        v.make,
        model:       v.model,
        trim:        v.trim,
        price:       v.advertised_price || v.price,
        mileage:     v.mileage,
        vin:         v.vin,
        listing_url: v.listing_url,
        theme:       theme || 'value',
        custom_prompt: customPrompt || null,
        language:    userLanguage,
      }),
    });

    if (!resp.ok) throw new Error('Failed');
    const data = await resp.json();
    if (descEl) descEl.value = data.description || '';

  } catch (err) {
    console.error('DealersOrbit: MP description generation failed:', err);
    if (descEl) {
      const v     = mpModalJob.vehicle;
      const title = [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
      descEl.value = `${title}\n${v.advertised_price || v.price || ''} · ${v.mileage || ''}\n\nDM me for more info!`;
    }
  } finally {
    if (loadingEl) loadingEl.style.display = 'none';
    if (descEl)    descEl.style.display    = 'block';
  }
}

async function syncSoldNotificationsFromBackend() {
  const { token } = await chrome.storage.local.get('token');
  if (!token) return;
  try {
    const resp = await apiFetch(`${API_BASE}/listings/`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!resp.ok) return;
    const listings = await resp.json();
    const soldIds = listings.filter(l => l.is_sold).map(l => l.id);
    if (soldIds.length > 0) {
      await chrome.storage.local.set({ sold_notifications: soldIds });
      chrome.action.setBadgeText({ text: '🔴' });
      chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
    } else {
      await chrome.storage.local.remove('sold_notifications');
      chrome.action.setBadgeText({ text: '' });
    }
  } catch (err) {
    console.error('DealersOrbit: Could not sync sold notifications:', err);
  }
}

// ── Init ──────────────────────────────────────────────────────
// One-time in-popup notification when the user's dealer site config goes live.
// Asks the background whether their dealership_url domain resolves to an active
// config; shows a banner the first time a given platform_id is seen.
async function checkDealerConfigReady() {
  try {
    const resp = await new Promise(r =>
      chrome.runtime.sendMessage({ type: 'CHECK_DEALER_CONFIG_READY' }, r));
    if (!resp?.ready || !resp.platform_id) return;
    const { notified_config_platform_id } = await chrome.storage.local.get('notified_config_platform_id');
    if (String(notified_config_platform_id) === String(resp.platform_id)) return;
    showConfigReadyBanner(resp.domain);
    await chrome.storage.local.set({ notified_config_platform_id: resp.platform_id });
  } catch (e) {
    // non-fatal — notification is best-effort
  }
}

function showConfigReadyBanner(domain) {
  if (document.getElementById('configReadyBanner')) return;
  const div = document.createElement('div');
  div.id = 'configReadyBanner';
  div.style.cssText = 'margin:8px 12px;padding:10px 12px;border-radius:8px;background:#e7f8ee;' +
    'color:#12864a;border:1px solid #bfe9cf;font-size:13px;display:flex;align-items:center;' +
    'justify-content:space-between;gap:8px;';
  const msg = document.createElement('span');
  msg.innerHTML = `🎉 Your dealer site config for <strong>${domain}</strong> is ready! ` +
    `Open your inventory page and refresh — the Import buttons will appear.`;
  const x = document.createElement('button');
  x.textContent = '×';
  x.style.cssText = 'background:none;border:none;font-size:18px;line-height:1;cursor:pointer;color:#12864a;';
  x.onclick = () => div.remove();
  div.appendChild(msg);
  div.appendChild(x);
  const dash = document.getElementById('dashboardScreen') || document.body;
  dash.insertBefore(div, dash.firstChild);
}

async function init() {
  // Wire up the Dealership tab (tab bar, search, settings) once.
  try { dlrSetup(); } catch (e) { console.warn("DealersOrbit: dlrSetup failed:", e); }

  // ── Language toggle ──────────────────────────────────────────
  function updateLangBtnUI(lang) {
    document.querySelectorAll('.lang-btn').forEach(b => {
      const isSelected = b.dataset.lang === lang;
      b.classList.toggle('selected', isSelected);
      b.style.borderColor  = isSelected ? '#1a56db' : '#e5e7eb';
      b.style.background   = isSelected ? '#eff6ff' : 'white';
      b.style.color        = isSelected ? '#1a56db' : '#374151';
    });
  }

  document.querySelectorAll('.lang-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const lang = btn.dataset.lang;
      userLanguage = lang;
      updateLangBtnUI(lang);

      const { token } = await chrome.storage.local.get('token');
      if (!token) return;

      const patchResp = await apiFetch(`${API_BASE}/auth/me`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body:    JSON.stringify({ preferred_language: lang }),
      });

      if (patchResp.ok) {
        // PATCH /auth/me returns the RAW row (own purchased_plan/status), not the
        // effective overlay GET /auth/me returns — storing it wholesale would blank
        // an inheriting rep's effective plan (locks the Dealership tab, mis-gates the
        // outro feature) until the next popup open. Merge only the field we changed.
        const { user: cur } = await chrome.storage.local.get('user');
        await chrome.storage.local.set({ user: { ...(cur || {}), preferred_language: lang } });
      } else {
        alert('Failed to save language preference. Please try again.');
      }

      await loadVoiceSettings();
      if (lang === 'es') await autoTranslateTagline();
      await loadTaglineSettings();
    });
  });

  // Marketplace modal close handlers
  document.getElementById('closeMarketplaceModal').onclick = () => {
    document.getElementById('marketplaceModal').style.display = 'none';
    mpModalJob = null;
  };
  document.getElementById('closeMarketplaceModal2').onclick = () => {
    document.getElementById('marketplaceModal').style.display = 'none';
    mpModalJob = null;
  };

  // Marketplace theme buttons
  document.querySelectorAll('.mp-theme-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      mpCurrentTheme = btn.dataset.theme;
      document.querySelectorAll('.mp-theme-btn').forEach(b =>
        b.classList.toggle('selected', b === btn)
      );
      const panel = document.getElementById('mpCustomPromptPanel');
      if (mpCurrentTheme === 'custom') {
        openCaptionCustomPanel(panel, (prompt) =>
          generateMarketplaceDescription(null, prompt));
      } else {
        if (panel) panel.style.display = 'none';
        generateMarketplaceDescription(mpCurrentTheme);
      }
    });
  });

  // Marketplace submit
  document.getElementById('mpPostBtn')?.addEventListener('click', async () => {
    if (!mpModalJob) return;

    const selectedPhotos = Array.from(mpSelectedPhotos);
    if (selectedPhotos.length === 0) {
      alert('Please select at least one photo.');
      return;
    }

    const mpPostBtn    = document.getElementById('mpPostBtn');
    const description  = document.getElementById('mpDescription')?.value || '';
    const originalText = mpPostBtn.textContent;

    mpPostBtn.textContent = '⏳ Opening Marketplace...';
    mpPostBtn.disabled    = true;

    try {
      const v = mpModalJob.vehicle;

      await chrome.storage.local.set({
        fb_listing: {
          title:           [v.year, v.make, v.model, v.trim].filter(Boolean).join(' '),
          description:     description,
          price:           v.advertised_price || v.price || '',
          vehicle:         v,
          reviewed_photos: selectedPhotos,
          video_url:       mpModalJob.result_url || null,
          created_at:      new Date().toISOString(),
        }
      });

      document.getElementById('marketplaceModal').style.display = 'none';
      mpModalJob = null;

      await chrome.tabs.create({ url: 'https://www.facebook.com/marketplace/create/vehicle' });

    } catch (err) {
      console.error('DealersOrbit: Marketplace post error:', err);
      alert('Failed to open Marketplace. Please try again.');
    } finally {
      mpPostBtn.textContent = originalText;
      mpPostBtn.disabled    = false;
    }
  });

  // FB Post modal close handlers
  document.getElementById("closeFbPostModal").onclick = () => {
    document.getElementById("fbPostModal").style.display = "none";
  };
  document.getElementById("closeFbPostModal2").onclick = () => {
    document.getElementById("fbPostModal").style.display = "none";
  };

  // FB Post submit handler
  document.getElementById("fbPostSubmitBtn").onclick = async () => {
    const photos = [...fbPostSelectedPhotos];
    if (photos.length === 0) {
      alert("Please select at least one photo.");
      return;
    }
    const caption = document.getElementById("fbPostCaption")?.value?.trim() || "";
    // Write caption to real clipboard while we have user gesture context —
    // the content script will execCommand('paste') into the Lexical editor,
    // which preserves line breaks (synthetic paste events do not).
    if (caption) {
      try { await navigator.clipboard.writeText(caption); } catch (e) { /* ignore */ }
    }

    const submitBtn = document.getElementById("fbPostSubmitBtn");
    const originalText = submitBtn.textContent;
    submitBtn.textContent = '⏳ Opening Facebook...';
    submitBtn.disabled = true;

    try {
      if (fbPostModalMode === 'groups') {
        await chrome.storage.local.set({
          fb_groups_post: {
            caption,
            photos,
            video_url: fbPostModalJob?.result_url || null,
            vehicle: fbPostModalJob?.vehicle,
            mode: 'groups',
            created_at: new Date().toISOString(),
          },
        });
        document.getElementById("fbPostModal").style.display = "none";
        chrome.tabs.create({ url: "https://www.facebook.com/groups/feed/?dealersorbit_groups=1" });
      } else {
        await chrome.storage.local.set({
          fb_post: {
            photos,
            caption,
            video_url: fbPostModalJob?.result_url || null,
            job_id: fbPostModalJob?.id || null,
            vehicle: fbPostModalJob?.vehicle,
            created_at: new Date().toISOString(),
          },
        });
        document.getElementById("fbPostModal").style.display = "none";
        chrome.tabs.create({ url: "https://www.facebook.com/?dealersorbit_post=1" });
      }
    } catch (err) {
      console.error('FB Post submit error:', err);
      alert('Failed to open Facebook. Please try again.');
      submitBtn.textContent = originalText;
      submitBtn.disabled = false;
    }
  };

  // Send-video modal handlers (one-time wiring)
  wireSendVideoModal();

  // Reel modal close handlers
  document.getElementById("closeReelModal").onclick = () => {
    document.getElementById("reelModal").style.display = "none";
  };
  document.getElementById("closeReelModal2").onclick = () => {
    document.getElementById("reelModal").style.display = "none";
  };

  // Reel submit handler
  document.getElementById("reelSubmitBtn").onclick = async () => {
    const videoUrl = reelModalJob?.result_url || null;
    if (!videoUrl) {
      alert("This ad has no video to post as a Reel.");
      return;
    }
    const caption = document.getElementById("reelCaption")?.value?.trim() || "";
    // Write caption to real clipboard while we have user gesture context —
    // the content script will execCommand('paste') into the Lexical editor.
    if (caption) {
      try { await navigator.clipboard.writeText(caption); } catch (e) { /* ignore */ }
    }

    const submitBtn = document.getElementById("reelSubmitBtn");
    const originalText = submitBtn.textContent;
    submitBtn.textContent = '⏳ Opening Facebook...';
    submitBtn.disabled = true;

    try {
      await chrome.storage.local.set({
        fb_reel_post: {
          caption,
          video_url: videoUrl,
          job_id: reelModalJob?.id || null,
          vehicle: reelModalJob?.vehicle,
          created_at: new Date().toISOString(),
        },
      });
      document.getElementById("reelModal").style.display = "none";
      chrome.tabs.create({ url: "https://www.facebook.com/?dealersorbit_reel=1" });
    } catch (err) {
      console.error('Reel submit error:', err);
      alert('Failed to open Facebook. Please try again.');
      submitBtn.textContent = originalText;
      submitBtn.disabled = false;
    }
  };

  const { token, user } = await chrome.storage.local.get(["token", "user"]);

  // Clear any stuck pending_review on startup
  await chrome.storage.local.remove("pending_review");

  if (token && user) {
    // Validate token and fetch subscription state in a single call.
    // Only logs out on 401 — network errors (offline) keep the session.
    const meResp = await fetch(`${API_BASE}/auth/me`, {
      headers: { "Authorization": `Bearer ${token}` },
    }).catch(() => null);

    if (meResp && meResp.status === 401 && !isLoggingIn) {
      await handleSessionExpired();
      return;
    }

    showLoggedIn(user);

    // Parse the response we already have — no second fetch needed.
    // Fall back to checkSubscriptionStatus() (cache) if the request failed.
    let subStatus = null;
    let freshUser = user;
    if (meResp && meResp.ok) {
      const meData = await meResp.json();
      freshUser = meData;
      userLanguage = meData.preferred_language || 'en';
      subStatus = {
        is_blocked:           meData.is_blocked || false,
        subscription_message: meData.subscription_message || null,
        subscription_status:  meData.subscription_status,
        purchased_plan:       meData.purchased_plan || null,
        trial_video_count:    meData.trial_video_count || 0,
        trial_ends_at:        meData.trial_ends_at || null,
        cached_at:            Date.now(),
      };
      await chrome.storage.local.set({ subscription_cache: subStatus, user: meData });
    } else {
      subStatus = await checkSubscriptionStatus();
    }

    if (subStatus?.is_blocked) {
      showScreen(dashboardScreen);
      showSubscriptionOverlay(subStatus.subscription_message);
      return;
    }

    await syncSoldNotificationsFromBackend();
    await checkDealerConfigReady();

    await loadQuickLaunch(freshUser);
    attachQuickLaunchHandlers();
    await checkShowWelcome(freshUser);

    // Await renderQueue before switching tabs, so a slow in-flight render can't
    // call showScreen(dashboardScreen) and flip us back off the dealership tab.
    await renderQueue();
    try { await dlrApplyInitialTab(freshUser); } catch (e) { console.warn("DealersOrbit: dlrApplyInitialTab failed:", e); }
    await restartPollingIfNeeded();
    await restartClassifyingIfNeeded();
    if (queueInterval) clearInterval(queueInterval);
    queueInterval = setInterval(renderQueue, 2000);
  } else {
    showScreen(loginScreen);
  }
}

// Self-heal stuck "classifying" cards. The MV3 service worker can be evicted
// mid-classification (in-memory classifyQueue is lost), leaving a card stuck
// forever. On popup open, re-trigger classification for any pending_review item
// that's still unclassified and older than 90s (in-progress ones finish in a
// few seconds, so the age guard avoids double-classifying live requests).
async function restartClassifyingIfNeeded() {
  const { pending_review_queue = [] } =
    await chrome.storage.local.get('pending_review_queue');
  const now = Date.now();
  for (const item of pending_review_queue) {
    if (item.classified || !item.vehicle) continue;
    const started = Number(item.queue_item_id) || 0;
    if (started && now - started < 90000) continue;  // give live classifications time
    console.log('DealersOrbit: re-triggering stalled classification for', item.vehicle.model);
    chrome.runtime.sendMessage({
      type: 'CLASSIFY_PENDING',
      vehicle: item.vehicle,
      queue_item_id: item.queue_item_id,
    });
  }
}

async function restartPollingIfNeeded() {
  const { queue = [] } = await chrome.storage.local.get('queue');

  const activeJob = queue.find(j =>
    j.status === 'generating' || j.status === 'waiting'
  );

  if (!activeJob) return;

  console.log('DealersOrbit: Found in-progress job on popup open, checking status...');

  const { token } = await chrome.storage.local.get('token');
  if (!token || !activeJob.api_job_id) return;

  try {
    const resp = await fetch(`${API_BASE}/jobs/${activeJob.api_job_id}`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });

    if (!resp.ok) return;
    const pollData = await resp.json();

    console.log('DealersOrbit: Backend job status:', pollData.status);

    if (pollData.status === 'completed') {
      activeJob.status     = 'completed';
      activeJob.progress   = 100;
      activeJob.label      = 'Complete!';
      activeJob.result_url = pollData.final_video_url;
      activeJob.video_expired = pollData.video_expired || false;

      const updatedQueue = queue.map(j => j.id === activeJob.id ? activeJob : j);
      await chrome.storage.local.set({ queue: updatedQueue });

      // Save to listing history (best-effort — background.js may have already done this)
      try {
        const v = activeJob.vehicle;
        await fetch(`${API_BASE}/listings/`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({
            job_id:      activeJob.api_job_id,
            vin:         v.vin,
            year:        v.year,
            make:        v.make,
            model:       v.model,
            trim:        v.trim,
            price:       v.price,
            mileage:     v.mileage,
            listing_url: v.listing_url,
            video_url:   pollData.final_video_url,
            photo_urls:  JSON.stringify(v.photos_for_video || []),
          }),
        });
      } catch (e) {
        // ignore — listing may already exist
      }

      console.log('DealersOrbit: Job completed while extension was closed — updated');
      renderQueue();

    } else if (pollData.status === 'failed') {
      activeJob.status = 'failed';
      activeJob.error  = pollData.error_message || 'Pipeline failed';

      const updatedQueue = queue.map(j => j.id === activeJob.id ? activeJob : j);
      await chrome.storage.local.set({ queue: updatedQueue });
      renderQueue();

    } else {
      // Still processing — tell background.js to restart polling
      console.log('DealersOrbit: Job still processing — restarting background poll');
      chrome.runtime.sendMessage({ type: 'RESTART_POLLING', job_id: activeJob.id });
    }
  } catch (err) {
    console.error('DealersOrbit: Status check failed:', err);
  }
}

function showFbListingScreen(listing, vehicle) {
  currentFbListing = { listing, vehicle };

  // Show a brief loading banner, then populate and clear it
  const loadingBanner = document.getElementById("fbLoadingBanner");
  if (loadingBanner) {
    loadingBanner.style.display = "block";
    loadingBanner.textContent = "⏳ Preparing your listing...";
  }

  showScreen(fbListingScreen);

  // Populate content on next tick so the loading state is visible briefly
  setTimeout(() => {
    const title = vehicleTitle(vehicle);
    fbListingTitle.textContent = title || "Vehicle Listing";
    fbListingMeta.textContent = [
      vehicle.vin ? `VIN: ${vehicle.vin}` : null,
      vehicle.price,
      vehicle.mileage,
    ].filter(Boolean).join(" · ");

    fbTitleText.textContent = listing.title;
    fbPriceText.textContent = listing.price?.replace(/[^0-9]/g, "") || "";
    fbDescText.textContent = listing.description;

    fbTagsWrap.innerHTML = (listing.tags || [])
      .map(tag => `<span class="fb-tag">#${tag}</span>`)
      .join("");

    if (loadingBanner) {
      loadingBanner.textContent = "✓ Listing ready!";
      setTimeout(() => { loadingBanner.style.display = "none"; }, 1200);
    }

    renderFbQueueStatus();
  }, 80);
}


// ── Screen management ─────────────────────────────────────────
const helpScreen = document.getElementById("helpScreen");

function showScreen(screen) {
  [loginScreen, dashboardScreen, dealershipScreen, reviewScreen, fbListingScreen, settingsScreen, helpScreen]
    .forEach(s => { if (s) s.style.display = "none"; });
  if (screen) screen.style.display = "block";
  // The main tab bar belongs to the two main tabs only (dashboard + dealership).
  if (mainTabs) {
    const onMain = (screen === dashboardScreen || screen === dealershipScreen);
    mainTabs.style.display = onMain ? "flex" : "none";
    document.getElementById("tabListings")?.classList.toggle("selected", screen === dashboardScreen);
    document.getElementById("tabDealership")?.classList.toggle("selected", screen === dealershipScreen);
  }
}
function showLoggedIn(user) {
  userInfo.style.display = "flex";
  userName.textContent = user.full_name?.split(" ")[0] || user.email;
  logoutBtn.style.display = "none"; // hide old logout — using settings now
}


// ── Login ─────────────────────────────────────────────────────
loginBtn.addEventListener("click", async () => {
  if (isLoggingIn) return;
  isLoggingIn = true;

  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  loginError.textContent = "";

  if (!email || !password) {
    loginError.textContent = "Please enter your email and password.";
    isLoggingIn = false;
    return;
  }

  loginBtn.textContent = "Signing in...";
  loginBtn.disabled = true;

  try {
    // OAuth2 password flow — same as Swagger login
    const formData = new URLSearchParams();
    formData.append("username", email);
    formData.append("password", password);

    const resp = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formData,
    });

    if (!resp.ok) {
      const err = await resp.json();
      throw new Error(err.detail || "Login failed.");
    }

    const { access_token } = await resp.json();

    // Fetch user profile
    const userResp = await fetch(`${API_BASE}/auth/me`, {
      headers: { "Authorization": `Bearer ${access_token}` },
    });
    const user = await userResp.json();

    // Clear the session_expired flag before storing the new token so that the
    // first renderQueue() call (below) never sees a stale flag from a previous
    // expiry cycle (primary fix for bug #1).
    await chrome.storage.local.remove('session_expired');

    // Clear all previous user's data if switching accounts; restore archived
    // queue/activity if the same user is logging back in (bug #4 fix).
    const { user: prevUser } = await chrome.storage.local.get('user');
    const archiveKey = `user_archive_${user.email}`;
    if (prevUser?.email && prevUser.email !== user.email) {
      console.log('DealersOrbit: Account switch detected, clearing previous user data');
      await chrome.storage.local.remove([
        'pending_review_queue', 'queue',
        'fb_listing', 'fb_post', 'fb_groups_post', 'fb_reel_post', 'fb_posting_history',
        'sold_notifications', 'last_sold_check', 'notified_config_platform_id',
        'dealer_configured', 'config_status', 'subscription_cache',
        'current_generating_vin', 'userLanguage',
        'last_main_tab', 'dealership_tab_seen',
        archiveKey, // clear any archive saved for this new user
      ]);
    } else {
      // Same user: restore queue + activity flag from the logout archive, if any.
      const stored = await chrome.storage.local.get(archiveKey);
      const archive = stored[archiveKey];
      if (archive) {
        await chrome.storage.local.set({
          pending_review_queue: archive.pending_review_queue || [],
          queue: archive.queue || [],
          has_imported_vehicle: archive.has_imported_vehicle || false,
        });
        await chrome.storage.local.remove(archiveKey);
        console.log('DealersOrbit: Restored queue from logout archive');
      }
    }
    await chrome.storage.local.set({ token: access_token, user });

    showLoggedIn(user);
    // Await so isLoggingIn remains true for the full first render, preventing
    // any background-written session_expired flag from triggering a spurious
    // handleSessionExpired() call (belt-and-suspenders fix for bug #1).
    await renderQueue();
    try { await dlrApplyInitialTab(user); } catch (e) { console.warn("DealersOrbit: dlrApplyInitialTab failed:", e); }
    if (queueInterval) clearInterval(queueInterval);
    queueInterval = setInterval(renderQueue, 2000);
    await checkShowWelcome(user);

  } catch (err) {
    loginError.textContent = err.message;
  } finally {
    isLoggingIn = false;
    loginBtn.textContent = "Sign In";
    loginBtn.disabled = false;
  }
});

// Allow Enter key to submit
document.getElementById("password").addEventListener("keydown", (e) => {
  if (e.key === "Enter") loginBtn.click();
});


// ── Logout ────────────────────────────────────────────────────
logoutBtn.addEventListener("click", async () => {
  if (queueInterval) { clearInterval(queueInterval); queueInterval = null; }
  // Archive queue + activity flag (same pattern as signOutBtn — bug #4 fix).
  const { user: currentUser, pending_review_queue = [], queue = [], has_imported_vehicle } =
    await chrome.storage.local.get(['user', 'pending_review_queue', 'queue', 'has_imported_vehicle']);
  if (currentUser?.email) {
    await chrome.storage.local.set({
      [`user_archive_${currentUser.email}`]: {
        pending_review_queue,
        queue,
        has_imported_vehicle: !!has_imported_vehicle,
      }
    });
  }
  await chrome.storage.local.remove([
    'token', 'user', 'subscription_cache',
    'pending_review_queue', 'queue',
    'fb_listing', 'fb_post', 'fb_groups_post', 'fb_reel_post', 'fb_posting_history',
    'sold_notifications', 'last_sold_check', 'notified_config_platform_id',
    'dealer_configured', 'config_status',
    'onboarding_card_selector', 'onboarding_detail_url',
    'onboarding_prices', 'onboarding_waiting_detail',
    'current_generating_vin', 'userLanguage', 'dealersorbit_migrated',
    'has_imported_vehicle', 'last_main_tab', 'dealership_tab_seen',
    'share_events_cursor',
  ]);
  userInfo.style.display = "none";
  showScreen(loginScreen);
});


// ── Clear completed jobs ──────────────────────────────────────
clearDoneBtn.addEventListener("click", async () => {
  const { queue = [] } = await chrome.storage.local.get("queue");
  const filtered = queue.filter(j => j.status !== "completed" && j.status !== "failed");
  await chrome.storage.local.set({ queue: filtered });
  renderQueue();
});

async function updateDashboardStats(queue) {
  // If backend listings have already populated the stats, don't overwrite with stale queue data.
  // The local queue doesn't track fb_posted, so letting it run would always show 0 for that counter.
  if (statsFromBackend) return;

  const today = new Date().toDateString();
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const completed = queue.filter(j => j.status === "completed");

  if (statAdsToday) statAdsToday.textContent =
    completed.filter(j => new Date(j.added_at).toDateString() === today).length;
  if (statAdsWeek) statAdsWeek.textContent =
    completed.filter(j => new Date(j.added_at).getTime() > weekAgo).length;
  if (statAdsTotal) statAdsTotal.textContent = completed.length;

  const { fb_posting_history = [] } = await chrome.storage.local.get("fb_posting_history");
  if (statFbPosted) statFbPosted.textContent = fb_posting_history.length;
}

async function loadRecentAds() {
  const { token, queue = [] } = await chrome.storage.local.get(["token", "queue"]);
  if (!recentAds) return;

  // Try backend first
  if (token) {
    try {
      const resp = await apiFetch(`${API_BASE}/listings/`, {
        headers: { "Authorization": `Bearer ${token}` },
      });
      if (resp.ok) {
        const listings = await resp.json();
        if (listings.length > 0) {
          renderListings(listings);
          return;
        }
      }
    } catch (err) {
      if (err.message !== "session_expired") console.error("DealersOrbit: listings fetch failed:", err);
    }
  }

  // Fallback — show completed jobs from local queue
  statsFromBackend = false; // allow queue stats to run since backend returned nothing
  const completed = queue.filter(j => j.status === "completed");
  if (completed.length === 0) {
    recentAds.innerHTML = `
      <div class="empty-hint" style="text-align:center;padding:12px;color:#9ca3af">
        Your completed ads will appear here
      </div>`;
    return;
  }

  recentAds.innerHTML = completed.reverse().map(job => {
    const v = job.vehicle;
    const title = vehicleTitle(v);
    return `
      <div class="recent-ad-card">
        <div class="recent-ad-info">
          <div class="recent-ad-title">${title || "Unknown Vehicle"}</div>
          <div class="recent-ad-meta">${v.price || ""} · ${v.mileage || ""}</div>
          <div style="margin-top:4px">
            <span class="fb-tag" style="font-size:10px;background:#eff6ff;color:#1e40af">
              🎬 Video
            </span>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          ${job.result_url
        ? `<button class="btn-small recent-view-btn" data-api-job-id="${job.api_job_id || ''}" data-url="${escapeHtml(job.result_url)}">▶ Video</button>`
        : ""}
        </div>
      </div>`;
  }).join("");

}

function renderListings(listings) {
  if (!recentAds) return;
  recentAds.innerHTML = listings.map(l => {
    const title = [l.year, l.make, l.model, l.trim].filter(Boolean).join(" ");
    const date = new Date(l.created_at).toLocaleDateString();
    const hasVideo = !!l.video_url;
    const hasFb = l.fb_posted;
    let typeBadge = "";
    if (hasVideo && hasFb) {
      typeBadge = `<span class="fb-tag" style="font-size:10px;background:#dcfce7;color:#15803d">🎬 Video + 📘 FB</span>`;
    } else if (hasVideo) {
      typeBadge = `<span class="fb-tag" style="font-size:10px">🎬 Video</span>`;
    } else if (hasFb) {
      typeBadge = `<span class="fb-tag" style="font-size:10px;background:#dbeafe;color:#1d4ed8">📘 FB only</span>`;
    }
    return `
      <div class="recent-ad-card">
        <div class="recent-ad-info">
          <div class="recent-ad-title">${title || "Unknown Vehicle"}</div>
          <div class="recent-ad-meta">${date} · ${l.price || ""}</div>
          <div style="margin-top:4px">${typeBadge}</div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          ${l.is_sold ? `<span class="recent-ad-sold">🚨 Sold</span>` : ""}
          ${l.video_url
        ? `<button class="btn-small recent-view-btn" data-api-job-id="${l.job_id || ''}" data-url="${escapeHtml(l.video_url)}">▶ Video</button>`
        : ""}
        </div>
      </div>`;
  }).join("");

  statsFromBackend = true;
  if (statAdsTotal) statAdsTotal.textContent = listings.length;
  if (statFbPosted) statFbPosted.textContent = listings.filter(l => l.fb_posted).length;
  const today = new Date().toDateString();
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  if (statAdsToday) statAdsToday.textContent =
    listings.filter(l => new Date(l.created_at).toDateString() === today).length;
  if (statAdsWeek) statAdsWeek.textContent =
    listings.filter(l => new Date(l.created_at).getTime() > weekAgo).length;
}

let recentAdsLoadCount = 0;
let statsFromBackend   = false; // once backend listings load, stop queue from overwriting stats

// ── Queue rendering ───────────────────────────────────────────
// ── Quick Launch (dashboard shortcut buttons) ────────────────
async function loadQuickLaunch(user) {
  quickLaunchUrls = {
    cars_com: user?.cars_com_url         || null,
    cargurus: user?.cargurus_url         || null,
    dealer:   user?.dealer_inventory_url || null,
  };

  const btnMap = {
    cars_com: document.getElementById('qlCarsBtn'),
    cargurus: document.getElementById('qlCarGurusBtn'),
    dealer:   document.getElementById('qlDealerBtn'),
  };

  Object.entries(btnMap).forEach(([key, btn]) => {
    if (!btn) return;
    if (quickLaunchUrls[key]) {
      btn.classList.add('configured');
      btn.title = quickLaunchUrls[key];
    } else {
      btn.classList.remove('configured');
      btn.title = key === 'dealer'
        ? 'Configure your dealer site in Settings'
        : `Configure your ${key === 'cars_com' ? 'Cars.com' : 'CarGurus'} page in Settings`;
    }
  });
}

function attachQuickLaunchHandlers() {
  ['qlCarsBtn', 'qlCarGurusBtn', 'qlDealerBtn'].forEach(btnId => {
    const btn = document.getElementById(btnId);
    if (!btn || btn.dataset.qlBound) return;   // bind once
    btn.dataset.qlBound = '1';
    btn.addEventListener('click', async () => {
      const source = btn.dataset.source;
      const url    = quickLaunchUrls[source];

      if (url) {
        chrome.tabs.create({ url });
      } else {
        // Not configured — open Settings and scroll to the Quick Launch section
        await showSettingsScreen();
        await new Promise(r => setTimeout(r, 100));
        const section = document.getElementById('quickLaunchSection');
        section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
}

// Parse a backend datetime string as UTC. The backend stores naive UTC
// (no timezone suffix); JS would otherwise read it as local time.
function parseUtcDate(s) {
  if (!s) return null;
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(s);
  return new Date(hasTz ? s : s + 'Z');
}

// Render the "X of 5 free videos used · N days left" indicator for trial users.
// Hidden entirely for paid/cancelled/past_due accounts.
function renderTrialUsage(sub) {
  const bar = document.getElementById("trialUsageBar");
  if (!bar) return;

  if (!sub || sub.subscription_status !== "trial") {
    bar.style.display = "none";
    bar.innerHTML = "";
    return;
  }

  const videoCount = sub.trial_video_count || 0;
  // Backend stores trial_ends_at as naive UTC (no tz suffix). JS parses a
  // suffix-less ISO string as LOCAL time, which shifts the value by the user's
  // offset — append 'Z' so it's read as UTC.
  const trialEnd = parseUtcDate(sub.trial_ends_at);
  const daysLeft   = trialEnd
    ? Math.max(0, Math.ceil((trialEnd - Date.now()) / (1000 * 60 * 60 * 24)))
    : 0;
  const videosLeft = Math.max(0, 5 - videoCount);
  const low        = videosLeft <= 1;

  bar.style.display = "block";
  bar.style.cssText = `
    display:block;
    background:${low ? "#fffbeb" : "#eff6ff"};
    border:1px solid ${low ? "#fde68a" : "#bfdbfe"};
    border-radius:8px;
    padding:8px 12px;
    margin:8px 0;
  `;
  bar.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px">
      <span style="color:#374151">
        🎬 <strong>${videoCount} of 5</strong> free videos used
        · ${daysLeft} day${daysLeft !== 1 ? "s" : ""} left
      </span>
      <button class="btn-small" id="upgradeTrialBtn"
              style="background:#1a56db;font-size:11px;padding:4px 10px">
        Upgrade
      </button>
    </div>`;

  document.getElementById("upgradeTrialBtn")?.addEventListener("click", () => {
    openUpgradeModal();
  });
}

async function renderQueue() {
  if (reviewScreen?.style.display !== "none") return;
  if (fbListingScreen?.style.display !== "none") return;
  if (settingsScreen?.style.display !== "none") return;
  if (helpScreen?.style.display !== "none") return;
  if (dealershipScreen?.style.display !== "none") return;
  if (generateModal?.style.display !== "none") return;

  // Block dashboard if subscription is expired
  const subStatus = await checkSubscriptionStatus();
  if (subStatus?.is_blocked) {
    showSubscriptionOverlay(subStatus.subscription_message);
    return;
  }

  // Pick up session_expired flag set by background.js.
  // The flag now stores the actual token that got the 401, so we can tell whether
  // a re-login happened between when the flag was written and when we read it here.
  // Only act if the flag matches the current token (or there is no current token).
  const { session_expired, token: tokenAtCheck } = await chrome.storage.local.get(["session_expired", "token"]);
  if (session_expired) {
    await chrome.storage.local.remove("session_expired");
    if (!tokenAtCheck || session_expired === tokenAtCheck) {
      await handleSessionExpired();
      return;
    }
    // Flag was for an old token; a re-login already stored a new one — discard.
  }

  const { queue = [], pending_review_queue = [] } =
    await chrome.storage.local.get(["queue", "pending_review_queue"]);

  showScreen(dashboardScreen);

  // ── Trial usage indicator ─────────────────────────────────
  renderTrialUsage(subStatus);

  // ── Review banner ─────────────────────────────────────────
  const { config_status: _cs } = await chrome.storage.local.get('config_status');
  if (_cs === 'pending_review') showReviewBanner();

  // ── Stale banner ──────────────────────────────────────────
  const { stale_review_notice } = await chrome.storage.local.get("stale_review_notice");
  const staleBanner = document.getElementById("staleBanner");
  if (stale_review_notice && staleBanner) {
    staleBanner.style.display = "flex";
    staleBanner.innerHTML = `
      <span>ℹ️ ${stale_review_notice}</span>
      <button class="btn-small" id="dismissStaleBtn">OK</button>`;
    document.getElementById("dismissStaleBtn")?.addEventListener("click", async () => {
      await chrome.storage.local.remove("stale_review_notice");
      staleBanner.style.display = "none";
    });
  } else if (staleBanner) {
    staleBanner.style.display = "none";
  }

  // ── Sold / price-change banner ─────────────────────────────
  const { sold_notifications = [], price_notifications = [], last_listings_check } =
    await chrome.storage.local.get(["sold_notifications", "price_notifications", "last_listings_check"]);
  const soldBanner = document.getElementById("soldBanner");
  if ((sold_notifications.length > 0 || price_notifications.length > 0) && soldBanner) {
    const parts = [];
    if (sold_notifications.length) parts.push(`🚨 ${sold_notifications.length} may be sold`);
    if (price_notifications.length) parts.push(`💲 ${price_notifications.length} price change${price_notifications.length > 1 ? 's' : ''}`);
    soldBanner.style.display = "flex";
    soldBanner.innerHTML = `
      <span>${parts.join(" · ")}</span>
      <button class="btn-small" id="viewChecksBtn">View</button>`;
    document.getElementById("viewChecksBtn")?.addEventListener("click", () => openCheckListingsModal());
  } else if (soldBanner) {
    soldBanner.style.display = "none";
  }

  // ── 3-day "haven't checked" reminder ───────────────────────
  const checkReminderBanner = document.getElementById("checkReminderBanner");
  if (checkReminderBanner) {
    const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;
    const stale = !last_listings_check || (Date.now() - last_listings_check > THREE_DAYS);
    // Only nudge if the user actually has posted listings to check (FB-posted stat).
    const postedCount = parseInt(document.getElementById("statFbPosted")?.textContent || "0", 10) || 0;
    if (stale && postedCount > 0) {
      checkReminderBanner.style.display = "flex";
      checkReminderBanner.innerHTML = `
        <span>🔍 Haven't checked your listings in a while — run a quick check for sold & price changes.</span>
        <button class="btn-small" id="reminderCheckBtn">Check now</button>`;
      document.getElementById("reminderCheckBtn")?.addEventListener("click", () => openCheckListingsModal());
    } else {
      checkReminderBanner.style.display = "none";
    }
  }

  // ── Build unified card list ───────────────────────────────
  const allCards = [
    ...[...pending_review_queue].reverse().map(item => ({
      type: "review",
      item: item,
      vehicle: item.vehicle,
      status: item.classified ? "ready" : "classifying",
    })),
    ...[...queue].reverse().map(job => ({
      type: "job",
      item: job,
      vehicle: job.vehicle,
      status: job.status,
    })),
  ];

  if (allCards.length === 0) {
    if (queueEmpty) queueEmpty.style.display = "block";
    jobList.innerHTML = "";
  } else {
    if (queueEmpty) queueEmpty.style.display = "none";
    jobList.innerHTML = allCards.map(card => renderUnifiedCard(card)).join("");
    attachCardHandlers();
  }

  // ── Stats ─────────────────────────────────────────────────
  updateDashboardStats(queue);
  recentAdsLoadCount++;
  if (recentAdsLoadCount === 1 || recentAdsLoadCount % 10 === 0) {
    loadRecentAds();
  }
}

function vehicleTitle(v) {
  if (v.title) {
    return v.title
      .replace(/^\s*(new|used|certified|pre-?owned)\s+/i, '')
      .replace(/\s+in\s+[^,]+,\s*[A-Za-z]{2}\b.*$/i, '')  // strip " in City, ST" location suffix
      .trim();
  }
  return [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
}

function renderUnifiedCard(card) {
  const v = card.vehicle;
  const title = vehicleTitle(v);
  const meta = [v.mileage, v.vin ? `VIN: ${v.vin}` : null]
    .filter(Boolean).join(" · ");

  // Cars.com scrape came back incomplete (e.g. Cloudflare interstitial) —
  // surface a retry so the user can re-import without starting over.
  let scrapeWarning = "";
  if (v.scrape_incomplete && card.type === "review") {
    scrapeWarning = `
      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:6px;
                  padding:8px 10px;margin-top:6px;font-size:11px;color:#92400e">
        ⚠️ Some info couldn't be loaded (${v.scrape_incomplete_reason || "incomplete data"}).
        <button class="retry-import-btn" data-queue-item-id="${card.item?.queue_item_id || ""}"
                style="background:none;border:none;color:#1a56db;font-weight:700;
                       cursor:pointer;text-decoration:underline;padding:0;margin-left:4px">
          Retry Import
        </button>
      </div>`;
  }

  let badgeClass = "badge-waiting";
  let badgeText = "Waiting";
  let cardClass = "job-card";
  let actionBtn = "";
  let progressBar = "";

  if (card.type === "review") {
    if (card.status === "classifying") {
      badgeClass = "badge-classifying";
      badgeText = "🔍 Classifying";
      cardClass = "job-card job-card-classifying";
      actionBtn = `<button class="btn-generate classifying" disabled>
                     🔍 Classifying photos...
                   </button>`;
    } else {
      // Ready to generate
      badgeClass = "badge-waiting";
      badgeText = "Ready";
      cardClass = "job-card job-card-ready";
      actionBtn = `<button class="btn-generate generate-btn"
                            data-type="review"
                            data-vin="${v.vin || ""}"
                            data-model="${v.model || ""}"
                            data-queue-item-id="${card.item.queue_item_id || ""}">
                     Generate Ad →
                   </button>`;
    }
  } else {
    // Generation job
    const job = card.item;
    if (job.status === "waiting" || job.status === "generating") {
      badgeClass = "badge-generating";
      badgeText = job.status === "generating" ? "Generating" : "Waiting";
      cardClass = "job-card job-card-generating";
      progressBar = `<div class="progress-wrap">
                       <div class="progress-bar" style="width:${job.progress || 0}%"></div>
                     </div>
                     <div class="job-label">${job.label || ""}</div>`;
    } else if (job.status === "completed") {
      badgeClass = "badge-done";
      badgeText = "Done ✓";
      cardClass = "job-card job-card-done";
      progressBar = `<div class="progress-wrap">
                       <div class="progress-bar done" style="width:100%"></div>
                     </div>`;
      // Send video shows on VIDEO jobs only (not photos-only). When the video has
      // been deleted by the 90-day lifecycle, show a disabled "Video expired" chip.
      const isVideoJob = job.video_type !== "photos";
      const sendVideoBtn = !isVideoJob ? ""
        : job.video_expired
          ? `<span class="btn-small" style="background:#e5e7eb;color:#6b7280;cursor:default">Video expired</span>`
          : `<button class='btn-small send-video-btn'
                             data-job-id='${job.id}'
                             style='background:#0ea5e9;font-size:11px'>📤 Send video</button>`;
      actionBtn = `<div class="job-actions">
                     ${job.result_url
          ? `<button class="btn-small view-ad-btn" data-job-id="${job.id}">▶ View Ad</button>`
          : ""}
                     <button class="btn-small post-marketplace-btn"
                             data-job-id="${job.id}"
                             style="background:#1877f2">
                       🏪 Marketplace
                     </button>
                     <button class='btn-small post-fb-post-btn'
                             data-job-id='${job.id}'
                             style='background:#4267B2;font-size:11px'>📘 FB Post</button>
                     <button class='btn-small post-groups-btn'
                             data-job-id='${job.id}'
                             style='background:#1b4332;font-size:11px'>👥 Groups</button>
                     ${job.result_url
          ? `<button class='btn-small post-reel-btn'
                             data-job-id='${job.id}'
                             style='background:#833AB4;font-size:11px'>🎬 Reel</button>`
          : ""}
                     ${sendVideoBtn}
                   </div>`;
    } else if (job.status === "failed") {
      badgeClass = "badge-failed";
      badgeText = "Failed";
      cardClass = "job-card job-card-failed";
      if (job.error === "TRIAL_VIDEO_LIMIT" || job.error === "TRIAL_EXPIRED") {
        // Trial limit hit — show an upgrade prompt instead of a generic error
        actionBtn = `<div style="
            background:#fffbeb;
            border:1px solid #fde68a;
            border-radius:8px;
            padding:10px 12px;
            margin-top:8px;
            text-align:center;
          ">
            <div style="font-size:13px;font-weight:700;color:#92400e;margin-bottom:6px">
              ${job.error === "TRIAL_VIDEO_LIMIT"
                ? "🎬 You've used all 5 free videos"
                : "⏰ Your free trial has ended"}
            </div>
            <div style="font-size:12px;color:#6b7280;margin-bottom:10px">
              Upgrade to continue generating unlimited video ads
            </div>
            <button class="btn-primary upgrade-from-card-btn" style="width:100%;font-size:12px">
              Upgrade Account →
            </button>
          </div>
          <button class="btn-small remove-failed-btn"
                  data-job-id="${job.id}"
                  style="margin-top:6px;background:#6b7280">Remove</button>`;
      } else {
        actionBtn = `<div class="job-label" style="color:#dc2626;font-size:11px;margin-top:4px">
                       ${getFriendlyError(job.error)}
                     </div>
                     <button class="btn-small remove-failed-btn"
                             data-job-id="${job.id}"
                             style="margin-top:6px;background:#6b7280">Remove</button>`;
      }
    }
  }

  return `
    <div class="${cardClass}"
         data-vin="${v.vin || ""}"
         data-model="${v.model || ""}"
         data-type="${card.type}"
         data-job-id="${card.type === 'job' ? card.item.id : ''}"
         data-queue-item-id="${card.type === 'review' ? (card.item.queue_item_id || '') : ''}">
      <div class="job-top">
        <div class="job-title">${title || "Unknown Vehicle"}</div>
        <span class="badge ${badgeClass}">${badgeText}</span>
        <button class="clear-card-btn" title="Remove">×</button>
      </div>
      ${meta ? `<div class="job-meta">${meta}</div>` : ""}
      ${v.price ? `<div class="job-price">${v.price}</div>` : ""}
      ${scrapeWarning}
      ${progressBar}
      ${actionBtn}
    </div>`;
}

function buildFbPostCaption(v) {
  const year = v.year || "";
  const make = v.make || "";
  const model = v.model || "";
  const trim = v.trim ? ` ${v.trim}` : "";
  const price = v.price ? `\n💰 ${v.price}` : "";
  const mileage = v.mileage ? `\n📍 ${v.mileage} miles` : "";
  const vin = v.vin ? `\nVIN: ${v.vin}` : "";
  return `🚗 ${year} ${make} ${model}${trim}${price}${mileage}${vin}\n\nContact us today to learn more!`;
}

function attachCardHandlers(allCards) {

  // Post to FB is handled by the delegated #jobList click handler using fbGeneratingJobs set.
  // No per-button listener needed here — renderUnifiedCard checks fbGeneratingJobs on each render.

  // Remove failed job
  document.querySelectorAll(".remove-failed-btn").forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const jobId = btn.dataset.jobId;
      const { queue = [] } = await chrome.storage.local.get("queue");
      await chrome.storage.local.set({
        queue: queue.filter(j => j.id !== jobId)
      });
      renderQueue();
    });
  });

  // Click card to edit photos
  document.querySelectorAll(".job-card[data-type='review']").forEach(card => {
    card.addEventListener("click", async (e) => {
      if (e.target.tagName === "BUTTON" || e.target.tagName === "A") return;

      const vin = card.dataset.vin;
      const queueItemId = card.dataset.queueItemId;

      const { pending_review_queue = [] } =
        await chrome.storage.local.get("pending_review_queue");

      const item = pending_review_queue.find(i =>
        (queueItemId && i.queue_item_id === queueItemId) ||
        (vin && i.vehicle.vin === vin)
      );

      if (item) showReviewScreen(item);
    });
  });
}

async function showGenerateModal(vehicle) {
  modalVehicle = vehicle;
  modalVehicleTitle.textContent = vehicleTitle(vehicle);

  // Reset to step 1 — note: modalQueueItemId is set by the caller before showGenerateModal
  modalSelectedOutroId = null;
  [modalStep1, modalStep2, modalStep3, modalStep4, modalStepOutro]
    .forEach(s => s.style.display = "none");
  modalStep1.style.display = "block";
  generateModal.style.display = "flex";

}

closeModal?.addEventListener("click", () => {
  generateModal.style.display = "none";
});

// Step 1 — choose type
document.querySelectorAll(".modal-option").forEach(btn => {
  btn.addEventListener("click", async () => {
    modalSelectedType = btn.dataset.type;

    if (modalSelectedType === "photos") {
      generateModal.style.display = "none";
      generateAdWithOptions("photos", "family", null);
    } else if (modalSelectedType === "with_outro") {
      // Outro (your-face) is an Elite feature. Trial users get it during the
      // trial; paid Pro users see an upsell. Elite/Dealership pass through.
      const { user } = await chrome.storage.local.get("user");
      const isTrialUser = user?.subscription_status === "trial";
      const hasElite    = user?.purchased_plan === "elite" || user?.purchased_plan === "dealership";
      if (!isTrialUser && !hasElite) {
        showOutroUpsellModal();
        return;
      }
      modalStep1.style.display = "none";
      modalStepOutro.style.display = "block";
      loadOutroStep();
    } else {
      // slideshow — go straight to theme selection
      modalStep1.style.display = "none";
      modalStep2.style.display = "block";
    }
  });
});

async function loadSavedScripts() {
  const { token } = await chrome.storage.local.get('token');
  if (!token) return [];
  try {
    const resp = await apiFetch(`${API_BASE}/saved-scripts/?content_type=video`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    savedScripts = data.scripts || [];
    return savedScripts;
  } catch (err) {
    console.error('Could not load saved scripts:', err);
    return [];
  }
}

function renderSavedScriptsList() {
  const section  = document.getElementById('savedScriptsSection');
  const listEl   = document.getElementById('savedScriptsList');
  const inputSec = document.getElementById('promptInputSection');
  if (!section || !listEl) return;

  if (savedScripts.length === 0) {
    section.style.display  = 'none';
    return;
  }

  section.style.display  = 'block';

  listEl.innerHTML = savedScripts.map(s => `
    <div class='saved-script-option' data-script-id='${s.id}'>
      <div style='flex:1;min-width:0'>
        <div class='saved-script-name'>${s.name}</div>
        <div class='saved-script-meta'>Used ${s.use_count} times</div>
      </div>
      <button class='saved-script-delete' data-delete-id='${s.id}' title='Delete'>✕</button>
    </div>
  `).join('');

  listEl.querySelectorAll('.saved-script-option').forEach(option => {
    option.addEventListener('click', async (e) => {
      if (e.target.closest('.saved-script-delete')) return;
      const scriptId = parseInt(option.dataset.scriptId);
      const script   = savedScripts.find(s => s.id === scriptId);
      if (!script) return;

      listEl.querySelectorAll('.saved-script-option').forEach(o => o.classList.remove('selected'));
      option.classList.add('selected');
      selectedSavedScript = script;

      section.style.display  = 'none';
      inputSec.style.display = 'block';
      const promptInput = document.getElementById('customPrompt');
      if (promptInput) { promptInput.value = script.prompt_text; promptInput.focus(); }

      const { token } = await chrome.storage.local.get('token');
      apiFetch(`${API_BASE}/saved-scripts/${scriptId}/use`, {
        method: 'POST', headers: { 'Authorization': `Bearer ${token}` }
      }).catch(() => {});
    });
  });

  listEl.querySelectorAll('.saved-script-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const scriptId = parseInt(btn.dataset.deleteId);
      const { token } = await chrome.storage.local.get('token');
      try {
        await apiFetch(`${API_BASE}/saved-scripts/${scriptId}`, {
          method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` }
        });
        savedScripts = savedScripts.filter(s => s.id !== scriptId);
        renderSavedScriptsList();
      } catch (err) { console.error('Delete failed:', err); }
    });
  });
}

// Step 2 — choose theme
document.querySelectorAll(".theme-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    modalSelectedTheme = btn.dataset.theme;
    document.querySelectorAll(".theme-btn").forEach(b => b.classList.remove("selected"));
    btn.classList.add("selected");

    if (modalSelectedTheme === "custom") {
      modalStep2.style.display = "none";
      selectedSavedScript    = null;
      currentGeneratedPrompt = null;
      document.getElementById('customPrompt').value = '';
      document.getElementById('promptInputSection').style.display = 'none';
      loadSavedScripts().then(renderSavedScriptsList);
      modalStep3.style.display = "block";
    } else {
      generateModal.style.display = "none";
      generateAdWithOptions(modalSelectedType, modalSelectedTheme, null);
    }
  });
});

// Back buttons
document.getElementById("backToStep1")?.addEventListener("click", () => {
  modalStep2.style.display = "none";
  modalStep1.style.display = "block";
});

document.getElementById("backFromOutroStep")?.addEventListener("click", () => {
  modalStepOutro.style.display = "none";
  modalStep1.style.display = "block";
});

document.getElementById("outroConfirmBtn")?.addEventListener("click", () => {
  modalStepOutro.style.display = "none";
  modalStep2.style.display = "block";
});

async function loadOutroStep() {
  const list = document.getElementById("outroSelectList");
  const confirmBtn = document.getElementById("outroConfirmBtn");
  modalSelectedOutroId = null;
  confirmBtn.style.display = "none";
  list.innerHTML = `<p style="color:#6b7280;font-size:13px;text-align:center;padding:12px">Loading...</p>`;

  const { token } = await chrome.storage.local.get("token");
  try {
    const resp = await apiFetch(`${API_BASE}/outros/`, {
      headers: { "Authorization": `Bearer ${token}` },
    });
    if (!resp.ok) throw new Error("Failed to load outros");
    const outros = await resp.json();

    if (outros.length === 0) {
      list.innerHTML = `
        <div style="text-align:center;padding:16px">
          <p style="color:#6b7280;font-size:13px;margin-bottom:10px">
            No outro videos saved yet.
          </p>
          <button class="btn-secondary" id="outroGoToSettings">Add one in Settings →</button>
        </div>`;
      document.getElementById("outroGoToSettings")?.addEventListener("click", () => {
        generateModal.style.display = "none";
        showSettingsScreen();
      });
      return;
    }

    list.innerHTML = outros.map(o => `
      <div class="outro-option" data-id="${o.id}">
        <span class="outro-option-name">${o.name}</span>
        <span class="outro-check">✓</span>
      </div>`).join("");

    list.querySelectorAll(".outro-option").forEach(el => {
      el.addEventListener("click", () => {
        list.querySelectorAll(".outro-option").forEach(e => e.classList.remove("selected"));
        el.classList.add("selected");
        modalSelectedOutroId = parseInt(el.dataset.id);
        confirmBtn.style.display = "block";
      });
    });

  } catch (err) {
    if (err.message === "session_expired") return;
    list.innerHTML = `<p style="color:#dc2626;font-size:13px;text-align:center">Failed to load. Please try again.</p>`;
  }
}

document.getElementById("backToStep2")?.addEventListener("click", () => {
  modalStep3.style.display = "none";
  modalStep2.style.display = "block";
});

document.getElementById("backToStep3")?.addEventListener("click", () => {
  modalStep4.style.display = "none";
  document.getElementById('promptInputSection').style.display = 'none';
  modalStep3.style.display = "block";
});

document.getElementById('writeNewPromptBtn')?.addEventListener('click', () => {
  selectedSavedScript = null;
  document.getElementById('customPrompt').value = '';
  document.getElementById('promptInputSection').style.display = 'block';
  document.getElementById('customPrompt').focus();
});

// Step 3 — preview custom script
document.getElementById("previewScriptBtn")?.addEventListener("click", async () => {
  const prompt = document.getElementById("customPrompt")?.value.trim();
  if (!prompt) return;

  currentGeneratedPrompt = prompt;

  const btn = document.getElementById("previewScriptBtn");
  btn.textContent = "Generating script...";
  btn.disabled = true;

  try {
    const { token } = await chrome.storage.local.get("token");
    const v = modalVehicle;
    const vehicleInfo = [v.year, v.make, v.model, v.trim].filter(Boolean).join(" ");

    const resp = await apiFetch(`${API_BASE}/listings/generate-script`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
      body: JSON.stringify({
        vehicle_info: vehicleInfo,
        custom_prompt: prompt,
        language: userLanguage,
      }),
    });

    if (!resp.ok) throw new Error("Failed");
    const data = await resp.json();

    document.getElementById("scriptPreview").value = data.script;
    document.getElementById("saveScriptNameInput").value = '';
    document.getElementById("saveScriptSuccess").style.display = 'none';
    const saveBtn = document.getElementById("saveScriptBtn");
    saveBtn.textContent = 'Save';
    saveBtn.disabled = false;

    modalStep3.style.display = "none";
    modalStep4.style.display = "block";
  } catch (err) {
    alert("Failed to generate script. Please try again.");
  } finally {
    btn.textContent = "Preview Script →";
    btn.disabled = false;
  }
});

// Step 4 — save prompt
document.getElementById('saveScriptBtn')?.addEventListener('click', async () => {
  const name   = document.getElementById('saveScriptNameInput')?.value.trim();
  const prompt = currentGeneratedPrompt;
  if (!name) { document.getElementById('saveScriptNameInput')?.focus(); return; }
  if (!prompt) return;

  const saveBtn = document.getElementById('saveScriptBtn');
  saveBtn.textContent = 'Saving...';
  saveBtn.disabled    = true;

  try {
    const { token } = await chrome.storage.local.get('token');
    const resp = await apiFetch(`${API_BASE}/saved-scripts/`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ name, prompt_text: prompt, content_type: 'video' }),
    });
    if (!resp.ok) {
      const err = await resp.json();
      throw new Error(err.detail || 'Save failed');
    }
    const saved = await resp.json();
    savedScripts.push(saved);
    document.getElementById('saveScriptSuccess').style.display = 'block';
    saveBtn.textContent = '✓ Saved';
    setTimeout(() => { saveBtn.textContent = 'Save'; saveBtn.disabled = false; }, 2000);
  } catch (err) {
    alert(err.message || 'Failed to save. Please try again.');
    saveBtn.textContent = 'Save';
    saveBtn.disabled    = false;
  }
});

// Step 4 — confirm and generate
document.getElementById("confirmGenerateBtn")?.addEventListener("click", () => {
  const script = document.getElementById("scriptPreview")?.value;
  generateModal.style.display = "none";
  generateAdWithOptions(modalSelectedType, "custom", script);
});

async function generateAdWithOptions(videoType, theme, customScript) {
  // Capture all globals immediately — they can be overwritten if the user
  // clicks another card before this async function finishes awaiting.
  const capturedVehicle = reviewVehicle;
  const capturedPhotos = reviewPhotos;
  const capturedQueueItemId = modalQueueItemId;
  const capturedOutroId = modalSelectedOutroId;

  if (!capturedVehicle) return;

  const allPhotos = [
    ...(capturedPhotos.exterior || []),
    ...(capturedPhotos.interior || []),
    ...(capturedPhotos.additional || []),
  ];

  if (allPhotos.length === 0) {
    alert("No photos selected. Please click the vehicle card to review photos first.");
    return;
  }

  const vehicle = {
    ...capturedVehicle,
    photos_for_video: allPhotos,
    photos_exterior: capturedPhotos.exterior || [],
    photos_interior: capturedPhotos.interior || [],
  };

  await chrome.runtime.sendMessage({
    type: "QUEUE_REVIEWED",
    vehicle: vehicle,
    video_type: videoType,
    theme: theme,
    custom_script: customScript || null,
    outro_video_id: videoType === "with_outro" ? capturedOutroId : null,
    photos_only: videoType === "photos",
    language: userLanguage,
  });

  // Remove this specific car from the pending review queue.
  // Use queue_item_id (exact) so same-model cars don't remove each other.
  const { pending_review_queue: rawQueue = [] } =
    await chrome.storage.local.get("pending_review_queue");

  const updatedQueue = rawQueue.filter(item =>
    capturedQueueItemId
      ? item.queue_item_id !== capturedQueueItemId
      : capturedVehicle.vin
        ? item.vehicle?.vin !== capturedVehicle.vin
        : !(item.vehicle?.model === capturedVehicle.model && item.vehicle?.year === capturedVehicle.year)
  );

  await chrome.storage.local.set({ pending_review_queue: updatedQueue });
  chrome.action.setBadgeText({ text: updatedQueue.length > 0 ? String(updatedQueue.length) : "" });

  renderQueue();
  if (queueInterval) clearInterval(queueInterval);
  queueInterval = setInterval(renderQueue, 2000);
}

document.getElementById("toggleRecentBtn")?.addEventListener("click", () => {
  const btn = document.getElementById("toggleRecentBtn");
  const panel = document.getElementById("recentAds");
  if (panel.style.display === "none") {
    panel.style.display = "block";
    btn.textContent = "Hide";
    loadRecentAds();
  } else {
    panel.style.display = "none";
    btn.textContent = "Show";
  }
});



function getFriendlyError(error) {
  if (!error) return "Something went wrong. Please try again.";
  if (error.includes("Shotstack") && error.includes("credits"))
    return "⚠️ Video generation limit reached. Please contact support or upgrade your plan.";
  if (error.includes("401") || error.includes("Unauthorized"))
    return "⚠️ Session expired. Please sign out and sign back in.";
  if (error.includes("NHTSA") || error.includes("VIN"))
    return "⚠️ Could not decode VIN. The video may still generate with limited info.";
  if (error.includes("ElevenLabs"))
    return "⚠️ Voice generation failed. Check your ElevenLabs voice ID in Settings.";
  if (error.includes("HeyGen"))
    return "⚠️ Avatar generation failed. Check your HeyGen avatar ID in Settings.";
  if (error.includes("timeout") || error.includes("timed out"))
    return "⚠️ Generation timed out. Please try again.";
  return "⚠️ Generation failed. Please try again or contact support.";
}

function renderJobCard(job) {
  const v = job.vehicle;
  const title = vehicleTitle(v);
  const meta = [v.mileage, v.vin ? `VIN: ${v.vin}` : null]
    .filter(Boolean).join(" · ");

  let badgeClass = "badge-waiting";
  let badgeText = "Waiting";
  if (job.status === "generating") { badgeClass = "badge-generating"; badgeText = "Generating"; }
  if (job.status === "completed") { badgeClass = "badge-done"; badgeText = "Done ✓"; }
  if (job.status === "failed") { badgeClass = "badge-failed"; badgeText = "Failed"; }

  const progressBarClass = job.status === "completed" ? "done" :
    job.status === "failed" ? "failed" : "";

  const actionsHtml = job.status === "completed"
    ? `<div class="job-actions" style="display:flex;gap:6px;margin-top:6px">
       ${job.result_url
      ? `<a href="${job.result_url}" target="_blank" class="btn-small">▶ View Ad</a>`
      : `<span class="job-label" style="color:#6b7280">Fetching video...</span>`
    }
       <button class="btn-small post-fb-from-queue" 
               data-job-id="${job.id}"
               style="background:#1877f2">
         📘 Post to FB
       </button>
     </div>`
    : job.status === "failed" && job.error
      ? `<div class="job-label" style="color:#dc2626;margin-top:4px">
       ${getFriendlyError(job.error)}
     </div>
     <button class="btn-small retry-btn" data-job-id="${job.id}"
             style="margin-top:6px;background:#6b7280">
       Remove
     </button>`
      : "";

  return `
    <div class="job-card" data-job-id="${job.id}" style="cursor:pointer">
      <div class="job-top">
        <div class="job-title job-title-link">${title || "Unknown Vehicle"}</div>
        <span class="badge ${badgeClass}">${badgeText}</span>
      </div>
      ${meta ? `<div class="job-meta">${meta}</div>` : ""}
      ${v.price ? `<div class="job-price">${v.price}</div>` : ""}
      <div class="progress-wrap">
        <div class="progress-bar ${progressBarClass}"
             style="width: ${job.progress || 0}%"></div>
      </div>
      <div class="job-label">${job.label || ""}</div>
      ${actionsHtml}
    </div>
  `;
}

// ── Review screen ─────────────────────────────────────────────

// Track user's selected photos for video

async function checkPendingReview() {
  const { pending_review } = await chrome.storage.local.get("pending_review");
  if (!pending_review) return false;

  // Check if review is stale (older than 2 hours and still unclassified)
  const age = Date.now() - new Date(pending_review.added_at).getTime();
  const isStale = age > 2 * 60 * 60 * 1000 && !pending_review.classified;

  if (isStale) {
    // Show a warning notification in the dashboard
    await chrome.storage.local.set({
      stale_review_notice: `Some vehicles from your previous session need to be re-imported. Please import them again from your inventory.`
    });
    await chrome.storage.local.remove("pending_review");
    chrome.action.setBadgeText({ text: "" });
    return false;
  }

  showReviewScreen(pending_review);
  return true;
}

function buildReviewPhotos(classified, photosAll, blockedPhotos = [], explicitOther = []) {
  const explicitOtherSet = new Set(explicitOther);
  const photos = {
    exterior: classified.exterior || [],
    interior: classified.interior || [],
    additional: classified.additional || [],
    other: classified.other || [],
  };

  // Merge all unclassified photos from photos_all into other
  const allClassifiedUrls = new Set([
    ...photos.exterior,
    ...photos.interior,
    ...photos.additional,
    ...photos.other,
  ]);
  const unclassified = (photosAll || [])
    .filter(url => !allClassifiedUrls.has(url));
  photos.other = [...photos.other, ...unclassified];

  // Deduplicate across all sections
  const seenUrls = new Set();
  ['exterior', 'interior', 'additional', 'other'].forEach(section => {
    photos[section] = (photos[section] || []).filter(url => {
      if (seenUrls.has(url)) return false;
      seenUrls.add(url);
      return true;
    });
  });

  // Hard-cap the marketplace set (exterior + interior + additional) at 20 —
  // FB's max. Priority: exterior → interior → additional; anything over budget
  // (even excess exterior/interior) goes back to "other". This guarantees the
  // total is never > 20 regardless of how the buckets are distributed.
  const CAP = 20;
  let budget = CAP;
  const capSection = (name) => {
    const arr = photos[name] || [];
    const keep = arr.slice(0, Math.max(0, budget));
    photos[name] = keep;
    budget -= keep.length;
    return arr.slice(keep.length);   // overflow
  };
  const extOverflow = capSection('exterior');
  const intOverflow = capSection('interior');
  const addOverflow = capSection('additional');
  photos.other = [...extOverflow, ...intOverflow, ...addOverflow, ...photos.other];

  // Auto-fill additional from other when total is under 20
  const currentTotal = photos.exterior.length + photos.interior.length + photos.additional.length;
  const needed = Math.max(0, CAP - currentTotal);

  if (needed > 0) {
    const candidates = photos.other.filter(url => {
      const filename = url.split('/').pop().toLowerCase();
      const lower = url.toLowerCase();
      // Never auto-fill photos Claude explicitly said are "other"
      if (explicitOtherSet.has(url)) return false;
      if (filename.endsWith('.png')) return false;
      const junkPatterns = ['showme', 'carfax', 'valuebadge', 'videoplayer'];
      if (junkPatterns.some(p => lower.includes(p))) return false;
      return true;
    });

    const toAdd = candidates.slice(0, needed);
    photos.additional = [...photos.additional, ...toAdd];
    const addedSet = new Set(toAdd);
    photos.other = photos.other.filter(u => !addedSet.has(u));
  }

  return photos;
}

let activeJobInterval = null;

async function pollActiveJob() {
  if (activeJobPolling) return;
  activeJobPolling = true;

  // Clear any existing interval
  if (activeJobInterval) {
    clearInterval(activeJobInterval);
    activeJobInterval = null;
  }

  activeJobInterval = setInterval(async () => {
    // Declare FIRST before any usage
    const { queue = [], current_generating_vin } =
      await chrome.storage.local.get(["queue", "current_generating_vin"]);

    const currentLatestJob = current_generating_vin
      ? queue.find(j => j.vehicle?.vin === current_generating_vin) || queue[queue.length - 1]
      : queue[queue.length - 1];

    // Now safe to use
    if (!currentLatestJob) return;

    const statusEl = document.getElementById("activeJobStatus");
    const labelEl = document.getElementById("activeJobLabel");
    const barEl = document.getElementById("activeJobBar");

    if (!statusEl) return;

    statusEl.style.display = "block";
    labelEl.textContent = currentLatestJob.label || "Processing...";
    barEl.style.width = (currentLatestJob.progress || 0) + "%";

    if (currentLatestJob.status === "completed") {
      clearInterval(activeJobInterval);
      activeJobInterval = null;
      activeJobPolling = false;

      const completedRecently = currentLatestJob.added_at &&
        (Date.now() - new Date(currentLatestJob.added_at).getTime()) < 3600000;

      statusEl.querySelectorAll("a, .injected-view-btn").forEach(el => el.remove());

      if (currentLatestJob.result_url && completedRecently) {
        labelEl.textContent = "✓ Ad ready!";
        barEl.classList.add("done");

        const viewBtn = document.createElement("button");
        viewBtn.className = "btn-small injected-view-btn";
        viewBtn.textContent = "▶ View Ad";
        viewBtn.style.marginTop = "8px";
        viewBtn.style.marginRight = "6px";
        viewBtn.style.display = "inline-block";
        viewBtn.addEventListener("click", () => openViewAd(currentLatestJob));
        statusEl.appendChild(viewBtn);

        if (currentLatestJob.video_type !== "photos" && !currentLatestJob.video_expired) {
          const sendBtn = document.createElement("button");
          sendBtn.className = "btn-small injected-view-btn";
          sendBtn.textContent = "📤 Send video";
          sendBtn.style.marginTop = "8px";
          sendBtn.style.display = "inline-block";
          sendBtn.style.background = "#0ea5e9";
          sendBtn.addEventListener("click", () => {
            try { chrome.permissions.request({ permissions: ['notifications'] }); } catch (_) {}
            openSendVideoModal(currentLatestJob);
          });
          statusEl.appendChild(sendBtn);
        }
      } else {
        statusEl.style.display = "none";
      }
      return;
    }

    if (currentLatestJob.status === "failed") {
      clearInterval(activeJobInterval);
      activeJobInterval = null;
      activeJobPolling = false;
      labelEl.textContent = `Failed: ${currentLatestJob.error || "Unknown error"}`;
      labelEl.style.color = "#dc2626";
      barEl.classList.add("failed");
      return;
    }

    // Still running — check if we left the review screen
    if (reviewScreen.style.display === "none") {
      clearInterval(activeJobInterval);
      activeJobInterval = null;
      activeJobPolling = false;
    }

  }, 3000);
}


function showReviewScreen(pendingReview) {
  // Kill any running poll interval
  if (activeJobInterval) {
    clearInterval(activeJobInterval);
    activeJobInterval = null;
  }
  activeJobPolling = false;
  // Reset state completely
  reviewPhotos = { exterior: [], interior: [], additional: [], other: [] };
  reviewVehicle = null;
  activeJobPolling = false;  // reset polling flag

  // Clear Ad ready banner
  const statusEl = document.getElementById("activeJobStatus");
  if (statusEl) {
    statusEl.style.display = "none";
    statusEl.querySelectorAll("a").forEach(el => el.remove());
  }
  const labelEl = document.getElementById("activeJobLabel");
  if (labelEl) labelEl.textContent = "";
  const barEl = document.getElementById("activeJobBar");
  if (barEl) {
    barEl.style.width = "0%";
    barEl.classList.remove("done", "failed");
  }

  // ... rest of function unchanged

  // Clean up injected buttons
  document.querySelectorAll(".btn-primary[href], .injected-view-btn").forEach(el => el.remove());
  if (generateBtn?.id) generateBtn.style.display = "block";

  if (queueInterval) {
    clearInterval(queueInterval);
    queueInterval = null;
  }
  const v = pendingReview.vehicle;
  reviewVehicle = v;

  reviewTitle.textContent = vehicleTitle(v) || "Unknown Vehicle";
  reviewMeta.textContent = [
    v.vin ? `VIN: ${v.vin}` : null,
    v.price ? v.price : null,
    v.mileage ? v.mileage : null,
  ].filter(Boolean).join(" · ");

  if (pendingReview.classified) {
    reviewStatus.style.display = "none";

    if (pendingReview.review_photos) {
      // Restore user's saved edits
      reviewPhotos = pendingReview.review_photos;
    } else {
      // Build fresh from classification
      reviewPhotos = buildReviewPhotos(
        pendingReview.classified,
        pendingReview.photos_all || pendingReview.vehicle.photos,
        pendingReview.blocked_photos || [],
        pendingReview.explicit_other || []
      );
    }

    renderPhotoSections();
    if (generateBtn?.id) generateBtn.disabled = false;
    if (facebookBtn?.id) facebookBtn.disabled = false;
    if (generateBtn?.id) generateBtn.textContent = "Generate Ad →";
  }
  else {
    reviewStatus.textContent = "🔍 Classifying photos...";
    reviewStatus.style.display = "block";
    if (generateBtn?.id) generateBtn.disabled = true;
    if (generateBtn?.id) generateBtn.textContent = "Classifying...";
    // Poll until classification is done
    pollClassification();
  }

  showScreen(reviewScreen);

  if (pendingReview.view_only && pendingReview.review_photos) {
    // Populate reviewPhotos so facebookBtn can use it
    reviewPhotos = pendingReview.review_photos;
  }

  if (pendingReview.view_only && pendingReview.completed_job?.result_url) {
    // Don't try to manipulate generateBtn DOM — just skip
  } else {
    document.querySelectorAll(".btn-primary[href]").forEach(el => el.remove());
  }
  pollActiveJob();
  // Queue preview mode — promote to active pending on generate
  if (pendingReview.queue_preview) {
    if (generateBtn?.id) generateBtn.textContent = "Start Review →";
    if (generateBtn?.id) generateBtn.disabled = false;

    // Override generate button to promote this car
    const newGenerateBtn = generateBtn.cloneNode(true);
    generateBtn.parentNode.replaceChild(newGenerateBtn, generateBtn);
    newGenerateBtn.addEventListener("click", async () => {
      const { pending_review_queue = [], pending_review } =
        await chrome.storage.local.get(["pending_review_queue", "pending_review"]);

      // Remove selected from queue
      const newQueue = [...pending_review_queue];
      newQueue.splice(pendingReview.queue_index, 1);

      // If there's a current pending_review, put it back at front
      if (pending_review && !pending_review.view_only) {
        newQueue.unshift(pending_review);
      }

      await chrome.storage.local.set({
        pending_review: { ...pendingReview, queue_preview: false },
        pending_review_queue: newQueue,
      });

      // Re-run classification for this vehicle
      chrome.runtime.sendMessage({
        type: "CLASSIFY_PENDING",
        vehicle: pendingReview.vehicle,
      });

      // Reload the review screen as active
      showReviewScreen({ ...pendingReview, queue_preview: false });
    });
  }
}

async function pollClassification() {
  const startTime = Date.now();
  const TIMEOUT_MS = 3 * 60 * 1000;

  // Store the vehicle we're currently reviewing
  const vehicleVin = reviewVehicle?.vin;
  const vehicleModel = reviewVehicle?.model;

  const interval = setInterval(async () => {
    if (Date.now() - startTime > TIMEOUT_MS) {
      clearInterval(interval);
      // ... existing timeout handling unchanged
      return;
    }

    // Check pending_review for classification result
    const { pending_review, pending_review_queue = [] } =
      await chrome.storage.local.get(["pending_review", "pending_review_queue"]);

    // Find classification result — check both pending_review and queue
    let classified = null;
    let explicitOther = [];
    let blockedPhotos = [];
    let photosAll = [];

    if (pending_review?.classified && (
      pending_review.vehicle?.vin === vehicleVin ||
      pending_review.vehicle?.model === vehicleModel
    )) {
      classified = pending_review.classified;
      explicitOther = pending_review.explicit_other || [];
      blockedPhotos = pending_review.blocked_photos || [];
      photosAll = pending_review.photos_all || reviewVehicle?.photos || [];
    } else {
      // Check queue items
      const queueItem = pending_review_queue.find(item =>
        (vehicleVin && item.vehicle?.vin === vehicleVin) ||
        item.vehicle?.model === vehicleModel
      );
      if (queueItem?.classified) {
        classified = queueItem.classified;
        explicitOther = queueItem.explicit_other || [];
        blockedPhotos = queueItem.blocked_photos || [];
        photosAll = queueItem.photos_all || reviewVehicle?.photos || [];
      }
    }

    if (classified) {
      clearInterval(interval);
      reviewStatus.style.display = "none";

      reviewPhotos = buildReviewPhotos(
        classified,
        photosAll,
        blockedPhotos,
        explicitOther,
      );

      await saveReviewPhotos();
      renderPhotoSections();
      updateFbBar();
      if (generateBtn?.id) generateBtn.disabled = false;
      if (generateBtn?.id) generateBtn.textContent = "Generate Ad →";
      if (facebookBtn?.id) facebookBtn.disabled = false;
    }
  }, 2000);
}

function startFbCountdown() {
  const banner = document.getElementById("fbCountdownBanner");
  const timerEl = document.getElementById("fbCountdownTimer");
  if (!banner || !timerEl) return;

  async function updateCountdown() {
    const { fb_posting_history = [], fb_post_queue = [] } =
      await chrome.storage.local.get(["fb_posting_history", "fb_post_queue"]);

    // Find the most recent post time
    const lastPostTime = fb_posting_history
      .map(h => new Date(h.timestamp).getTime())
      .sort((a, b) => b - a)[0];

    // Find next queued item's post_after time
    const nextQueuedItem = fb_post_queue
      .filter(j => j.status === "waiting")
      .sort((a, b) => new Date(a.post_after) - new Date(b.post_after))[0];

    if (!lastPostTime && !nextQueuedItem) {
      banner.style.display = "none";
      return;
    }

    // Calculate next safe post time
    const minGap = 7 * 60 * 1000;  // 7 minutes
    const nextSafe = nextQueuedItem
      ? new Date(nextQueuedItem.post_after).getTime()
      : (lastPostTime + minGap);

    const now = Date.now();
    const remaining = nextSafe - now;

    if (remaining <= 0) {
      // Ready to post
      banner.style.display = "flex";
      banner.style.background = "#dcfce7";
      banner.style.borderColor = "#86efac";
      banner.style.color = "#15803d";
      timerEl.textContent = "Ready to post! ✓";
      timerEl.style.color = "#15803d";
      return;
    }

    // Show countdown
    banner.style.display = "flex";
    banner.style.background = "#eff6ff";
    banner.style.borderColor = "#bfdbfe";
    banner.style.color = "#1e40af";
    timerEl.style.color = "#1a56db";

    const mins = Math.floor(remaining / 60000);
    const secs = Math.floor((remaining % 60000) / 1000);
    timerEl.textContent = `${mins}:${secs.toString().padStart(2, "0")}`;
  }

  // Update immediately then every second
  updateCountdown();
  setInterval(updateCountdown, 1000);
}

function updateFbBar() {
  const total = (reviewPhotos.exterior || []).length +
    (reviewPhotos.interior || []).length +
    (reviewPhotos.additional || []).length;
  // Note: "other/unclassified" intentionally excluded from FB count
  // since those are logos and junk the user needs to manually move or delete
  const pct = Math.min((total / 20) * 100, 100);
  const fill = document.getElementById("fbBarFill");
  const count = document.getElementById("fbCount");
  if (!fill || !count) return;
  fill.style.width = pct + "%";
  fill.classList.toggle("over", total > 20);
  count.textContent = `${total} / 20`;
  count.style.color = total > 20 ? "#dc2626" : "#374151";
}

async function saveReviewPhotos() {
  const { pending_review_queue = [] } =
    await chrome.storage.local.get("pending_review_queue");

  const idx = pending_review_queue.findIndex(item => {
    const vehicleVin = reviewVehicle?.vin;
    const itemVin    = item.vehicle?.vin;
    if (vehicleVin && itemVin) return itemVin === vehicleVin;
    // VIN unavailable on one side — less reliable model fallback
    console.warn('saveReviewPhotos: VIN missing, falling back to model match',
      { vehicleVin, itemVin, model: reviewVehicle?.model });
    return item.vehicle?.model === reviewVehicle?.model;
  });

  if (idx < 0) {
    console.error('saveReviewPhotos: no matching queue item found for vehicle', reviewVehicle);
    return;
  }

  pending_review_queue[idx].review_photos = reviewPhotos;
  await chrome.storage.local.set({ pending_review_queue });
}

function renderPhotoSections() {
  // Initialize additional if not exists

  if (!reviewPhotos.additional) reviewPhotos.additional = [];

  const sections = [
    { key: "exterior", label: "Exterior" },
    { key: "interior", label: "Interior" },
    { key: "additional", label: "Additional" },
    { key: "other", label: "Unclassified" },
  ];

  reviewSections.innerHTML = sections
    .filter(s => reviewPhotos[s.key] !== undefined)
    .map(s => `
    <div class="review-section">
      <div class="review-section-title">
        ${s.label} (${(reviewPhotos[s.key] || []).length})
      </div>
      <div class="photo-grid" data-section="${s.key}">
        ${(reviewPhotos[s.key] || []).map((url, i) => `
          <div class="photo-thumb" draggable="true"
               data-url="${url}" data-section="${s.key}" data-index="${i}">
            <img src="${url}" alt="" loading="lazy">
            <button class="remove-btn" 
                    data-url="${url}" 
                    data-section="${s.key}">×</button>
          </div>
        `).join("")}
        <div class="drop-zone" data-section="${s.key}">
          Drop here
        </div>
      </div>
    </div>
  `).join("");

  // Remove button handlers
  reviewSections.querySelectorAll(".remove-btn").forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const url = btn.dataset.url;
      const section = btn.dataset.section;
      reviewPhotos[section] = reviewPhotos[section].filter(u => u !== url);
      renderPhotoSections();
      updateFbBar();
      try { await saveReviewPhotos(); } catch (err) { console.error('saveReviewPhotos failed on remove:', err); }
    });
  });

  updateFbBar();
  initDragAndDrop();
}

function initDragAndDrop() {
  let dragSrc = null;

  // Drag start/end on thumbnails
  document.querySelectorAll(".photo-thumb").forEach(thumb => {
    thumb.addEventListener("dragstart", (e) => {
      dragSrc = thumb;
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => thumb.style.opacity = "0.4", 0);
    });

    thumb.addEventListener("dragend", () => {
      thumb.style.opacity = "1";
      dragSrc = null;
      document.querySelectorAll(".drop-zone, .photo-thumb").forEach(el => {
        el.classList.remove("drag-over", "drag-over-grid");
      });
    });

    thumb.addEventListener("dragover", (e) => {
      e.preventDefault();
      thumb.classList.add("drag-over");
    });

    thumb.addEventListener("dragleave", () => {
      thumb.classList.remove("drag-over");
    });

    thumb.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      thumb.classList.remove("drag-over");
      if (!dragSrc || dragSrc === thumb) return;

      const srcUrl = dragSrc.dataset.url;
      const srcSection = dragSrc.dataset.section;
      const dstSection = thumb.dataset.section;
      const dstUrl = thumb.dataset.url;

      reviewPhotos[srcSection] = reviewPhotos[srcSection].filter(u => u !== srcUrl);
      const dstIndex = reviewPhotos[dstSection].indexOf(dstUrl);
      if (dstIndex >= 0) {
        reviewPhotos[dstSection].splice(dstIndex, 0, srcUrl);
      } else {
        reviewPhotos[dstSection].push(srcUrl);
      }

      renderPhotoSections();
      updateFbBar();
      try { await saveReviewPhotos(); } catch (err) { console.error('saveReviewPhotos failed on drag:', err); }
    });
  });

  // Drop zones — one per section, always visible at bottom of grid
  document.querySelectorAll(".drop-zone").forEach(zone => {
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("drag-over-grid");
    });

    zone.addEventListener("dragleave", () => {
      zone.classList.remove("drag-over-grid");
    });

    zone.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove("drag-over-grid");
      if (!dragSrc) return;

      const srcUrl = dragSrc.dataset.url;
      const srcSection = dragSrc.dataset.section;
      const dstSection = zone.dataset.section;

      if (srcSection === dstSection) return;

      reviewPhotos[srcSection] = reviewPhotos[srcSection].filter(u => u !== srcUrl);
      reviewPhotos[dstSection].push(srcUrl);

      renderPhotoSections();
      updateFbBar();
      try { await saveReviewPhotos(); } catch (err) { console.error('saveReviewPhotos failed on drop-zone:', err); }
    });
  });
}

generateBtn.addEventListener("click", async () => {
  generateBtn.disabled = true;
  generateBtn.textContent = "Adding to queue...";
  generateBtn.style.background = "#6b7280";

  const allPhotos = [
    ...reviewPhotos.exterior,
    ...reviewPhotos.interior,
    ...(reviewPhotos.additional || []),
  ];

  if (allPhotos.length === 0) {
    alert("Please keep at least one photo.");
    generateBtn.disabled = false;
    generateBtn.textContent = "Generate Ad →";
    generateBtn.style.background = "";
    return;
  }

  if (!reviewVehicle) {
    alert("No vehicle data found. Please go back and try again.");
    generateBtn.disabled = false;
    generateBtn.textContent = "Generate Ad →";
    generateBtn.style.background = "";
    return;
  }

  const videoType = document.getElementById("videoTypeSelect")?.value || "slideshow";

  const vehicle = {
    ...reviewVehicle,
    photos_for_video: allPhotos,
    photos_exterior: reviewPhotos.exterior || [],
    photos_interior: reviewPhotos.interior || [],
  };

  const theme = document.getElementById("themeSelect")?.value ||
    videoTypeSelectDash?.value || "family";

  // Send to background for video generation
  await chrome.runtime.sendMessage({
    type: "QUEUE_REVIEWED",
    vehicle: vehicle,
    video_type: videoType,
    theme: theme,
  });

  await chrome.storage.local.set({ current_generating_vin: reviewVehicle?.vin });

  // Remove this vehicle from the pending review queue
  const { pending_review_queue: rawQueue = [] } =
    await chrome.storage.local.get("pending_review_queue");

  const updatedQueue = rawQueue.filter(item => {
    if (reviewVehicle.vin && item.vehicle.vin) {
      return item.vehicle.vin !== reviewVehicle.vin;
    }
    return !(item.vehicle.model === reviewVehicle.model &&
      item.vehicle.year === reviewVehicle.year);
  });

  await chrome.storage.local.set({ pending_review_queue: updatedQueue });

  // Update badge
  chrome.action.setBadgeText({
    text: updatedQueue.length > 0 ? String(updatedQueue.length) : ""
  });

  // Go back to dashboard
  renderQueue();
  if (queueInterval) clearInterval(queueInterval);
  queueInterval = setInterval(renderQueue, 2000);
});

// ── Facebook listing button ───────────────────────────────────

facebookBtn.addEventListener("click", async () => {
  console.log("DealersOrbit: reviewPhotos state:", {
    exterior: reviewPhotos.exterior?.length,
    interior: reviewPhotos.interior?.length,
    additional: reviewPhotos.additional?.length,
  });
  facebookBtn.disabled = true;
  facebookBtn.textContent = "Generating listing...";

  try {
    const { token, pending_review } = await chrome.storage.local.get(["token", "pending_review"]);
    const v = reviewVehicle;
    if (!v) { alert("No vehicle data found."); return; }

    // Get reviewed photos from current reviewPhotos state
    // or fall back to pending_review.review_photos
    const sourcePhotos = (reviewPhotos.exterior?.length || reviewPhotos.interior?.length)
      ? reviewPhotos
      : pending_review?.review_photos;

    const reviewedPhotosList = [
      ...(sourcePhotos?.exterior || []),
      ...(sourcePhotos?.interior || []),
      ...(sourcePhotos?.additional || []),
    ];

    console.log("DealersOrbit: Reviewed photos for FB:", reviewedPhotosList.length);

    const resp = await apiFetch(`${API_BASE}/listings/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({
        year: v.year,
        make: v.make,
        model: v.model,
        trim: v.trim,
        price: v.price,
        mileage: v.mileage,
        vin: v.vin,
        dealership_name: v.dealership,
        listing_url: v.listing_url,
        language: userLanguage,
      }),
    });

    if (!resp.ok) throw new Error("Failed to generate listing");
    const listing = await resp.json();

    // Get video URL — check generation queue for this vehicle
    const { queue = [] } = await chrome.storage.local.get("queue");

    const completedJob = queue.find(j => {
      if (j.status !== "completed") return false;
      // Match by VIN first (most reliable)
      if (v.vin && j.vehicle?.vin && v.vin === j.vehicle.vin) return true;
      // Fallback: model + year + price (more specific than just model)
      return j.vehicle?.model === v.model &&
        j.vehicle?.year === v.year &&
        j.vehicle?.price === v.price;
    });

    const videoUrl = completedJob?.result_url || null;
    console.log("DealersOrbit: Found completed job:", !!completedJob, "video_url:", videoUrl);

    await chrome.storage.local.set({
      fb_listing: {
        ...listing,
        vehicle: v,
        reviewed_photos: reviewedPhotosList,
        video_url: videoUrl,
        created_at: new Date().toISOString(),
      }
    });

    showFbListingScreen(listing, v);
    // Save to sold vehicle checker immediately
    chrome.runtime.sendMessage({
      type: "MARK_LISTING_POSTED",
      vehicle: v,
      listing_url: v.listing_url,
    });

  } catch (err) {
    console.error("Facebook listing error:", err);
    alert("Failed to generate listing. Please try again.");
  } finally {
    facebookBtn.disabled = false;
    facebookBtn.textContent = "📘 Post to Facebook";
  }
});

openFbBtn.addEventListener("click", async () => {
  if (!currentFbListing) return;

  // Get current reviewed photos
  const reviewedPhotosList = [
    ...(reviewPhotos.exterior || []),
    ...(reviewPhotos.interior || []),
    ...(reviewPhotos.additional || []),
  ];

  // Update fb_listing with reviewed photos before opening Facebook
  const { fb_listing } = await chrome.storage.local.get("fb_listing");
  if (fb_listing) {
    fb_listing.reviewed_photos = reviewedPhotosList.length > 0
      ? reviewedPhotosList
      : currentFbListing.listing.reviewed_photos || [];
    await chrome.storage.local.set({ fb_listing });
  }

  await chrome.runtime.sendMessage({
    type: "ADD_TO_FB_QUEUE",
    listing: { ...currentFbListing.listing, reviewed_photos: reviewedPhotosList },
    vehicle: currentFbListing.vehicle,
  });

  renderFbQueueStatus();
});

copyAllBtn.addEventListener("click", async () => {
  if (!currentFbListing) return;
  const { listing } = currentFbListing;
  const text = `TITLE: ${listing.title}\n\nPRICE: ${listing.price}\n\nDESCRIPTION:\n${listing.description}\n\nTAGS: ${(listing.tags || []).map(t => '#' + t).join(' ')}`;
  await navigator.clipboard.writeText(text);
  copyAllBtn.textContent = "✓ Copied!";
  setTimeout(() => { copyAllBtn.textContent = "📋 Copy All to Clipboard"; }, 2000);
});

async function renderFbQueueStatus() {
  const { fb_post_queue = [] } = await chrome.storage.local.get("fb_post_queue");
  if (fb_post_queue.length === 0) {
    fbPostingStatus.style.display = "none";
    return;
  }

  fbPostingStatus.style.display = "block";
  const active = fb_post_queue.filter(j => j.status !== "posted").length;
  fbStatusLabel.textContent = `${active} in posting queue`;

  fbQueueList.innerHTML = fb_post_queue.slice(-5).map(item => {
    const v = item.vehicle;
    const title = vehicleTitle(v);
    const statusClass = `fb-queue-status-${item.status}`;
    const statusText = {
      waiting: "⏳ Waiting",
      posting: "📘 Opening...",
      posted: "✓ Posted",
      failed: "✕ Failed",
    }[item.status] || item.status;

    return `<div class="fb-queue-item">
      <span>${title}</span>
      <span class="${statusClass}">${statusText}</span>
    </div>`;
  }).join("");
}

document.getElementById("savePhotosBtn")?.addEventListener("click", async () => {
  await saveReviewPhotos();
  // Go back to dashboard
  showScreen(dashboardScreen);
  renderQueue();
  if (queueInterval) clearInterval(queueInterval);
  queueInterval = setInterval(renderQueue, 2000);
});

// Upload handler — uploads each photo to S3 so the URL survives popup close/reopen
// and is reachable by Shotstack (blob: URLs are ephemeral, data: URLs aren't HTTP).
uploadInput.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files);
  if (!files.length) return;

  const { token } = await chrome.storage.local.get("token");
  if (!token) return;

  for (const file of files) {
    try {
      const formData = new FormData();
      formData.append("file", file);
      const resp = await apiFetch(`${API_BASE}/photos/upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!resp.ok) {
        console.error("DealersOrbit: photo upload failed:", resp.status);
        continue;
      }
      const { url } = await resp.json();
      reviewPhotos.exterior.push(url);
      renderPhotoSections();
      updateFbBar();
    } catch (err) {
      console.error("DealersOrbit: photo upload error:", err);
    }
  }

  try { await saveReviewPhotos(); } catch (err) { console.error("saveReviewPhotos failed on upload:", err); }
});


// ── Start ──────────────────────────────────────────────────────
init();
startFbCountdown();


