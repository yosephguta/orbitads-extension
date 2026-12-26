/**
 * DealersOrbit — Dealership tab
 * ─────────────────────────────
 * Desk lookup + car detail (facts, links, AI talking points, alternatives) for a
 * dealership's whole inventory. Backed by the dormant step-2 endpoints:
 *   GET  /dealership/inventory            (search)
 *   GET  /dealership/inventory/{id}       (one car)
 *   PUT  /dealership/inventory/{id}/specs (push captured VDP specs)
 *   GET  /dealership/inventory/{id}/highlights
 *   GET  /dealership/inventory/{id}/alternatives
 *
 * Loaded BEFORE popup.js, so every reference to popup.js globals (apiFetch,
 * API_BASE, showScreen, dashboardScreen, renderQueue, vehicleTitle) is made from
 * inside functions that only run after popup.js has finished loading (init()).
 *
 * The backend require_dealership_member gate is authoritative; the UI unlock
 * (user.purchased_plan === 'dealership') is UX only — same rule as the sync button.
 */

let dlrSearchTimer = null;
let dlrSetupDone = false;

// ── Setup (called once from popup.js init) ────────────────────
function dlrSetup() {
  if (dlrSetupDone) return;
  dlrSetupDone = true;

  document.getElementById("tabListings")?.addEventListener("click", () => dlrSwitchTab("dashboard"));
  document.getElementById("tabDealership")?.addEventListener("click", () => dlrSwitchTab("dealership"));

  document.getElementById("dlrBackToSearch")?.addEventListener("click", () => dlrShowSearchView());

  const search = document.getElementById("dlrSearch");
  search?.addEventListener("input", () => {
    if (dlrSearchTimer) clearTimeout(dlrSearchTimer);
    dlrSearchTimer = setTimeout(() => dlrSearch(search.value.trim()), 300);
  });

  // ── Sub-nav (Lookup | Prep | Practice) ──────────────────────
  document.getElementById("dlrNavLookup")?.addEventListener("click", () => dlrSwitchSub("lookup"));
  document.getElementById("dlrNavPrep")?.addEventListener("click", () => dlrSwitchSub("prep"));
  document.getElementById("dlrNavPractice")?.addEventListener("click", () => dlrSwitchSub("practice"));

  dlrSetupPractice();
  dlrSetupPrep();

  // Highlights-language toggle in Settings (bound once).
  document.querySelectorAll(".hl-lang-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const lang = btn.dataset.hllang === "es" ? "es" : "en";
      dlrUpdateHlLangUI(lang);
      const { token } = await chrome.storage.local.get("token");
      if (!token) return;
      try {
        const resp = await apiFetch(`${API_BASE}/auth/me`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ highlights_language: lang }),
        });
        if (resp.ok) {
          // PATCH /auth/me returns the RAW row (own purchased_plan/status), NOT the
          // effective overlay that GET /auth/me returns. Storing it wholesale would
          // blank an inheriting rep's effective plan and lock this tab. Merge only
          // the field we changed; the cached user keeps its effective plan.
          const { user: cur } = await chrome.storage.local.get("user");
          await chrome.storage.local.set({ user: { ...(cur || {}), highlights_language: lang } });
        } else {
          alert("Failed to save talking-point language. Please try again.");
        }
      } catch (e) {
        alert("Failed to save talking-point language. Please try again.");
      }
    });
  });
}

// ── Initial tab (called after login / on popup open) ──────────
// Dealership-plan users land on the Dealership tab the first time; after that the
// panel remembers the last tab used.
async function dlrApplyInitialTab(user) {
  const isDealer = user?.purchased_plan === "dealership";
  const { last_main_tab, dealership_tab_seen } =
    await chrome.storage.local.get(["last_main_tab", "dealership_tab_seen"]);

  let tab = "dashboard";
  if (isDealer && !dealership_tab_seen) {
    tab = "dealership";
    await chrome.storage.local.set({ dealership_tab_seen: true });
  } else if (last_main_tab === "dealership") {
    tab = "dealership";
  }
  await dlrSwitchTab(tab);
}

// Return to whichever main tab the user last had open (used by Settings/Help back).
async function dlrGoHome() {
  const { last_main_tab } = await chrome.storage.local.get("last_main_tab");
  await dlrSwitchTab(last_main_tab === "dealership" ? "dealership" : "dashboard");
}

// ── Tab switching ─────────────────────────────────────────────
async function dlrSwitchTab(tab) {
  await chrome.storage.local.set({ last_main_tab: tab });
  if (tab === "dealership") {
    showScreen(document.getElementById("dealershipScreen"));
    await dlrRenderTab();
  } else {
    showScreen(dashboardScreen);
    renderQueue();
  }
}

// Show locked vs. main content based on the cached (effective) plan.
async function dlrRenderTab() {
  const { user } = await chrome.storage.local.get("user");
  const isDealer = user?.purchased_plan === "dealership";
  const locked = document.getElementById("dlrLocked");
  const main = document.getElementById("dlrMain");
  if (!isDealer) {
    if (locked) locked.style.display = "block";
    if (main) main.style.display = "none";
    return;
  }
  if (locked) locked.style.display = "none";
  if (main) main.style.display = "block";
  // Always re-enter on the Lookup sub-view (resets any in-progress practice/prep view).
  dlrSwitchSub("lookup");
}

// ── Sub-nav switching (Lookup | Prep | Practice) ──────────────
let dlrActiveSub = "lookup";

// Toggle which sub-view container is visible + the selected nav tab. Does NOT load
// data — callers decide what to render (so the appointment→practice jump can open
// a session directly instead of racing the home loader).
function dlrSelectSubNav(sub) {
  dlrActiveSub = sub;
  const views = {
    lookup: document.getElementById("dlrLookupView"),
    prep: document.getElementById("dlrPrepView"),
    practice: document.getElementById("dlrPracticeView"),
  };
  Object.values(views).forEach((v) => { if (v) v.style.display = "none"; });
  if (views[sub]) views[sub].style.display = "block";
  document.getElementById("dlrNavLookup")?.classList.toggle("selected", sub === "lookup");
  document.getElementById("dlrNavPrep")?.classList.toggle("selected", sub === "prep");
  document.getElementById("dlrNavPractice")?.classList.toggle("selected", sub === "practice");
}

function dlrSwitchSub(sub) {
  dlrPracticeCleanup();  // stop any audio/timer/recognition when navigating away
  dlrSelectSubNav(sub);
  if (sub === "lookup") {
    dlrShowSearchView();
    const input = document.getElementById("dlrSearch");
    dlrSearch(input?.value?.trim() || "");
  } else if (sub === "prep") {
    dlrPrepShowHome();
  } else if (sub === "practice") {
    dlrPracticeShowHome();
  }
}

function dlrShowLocked() {
  const locked = document.getElementById("dlrLocked");
  const main = document.getElementById("dlrMain");
  if (locked) locked.style.display = "block";
  if (main) main.style.display = "none";
}
function dlrShowSearchView() {
  const sv = document.getElementById("dlrSearchView");
  const dv = document.getElementById("dlrDetailView");
  if (sv) sv.style.display = "block";
  if (dv) dv.style.display = "none";
}
function dlrShowDetailView() {
  const sv = document.getElementById("dlrSearchView");
  const dv = document.getElementById("dlrDetailView");
  if (sv) sv.style.display = "none";
  if (dv) dv.style.display = "block";
}

// ── Settings: highlights-language section ─────────────────────
async function dlrRefreshSettingsSection() {
  const section = document.getElementById("dlrSettingsSection");
  if (!section) return;
  const { user } = await chrome.storage.local.get("user");
  const isDealer = user?.purchased_plan === "dealership";
  section.style.display = isDealer ? "block" : "none";
  dlrUpdateHlLangUI(user?.highlights_language === "es" ? "es" : "en");
}
function dlrUpdateHlLangUI(lang) {
  document.querySelectorAll(".hl-lang-btn").forEach((b) => {
    const sel = b.dataset.hllang === lang;
    b.classList.toggle("selected", sel);
    b.style.borderColor = sel ? "#1a56db" : "#e5e7eb";
    b.style.background = sel ? "#eff6ff" : "white";
    b.style.color = sel ? "#1a56db" : "#374151";
  });
}

// ── Helpers ───────────────────────────────────────────────────
// popup.js's apiFetch does NOT auto-inject the auth token (callers must pass it)
// and throws + logs out on 401. Wrap it so every dealership call carries the token.
async function dlrApi(url, options = {}) {
  const { token } = await chrome.storage.local.get("token");
  const headers = { ...(options.headers || {}) };
  if (token && !headers["Authorization"]) headers["Authorization"] = `Bearer ${token}`;
  return apiFetch(url, { ...options, headers });
}

// Fire-and-forget client activity event (allow-listed types only; backend 422s others).
// Never blocks or surfaces errors — pure telemetry.
async function dlrLogActivity(eventType, inventoryId) {
  try {
    await dlrApi(`${API_BASE}/dealership/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_type: eventType, inventory_id: inventoryId ?? null }),
    });
  } catch (e) { /* telemetry only */ }
}

function dlrEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function dlrFirstPhoto(car) {
  try {
    const arr = typeof car.photo_urls === "string" ? JSON.parse(car.photo_urls) : car.photo_urls;
    if (Array.isArray(arr) && arr.length) return arr[0];
  } catch (e) {}
  return null;
}
function dlrPrice(n) {
  if (n == null || n === "") return "";
  const v = parseInt(String(n).replace(/[^\d]/g, ""), 10);
  return Number.isFinite(v) ? "$" + v.toLocaleString() : "";
}
function dlrTitle(car) {
  if (typeof vehicleTitle === "function") return vehicleTitle(car);
  return [car.year, car.make, car.model, car.trim].filter(Boolean).join(" ");
}
// SOLD badge — shown for any car whose status is 'sold' (kept visible in Lookup
// with all its info; phase 2). Empty string for active cars.
function dlrIsSold(car) { return car && car.status === "sold"; }
function dlrSoldBadge(car) {
  return dlrIsSold(car) ? '<span class="dlr-sold-badge">SOLD</span>' : "";
}

// ── Desk lookup ───────────────────────────────────────────────
async function dlrSearch(q) {
  const box = document.getElementById("dlrResults");
  if (!box) return;
  box.innerHTML = '<div class="dlr-muted">Loading…</div>';
  try {
    let url = `${API_BASE}/dealership/inventory?limit=25`;
    if (q) url += `&q=${encodeURIComponent(q)}`;
    const resp = await dlrApi(url, {});
    // Backend gate rejected (plan not/no-longer a Dealership plan) → show locked.
    // Flip the view directly; do NOT call dlrRenderTab (it re-runs dlrSearch → loop).
    if (resp.status === 403) { dlrShowLocked(); return; }
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">Couldn\'t load inventory.</div>'; return; }
    const data = await resp.json();
    dlrRenderInventoryUpdated(data.inventory_updated_at);
    dlrRenderResults(data.items || [], data.total || 0, q);
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">Couldn\'t load inventory.</div>';
  }
}

// "Inventory updated <date>" line above the Lookup results. Hidden when the
// dealership has never completed an import (null). Dates from the backend are
// naive UTC — parse with parseUtcDate (bug #38) when available.
function dlrRenderInventoryUpdated(iso) {
  const el = document.getElementById("dlrInventoryUpdated");
  if (!el) return;
  if (!iso) { el.style.display = "none"; el.textContent = ""; return; }
  let d;
  try { d = (typeof parseUtcDate === "function") ? parseUtcDate(iso) : new Date(iso); } catch (e) { d = null; }
  if (!d || isNaN(d.getTime())) { el.style.display = "none"; return; }
  const when = d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  el.textContent = `Inventory updated ${when}`;
  el.style.display = "block";
}

function dlrRenderResults(items, total, q) {
  const box = document.getElementById("dlrResults");
  if (!box) return;
  if (!items.length) {
    box.innerHTML = `<div class="dlr-muted">${q ? "No matching vehicles." : "No inventory yet."}</div>`;
    return;
  }
  box.innerHTML = items.map((it) => {
    const photo = dlrFirstPhoto(it);
    const thumb = photo
      ? `<img class="dlr-thumb" src="${dlrEsc(photo)}" loading="lazy">`
      : `<div class="dlr-thumb dlr-thumb-empty">🚗</div>`;
    const sub = [
      it.stock_number ? `#${dlrEsc(it.stock_number)}` : "",
      it.condition ? dlrEsc(it.condition) : "",
      it.mileage ? `${Number(it.mileage).toLocaleString()} mi` : "",
    ].filter(Boolean).join(" · ");
    return `
      <div class="dlr-card${dlrIsSold(it) ? " dlr-card-sold" : ""}" data-id="${it.id}">
        ${thumb}
        <div class="dlr-card-body">
          <div class="dlr-card-title">${dlrEsc(dlrTitle(it))} ${dlrSoldBadge(it)}</div>
          <div class="dlr-card-sub">${sub}</div>
        </div>
        <div class="dlr-card-price">${dlrEsc(dlrPrice(it.price))}</div>
      </div>`;
  }).join("");
  if (total > items.length) {
    box.insertAdjacentHTML("beforeend",
      `<div class="dlr-muted dlr-more">Showing ${items.length} of ${total}. Refine your search to narrow.</div>`);
  }
  box.querySelectorAll(".dlr-card").forEach((el) => {
    el.addEventListener("click", () => dlrOpenCar(parseInt(el.dataset.id, 10)));
  });
}

// ── Car detail ────────────────────────────────────────────────
async function dlrOpenCar(id) {
  dlrShowDetailView();
  const detail = document.getElementById("dlrDetail");
  if (detail) detail.innerHTML = '<div class="dlr-muted">Loading…</div>';
  let car;
  try {
    const resp = await dlrApi(`${API_BASE}/dealership/inventory/${id}`, {});
    if (!resp.ok) { if (detail) detail.innerHTML = '<div class="dlr-muted">Couldn\'t load this vehicle.</div>'; return; }
    car = await resp.json();
  } catch (e) {
    if (detail) detail.innerHTML = '<div class="dlr-muted">Couldn\'t load this vehicle.</div>';
    return;
  }

  // Auto-capture the VDP specs the first time this car is opened (no specs yet).
  let capturing = false;
  if (!car.specs_source && car.listing_url) capturing = true;
  dlrRenderDetail(car, { capturing });

  if (capturing) {
    const updated = await dlrCaptureSpecs(car);
    if (updated) {
      // PUT /specs returns the raw inventory row, which lacks the GET-only
      // window_sticker_url overlay (filled from the dealership template) — carry it
      // over so the sticker button doesn't disappear after the first-open capture.
      if (updated.window_sticker_url == null) updated.window_sticker_url = car.window_sticker_url;
      car = updated;
    }
    dlrRenderDetail(car, { capturing: false });
  }

  dlrLoadHighlights(car);
  dlrLoadAlternatives(car.id);
}

// Capture VDP specs via the background tab, PUT them, return the updated row (or null).
async function dlrCaptureSpecs(car) {
  try {
    const res = await chrome.runtime.sendMessage({ type: "CAPTURE_VDP_SPECS", listing_url: car.listing_url });
    if (!res?.success || !res.specs) return null;
    const s = res.specs;
    // Lift a few scalar fields out of the spec table so the facts grid fills in
    // (the backend merges these non-null-wins, same rule as sync).
    const st = s.spec_table || {};
    const pick = (...keys) => { for (const k of keys) if (st[k]) return st[k]; return null; };
    const body = {
      source_page_url: res.source_page_url || car.listing_url,
      spec_table: st,
      highlights: s.highlights || [],
      packages: s.packages || [],
      window_sticker_url: s.window_sticker_url || null,
      carfax_url: s.carfax_url || null,
      exterior_color: pick("Exterior Color", "Exterior"),
      interior_color: pick("Interior Color", "Interior"),
      stock_number: pick("Stock Number", "Stock #", "Stock"),
    };
    const resp = await dlrApi(`${API_BASE}/dealership/inventory/${car.id}/specs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch (e) {
    return null;
  }
}

function dlrRenderDetail(car, opts) {
  const detail = document.getElementById("dlrDetail");
  if (!detail) return;
  const photo = dlrFirstPhoto(car);
  const hero = photo
    ? `<img class="dlr-hero" src="${dlrEsc(photo)}">`
    : `<div class="dlr-hero dlr-hero-empty">🚗</div>`;

  // Facts grid
  const facts = [];
  const push = (label, val) => { if (val != null && val !== "") facts.push([label, val]); };
  push("Price", dlrPrice(car.price));
  push("Mileage", car.mileage ? Number(car.mileage).toLocaleString() + " mi" : "");
  push("Condition", car.condition);
  push("Stock #", car.stock_number);
  push("VIN", car.vin);
  push("Exterior", car.exterior_color);
  push("Interior", car.interior_color);
  push("Drivetrain", car.drivetrain);
  push("Engine", car.engine);
  const factsHtml = facts.map(([l, v]) =>
    `<div class="dlr-fact"><span class="dlr-fact-l">${dlrEsc(l)}</span><span class="dlr-fact-v">${dlrEsc(v)}</span></div>`
  ).join("");

  // Links (each logs an allow-listed activity event on click)
  const links = [];
  if (car.listing_url) links.push(`<a class="dlr-link" data-act="listing_link_clicked" href="${dlrEsc(car.listing_url)}" target="_blank">View listing ↗</a>`);
  if (car.carfax_url) links.push(`<a class="dlr-link" data-act="carfax_clicked" href="${dlrEsc(car.carfax_url)}" target="_blank">Carfax ↗</a>`);
  // Prefer the dealership window-sticker template URL (backend fills car.window_sticker_url
  // from dealerships.window_sticker_url_template when it applies to this car). Fall back to
  // a sticker URL the rep captured from the VDP (specs_json.window_sticker_url).
  let stickerUrl = car.window_sticker_url || null;
  if (!stickerUrl) {
    try {
      const sj = typeof car.specs_json === "string" ? JSON.parse(car.specs_json) : car.specs_json;
      if (sj && sj.window_sticker_url) stickerUrl = sj.window_sticker_url;
    } catch (e) {}
  }
  if (stickerUrl) links.push(`<a class="dlr-link" data-act="sticker_clicked" href="${dlrEsc(stickerUrl)}" target="_blank">Window sticker ↗</a>`);
  const linksHtml = links.length ? `<div class="dlr-links">${links.join("")}</div>` : "";

  const capturing = opts && opts.capturing;
  const refreshLabel = capturing ? "Loading full specs…" : "Refresh specs";

  detail.innerHTML = `
    ${hero}
    <div class="dlr-detail-title">${dlrEsc(dlrTitle(car))} ${dlrSoldBadge(car)}</div>
    ${linksHtml}
    <div class="dlr-facts">${factsHtml}</div>

    <div class="dlr-section-head">
      <span>Talking points</span>
      <div class="dlr-head-actions">
        <button class="dlr-refresh-btn" id="dlrCopyTalkingPoints">Copy</button>
        <button class="dlr-refresh-btn" id="dlrRefreshSpecs" ${capturing ? "disabled" : ""}>${refreshLabel}</button>
      </div>
    </div>
    <div id="dlrHighlights" class="dlr-highlights">
      ${capturing ? '<div class="dlr-muted">Loading full specs…</div>' : '<div class="dlr-muted">Generating talking points…</div>'}
    </div>

    <div class="dlr-section-head"><span>Similar vehicles</span></div>
    <div id="dlrAlternatives" class="dlr-alts"><div class="dlr-muted">Loading…</div></div>
  `;

  document.getElementById("dlrRefreshSpecs")?.addEventListener("click", async () => {
    const btn = document.getElementById("dlrRefreshSpecs");
    if (btn) { btn.disabled = true; btn.textContent = "Loading full specs…"; }
    const box = document.getElementById("dlrHighlights");
    if (box) box.innerHTML = '<div class="dlr-muted">Loading full specs…</div>';
    const updated = await dlrCaptureSpecs(car);
    const fresh = updated || car;
    dlrRenderDetail(fresh, { capturing: false });
    dlrLoadHighlights(fresh);
    dlrLoadAlternatives(fresh.id);
  });

  // Activity logging on the detail links (allow-listed types).
  detail.querySelectorAll("a[data-act]").forEach((a) => {
    a.addEventListener("click", () => dlrLogActivity(a.dataset.act, car.id));
  });

  // Copy talking points to the clipboard (logs copy_talking_points).
  document.getElementById("dlrCopyTalkingPoints")?.addEventListener("click", async () => {
    const btn = document.getElementById("dlrCopyTalkingPoints");
    const hls = document.querySelectorAll("#dlrHighlights .dlr-hl");
    if (!hls.length) { if (btn) btn.textContent = "Nothing yet"; return; }
    const lines = [dlrTitle(car), ""];
    hls.forEach((hl) => {
      const t = hl.querySelector(".dlr-hl-title")?.textContent?.trim() || "";
      const d = hl.querySelector(".dlr-hl-detail")?.textContent?.trim() || "";
      lines.push(`• ${t}${d ? " — " + d : ""}`);
    });
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      if (btn) { btn.textContent = "Copied ✓"; setTimeout(() => { btn.textContent = "Copy"; }, 1500); }
      dlrLogActivity("copy_talking_points", car.id);
    } catch (e) {
      if (btn) btn.textContent = "Copy failed";
    }
  });
}

async function dlrLoadHighlights(car) {
  const box = document.getElementById("dlrHighlights");
  if (!box) return;
  box.innerHTML = '<div class="dlr-muted">Generating talking points…</div>';
  try {
    const resp = await dlrApi(`${API_BASE}/dealership/inventory/${car.id}/highlights`, {});
    if (resp.status === 502) { box.innerHTML = '<div class="dlr-muted">Talking points are unavailable right now. Try again shortly.</div>'; return; }
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">Couldn\'t load talking points.</div>'; return; }
    const data = await resp.json();
    const hls = data.highlights || [];
    if (!hls.length) { box.innerHTML = '<div class="dlr-muted">No talking points.</div>'; return; }
    box.innerHTML = hls.map((h) => `
      <div class="dlr-hl">
        <div class="dlr-hl-title">${dlrEsc(h.title)}${h.verify ? ' <span class="dlr-verify">verify on the sticker</span>' : ""}</div>
        <div class="dlr-hl-detail">${dlrEsc(h.detail)}</div>
      </div>`).join("");
    if (data.data_quality === "basic") {
      box.insertAdjacentHTML("beforeend",
        '<div class="dlr-muted dlr-basic">Based on basic info — tap “Refresh specs” for fuller talking points.</div>');
    }
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">Couldn\'t load talking points.</div>';
  }
}

async function dlrLoadAlternatives(id) {
  const box = document.getElementById("dlrAlternatives");
  if (!box) return;
  try {
    const resp = await dlrApi(`${API_BASE}/dealership/inventory/${id}/alternatives?limit=5`, {});
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">—</div>'; return; }
    const data = await resp.json();
    const items = data.items || [];
    if (!items.length) {
      const reason = data.reason === "no_price" ? "No price on this car — can't match."
        : data.reason === "no_body_class" ? "No body style on this car — can't match."
        : "No similar vehicles found.";
      box.innerHTML = `<div class="dlr-muted">${reason}</div>`;
      return;
    }
    box.innerHTML = items.map((it) => {
      const photo = dlrFirstPhoto(it);
      const thumb = photo
        ? `<img class="dlr-thumb" src="${dlrEsc(photo)}" loading="lazy">`
        : `<div class="dlr-thumb dlr-thumb-empty">🚗</div>`;
      const tag = it.condition ? `<span class="dlr-cond">${dlrEsc(it.condition)}</span>` : "";
      return `
        <div class="dlr-card" data-id="${it.id}">
          ${thumb}
          <div class="dlr-card-body">
            <div class="dlr-card-title">${dlrEsc(dlrTitle(it))} ${tag}</div>
            <div class="dlr-card-sub">${dlrEsc(dlrPrice(it.price))}</div>
          </div>
        </div>`;
    }).join("");
    box.querySelectorAll(".dlr-card").forEach((el) => {
      el.addEventListener("click", () => {
        const aid = parseInt(el.dataset.id, 10);
        dlrLogActivity("alternative_clicked", aid);
        dlrOpenCar(aid);
      });
    });
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">—</div>';
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * PRACTICE + PREP (step 4, session 3)
 * ──────────────────────────────────────────────────────────────────────────
 * Sub-views inside the Dealership tab. All backend calls go through dlrApi
 * (token-injecting wrapper). Voice uses webkitSpeechRecognition (hold-to-talk,
 * mic test passed in Chrome EN+ES) with typing as the universal fallback;
 * customer replies are read aloud via the backend /tts endpoint (ElevenLabs).
 * ════════════════════════════════════════════════════════════════════════ */

// Scenario catalog (frontend mirror of backend VALID_SCENARIOS). "appointment"
// is reached only via Prep → "Practice this appointment", so it's not a card.
const DLR_SCENARIOS = [
  { key: "monthly_payment",  emoji: "💵", label: "Monthly-payment buyer",   desc: "Fixated on the monthly number" },
  { key: "trade_in",         emoji: "🔄", label: "Trade-in disagreement",   desc: "Thinks their trade's worth more" },
  { key: "think_about_it",   emoji: "🤔", label: "Needs to think about it",  desc: "“Let me talk to my spouse”" },
  { key: "competitor_price", emoji: "🏷️", label: "Dealer down the road",     desc: "Quoted less somewhere else" },
  { key: "product_quiz",     emoji: "❓", label: "Product-knowledge quiz",   desc: "Grills you on this car" },
];

const DLR_SKILL_LABELS = {
  rapport_discovery: "Rapport & discovery",
  product_knowledge_value: "Product knowledge & value",
  objection_handling: "Objection handling",
  payment_conversation: "Controlling the payment talk",
  closing_next_step: "Closing / next step",
};

// ── Practice state ────────────────────────────────────────────
const dlrPr = {
  scenario: null,
  difficulty: "medium",
  car: null,
  voiceOn: true,
  session: null,        // { session_id, limits, language, voice_id }
  turns: [],            // [{ role, text, idx }]
  repTurns: 0,
  done: false,
  startMs: 0,
  firstMsgMs: 0,        // when the rep sent their 1st message (the 8-min clock starts here)
  carLabel: "",         // banner text (year make model · price)
  timer: null,
  audio: null,          // current HTMLAudioElement
  lastInputMode: "typed",
};

// Auto-grow a textarea to fit its content, up to a max height.
function dlrAutosize(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 120) + "px";
}

// ── SpeechRecognition (voice input) ───────────────────────────
const DLR_SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let dlrRecog = null;
let dlrHolding = false;
let dlrVoiceFinal = "";
let dlrVoiceInterim = "";  // latest not-yet-finalized chunk (committed too, so the tail isn't lost)

function dlrSrLang() {
  // Fall back to the cached user's highlights language; default en.
  return (dlrCachedLang === "es") ? "es-US" : "en-US";
}
let dlrCachedLang = "en";

// ── Shared helpers ────────────────────────────────────────────
function dlrDebounce(fn, ms) {
  let t = null;
  return (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

async function dlrParseCode(resp) {
  try {
    const body = await resp.json();
    const d = body && body.detail;
    if (d && typeof d === "object" && d.code) return d.code;
    if (typeof d === "string") return d;
  } catch (e) {}
  return null;
}

// Compact inventory picker: search → render small cards → onPick(car).
async function dlrPickerSearch(q, boxId, onPick) {
  const box = document.getElementById(boxId);
  if (!box) return;
  if (!q) { box.innerHTML = ""; return; }
  box.innerHTML = '<div class="dlr-muted">Searching…</div>';
  try {
    // status=active excludes sold cars from the practice/prep pickers (a sold car
    // can't be practiced — POST /practice/sessions 422s CAR_SOLD anyway).
    const resp = await dlrApi(`${API_BASE}/dealership/inventory?limit=12&status=active&q=${encodeURIComponent(q)}`, {});
    if (resp.status === 403) { dlrShowLocked(); return; }
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">Couldn\'t search.</div>'; return; }
    const data = await resp.json();
    const items = data.items || [];
    if (!items.length) { box.innerHTML = '<div class="dlr-muted">No matches.</div>'; return; }
    box.innerHTML = items.map((it) => {
      const photo = dlrFirstPhoto(it);
      const thumb = photo
        ? `<img class="dlr-thumb" src="${dlrEsc(photo)}" loading="lazy">`
        : `<div class="dlr-thumb dlr-thumb-empty">🚗</div>`;
      return `<div class="dlr-pick-card" data-id="${it.id}">
        ${thumb}
        <div class="dlr-card-body">
          <div class="dlr-card-title">${dlrEsc(dlrTitle(it))}</div>
          <div class="dlr-card-sub">${dlrEsc(dlrPrice(it.price))}${it.stock_number ? " · #" + dlrEsc(it.stock_number) : ""}</div>
        </div></div>`;
    }).join("");
    box.querySelectorAll(".dlr-pick-card").forEach((el) => {
      el.addEventListener("click", () => {
        const id = parseInt(el.dataset.id, 10);
        const car = items.find((c) => c.id === id);
        if (car) onPick(car);
        box.innerHTML = "";
      });
    });
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">Couldn\'t search.</div>';
  }
}

function dlrRenderPickedOne(boxId, car, onClear) {
  const box = document.getElementById(boxId);
  if (!box) return;
  if (!car) { box.innerHTML = '<div class="dlr-muted">No car picked yet.</div>'; return; }
  const price = dlrPrice(car.price);
  box.innerHTML = `<div class="dlr-car-banner dlr-car-banner-pick">
    <span>🚗 ${dlrEsc(dlrTitle(car))}${price ? " · " + dlrEsc(price) : ""} ${dlrSoldBadge(car)}</span>
    <button class="dlr-chip-x" aria-label="Remove">✕</button>
  </div>`;
  box.querySelector(".dlr-chip-x")?.addEventListener("click", onClear);
}

/* ════════════════════════ PRACTICE ════════════════════════ */

function dlrSetupPractice() {
  // Scenario cards (static, click via delegation).
  const cards = document.getElementById("dlrScenarioCards");
  if (cards) {
    cards.innerHTML = DLR_SCENARIOS.map((s) => `
      <button class="dlr-scenario-card" data-key="${s.key}">
        <span class="dlr-sc-emoji">${s.emoji}</span>
        <span class="dlr-sc-label">${dlrEsc(s.label)}</span>
        <span class="dlr-sc-desc">${dlrEsc(s.desc)}</span>
      </button>`).join("");
    cards.querySelectorAll(".dlr-scenario-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        dlrPr.scenario = btn.dataset.key;
        cards.querySelectorAll(".dlr-scenario-card").forEach((b) =>
          b.classList.toggle("selected", b === btn));
      });
    });
  }

  // Difficulty.
  document.querySelectorAll("#dlrDifficulty .dlr-diff-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      dlrPr.difficulty = btn.dataset.diff;
      document.querySelectorAll("#dlrDifficulty .dlr-diff-btn").forEach((b) =>
        b.classList.toggle("selected", b === btn));
    });
  });

  // Voice toggle (persisted).
  const vt = document.getElementById("dlrVoiceToggle");
  if (vt) {
    vt.addEventListener("change", async () => {
      dlrPr.voiceOn = vt.checked;
      await chrome.storage.local.set({ practice_voice_on: vt.checked });
      if (!vt.checked && dlrPr.audio) { try { dlrPr.audio.pause(); } catch (e) {} }
    });
  }

  // Car picker.
  const carSearch = document.getElementById("dlrPracticeCarSearch");
  carSearch?.addEventListener("input", dlrDebounce(() => {
    dlrPickerSearch(carSearch.value.trim(), "dlrPracticeCarResults", (car) => {
      dlrPr.car = car;
      carSearch.value = "";
      dlrRenderPickedOne("dlrPracticePicked", car, () => {
        dlrPr.car = null;
        dlrRenderPickedOne("dlrPracticePicked", null);
      });
    });
  }, 300));

  // Start.
  document.getElementById("dlrStartPracticeBtn")?.addEventListener("click", dlrStartPractice);

  // Session controls.
  document.getElementById("dlrChatSend")?.addEventListener("click", () => dlrSendTurn());
  const input = document.getElementById("dlrChatInput");
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); dlrSendTurn(); }
  });
  // Auto-grow the chat input with its content (up to a max, then scroll).
  input?.addEventListener("input", () => dlrAutosize(input));
  document.getElementById("dlrEndScoreBtn")?.addEventListener("click", dlrEndScore);
  document.getElementById("dlrSessionBack")?.addEventListener("click", () => {
    dlrPracticeCleanup();
    dlrPracticeShowHome();
  });
  document.getElementById("dlrScoreBack")?.addEventListener("click", () => dlrPracticeShowHome());

  // Hold-to-talk.
  const mic = document.getElementById("dlrMicBtn");
  if (mic) {
    if (!DLR_SR) {
      mic.style.display = "none";  // typed-only where speech is unsupported
    } else {
      mic.addEventListener("pointerdown", (e) => { e.preventDefault(); dlrStartTalk(); });
      mic.addEventListener("pointerup", (e) => { e.preventDefault(); dlrStopTalk(); });
      mic.addEventListener("pointerleave", () => dlrStopTalk());
      mic.addEventListener("pointercancel", () => dlrStopTalk());
    }
  }
}

function dlrPracticeShowView(which) {
  ["dlrPracticeHome", "dlrPracticeSession", "dlrPracticeScore"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = (id === which) ? "block" : "none";
  });
}

async function dlrPracticeShowHome() {
  dlrPracticeCleanup();
  dlrPracticeShowView("dlrPracticeHome");

  // Restore voice preference.
  const { practice_voice_on } = await chrome.storage.local.get("practice_voice_on");
  dlrPr.voiceOn = practice_voice_on !== false;
  const vt = document.getElementById("dlrVoiceToggle");
  if (vt) vt.checked = dlrPr.voiceOn;

  // Reflect any previously-picked car so it isn't silently dropped.
  document.getElementById("dlrPracticeCarResults").innerHTML = "";
  dlrRenderPickedOne("dlrPracticePicked", dlrPr.car, () => {
    dlrPr.car = null;
    dlrRenderPickedOne("dlrPracticePicked", null);
  });
  const startMsg = document.getElementById("dlrPracticeStartMsg");
  if (startMsg) startMsg.textContent = "";

  // Fresh entitlement counts from /auth/me (also refreshes cached language).
  const remEl = document.getElementById("dlrPracticeRemaining");
  const payEl = document.getElementById("dlrPracticePaywall");
  const setupEl = document.getElementById("dlrPracticeSetup");
  if (remEl) remEl.textContent = "Loading…";
  if (payEl) payEl.style.display = "none";

  let practice = null, role = "salesperson";
  try {
    const resp = await dlrApi(`${API_BASE}/auth/me`, {});
    if (resp.ok) {
      const me = await resp.json();
      practice = me.practice || null;
      role = me.role || "salesperson";
      dlrCachedLang = me.highlights_language === "es" ? "es" : "en";
      // Keep the cached user's effective plan fresh (merge, don't overwrite — bug #82).
      const { user: cur } = await chrome.storage.local.get("user");
      if (cur) await chrome.storage.local.set({ user: { ...cur, practice, highlights_language: dlrCachedLang } });
    }
  } catch (e) {}

  if (!practice) {
    if (remEl) remEl.textContent = "";
    if (setupEl) setupEl.style.display = "block";
    dlrLoadPracticeHistory();
    return;
  }

  // Remaining text.
  if (remEl) {
    if (practice.has_addon) {
      const left = Math.max(0, (practice.monthly_limit || 0) - (practice.used_this_month || 0));
      remEl.textContent = `${left} of ${practice.monthly_limit} sessions left this month`;
    } else {
      const n = practice.free_remaining || 0;
      remEl.textContent = n === 1 ? "1 free session left" : `${n} free sessions left`;
    }
  }

  // Paywall when the rep can't start.
  if (!practice.can_start) {
    if (setupEl) setupEl.style.display = "none";
    if (payEl) {
      payEl.style.display = "block";
      if (practice.reason === "PRACTICE_LIMIT") {
        payEl.innerHTML = `<div class="dlr-paywall-title">Monthly limit reached</div>
          <div class="dlr-paywall-text">You've used all ${practice.monthly_limit} practice sessions this month. It resets on the 1st.</div>`;
      } else if (role === "manager") {
        payEl.innerHTML = `<div class="dlr-paywall-title">Unlock Sales Practice</div>
          <div class="dlr-paywall-text">Give your team unlimited role-play with scored feedback.</div>
          <button class="dlr-primary-btn" id="dlrAddPracticeBtn">Add Practice — $199/mo</button>
          <div id="dlrAddPracticeMsg" class="dlr-form-msg"></div>`;
        document.getElementById("dlrAddPracticeBtn")?.addEventListener("click", dlrStartAddonCheckout);
      } else {
        payEl.innerHTML = `<div class="dlr-paywall-title">You've used your free sessions</div>
          <div class="dlr-paywall-text">Ask your manager about <strong>DealersOrbit Practice</strong> to keep training.</div>`;
      }
    }
  } else {
    if (setupEl) setupEl.style.display = "block";
  }

  dlrLoadPracticeHistory();
}

async function dlrStartAddonCheckout() {
  const msg = document.getElementById("dlrAddPracticeMsg");
  const btn = document.getElementById("dlrAddPracticeBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Opening checkout…"; }
  try {
    const resp = await dlrApi(`${API_BASE}/billing/checkout/practice`, { method: "POST" });
    if (!resp.ok) {
      const code = await dlrParseCode(resp);
      if (msg) msg.textContent = code === "PRACTICE_REQUIRES_DEALERSHIP"
        ? "Only a dealership manager with an active plan can add Practice."
        : (resp.status === 503 ? "Practice isn't available yet — please try again later." : "Couldn't start checkout.");
      if (btn) { btn.disabled = false; btn.textContent = "Add Practice — $199/mo"; }
      return;
    }
    const data = await resp.json();
    if (data.url) chrome.tabs.create({ url: data.url });
    if (btn) { btn.disabled = false; btn.textContent = "Add Practice — $199/mo"; }
  } catch (e) {
    if (msg) msg.textContent = "Couldn't start checkout.";
    if (btn) { btn.disabled = false; btn.textContent = "Add Practice — $199/mo"; }
  }
}

async function dlrLoadPracticeHistory() {
  const box = document.getElementById("dlrPracticeHistory");
  if (!box) return;
  box.innerHTML = '<div class="dlr-muted">Loading…</div>';
  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions?limit=20`, {});
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">—</div>'; return; }
    const data = await resp.json();
    const items = (data.items || []).filter((s) => s.counted);
    if (!items.length) { box.innerHTML = '<div class="dlr-muted">No practice sessions yet.</div>'; return; }
    box.innerHTML = items.map((s) => {
      const date = dlrShortDate(s.started_at);
      const car = s.car?.title ? dlrEsc(s.car.title) : "—";
      const score = (s.overall != null) ? `<span class="dlr-hist-score">${s.overall}/10</span>`
        : (s.status === "completed" ? "" : `<span class="dlr-hist-score dlr-hist-open">in progress</span>`);
      return `<div class="dlr-hist-row" data-id="${s.id}">
        <div class="dlr-hist-main">
          <div class="dlr-hist-scenario">${dlrEsc(s.scenario_label || s.scenario)}</div>
          <div class="dlr-hist-sub">${date} · ${car}</div>
        </div>
        ${score}
      </div>`;
    }).join("");
    box.querySelectorAll(".dlr-hist-row").forEach((el) => {
      el.addEventListener("click", () => dlrOpenHistorySession(parseInt(el.dataset.id, 10)));
    });
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">—</div>';
  }
}

async function dlrStartPractice() {
  const msg = document.getElementById("dlrPracticeStartMsg");
  if (msg) msg.textContent = "";
  if (!dlrPr.scenario) { if (msg) msg.textContent = "Pick a scenario first."; return; }
  if (!dlrPr.car) { if (msg) msg.textContent = "Pick a car first."; return; }

  const btn = document.getElementById("dlrStartPracticeBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Starting…"; }
  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: dlrPr.scenario, difficulty: dlrPr.difficulty, inventory_id: dlrPr.car.id }),
    });
    if (resp.status === 403) {
      const code = await dlrParseCode(resp);
      if (msg) msg.textContent = code === "PRACTICE_LIMIT"
        ? "You've hit your monthly limit."
        : "Practice isn't available on your plan yet.";
      await dlrPracticeShowHome();  // refresh the paywall/counts
      return;
    }
    if (!resp.ok) { if (msg) msg.textContent = "Couldn't start the session. Try again."; return; }
    const data = await resp.json();
    dlrPr.session = data;
    dlrPr.turns = [{ role: "customer", text: data.opening.text, idx: data.opening.idx }];
    dlrPr.repTurns = 0;
    dlrPr.done = false;
    dlrPr.startMs = Date.now();
    dlrPr.firstMsgMs = 0;
    dlrPr.carLabel = dlrCarBannerLabel(dlrPr.car);
    dlrOpenSessionScreen();
    if (dlrPr.voiceOn) dlrPlayTts(data.opening.idx);
  } catch (e) {
    if (msg) msg.textContent = "Couldn't start the session. Try again.";
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Start practice"; }
  }
}

// Banner label for a picked car: "2022 Honda CR-V EX · $28,995".
function dlrCarBannerLabel(car) {
  if (!car) return "";
  const price = dlrPrice(car.price);
  return dlrTitle(car) + (price ? " · " + price : "");
}

function dlrOpenSessionScreen() {
  dlrPracticeShowView("dlrPracticeSession");
  document.getElementById("dlrSessionDone").style.display = "none";
  // Selected-vehicle banner.
  const banner = document.getElementById("dlrSessionCar");
  if (banner) {
    if (dlrPr.carLabel) { banner.innerHTML = `🚗 ${dlrEsc(dlrPr.carLabel)}`; banner.style.display = "block"; }
    else { banner.style.display = "none"; }
  }
  const input = document.getElementById("dlrChatInput");
  if (input) { input.value = ""; input.disabled = false; dlrAutosize(input); }
  const send = document.getElementById("dlrChatSend");
  if (send) send.disabled = false;
  const mic = document.getElementById("dlrMicBtn");
  if (mic && DLR_SR) mic.disabled = false;
  const end = document.getElementById("dlrEndScoreBtn");
  if (end) { end.disabled = false; end.textContent = "End & score"; }
  const il = document.getElementById("dlrInterim");
  if (il) il.textContent = "";
  dlrRenderChat();
  dlrUpdateSessionMeta();
  if (dlrPr.timer) clearInterval(dlrPr.timer);
  dlrPr.timer = setInterval(dlrUpdateSessionMeta, 1000);
}

function dlrRenderChat() {
  const chat = document.getElementById("dlrChat");
  if (!chat) return;
  chat.innerHTML = dlrPr.turns.map((t) => `
    <div class="dlr-bubble ${t.role === "rep" ? "dlr-bubble-rep" : "dlr-bubble-cust"}">
      ${dlrEsc(t.text)}
      ${t.role === "customer" ? `<button class="dlr-replay" data-idx="${t.idx}" title="Play">🔊</button>` : ""}
    </div>`).join("");
  chat.querySelectorAll(".dlr-replay").forEach((b) => {
    b.addEventListener("click", () => dlrPlayTts(parseInt(b.dataset.idx, 10), true));
  });
  chat.scrollTop = chat.scrollHeight;
}

function dlrUpdateSessionMeta() {
  const meta = document.getElementById("dlrSessionMeta");
  if (!meta || !dlrPr.session) return;
  const limits = dlrPr.session.limits || { max_rep_turns: 10, max_minutes: 8 };
  // The clock starts at the FIRST rep message (matches the backend's first_message_at),
  // so reading the opening line / composing turn 1 doesn't burn the time budget.
  const elapsed = dlrPr.firstMsgMs ? Math.floor((Date.now() - dlrPr.firstMsgMs) / 1000) : 0;
  const mm = Math.floor(elapsed / 60), ss = String(elapsed % 60).padStart(2, "0");
  meta.textContent = `Turn ${dlrPr.repTurns}/${limits.max_rep_turns} · ${mm}:${ss}`;
  // Client-side time guard (backend also enforces) — only once the clock is running.
  if (!dlrPr.done && dlrPr.firstMsgMs && elapsed >= (limits.max_minutes || 8) * 60) dlrMarkDone();
}

function dlrMarkDone() {
  dlrPr.done = true;
  const input = document.getElementById("dlrChatInput");
  if (input) input.disabled = true;
  const send = document.getElementById("dlrChatSend");
  if (send) send.disabled = true;
  const mic = document.getElementById("dlrMicBtn");
  if (mic) mic.disabled = true;
  document.getElementById("dlrSessionDone").style.display = "block";
  if (dlrPr.timer) { clearInterval(dlrPr.timer); dlrPr.timer = null; }
}

async function dlrSendTurn() {
  if (dlrPr.done || !dlrPr.session) return;
  const input = document.getElementById("dlrChatInput");
  const text = (input?.value || "").trim();
  if (!text) return;
  const mode = dlrPr.lastInputMode === "voice" ? "voice" : "typed";
  dlrPr.lastInputMode = "typed";

  const send = document.getElementById("dlrChatSend");
  if (send) send.disabled = true;
  if (input) input.disabled = true;

  // Start the time clock on the first message (matches backend first_message_at).
  if (!dlrPr.firstMsgMs) dlrPr.firstMsgMs = Date.now();

  // Optimistic rep bubble.
  dlrPr.turns.push({ role: "rep", text, idx: null });
  dlrRenderChat();
  if (input) { input.value = ""; dlrAutosize(input); }

  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions/${dlrPr.session.session_id}/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, input_mode: mode }),
    });
    if (!resp.ok) {
      // Roll back the optimistic bubble.
      dlrPr.turns.pop();
      dlrRenderChat();
      if (resp.status === 409) { dlrMarkDone(); }
      if (input) { input.disabled = false; input.value = text; }
      if (send) send.disabled = false;
      return;
    }
    const data = await resp.json();
    if (data.done && !data.reply) {
      // Already at the cap — no reply generated; rep bubble stays, prompt to score.
      dlrPr.repTurns = data.rep_turns ?? dlrPr.repTurns;
      dlrMarkDone();
      return;
    }
    dlrPr.repTurns = data.rep_turns ?? (dlrPr.repTurns + 1);
    if (data.reply) {
      dlrPr.turns.push({ role: "customer", text: data.reply.text, idx: data.reply.idx });
      dlrRenderChat();
      if (dlrPr.voiceOn) dlrPlayTts(data.reply.idx);
    }
    if (data.done) {
      dlrMarkDone();
    } else {
      if (input) { input.disabled = false; input.focus(); }
      if (send) send.disabled = false;
    }
    dlrUpdateSessionMeta();
  } catch (e) {
    dlrPr.turns.pop();
    dlrRenderChat();
    if (input) { input.disabled = false; input.value = text; }
    if (send) send.disabled = false;
  }
}

async function dlrPlayTts(turnIdx, force) {
  if (!force && !dlrPr.voiceOn) return;
  if (!dlrPr.session) return;
  try {
    if (dlrPr.audio) { try { dlrPr.audio.pause(); } catch (e) {} }
    const resp = await dlrApi(`${API_BASE}/practice/sessions/${dlrPr.session.session_id}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turn_idx: turnIdx }),
    });
    if (!resp.ok) return;  // ElevenLabs/TTS failure → silent (text already shown)
    const data = await resp.json();
    if (!data.url) return;
    dlrPr.audio = new Audio(data.url);
    dlrPr.audio.play().catch(() => {});
  } catch (e) { /* silent */ }
}

async function dlrEndScore() {
  if (!dlrPr.session) return;
  const btn = document.getElementById("dlrEndScoreBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Scoring…"; }
  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions/${dlrPr.session.session_id}/end`, { method: "POST" });
    if (!resp.ok) {
      if (btn) { btn.disabled = false; btn.textContent = "End & score"; }
      alert("Couldn't score this session. Please try again.");
      return;
    }
    const data = await resp.json();
    dlrPracticeCleanup();
    if (data.status === "abandoned") {
      // Never engaged — just go home.
      dlrPracticeShowHome();
      return;
    }
    dlrRenderScore(data, dlrPr.session.session_id);
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = "End & score"; }
    alert("Couldn't score this session. Please try again.");
  }
}

function dlrRenderScore(data, sessionId) {
  dlrPracticeShowView("dlrPracticeScore");
  const body = document.getElementById("dlrScoreBody");
  if (!body) return;
  const scores = data.scores || {};
  const overall = data.overall != null ? data.overall : (scores.overall != null ? scores.overall : null);
  const bars = Object.keys(DLR_SKILL_LABELS).map((k) => {
    const v = scores[k];
    if (v == null) {
      return `<div class="dlr-skill">
        <div class="dlr-skill-top"><span>${DLR_SKILL_LABELS[k]}</span><span class="dlr-skill-na">not tested</span></div>
        <div class="dlr-skill-bar"><div class="dlr-skill-fill dlr-skill-fill-na" style="width:0%"></div></div>
      </div>`;
    }
    const pct = Math.max(0, Math.min(100, v * 10));
    return `<div class="dlr-skill">
      <div class="dlr-skill-top"><span>${DLR_SKILL_LABELS[k]}</span><span>${v}/10</span></div>
      <div class="dlr-skill-bar"><div class="dlr-skill-fill" style="width:${pct}%"></div></div>
    </div>`;
  }).join("");
  const tips = (data.tips || []).map((t) => `<li>${dlrEsc(t)}</li>`).join("");

  body.innerHTML = `
    <div class="dlr-score-overall">
      <div class="dlr-score-num">${overall != null ? overall : "—"}<span class="dlr-score-den">/10</span></div>
      <div class="dlr-score-overall-label">Overall</div>
    </div>
    ${data.summary ? `<div class="dlr-score-summary">${dlrEsc(data.summary)}</div>` : ""}
    <div class="dlr-section-head"><span>Skills</span></div>
    <div class="dlr-skills">${bars}</div>
    ${tips ? `<div class="dlr-section-head"><span>Coaching tips</span></div><ul class="dlr-tips">${tips}</ul>` : ""}
    <div class="dlr-score-actions">
      <button class="dlr-secondary-btn" id="dlrViewTranscript">View transcript</button>
      <button class="dlr-primary-btn" id="dlrPracticeAgain">Practice again</button>
    </div>
    <div id="dlrTranscriptBox" class="dlr-transcript" style="display:none"></div>`;

  document.getElementById("dlrPracticeAgain")?.addEventListener("click", () => dlrPracticeShowHome());
  document.getElementById("dlrViewTranscript")?.addEventListener("click", () => dlrShowTranscript(sessionId));
}

async function dlrShowTranscript(sessionId) {
  const box = document.getElementById("dlrTranscriptBox");
  if (!box) return;
  box.style.display = "block";
  box.innerHTML = '<div class="dlr-muted">Loading transcript…</div>';
  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions/${sessionId}`, {});
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">Couldn\'t load the transcript.</div>'; return; }
    const data = await resp.json();
    if (data.transcript_purged) {
      box.innerHTML = '<div class="dlr-muted">This transcript was deleted (kept 30 days). Your score is saved.</div>';
      return;
    }
    const t = data.transcript || [];
    if (!t.length) { box.innerHTML = '<div class="dlr-muted">No transcript.</div>'; return; }
    box.innerHTML = t.map((turn) => `
      <div class="dlr-bubble ${turn.role === "rep" ? "dlr-bubble-rep" : "dlr-bubble-cust"}">${dlrEsc(turn.text)}</div>
    `).join("");
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">Couldn\'t load the transcript.</div>';
  }
}

// Open a past session from history: completed → score screen; active → resume not
// supported, so just show its transcript via the score view skeleton.
async function dlrOpenHistorySession(sessionId) {
  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions/${sessionId}`, {});
    if (!resp.ok) return;
    const data = await resp.json();
    if (data.status === "completed") {
      dlrRenderScore(data, sessionId);
      dlrShowTranscript(sessionId);
    } else {
      // Not scored yet (abandoned/active) — show transcript only.
      dlrPracticeShowView("dlrPracticeScore");
      const body = document.getElementById("dlrScoreBody");
      if (body) {
        body.innerHTML = `<div class="dlr-muted">This session wasn't scored.</div>
          <div class="dlr-score-actions"><button class="dlr-primary-btn" id="dlrPracticeAgain">Back</button></div>
          <div id="dlrTranscriptBox" class="dlr-transcript"></div>`;
        document.getElementById("dlrPracticeAgain")?.addEventListener("click", () => dlrPracticeShowHome());
        dlrShowTranscript(sessionId);
      }
    }
  } catch (e) {}
}

function dlrPracticeCleanup() {
  if (dlrPr.timer) { clearInterval(dlrPr.timer); dlrPr.timer = null; }
  if (dlrPr.audio) { try { dlrPr.audio.pause(); } catch (e) {} dlrPr.audio = null; }
  dlrStopTalk();
}

// ── Voice input (hold-to-talk) ────────────────────────────────
let dlrMicGranted = false;

function dlrInterimMsg(html) {
  const il = document.getElementById("dlrInterim");
  if (il) il.innerHTML = html;
}

// Offer the one-time grant tab when the side panel can't get the mic directly.
function dlrShowEnableMic() {
  dlrInterimMsg(
    'Microphone is blocked. <a href="#" id="dlrEnableMicLink">Enable microphone</a> (one-time), then hold to talk.'
  );
  document.getElementById("dlrEnableMicLink")?.addEventListener("click", (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL("popup/enable-mic.html") });
  });
}

// Make sure the extension origin has mic permission. Prompts once; later calls are cheap.
async function dlrEnsureMic() {
  if (dlrMicGranted) return true;
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return true; // let SR try
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    dlrMicGranted = true;
    return true;
  } catch (e) {
    return false;
  }
}

function dlrBuildRecognition() {
  const r = new DLR_SR();
  r.lang = dlrSrLang();
  r.interimResults = true;
  r.continuous = true;
  r.maxAlternatives = 1;
  r.onstart = () => {
    const mic = document.getElementById("dlrMicBtn");
    if (mic) mic.classList.add("live");
    dlrInterimMsg("Listening…");
  };
  r.onresult = (ev) => {
    // Rebuild interim fresh each event; accumulate finalized chunks into dlrVoiceFinal.
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const res = ev.results[i];
      if (res.isFinal) dlrVoiceFinal += res[0].transcript;
      else interim += res[0].transcript;
    }
    dlrVoiceInterim = interim;
    dlrInterimMsg(dlrEsc((dlrVoiceFinal + " " + dlrVoiceInterim).trim()));
  };
  r.onerror = (ev) => {
    if (ev && (ev.error === "not-allowed" || ev.error === "service-not-allowed")) {
      dlrMicGranted = false;
      dlrShowEnableMic();
    }
    // 'no-speech' / 'aborted' → ignore (typing still works).
  };
  r.onend = () => {
    const mic = document.getElementById("dlrMicBtn");
    if (mic) mic.classList.remove("live");
    if (dlrHolding) {
      // Auto-ended while the button is still held → fold any pending interim into
      // final (so the restart gap can't drop it) and keep listening.
      if (dlrVoiceInterim) {
        dlrVoiceFinal += (dlrVoiceFinal ? " " : "") + dlrVoiceInterim;
        dlrVoiceInterim = "";
      }
      try { r.start(); } catch (e) {}
    } else {
      // Released → stop() has finalized the audio; commit final + any leftover interim.
      dlrCommitVoice();
    }
  };
  return r;
}

// Put the recognized speech into the input (final + interim, so the tail isn't lost).
function dlrCommitVoice() {
  const text = (dlrVoiceFinal + " " + dlrVoiceInterim).replace(/\s+/g, " ").trim();
  dlrVoiceFinal = "";
  dlrVoiceInterim = "";
  dlrInterimMsg("");
  if (!text) return;
  const input = document.getElementById("dlrChatInput");
  if (input) {
    input.value = (input.value ? input.value.trim() + " " : "") + text;
    dlrPr.lastInputMode = "voice";
    dlrAutosize(input);
    input.focus();
  }
}

async function dlrStartTalk() {
  if (!DLR_SR || dlrHolding || dlrPr.done) return;
  dlrHolding = true;
  dlrVoiceFinal = "";
  dlrVoiceInterim = "";
  dlrInterimMsg("Starting mic…");

  const ok = await dlrEnsureMic();
  if (!dlrHolding) return;            // released before the prompt resolved
  if (!ok) { dlrHolding = false; dlrShowEnableMic(); return; }

  dlrRecog = dlrBuildRecognition();
  try { dlrRecog.start(); }
  catch (e) { dlrHolding = false; dlrShowEnableMic(); }
}

function dlrStopTalk() {
  if (!dlrHolding) return;
  dlrHolding = false;
  // Don't commit here — call stop() and let onend commit AFTER the engine finalizes
  // the trailing audio (committing synchronously dropped the last words).
  if (dlrRecog) { try { dlrRecog.stop(); } catch (e) { dlrCommitVoice(); } }
  else { dlrCommitVoice(); }
}

/* ════════════════════════ PREP ════════════════════════ */

let dlrPrepCars = [];  // selected cars for a new prep (max 3)

function dlrSetupPrep() {
  document.getElementById("dlrPrepNewBtn")?.addEventListener("click", () => dlrPrepShowForm());
  document.getElementById("dlrPrepFormBack")?.addEventListener("click", () => dlrPrepShowHome());
  document.getElementById("dlrPrepBriefingBack")?.addEventListener("click", () => dlrPrepShowHome());
  document.getElementById("dlrPrepGenBtn")?.addEventListener("click", dlrPrepGenerate);

  const carSearch = document.getElementById("dlrPrepCarSearch");
  carSearch?.addEventListener("input", dlrDebounce(() => {
    dlrPickerSearch(carSearch.value.trim(), "dlrPrepCarResults", (car) => {
      if (dlrPrepCars.length >= 3) return;
      if (dlrPrepCars.some((c) => c.id === car.id)) return;
      dlrPrepCars.push(car);
      carSearch.value = "";
      dlrRenderPrepPicked();
    });
  }, 300));
}

function dlrPrepShowView(which) {
  ["dlrPrepHome", "dlrPrepForm", "dlrPrepBriefing"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = (id === which) ? "block" : "none";
  });
}

function dlrPrepShowForm() {
  dlrPrepCars = [];
  const name = document.getElementById("dlrPrepName");
  const notes = document.getElementById("dlrPrepNotes");
  const msg = document.getElementById("dlrPrepFormMsg");
  if (name) name.value = "";
  if (notes) notes.value = "";
  if (msg) msg.textContent = "";
  document.getElementById("dlrPrepCarResults").innerHTML = "";
  dlrRenderPrepPicked();
  dlrPrepShowView("dlrPrepForm");
}

function dlrRenderPrepPicked() {
  const box = document.getElementById("dlrPrepPicked");
  if (!box) return;
  if (!dlrPrepCars.length) { box.innerHTML = '<div class="dlr-muted">No cars yet (pick 1–3).</div>'; return; }
  box.innerHTML = dlrPrepCars.map((c, i) => {
    const price = dlrPrice(c.price);
    return `<div class="dlr-car-banner dlr-car-banner-pick">
      <span>🚗 ${dlrEsc(dlrTitle(c))}${price ? " · " + dlrEsc(price) : ""}</span>
      <button class="dlr-chip-x" data-i="${i}" aria-label="Remove">✕</button></div>`;
  }).join("");
  box.querySelectorAll(".dlr-chip-x").forEach((b) => {
    b.addEventListener("click", () => {
      dlrPrepCars.splice(parseInt(b.dataset.i, 10), 1);
      dlrRenderPrepPicked();
    });
  });
}

async function dlrPrepGenerate() {
  const msg = document.getElementById("dlrPrepFormMsg");
  if (msg) msg.textContent = "";
  const name = (document.getElementById("dlrPrepName")?.value || "").trim();
  const notes = (document.getElementById("dlrPrepNotes")?.value || "").trim();
  if (!name) { if (msg) msg.textContent = "Enter the customer's first name."; return; }
  if (!dlrPrepCars.length) { if (msg) msg.textContent = "Pick at least one car."; return; }

  const btn = document.getElementById("dlrPrepGenBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Generating…"; }
  try {
    const resp = await dlrApi(`${API_BASE}/appointment-preps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customer_name: name, inventory_ids: dlrPrepCars.map((c) => c.id), notes: notes || null }),
    });
    if (resp.status === 502) { if (msg) msg.textContent = "Briefing is unavailable right now. Try again shortly."; return; }
    if (!resp.ok) { if (msg) msg.textContent = "Couldn't generate the briefing."; return; }
    const prep = await resp.json();
    dlrRenderBriefing(prep);
  } catch (e) {
    if (msg) msg.textContent = "Couldn't generate the briefing.";
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Generate briefing"; }
  }
}

async function dlrPrepShowHome() {
  dlrPrepShowView("dlrPrepHome");
  const box = document.getElementById("dlrPrepList");
  if (!box) return;
  box.innerHTML = '<div class="dlr-muted">Loading…</div>';
  try {
    const resp = await dlrApi(`${API_BASE}/appointment-preps?limit=20`, {});
    if (!resp.ok) { box.innerHTML = '<div class="dlr-muted">—</div>'; return; }
    const data = await resp.json();
    const items = data.items || [];
    if (!items.length) { box.innerHTML = '<div class="dlr-muted">No preps yet.</div>'; return; }
    box.innerHTML = items.map((p) => `
      <div class="dlr-prep-row" data-id="${p.id}">
        <div class="dlr-prep-name">${dlrEsc(p.customer_name)}</div>
        <div class="dlr-prep-date">${dlrShortDate(p.created_at)}${p.purged ? " · expired" : ""}</div>
      </div>`).join("");
    box.querySelectorAll(".dlr-prep-row").forEach((el) => {
      el.addEventListener("click", () => dlrOpenPrep(parseInt(el.dataset.id, 10)));
    });
  } catch (e) {
    box.innerHTML = '<div class="dlr-muted">—</div>';
  }
}

async function dlrOpenPrep(id) {
  dlrPrepShowView("dlrPrepBriefing");
  const body = document.getElementById("dlrBriefingBody");
  if (body) body.innerHTML = '<div class="dlr-muted">Loading…</div>';
  try {
    const resp = await dlrApi(`${API_BASE}/appointment-preps/${id}`, {});
    if (!resp.ok) { if (body) body.innerHTML = '<div class="dlr-muted">Couldn\'t load this prep.</div>'; return; }
    const prep = await resp.json();
    dlrRenderBriefing(prep);
  } catch (e) {
    if (body) body.innerHTML = '<div class="dlr-muted">Couldn\'t load this prep.</div>';
  }
}

function dlrRenderBriefing(prep) {
  dlrPrepShowView("dlrPrepBriefing");
  const body = document.getElementById("dlrBriefingBody");
  if (!body) return;
  const b = prep.briefing || {};
  if (prep.purged || !prep.briefing) {
    body.innerHTML = `<div class="dlr-detail-title">${dlrEsc(prep.customer_name)}</div>
      <div class="dlr-muted">This prep's details were cleared (kept 90 days).</div>`;
    return;
  }

  const perCar = (b.per_car || []).map((car) => {
    const tps = (car.talking_points || []).map((tp) =>
      `<div class="dlr-hl"><div class="dlr-hl-title">${dlrEsc(tp.title)}</div><div class="dlr-hl-detail">${dlrEsc(tp.detail)}</div></div>`
    ).join("");
    return `<div class="dlr-brief-car">
      <div class="dlr-brief-car-title">${dlrEsc(car.title)}</div>
      ${tps || '<div class="dlr-muted">No talking points.</div>'}
    </div>`;
  }).join("");

  const objections = (b.objections || []).map((o) =>
    `<div class="dlr-obj"><div class="dlr-obj-q">“${dlrEsc(o.objection)}”</div><div class="dlr-obj-a">${dlrEsc(o.response)}</div></div>`
  ).join("");

  const questions = (b.discovery_questions || []).map((q) => `<li>${dlrEsc(q)}</li>`).join("");

  const alts = (b.alternatives || []).map((a) => {
    const price = a.price != null ? dlrPrice(a.price) : "";
    return `<div class="dlr-alt-row">${dlrEsc(a.title)}${price ? " · " + price : ""}</div>`;
  }).join("");

  body.innerHTML = `
    <div class="dlr-detail-title">${dlrEsc(prep.customer_name)}</div>
    ${prep.notes ? `<div class="dlr-brief-notes">${dlrEsc(prep.notes)}</div>` : ""}

    <div class="dlr-section-head"><span>Talking points</span></div>
    ${perCar || '<div class="dlr-muted">—</div>'}

    ${objections ? `<div class="dlr-section-head"><span>Likely objections</span></div>${objections}` : ""}
    ${questions ? `<div class="dlr-section-head"><span>Discovery questions</span></div><ul class="dlr-questions">${questions}</ul>` : ""}
    ${alts ? `<div class="dlr-section-head"><span>Alternatives</span></div><div class="dlr-alts-list">${alts}</div>` : ""}

    <button class="dlr-primary-btn" id="dlrPracticeAppt">🎯 Practice this appointment</button>
    <div id="dlrPracticeApptMsg" class="dlr-form-msg"></div>`;

  const firstCarTitle = (b.per_car && b.per_car[0] && b.per_car[0].title) ? b.per_car[0].title : "";
  document.getElementById("dlrPracticeAppt")?.addEventListener("click", () => dlrPracticeAppointment(prep.id, firstCarTitle));
}

async function dlrPracticeAppointment(prepId, carLabel) {
  const msg = document.getElementById("dlrPracticeApptMsg");
  const btn = document.getElementById("dlrPracticeAppt");
  if (btn) { btn.disabled = true; btn.textContent = "Starting…"; }
  if (msg) msg.textContent = "";
  try {
    const resp = await dlrApi(`${API_BASE}/practice/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: "appointment", prep_id: prepId }),
    });
    if (resp.status === 403) {
      const code = await dlrParseCode(resp);
      if (msg) msg.textContent = code === "PRACTICE_LIMIT"
        ? "You've hit your monthly practice limit."
        : "Practice isn't available on your plan yet.";
      if (btn) { btn.disabled = false; btn.textContent = "🎯 Practice this appointment"; }
      return;
    }
    if (!resp.ok) { if (msg) msg.textContent = "Couldn't start practice."; if (btn) { btn.disabled = false; btn.textContent = "🎯 Practice this appointment"; } return; }
    const data = await resp.json();
    // Switch into the Practice sub-view and drop straight into the session
    // (dlrSelectSubNav toggles the view without loading the home screen).
    dlrPracticeCleanup();
    dlrSelectSubNav("practice");
    dlrPr.session = data;
    dlrPr.turns = [{ role: "customer", text: data.opening.text, idx: data.opening.idx }];
    dlrPr.repTurns = 0;
    dlrPr.done = false;
    dlrPr.startMs = Date.now();
    dlrPr.firstMsgMs = 0;
    dlrPr.carLabel = carLabel || "";
    const { practice_voice_on } = await chrome.storage.local.get("practice_voice_on");
    dlrPr.voiceOn = practice_voice_on !== false;
    dlrOpenSessionScreen();
    if (dlrPr.voiceOn) dlrPlayTts(data.opening.idx);
  } catch (e) {
    if (msg) msg.textContent = "Couldn't start practice.";
    if (btn) { btn.disabled = false; btn.textContent = "🎯 Practice this appointment"; }
  }
}

// ── Date helper ───────────────────────────────────────────────
function dlrShortDate(s) {
  if (!s) return "";
  try {
    // Backend datetimes are naive UTC — append Z so JS doesn't read them as local.
    const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch (e) { return ""; }
}
