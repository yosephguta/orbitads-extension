
/**
 * DealersOrbit Content Script
 * ────────────────────────
 * Injected into vehicle listing pages by Chrome.
 * 
 * Responsibilities:
 *   1. Detect if this is a vehicle listing page
 *   2. Find car cards on inventory pages
 *   3. Inject "Import to DealersOrbit" buttons
 *   4. Scrape vehicle data when button is clicked
 *   5. Send data to background.js for queue processing
 */

// ── Constants ─────────────────────────────────────────────────
const BUTTON_CLASS = "dealersorbit-import-btn";
const INJECTED_ATTR = "data-dealersorbit-injected";
const BRAND_COLOR = "#1a56db";
const BRAND_COLOR_HOV = "#1e40af";

// VIN pattern — 17 alphanumeric characters (no I, O, Q)
const VIN_REGEX = /\b([A-HJ-NPR-Z0-9]{17})\b/;

// Price pattern — e.g. $19,995 or $19995
const PRICE_REGEX = /\$[\d,]+/;

// Year pattern — 4 digits starting with 19 or 20
const YEAR_REGEX = /\b(19|20)\d{2}\b/;

// Common car makes for detection
const CAR_MAKES = [
  "acura", "alfa", "audi", "bmw", "buick", "cadillac", "chevrolet", "chevy",
  "chrysler", "dodge", "ferrari", "fiat", "ford", "genesis", "gmc", "honda",
  "hyundai", "infiniti", "jaguar", "jeep", "kia", "lamborghini", "land rover",
  "lexus", "lincoln", "maserati", "mazda", "mercedes", "mini", "mitsubishi",
  "nissan", "porsche", "ram", "rivian", "rolls", "subaru", "tesla", "toyota",
  "volkswagen", "volvo", "vw",
];

// Get config for current domain from background script
async function getDealershipConfig() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: "GET_CONFIG", domain: window.location.hostname },
      (response) => resolve(response?.config || null)
    );
  });
}

// ── Page detection ────────────────────────────────────────────
/**
 * Score this page to determine if it's a vehicle listing page.
 * Returns true if we're confident this is a vehicle page.
 */
function isVehiclePage() {
  const text = document.body.innerText.toLowerCase();
  let score = 0;

  // URL signals
  const url = window.location.href.toLowerCase();
  const urlSignals = [
    "inventory", "vehicle", "listing", "used", "new-cars", "certified",
    "for-sale", "pre-owned", "stock",
  ];
  if (urlSignals.some(s => url.includes(s))) score += 3;

  // DOM signals — price elements
  const priceEls = document.querySelectorAll(
    '[class*="price"],[id*="price"],[data-price]'
  );
  if (priceEls.length > 0) score += 2;

  // DOM signals — VIN anywhere on page
  if (VIN_REGEX.test(document.body.innerText)) score += 3;

  // DOM signals — year/make pattern in text
  if (YEAR_REGEX.test(text)) score += 1;
  if (CAR_MAKES.some(make => text.includes(make))) score += 2;

  // DOM signals — common listing page classes
  const listingSignals = [
    '[class*="vehicle"]', '[class*="listing"]', '[class*="inventory"]',
    '[class*="car-card"]', '[class*="vehicle-card"]', '[class*="result-item"]',
  ];
  const hasListingElements = listingSignals.some(
    sel => document.querySelector(sel) !== null
  );
  if (hasListingElements) score += 3;

  return score >= 4;
}


/**
 * Determine if this is an inventory page (multiple cars)
 * or a single vehicle detail page.
 */
function getPageType() {
  const url = window.location.href.toLowerCase();

  // Single listing signals in URL
  const singleSignals = [
    /\/vin\//, /\/vehicle\//, /\/listing\//,
    /[a-hj-npr-z0-9]{17}/i,   // VIN in URL
    /\/detail\//, /\/vdp\//,
  ];
  if (singleSignals.some(r => r.test(url))) return "single";

  // If we find many similar repeated card-like elements → inventory
  const candidateCards = findCarCards();
  if (candidateCards.length >= 2) return "inventory";

  // Single car detail page
  return "single";
}


// ── Car card detection ────────────────────────────────────────
/**
 * Find car cards on an inventory page.
 * Uses a scoring approach since every site has different HTML.
 * Returns array of DOM elements, each representing one car.
 */
function findCarCards() {
  // Candidate selectors — common patterns across dealership sites
  const candidateSelectors = [
    // Cars.com search results — fuse-card web components with JSON data
    'fuse-card[data-listing-id]',
    // Cars.com dealer inventory pages — shop_card divs
    'div[data-qa="shop_card"]',
    // CarGurus inventory tiles
    'div[data-testid="srp-listing-tile"]',
    // Generic card patterns
    '[class*="vehicle-card"]',
    '[class*="car-card"]',
    '[class*="inventory-item"]',
    '[class*="listing-item"]',
    '[class*="result-item"]',
    '[class*="vehicle-item"]',
    '[class*="search-result"]',
    // CarGurus
    '[data-cg-ft="srp-listing-blade"]',
    // AutoTrader
    '[data-qaid="cntnr-lstng-tile"]',
    // Generic
    '.inventory-listing',
    '.vehicle-listing',
    '.car-listing',
  ];

  let bestCards = [];

  for (const selector of candidateSelectors) {
    try {
      const els = Array.from(document.querySelectorAll(selector));
      if (els.length >= 2) {
        // Score each element — does it look like a car card?
        const scored = els.filter(el => scoreCardElement(el) >= 2);
        if (scored.length > bestCards.length) {
          bestCards = scored;
        }
      }
    } catch (e) {
      // Invalid selector — skip
    }
  }

  // Fallback: find repeated elements with car-like content
  if (bestCards.length === 0) {
    bestCards = findRepeatedCarElements();
  }

  return bestCards;
}


/**
 * Score a DOM element — how likely is it to be a car card?
 */
function scoreCardElement(el) {
  const text = el.innerText || "";
  const html = el.innerHTML || "";
  let score = 0;

  if (PRICE_REGEX.test(text)) score += 2;
  if (YEAR_REGEX.test(text)) score += 1;
  if (VIN_REGEX.test(text)) score += 2;
  if (CAR_MAKES.some(m => text.toLowerCase().includes(m))) score += 1;
  if (el.querySelector("img")) score += 1;  // has an image

  // Penalize if too small (likely a nav item or footer link)
  const rect = el.getBoundingClientRect();
  if (rect.width < 100 || rect.height < 100) score -= 3;

  return score;
}


/**
 * Fallback: find repeated similar elements that look like car cards.
 * Looks for elements with the same tag/class that appear 3+ times.
 */
function findRepeatedCarElements() {
  const counts = {};
  const allEls = document.querySelectorAll("article, li, div[class]");

  allEls.forEach(el => {
    const key = el.tagName + "." + (el.className || "").split(" ")[0];
    if (!counts[key]) counts[key] = [];
    counts[key].push(el);
  });

  // Find groups of 3+ repeated elements that score as car cards
  for (const [key, els] of Object.entries(counts)) {
    if (els.length >= 3) {
      const scored = els.filter(el => scoreCardElement(el) >= 2);
      if (scored.length >= 3) return scored;
    }
  }

  return [];
}


// ── Data scraping ─────────────────────────────────────────────
/**
 * Scrape vehicle data from a car card element (inventory page)
 * or from the full page (single listing page).
 */
/**
 * Cars.com dealer inventory page scraper — reads data-override-payload attribute.
 * Used on /dealers/{id}/{name}/inventory/ pages which use div[data-qa="shop_card"].
 */
function scrapeCarsDotComDealerCard(card) {
  try {
    const raw = card.getAttribute('data-override-payload');
    const data = raw ? JSON.parse(raw) : {};

    // Title from the heading element (already properly cased, e.g. "2025 Honda CR-V Hybrid Sport-L")
    const titleEl = card.querySelector('[data-qa="title"]');
    const titleText = titleEl?.textContent?.trim() || '';

    const year = data.model_year?.toString() || null;

    // Title-case the make (data has it lowercase: "honda" → "Honda")
    const makeLower = data.make || '';
    const make = makeLower.split(' ')
      .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || null;

    // Model from title text (more accurate than the URL-slug in data)
    // "2025 Honda CR-V Hybrid Sport-L" → strip year + make → "CR-V Hybrid Sport-L"
    let model = null;
    if (titleText && year && make) {
      model = titleText
        .replace(year, '')
        .replace(new RegExp(make.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '')
        .trim() || null;
    }

    // Listing URL
    const linkEl = card.querySelector('a.shop-card-link, a[href*="/vehicledetail/"]');
    const href = linkEl?.getAttribute('href') || '';
    const listingUrl = href
      ? (href.startsWith('http') ? href : 'https://www.cars.com' + href)
      : window.location.href;

    // Price from DOM first, fall back to data attribute
    const priceEl = card.querySelector('[data-qa="primary-price"]');
    const priceMatch = priceEl?.textContent?.match(/\$[\d,]+/);
    const priceNum = parseInt(data.price || '0');
    const price = priceMatch ? priceMatch[0]
      : (priceNum > 0 ? '$' + priceNum.toLocaleString() : null);

    // Mileage
    let mileage = null;
    if ((data.stock_type || '').toLowerCase() === 'new') {
      mileage = 'New';
    } else {
      const mileageEl = card.querySelector('[data-qa="mileage"]');
      const mileageMatch = mileageEl?.textContent?.match(/([\d,]+)/);
      if (mileageMatch) mileage = mileageMatch[0] + ' mi';
    }

    // Single thumbnail photo, upgrade to xxlarge
    const imgEl = card.querySelector('img.vehicle-image, [data-qa="vehicle_image"] img');
    const imgSrc = (imgEl?.src || '').replace('/large/', '/xxlarge/').replace(/\?.*$/, '');
    const photos = imgSrc && imgSrc.startsWith('http') ? [imgSrc] : [];

    return {
      vin:         null,  // not on card, will be populated from VDP scrape
      year,
      make,
      model,
      trim:        null,
      title:       titleText || [year, make, model].filter(Boolean).join(' '),
      price,
      mileage,
      photos,
      listing_url: listingUrl,
      source_url:  window.location.href,
      scraped_at:  new Date().toISOString(),
    };
  } catch (e) {
    return null;
  }
}

/**
 * CarGurus inventory card scraper.
 * The hidden <dl> inside each card contains ALL vehicle data (VIN, colors, mileage, etc.)
 * in structured dt/dd pairs — no JSON attribute needed.
 */
function scrapeCarGurus(card) {
  try {
    // Parse the hidden dl — every field is a dt label + dd value
    const dl = card.querySelector('dl');
    const specs = {};
    if (dl) {
      Array.from(dl.querySelectorAll('dt')).forEach(dt => {
        const label = dt.textContent.replace(':', '').trim().toLowerCase();
        const dd = dt.nextElementSibling;
        if (dd) specs[label] = dd.textContent.trim();
      });
    }

    // Listing URL — full path to VDP
    const link = card.querySelector('a[data-testid="tile-link"]');
    const href = link?.getAttribute('href') || '';
    const listingUrl = href.startsWith('http') ? href : 'https://www.cargurus.com' + href;

    // Price from the visible price element
    const priceEl = card.querySelector('[data-testid="srp-tile-price"]');
    const priceMatch = priceEl?.textContent?.match(/\$[\d,]+/);
    const price = priceMatch ? priceMatch[0] : null;

    // Mileage — specs have it without " mi" suffix
    const mileageRaw = specs['mileage'];
    const mileage = mileageRaw ? mileageRaw.replace(/[^\d,]/g, '').trim()
      ? mileageRaw.replace(/[^\d,]/g, '').trim() + ' mi'
      : null : null;

    // Photo — strip query params from the listing thumbnail (already 1024×768)
    const imgEl = card.querySelector('img[data-testid="srp-listing-tile-image"]');
    const imgSrc = (imgEl?.src || imgEl?.getAttribute('src') || '').split('?')[0];
    const photos = imgSrc && imgSrc.startsWith('http') ? [imgSrc] : [];

    const year  = specs['year']  || null;
    const make  = specs['make']  || null;
    const model = specs['model'] || null;
    const vin   = specs['vin']   || null;

    // Trim from the visible subtitle (specs have a long trim+body+drivetrain string)
    const trimEl = card.querySelector('[data-cg-ft="vehicle"]');
    const trim = trimEl?.textContent?.trim() || null;

    return {
      vin,
      year,
      make,
      model,
      trim,
      title:          [year, make, model].filter(Boolean).join(' '),
      price,
      mileage,
      exterior_color: specs['exterior color'] || null,
      interior_color: specs['interior color'] || null,
      body_style:     specs['body type']      || null,
      photos,
      listing_url:    listingUrl,
      source_url:     window.location.href,
      scraped_at:     new Date().toISOString(),
    };
  } catch (e) {
    return null;
  }
}

function scrapeVehicleFromCard(card) {
  // Cars.com search results — fuse-card with data-vehicle-details JSON
  if (card.tagName.toLowerCase() === 'fuse-card') {
    const carsData = scrapeCarsDotCom(card);
    if (carsData) return carsData;
  }

  // Cars.com dealer inventory — div[data-qa="shop_card"] with data-override-payload
  if (card.getAttribute('data-qa') === 'shop_card') {
    const dealerData = scrapeCarsDotComDealerCard(card);
    if (dealerData) return dealerData;
  }

  // CarGurus inventory tile — div[data-testid="srp-listing-tile"]
  if (card.getAttribute('data-testid') === 'srp-listing-tile') {
    const cgData = scrapeCarGurus(card);
    if (cgData) return cgData;
  }

  // Generic scraper for all other sites
  const text = card.innerText || "";
  return {
    vin: extractVIN(text) || extractVIN(document.body.innerText),
    year: extractYear(text),
    make: extractMake(text),
    model: extractModel(card),
    trim: extractTrim(card),
    price: extractPrice(text),
    mileage: extractMileage(text),
    photos: extractPhotosFromCard(card),
    listing_url: extractListingUrl(card),
    source_url: window.location.href,
    scraped_at: new Date().toISOString(),
  };
}

/**
 * Cars.com specific scraper — reads JSON from data-vehicle-details attribute
 */
function scrapeCarsDotCom(card) {
  try {
    const raw = card.getAttribute('data-vehicle-details');
    if (!raw) return null;

    const data = JSON.parse(raw);

    // Listing URL from card-gallery data-card-href, then a[data-card-link], then listingId
    const galleryEl = card.querySelector('card-gallery');
    const cardHref = galleryEl?.getAttribute('data-card-href') ||
                     card.querySelector('a[data-card-link]')?.getAttribute('href') ||
                     (data.listingId ? `/vehicledetail/${data.listingId}/` : null);
    const listingUrl = cardHref
      ? (cardHref.startsWith('http') ? cardHref : 'https://www.cars.com' + cardHref)
      : window.location.href;

    // Dealer name — first .fuse-body-small with text-weaker CSS variable
    const dealerNameEl = Array.from(card.querySelectorAll('.fuse-body-small'))
      .find(el => (el.getAttribute('style') || '').includes('text-weaker'));
    const dealerName = dealerNameEl?.textContent?.trim() || null;

    // Price — data.price is a raw number string e.g. "56233"; parseInt formats correctly
    const priceNum = parseInt(data.price || '0');
    const price = priceNum > 0 ? '$' + priceNum.toLocaleString() : null;

    // Mileage — new cars have stockType "New"
    let mileage = null;
    if (data.stockType === 'New') {
      mileage = 'New';
    } else if (data.mileage) {
      const mi = parseInt(data.mileage);
      mileage = mi > 0 ? mi.toLocaleString() + ' mi' : null;
    }

    // Photos from card-gallery light DOM, upgrade /large/ → /xxlarge/ for better resolution
    const photos = [...new Set(
      Array.from(card.querySelectorAll('card-gallery img'))
        .map(img => (img.src || '').replace('/large/', '/xxlarge/').replace(/\?.*$/, ''))
        .filter(src => src && src.startsWith('http'))
    )].slice(0, 8);

    const year  = data.year?.toString() || null;
    const make  = data.make || null;
    const model = data.model || null;
    const trim  = data.trim || null;

    return {
      vin:            data.vin || null,
      year,
      make,
      model,
      trim,
      title:          [year, make, model, trim].filter(Boolean).join(' '),
      price,
      mileage,
      exterior_color: data.exteriorColor || null,
      body_style:     data.bodyStyle || null,
      dealer_name:    dealerName,
      photos,
      listing_url:    listingUrl,
      source_url:     window.location.href,
      scraped_at:     new Date().toISOString(),
    };
  } catch (e) {
    return null;
  }
}

function scrapeVehicleFromPage() {
  const text = document.body.innerText || "";

  return {
    vin: extractVIN(text),
    year: extractYear(text),
    make: extractMake(text),
    model: extractModel(document.body),
    trim: extractTrim(document.body),
    price: extractPrice(text),
    mileage: extractMileage(text),
    photos: extractPhotosFromPage(),
    listing_url: window.location.href,
    source_url: window.location.href,
    scraped_at: new Date().toISOString(),
  };
}

// ── Config-driven scraping (for dealership sites) ─────────────────
function scrapeWithConfig(card, config) {
  const ext = config.inventory_page.extractors;
  const getText = (sel) => card.querySelector(sel)?.innerText?.trim() || null;
  const getAttr = (sel, attr) => card.querySelector(sel)?.getAttribute(attr) ||
    card.getAttribute(attr) || null;

  // Get photos — strip query params for full resolution
  const photoEls = Array.from(card.querySelectorAll(ext.photos.selector));
  const photos = [...new Set(
    photoEls
      .map(img => (img.src || img.dataset.src || '').replace(/\?.*$/, ''))
      .filter(src => src && src.startsWith('http'))
  )].slice(0, 8);

  // Get mileage — filter for the one containing "miles" or "mi"
  const mileageEls = Array.from(card.querySelectorAll(ext.mileage.selector));
  const mileage = mileageEls
    .find(el => /miles|mi\b/i.test(el.innerText))?.innerText?.trim() || null;

  // Get link — try href first, then common data attributes used by some platforms
  const linkEl = card.querySelector(ext.link.selector);
  const href = linkEl?.getAttribute('href') ||
               linkEl?.getAttribute('data-vdp-url') ||
               linkEl?.getAttribute('data-href') ||
               linkEl?.getAttribute('data-url') ||
               card.getAttribute('data-vdp-url') || '';
  const listingUrl = href.startsWith('http') ? href :
    (href ? window.location.origin + href : '');

  // make: try dedicated make selector first, fall back to parsing title text
  const titleText = getText(ext.title.selector) || '';
  const makeText  = ext.make?.selector ? (getText(ext.make.selector) || titleText) : titleText;

  return {
    vin: getAttr(ext.vin.selector, ext.vin.attribute),
    year: extractYear(titleText),
    make: extractMake(makeText),
    model: extractModel(card),
    trim: extractTrim(card),
    price: getText(ext.price.selector),
    mileage: mileage,
    photos: photos,
    listing_url: listingUrl,
    source_url: window.location.href,
    dealership: config.dealership_name,
    scraped_at: new Date().toISOString(),
  };
}

// ── Full-inventory scan (phase 2) — managers / admin only ──────────────────────
// "Scan whole inventory" asks background.js to walk the dealer's new + used
// inventory pages in a background tab and stream progress + the sold-confirm step.
// This content script only hosts the button + the on-page overlay; the overlay
// reads progress/result from chrome.storage (storage.onChanged), and Stop/confirm
// go back to background via sendMessage. No content-script onMessage handler is
// added (bug #1 untouched). The button label is static, so there is no
// MutationObserver label-rewrite loop (bug #80). Reps never see it; the backend
// (require_inventory_manager / admin) is authoritative.

let _scanEligibility = null;    // null = unchecked; 'manager' | 'admin' | false
let _scanOverlayEl = null;
let _scanStorageListener = null;
let _scanUiState = "idle";      // idle | running | awaiting | confirming | terminal

function dsoEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function scanEligibility() {
  if (_scanEligibility !== null) return _scanEligibility;
  try {
    const { user } = await chrome.storage.local.get("user");
    if (!user) { _scanEligibility = false; return false; }
    if (user.role === "admin") { _scanEligibility = "admin"; return "admin"; }
    if (user.role === "manager" && user.purchased_plan === "dealership") {
      const host = location.hostname.replace(/^www\./, "").toLowerCase();
      const allowed = Array.isArray(user.allowed_config_domains) ? user.allowed_config_domains : [];
      const ok = allowed.some((d) => {
        const b = String(d || "").replace(/^www\./, "").toLowerCase();
        return b && (host === b || host.endsWith("." + b));
      });
      _scanEligibility = ok ? "manager" : false;
      return _scanEligibility;
    }
    _scanEligibility = false;
  } catch (_) { _scanEligibility = false; }
  return _scanEligibility;
}

// Set SYNCHRONOUSLY before any await — multiple MutationObserver ticks / init()
// calls fire injectScanInventoryButton concurrently; without a sync lock they all
// pass the "does a bar exist?" check (which happens before the awaits) and each
// inserts a button → stacked duplicates. The lock + the existence check together
// guarantee exactly one bar.
let _scanBarPending = false;

async function injectScanInventoryButton(config) {
  if (_scanBarPending || document.querySelector(".dealersorbit-scan-bar")) return;
  const sel = config.inventory_page.card_selector;
  const anchorCard = document.querySelector(sel);
  if (!anchorCard) return;
  _scanBarPending = true;   // claim synchronously, before the first await
  try {
    const role = await scanEligibility();
    if (!role) return;
    if (document.querySelector(".dealersorbit-scan-bar")) return;

    const bar = document.createElement("div");
    bar.className = "dealersorbit-scan-bar";
    const btn = document.createElement("button");
    btn.className = "dealersorbit-scan-btn";
    btn.textContent = "🔄 Scan whole inventory";
    btn.title = "Scan every new & used vehicle on this site into your dealership inventory";
    btn.addEventListener("click", () => openScanOverlay(config, role));
    bar.appendChild(btn);

    // "Last scan didn't finish." note (set by background when a run was stopped/errored).
    try {
      const { inventory_scan_incomplete } = await chrome.storage.local.get("inventory_scan_incomplete");
      if (inventory_scan_incomplete) {
        const note = document.createElement("div");
        note.className = "dealersorbit-scan-note";
        note.textContent = "Last scan didn't finish — run it again to complete it.";
        bar.appendChild(note);
      }
    } catch (_) {}

    if (document.querySelector(".dealersorbit-scan-bar")) return;
    const anchor = anchorCard.parentElement || anchorCard;
    anchor.insertAdjacentElement("beforebegin", bar);
  } catch (e) { /* never break the page */ }
  finally { _scanBarPending = false; }
}

function openScanOverlay(config, role) {
  if (_scanOverlayEl) return;
  _scanUiState = "idle";
  const ov = document.createElement("div");
  ov.className = "dealersorbit-scan-overlay";
  ov.innerHTML = `
    <div class="dso-scan-card">
      <div class="dso-scan-head">
        <span class="dso-scan-title">Scan whole inventory</span>
        <button class="dso-scan-x" aria-label="Close">✕</button>
      </div>
      <div class="dso-scan-body"></div>
      <div class="dso-scan-foot"></div>
    </div>`;
  document.body.appendChild(ov);
  _scanOverlayEl = ov;
  ov.querySelector(".dso-scan-x").addEventListener("click", closeScanOverlay);

  const body = ov.querySelector(".dso-scan-body");
  const foot = ov.querySelector(".dso-scan-foot");
  if (role === "admin") renderScanPicker(config, body, foot);
  else startScanRun(config, null, body, foot);
}

function closeScanOverlay() {
  // Dismissing mid-scan cancels the background run (no zombie scan without any UI).
  if (_scanUiState === "running") { try { chrome.runtime.sendMessage({ type: "INVENTORY_SCAN_CANCEL" }); } catch (_) {} }
  if (_scanStorageListener) { try { chrome.storage.onChanged.removeListener(_scanStorageListener); } catch (_) {} _scanStorageListener = null; }
  if (_scanOverlayEl) { _scanOverlayEl.remove(); _scanOverlayEl = null; }
  _scanUiState = "idle";
}

function _scanBindClose(foot) {
  foot.querySelector(".dso-scan-close-btn")?.addEventListener("click", closeScanOverlay);
}

async function renderScanPicker(config, body, foot) {
  body.innerHTML = '<div class="dso-scan-muted">Finding dealerships for this site…</div>';
  foot.innerHTML = "";
  let resp;
  try { resp = await chrome.runtime.sendMessage({ type: "INVENTORY_SCAN_LIST_DEALERSHIPS", domain: location.hostname }); }
  catch (_) { resp = null; }
  const list = (resp && resp.dealerships) || [];
  if (!list.length) {
    body.innerHTML = '<div class="dso-scan-muted">No dealership on this account matches this site. Set the dealership\'s website in the dashboard first.</div>';
    foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
    return;
  }
  body.innerHTML = '<div class="dso-scan-sub">Pick the dealership to scan into:</div>' +
    list.map((d) => `<button class="dso-scan-pick" data-id="${d.id}">${dsoEsc(d.name)}</button>`).join("");
  foot.innerHTML = "";
  body.querySelectorAll(".dso-scan-pick").forEach((b) => {
    b.addEventListener("click", () => startScanRun(config, parseInt(b.dataset.id, 10), body, foot));
  });
}

function startScanRun(config, dealershipId, body, foot) {
  _scanUiState = "running";
  body.innerHTML = '<div class="dso-scan-progress"><div class="dso-scan-spin"></div><div class="dso-scan-status">Starting…</div></div>';
  foot.innerHTML = '<button class="dso-scan-stop">Stop</button>';
  foot.querySelector(".dso-scan-stop").addEventListener("click", () => {
    try { chrome.runtime.sendMessage({ type: "INVENTORY_SCAN_CANCEL" }); } catch (_) {}
    const s = body.querySelector(".dso-scan-status"); if (s) s.textContent = "Stopping…";
  });

  if (_scanStorageListener) { try { chrome.storage.onChanged.removeListener(_scanStorageListener); } catch (_) {} }
  _scanStorageListener = (changes, area) => {
    if (area !== "local" || !_scanOverlayEl) return;
    if (changes.inventory_scan_progress) renderScanProgress(changes.inventory_scan_progress.newValue, body);
    if (changes.inventory_scan_result && changes.inventory_scan_result.newValue) renderScanResult(changes.inventory_scan_result.newValue, body, foot);
  };
  chrome.storage.onChanged.addListener(_scanStorageListener);

  chrome.runtime.sendMessage({
    type: "INVENTORY_SCAN_START",
    domain: location.hostname,
    origin: location.origin,
    dealership_id: dealershipId,
  }).then((res) => {
    if (!_scanOverlayEl) return;
    if (res && res.error) {
      if (res.error === "already_running") return;   // storage events still drive the UI
      const msg = res.error === "forbidden" ? "You don't have permission to scan this dealership."
        : res.error === "no_token" ? "Please sign in again."
        : "Couldn't start the scan. Try again.";
      body.innerHTML = `<div class="dso-scan-warn">${dsoEsc(msg)}</div>`;
      foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
      _scanUiState = "terminal";
    } else if (res && res.status) {
      renderScanResult(res, body, foot);           // idempotent with the storage event
    }
  }).catch(() => {});
}

function renderScanProgress(p, body) {
  if (_scanUiState !== "running") return;
  if (!p || p.finished) return;
  const status = body.querySelector(".dso-scan-status");
  if (!status) return;
  if (p.phase === "finishing") { status.textContent = "Finishing up…"; return; }
  const cond = p.condition ? (p.condition === "new" ? "new" : "used") : "";
  const pageStr = p.total_pages ? `page ${p.page} of ${p.total_pages}` : (p.page ? `page ${p.page}` : "starting");
  status.textContent = `Scanning ${cond}${cond ? " · " : ""}${pageStr} · ${p.cars || 0} cars so far`;
}

function renderScanResult(r, body, foot) {
  if (!r) return;
  if (r.confirmed) {
    _scanUiState = "terminal";
    body.innerHTML = `<div class="dso-scan-done">✓ Done. ${r.marked_sold || 0} car${r.marked_sold === 1 ? "" : "s"} marked sold.</div>`;
    foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
    return;
  }
  if (_scanUiState === "terminal" || _scanUiState === "confirming") return;
  if (r.cancelled) {
    _scanUiState = "terminal";
    body.innerHTML = `<div class="dso-scan-warn">Scan stopped. ${r.cars_seen || 0} cars were added/updated. Nothing was marked sold.</div>`;
    foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
    return;
  }
  if (r.sanity_blocked) {
    _scanUiState = "terminal";
    body.innerHTML = '<div class="dso-scan-warn">This scan found far fewer cars than last time. The dealer\'s website may have changed. Nothing was marked sold.</div>';
    foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
    return;
  }
  if (r.needs_confirm) {
    _scanUiState = "awaiting";
    const missing = r.missing_cars || [];
    const listHtml = missing.map((m) => {
      const t = [m.year, m.make, m.model, m.trim].filter(Boolean).join(" ");
      return `<li>${dsoEsc(t)}${m.stock_number ? " · #" + dsoEsc(m.stock_number) : ""}</li>`;
    }).join("");
    body.innerHTML = `
      <div class="dso-scan-summary">${dsoEsc(r.summary_text || "Some cars are no longer listed. Mark them sold?")}</div>
      <ul class="dso-scan-missing">${listHtml}</ul>`;
    foot.innerHTML = `
      <button class="dso-scan-yes">Yes, mark sold</button>
      <button class="dso-scan-no">No, just add &amp; update</button>`;
    foot.querySelector(".dso-scan-yes").addEventListener("click", () => confirmScan(true, body, foot));
    foot.querySelector(".dso-scan-no").addEventListener("click", () => confirmScan(false, body, foot));
    return;
  }
  // applied (complete or incomplete), nothing missing
  _scanUiState = "terminal";
  body.innerHTML = `<div class="dso-scan-done">✓ Scan complete. ${dsoEsc(r.summary_text || ((r.cars_seen || 0) + " cars found."))}</div>`;
  foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
}

function confirmScan(markSold, body, foot) {
  _scanUiState = "confirming";
  body.innerHTML = '<div class="dso-scan-muted">Applying…</div>';
  foot.innerHTML = "";
  chrome.runtime.sendMessage({ type: "INVENTORY_SCAN_CONFIRM", mark_sold: markSold })
    .then((res) => {
      renderScanResult({ confirmed: true, marked_sold: (res && res.marked_sold) || 0 }, body, foot);
    })
    .catch(() => {
      _scanUiState = "terminal";
      body.innerHTML = '<div class="dso-scan-warn">Couldn\'t apply. Try again.</div>';
      foot.innerHTML = '<button class="dso-scan-close-btn">Close</button>'; _scanBindClose(foot);
    });
}

// Fetch the public dealer config for this domain (scan path — not domain-restricted).
async function getScanConfig() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: "GET_CONFIG_FOR_SCAN", domain: window.location.hostname },
        (resp) => resolve(resp?.config || null));
    } catch (_) { resolve(null); }
  });
}

// Admin (or a manager whose per-user config didn't load) can still scan: fetch the
// public config and, if this is an inventory page, inject only the scan button.
async function maybeInjectAdminScanButton() {
  try {
    const role = await scanEligibility();
    if (!role) return;
    const cfg = await getScanConfig();
    if (!cfg || !cfg.inventory_page) return;
    const sel = cfg.inventory_page.card_selector;
    const url = window.location.pathname;
    const patterns = cfg.inventory_page.url_patterns || [];
    const onInventory = () =>
      document.querySelectorAll(sel).length >= 2 || patterns.some((p) => url.includes(p));
    if (!onInventory()) {
      // cards may stream in late — retry once after a short delay
      await sleep(3000);
      if (!onInventory()) return;
    }
    injectScanInventoryButton(cfg);
    const observer = new MutationObserver(() => injectScanInventoryButton(cfg));
    observer.observe(document.body, { childList: true, subtree: true });
  } catch (_) { /* never break the page */ }
}

function injectConfigDrivenButtons(cards, config) {
  cards.forEach(card => {
    if (card.querySelector(`.${BUTTON_CLASS}`)) return;
    const vehicleData = scrapeWithConfig(card, config);
    // Require at minimum a valid detail page link — VIN/price can come from the VDP
    const hasLink = vehicleData.listing_url &&
      vehicleData.listing_url !== window.location.origin &&
      vehicleData.listing_url !== window.location.href;
    if (!hasLink && !vehicleData.vin && !vehicleData.price) return;
    const btn = createImportButton(vehicleData);
    card.setAttribute(INJECTED_ATTR, "true");
    const footer = card.querySelector('[class*="footer"],[class*="actions"],[class*="price"]');
    if (footer) footer.appendChild(btn);
    else card.appendChild(btn);
  });
}

// ── VDP detection ─────────────────────────────────────────────
const VDP_URL_PATTERNS = [
  '/vdp/', '/vehicle-details/', '/vehicle/', '/detail/',
  '/used/', '/new/', '/certified/', '/inventory/',
  '/cars/', '/pre-owned/',
];

function isVdpPage() {
  const hostname = window.location.hostname;
  const path = window.location.pathname.toLowerCase();
  // Cars.com VDP — UUID-based URL, not VIN
  if (hostname === 'www.cars.com' && path.includes('/vehicledetail/')) return true;
  // VIN in URL is the strongest signal
  if (VIN_REGEX.test(path)) return true;
  // Known VDP path patterns
  if (VDP_URL_PATTERNS.some(p => path.includes(p))) return true;
  // Has a vehicle title with year and a price element
  const h1 = document.querySelector('h1')?.innerText || '';
  const hasVehicleTitle = YEAR_REGEX.test(h1) && CAR_MAKES.some(m => h1.toLowerCase().includes(m));
  const hasPrice = !!document.querySelector('[class*="price"],[class*="Price"]');
  return hasVehicleTitle && hasPrice;
}

// ── VDP import button ──────────────────────────────────────────
function injectVdpButton(config) {
  if (document.querySelector(`.${BUTTON_CLASS}`)) return;

  const safeQ    = (sel) => { try { return sel ? document.querySelector(sel) : null; } catch (e) { return null; } };
  const safeQAll = (sel) => { try { return sel ? Array.from(document.querySelectorAll(sel)) : []; } catch (e) { return []; } };
  const getText  = (sel) => safeQ(sel)?.innerText?.trim() || null;
  const dp = config?.detail_page?.extractors || {};
  const skipPatterns = ['thumb_', '/thumb/', 'thumbnail', 'logo', 'icon', 'badge', 'placeholder', '1x1', 'spacer'];

  // ── VIN ───────────────────────────────────────────────────────
  let vin = (window.location.pathname.match(VIN_REGEX) || [])[1]?.toUpperCase() || null;
  if (!vin && dp.vin?.selector) vin = getText(dp.vin.selector)?.match(/[A-HJ-NPR-Z0-9]{17}/i)?.[0] || null;
  if (!vin) vin = (document.body.innerText.match(VIN_REGEX) || [])[1] || null;

  // ── Title → year / make / model ───────────────────────────────
  const titleEl  = document.querySelector('h1, .vehicle-title, [class*="vehicle-name"]');
  const titleText = titleEl?.innerText?.trim() || document.title || '';
  const year  = (titleText.match(YEAR_REGEX) || [])[0] || null;
  const make  = extractMake(titleText);
  const model = extractModel(document.body) ||
    titleText.replace(YEAR_REGEX, '').replace(new RegExp(CAR_MAKES.join('|'), 'gi'), '').trim().split(/\s+/).slice(0, 3).join(' ') ||
    null;

  // ── Price ─────────────────────────────────────────────────────
  let price = null;
  if (dp.price?.selector) price = getText(dp.price.selector);
  if (!price) {
    const xPrice = (el) => {
      if (!el) return null;
      const t = el.innerText?.trim() || '';
      const m = t.match(/\$[\d,]+/);
      return m ? m[0] : (t.length < 15 && /\d/.test(t) ? t : null);
    };
    // Final/internet price first
    price = xPrice(safeQ('dd.final-price.internetPrice .price-value')) ||
            xPrice(safeQ('dd[class*="internetPrice"] .price-value')) ||
            xPrice(safeQ('[class*="internet-price"] .price-value')) ||
            xPrice(safeQ('[class*="our-price"]')) ||
            xPrice(safeQ('[class*="online-price"]'));

    // Label-scan: find final price by reading dt label text
    if (!price) {
      const FINAL_KW = ['freight', 'destination', 'internet price', 'our price',
        'online price', 'total price', 'final price', 'dealer price'];
      const labels = safeQAll('dl dt, dl th');
      for (const label of labels) {
        const t = label.innerText?.toLowerCase() || '';
        if (FINAL_KW.some(kw => t.includes(kw))) {
          const sib = label.nextElementSibling;
          const p = xPrice(sib?.querySelector?.('.price-value') || sib);
          if (p) { price = p; break; }
        }
      }
    }

    // Last resort
    if (!price) {
      price = xPrice(safeQ('dd.askingPrice .price-value')) ||
              xPrice(safeQ('[class*="sale-price"]')) ||
              xPrice(safeQ('[class*="asking-price"]'));
    }
  }

  // ── Mileage ───────────────────────────────────────────────────
  let mileage = null;
  if (dp.mileage?.selector) mileage = getText(dp.mileage.selector);
  if (!mileage) {
    const els = safeQAll('.highlight-badge, [class*="mileage"], [class*="miles"]');
    mileage = els.find(el => /miles|mi\b/i.test(el.innerText))?.innerText?.trim() || null;
  }

  // ── Photos — try config selector, then CDN extraction, then generic ──
  let photos = [];
  if (dp.photos?.selector) {
    photos = safeQAll(dp.photos.selector)
      .map(img => (img.getAttribute('data-src') || img.src || '').replace(/\?.*$/, ''))
      .filter(src => src && src.startsWith('http') && !skipPatterns.some(p => src.toLowerCase().includes(p)))
      .filter((s, i, a) => a.indexOf(s) === i).slice(0, 40);
  }
  if (!photos.length) {
    // pictures.dealer.com CDN extraction from raw HTML
    const cdnMatches = document.documentElement.innerHTML.match(/https:\/\/pictures\.dealer\.com\/[^"'\s>\\]+/g) || [];
    const cdnSet = new Set();
    cdnMatches.forEach(url => {
      const clean = url.replace(/\\u0026.*/, '').replace(/\?.*/, '').replace(/\\.*/, '');
      if (clean.match(/\.(jpg|jpeg|png|webp)$/i)) cdnSet.add(clean);
    });
    photos = Array.from(cdnSet).filter(s => !skipPatterns.some(p => s.toLowerCase().includes(p))).slice(0, 40);
  }
  if (!photos.length) {
    photos = safeQAll('img')
      .map(img => (img.getAttribute('data-src') || img.src || '').replace(/\?.*$/, ''))
      .filter(src => src.startsWith('http') && src.match(/\.(jpg|jpeg|webp|png)/i))
      .filter(src => !skipPatterns.some(p => src.toLowerCase().includes(p)))
      .filter((s, i, a) => a.indexOf(s) === i).slice(0, 40);
  }

  if (!vin && !price) return; // Not enough data to import

  const vehicleData = {
    vin,
    year,
    make,
    model,
    price,
    mileage,
    photos,
    photos_for_video: photos.slice(0, 20),
    listing_url: window.location.href,
    source_url:  window.location.href,
    dealership:  window.location.hostname,
    scraped_at:  new Date().toISOString(),
    vdp_import:  true, // tells background.js to skip opening a detail tab
  };

  // Fixed button — bottom-right fallback (always present)
  const fixedBtn = createImportButton(vehicleData);
  fixedBtn.style.cssText += 'position:fixed;bottom:20px;right:20px;z-index:99999;box-shadow:0 4px 20px rgba(0,0,0,0.3);';
  document.body.appendChild(fixedBtn);

  // Inline button — inserted near price/CTA area (fresh button, not a clone)
  // Try selectors from most specific to most generic
  const INLINE_ANCHORS = [
    'dl.pricing-detail',          // JBA / Dealer Inspire
    '[class*="pricing-detail"]',
    '[class*="price-block"]',
    '[class*="priceBlock"]',
    '[class*="vehicle-price"]',
    '[class*="price-box"]',
    '[class*="pricing"]',
    '.price-section',
    '[class*="vdp-cta"]',
    '[class*="vehicle-cta"]',
    '[class*="cta-section"]',
    'h1',                          // last resort — right after the title
  ];
  let injected = false;
  for (const sel of INLINE_ANCHORS) {
    const anchor = safeQ(sel);
    if (anchor) {
      const inlineBtn = createImportButton(vehicleData);
      inlineBtn.style.display = 'block';
      inlineBtn.style.marginTop = '12px';
      inlineBtn.style.marginBottom = '8px';
      anchor.insertAdjacentElement('afterend', inlineBtn);
      injected = true;
      break;
    }
  }
}


// ── Extraction helpers ────────────────────────────────────────
function extractVIN(text) {
  const match = text.match(VIN_REGEX);
  return match ? match[1].toUpperCase() : null;
}

function extractYear(text) {
  const match = text.match(YEAR_REGEX);
  return match ? match[0] : null;
}

function extractMake(text) {
  const lower = text.toLowerCase();
  return CAR_MAKES.find(make => lower.includes(make)) || null;
}

function extractModel(el) {
  // Look for title/heading elements that usually contain year/make/model
  const headings = el.querySelectorAll("h1,h2,h3,h4,[class*='title'],[class*='name']");
  for (const h of headings) {
    const text = h.innerText || "";
    if (YEAR_REGEX.test(text) && CAR_MAKES.some(m => text.toLowerCase().includes(m))) {
      // Strip year and make to get model
      const cleaned = text
        .replace(YEAR_REGEX, "")
        .replace(new RegExp(CAR_MAKES.join("|"), "gi"), "")
        .trim();
      return cleaned.split(/\s+/).slice(0, 2).join(" ") || null;
    }
  }
  return null;
}

function extractTrim(el) {
  // Trim is often in a subtitle or separate element
  const trimEls = el.querySelectorAll('[class*="trim"],[class*="subtitle"],[class*="sub-title"]');
  for (const t of trimEls) {
    const text = (t.innerText || "").trim();
    if (text && text.length < 50) return text;
  }
  return null;
}

function extractPrice(text) {
  const match = text.match(PRICE_REGEX);
  return match ? match[0] : null;
}

function extractMileage(text) {
  const match = text.match(/[\d,]+ ?(mi|miles|km)/i);
  return match ? match[0] : null;
}

function extractListingUrl(card) {
  // Find the link on the card that goes to the full listing
  const link = card.querySelector("a[href]");
  if (link) {
    const href = link.getAttribute("href");
    if (href.startsWith("http")) return href;
    return window.location.origin + href;
  }
  return window.location.href;
}

function extractPhotosFromCard(card) {
  const photos = [];
  const imgs = card.querySelectorAll("img");

  imgs.forEach(img => {
    const src = img.src || img.dataset.src || img.dataset.lazySrc || "";
    if (src && isValidPhotoUrl(src)) {
      photos.push(getLargestVariant(src));
    }
  });

  return [...new Set(photos)].slice(0, 8);
}

function extractPhotosFromPage() {
  const photos = [];

  // Look for gallery/slider containers first
  const gallerySelectors = [
    '[class*="gallery"] img',
    '[class*="slider"] img',
    '[class*="carousel"] img',
    '[class*="photo"] img',
    '[class*="image-viewer"] img',
  ];

  for (const sel of gallerySelectors) {
    document.querySelectorAll(sel).forEach(img => {
      const src = img.src || img.dataset.src || "";
      if (src && isValidPhotoUrl(src)) {
        photos.push(getLargestVariant(src));
      }
    });
    if (photos.length >= 3) break;
  }

  // Fallback — all images on page
  if (photos.length < 3) {
    document.querySelectorAll("img").forEach(img => {
      const src = img.src || img.dataset.src || "";
      if (src && isValidPhotoUrl(src)) {
        photos.push(getLargestVariant(src));
      }
    });
  }

  return [...new Set(photos)].slice(0, 8);
}


function isValidPhotoUrl(url) {
  if (!url || !url.startsWith("http")) return false;
  const lower = url.toLowerCase();
  const skipPatterns = [
    "thumb", "icon", "logo", "badge", "avatar", "sprite",
    "placeholder", "blank", "pixel", "tracking", "dealer-logo",
    ".gif", "data:image", "1x1", "spacer",
  ];
  if (skipPatterns.some(p => lower.includes(p))) return false;
  const validExts = [".jpg", ".jpeg", ".png", ".webp"];
  const hasValidExt = validExts.some(e => lower.includes(e));
  const isKnownCDN = [
    "cstatic-images", "cargurus", "autotrader", "dealer.com",
    "dealerinspire", "cloudfront", "amazonaws", "imgix",
  ].some(cdn => lower.includes(cdn));
  return hasValidExt || isKnownCDN;
}


/**
 * Try to get the largest available variant of a photo URL.
 * Many CDNs use size suffixes — swap for the largest.
 */
function getLargestVariant(url) {
  return url
    .replace(/[_-](thumb|small|medium|thumbnail)/gi, "_large")
    .replace(/\/thumb\//gi, "/large/")
    .replace(/\/small\//gi, "/large/")
    .replace(/size=\w+/gi, "size=xxlarge");
}


// ── Button injection ──────────────────────────────────────────
/**
 * Create the Import to DealersOrbit button.
 */
function createImportButton(vehicleData) {
  const btn = document.createElement("button");
  btn.className = BUTTON_CLASS;
  btn.textContent = "⊕ Import to DealersOrbit";
  btn.title = "Add this vehicle to DealersOrbit ad generation queue";

  btn.addEventListener("click", async () => {
    if (btn.disabled) return;

    btn.disabled = true;
    btn.textContent = "Adding to queue...";
    btn.style.background = "#6b7280";

    // Set a timeout to re-enable button if message fails
    const timeout = setTimeout(() => {
      btn.disabled = false;
      btn.textContent = "↺ Reload page to retry";
      btn.style.background = "#dc2626";
      btn.title = "Import timed out. Reload the page and try again.";
      btn.onclick = () => window.location.reload();
      console.log("DealersOrbit: Import timed out — re-enabling button");
    }, 15000); // 15 second timeout

    try {
      const response = await chrome.runtime.sendMessage({
        type: "ADD_TO_QUEUE",
        vehicle: vehicleData,
      });
      clearTimeout(timeout);

      if (response?.success) {
        btn.textContent = "✓ In Queue";
        btn.style.background = "#16a34a";
      } else if (response?.trial_blocked) {
        // Out of free trial — importing is disabled. Turn the button into an
        // upgrade prompt instead of silently resetting.
        btn.disabled = false;
        btn.textContent = response.error === "TRIAL_EXPIRED"
          ? "🔒 Free trial ended — Upgrade"
          : "🔒 Trial limit reached — Upgrade";
        btn.style.background = "#f59e0b";
        btn.title = "Upgrade your DealersOrbit account to keep importing vehicles.";
        btn.onclick = () => window.open("https://dealersorbit.com/#pricing", "_blank");
      } else {
        btn.disabled = false;
        btn.textContent = "⊕ Import to DealersOrbit";
        btn.style.background = "";
      }
    } catch (err) {
      clearTimeout(timeout);
      console.error("DealersOrbit: Failed to send message:", err);

      // Check if extension context was invalidated
      if (err.message?.includes("Extension context invalidated") ||
        err.message?.includes("context invalidated")) {
        btn.disabled = false;
        btn.textContent = "⚠️ Please close & reopen this tab";
        btn.style.background = "#dc2626";
        btn.title = "The DealersOrbit extension was updated. Close this tab and open a new one to continue.";
      } else {
        // Generic retry error
        btn.disabled = false;
        btn.textContent = "↺ Reload page to retry";
        btn.style.background = "#dc2626";
        btn.title = "Something went wrong. Reload the page and try again.";
        btn.onclick = () => window.location.reload();
      }
    }
  });
  return btn;
}


/**
 * Inject Import buttons on all car cards (inventory page mode).
 */
function injectInventoryButtons(cards) {
  cards.forEach(card => {
    // Skip if already injected
    if (card.querySelector(`.${BUTTON_CLASS}`)) return;

    const vehicleData = scrapeVehicleFromCard(card);

    // Only inject if we got at least some useful data
    if (!vehicleData.year && !vehicleData.vin && !vehicleData.price) return;

    const btn = createImportButton(vehicleData);
    card.setAttribute(INJECTED_ATTR, "true");

    // Try to find a good place to insert the button
    const footer = card.querySelector(
      '[class*="footer"],[class*="actions"],[class*="cta"],[class*="buttons"]'
    );
    if (footer) {
      footer.appendChild(btn);
    } else {
      // Append to the bottom of the card
      card.style.position = "relative";
      card.appendChild(btn);
    }
  });
}


/**
 * Inject a single Import button for single listing pages.
 */
function injectSingleListingButton() {
  // Avoid double injection
  if (document.querySelector(`.${BUTTON_CLASS}`)) return;

  const vehicleData = scrapeVehicleFromPage();
  const btn = createImportButton(vehicleData);

  // Find a good place — price box, CTA area, or top of page
  const insertTargets = [
    '[class*="price-box"]',
    '[class*="vehicle-summary"]',
    '[class*="vehicle-info"]',
    '[class*="cta-section"]',
    '[class*="contact-dealer"]',
    "main",
    "article",
  ];

  for (const sel of insertTargets) {
    const el = document.querySelector(sel);
    if (el) {
      el.insertAdjacentElement("afterbegin", btn);
      return;
    }
  }

  // Last resort — insert after the first h1
  const h1 = document.querySelector("h1");
  if (h1) h1.insertAdjacentElement("afterend", btn);
}

// Helper to Title Case a string
function toTitleCase(str) {
  return str.replace(/\w\S*/g, txt =>
    txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase()
  );
}

async function ensurePublicPrivacy() {
  // New FB "Create Post" UI: audience is a role="button" labeled 'Post audience'
  // whose second text line is the current audience (e.g. 'Public' / 'Friends').
  // Prefer the aria-label match (precise) over a textContent match (could hit a
  // large ancestor). Fall back to the legacy "Edit privacy" button.
  const byAria = Array.from(document.querySelectorAll('[role="button"][aria-label]'))
    .find(el => /post audience/i.test(el.getAttribute('aria-label') || ''));
  const audienceBtn = byAria ||
    Array.from(document.querySelectorAll('[role="button"]'))
      .find(el => /post audience/i.test(el.textContent || '')) ||
    document.querySelector('[aria-label*="Edit privacy"]');

  if (!audienceBtn) {
    console.log("DealersOrbit: audience button not found, skipping");
    return;
  }

  // Already Public? Nothing to do. (textContent concatenates the button's text
  // nodes with no separator — "Post audiencePublic" — so a \bword\b boundary
  // can't be relied on; a plain substring is safe since only the Public option
  // contains "public".)
  if (/public/i.test(audienceBtn.textContent || '')) {
    console.log("DealersOrbit: audience already Public, skipping");
    return;
  }

  audienceBtn.click();
  await sleep(1200);

  // Select the Public option — the <label> whose text is 'Public' /
  // 'Anyone on or off Facebook' (the latter is Public's description line;
  // Friends reads 'Your friends on Facebook', so this won't match it).
  const publicLabel = Array.from(document.querySelectorAll('label')).find(l => {
    const t = (l.textContent || '').toLowerCase();
    return t.includes('public') || t.includes('anyone on or off facebook');
  });

  if (publicLabel) {
    const radio = publicLabel.querySelector('input[type="radio"]');
    if (radio && !radio.checked) radio.click();
    if (!radio || !radio.checked) publicLabel.click();
    await sleep(500);
  } else {
    // Legacy fallback: old radio selected by name
    const legacyRadio = document.querySelector('input[type="radio"][name="-0"]');
    if (legacyRadio && !legacyRadio.checked) { legacyRadio.click(); await sleep(500); }
  }

  // Close the audience dialog.
  const doneBtn =
    document.querySelector('[aria-label="Done with privacy audience selection and close dialog"]') ||
    Array.from(document.querySelectorAll('[role="button"][aria-label]'))
      .find(b => /done with privacy/i.test(b.getAttribute('aria-label') || ''));

  if (doneBtn) {
    doneBtn.click();
    await sleep(800);
    console.log("DealersOrbit: privacy set to Public");
  } else {
    // Legacy "Done" span fallback
    const doneSpan = Array.from(document.querySelectorAll('span')).find(
      s => s.textContent.trim() === 'Done'
    );
    if (doneSpan) {
      doneSpan.closest('[role="button"]')?.click() || doneSpan.click();
      await sleep(800);
      console.log("DealersOrbit: privacy set to Public (legacy Done)");
    } else {
      document.querySelector('[aria-label="Back"]')?.click();
      await sleep(800);
    }
  }
}

// Returns true if the given switch element is currently ON.
function isSwitchOn(sw) {
  if (!sw) return false;
  return sw.getAttribute('aria-checked') === 'true' ||
         /^on$/i.test(sw.getAttribute('aria-label') || '');
}

async function enableAiLabel() {
  await waitForPageVisible();

  // ── New FB "Create Post" UI: "Add AI label" is a toggle switch sitting
  // directly in the composer (input[role="switch"][type="checkbox"]; aria-label
  // reflects state: "Off"/"On", aria-checked "false"/"true"). Find the switch
  // that belongs to the "Add AI label" row and turn it on if it's off. ──
  let toggle = null;

  const labelEl = Array.from(document.querySelectorAll('span, div'))
    .find(el => el.textContent && el.textContent.trim() === 'Add AI label');
  if (labelEl) {
    // Walk up a few ancestors to find the container that holds the switch.
    let node = labelEl;
    for (let i = 0; i < 6 && node; i++) {
      const sw = node.querySelector && node.querySelector('[role="switch"]');
      if (sw) { toggle = sw; break; }
      node = node.parentElement;
    }
  }

  // Fallback: the explicitly-labeled switch anywhere on the page.
  if (!toggle) {
    toggle = document.querySelector('input[aria-label="Add AI label"][role="switch"]') ||
             document.querySelector('[aria-label="Add AI label"][role="switch"]');
  }

  if (toggle) {
    if (!isSwitchOn(toggle)) {
      // Scroll the switch into view first — it sits low in the composer and may
      // be off-screen; toggling an off-screen element can silently no-op.
      toggle.scrollIntoView({ behavior: 'smooth', block: 'center' });
      await sleep(400);
      toggle.click();
      await sleep(500);
      // If clicking the hidden input didn't register, click its visible wrapper.
      if (!isSwitchOn(toggle)) {
        (toggle.closest('label') || toggle.closest('[role="button"]') || toggle.parentElement)?.click();
        await sleep(500);
      }
      console.log('DealersOrbit: AI label turned ON');
    } else {
      console.log('DealersOrbit: AI label already ON');
    }
    return;
  }

  // ── Legacy UI fallback: "AI label off" text button opens a "Labeling your
  // content" dialog that contains the switch, dismissed with "Got it". ──
  const aiLabelSpan = Array.from(document.querySelectorAll('span'))
    .find(el => el.textContent.trim() === 'AI label off');

  if (!aiLabelSpan) {
    console.log('DealersOrbit: AI label toggle not found, skipping');
    return;
  }

  const aiLabelBtn = aiLabelSpan.closest('[role="button"]') || aiLabelSpan.parentElement;
  aiLabelBtn.click();
  await sleep(1000);

  // Wait for the labeling dialog
  const dialog = await waitForElement('[aria-label="Labeling your content"]', 5000);
  if (!dialog) {
    console.log('DealersOrbit: AI label dialog did not appear, skipping');
    return;
  }

  // Toggle the switch on if it isn't already
  const legacyToggle = dialog.querySelector('input[aria-label="Add AI label"][role="switch"]') ||
                 document.querySelector('input[aria-label="Add AI label"][role="switch"]');

  if (legacyToggle && legacyToggle.getAttribute('aria-checked') !== 'true') {
    legacyToggle.click();
    await sleep(500);
  }

  // Dismiss with "Got it"
  const gotItBtn = document.querySelector('[aria-label="Got it"]');
  if (gotItBtn) {
    gotItBtn.click();
    await sleep(600);
    console.log('DealersOrbit: AI label enabled');
  }
}

async function openPostComposer() {
  // Step 1: click the "What's on your mind?" area to open the full composer
  const createPostBtn = Array.from(document.querySelectorAll('[role="button"]')).find(
    el => /what.s on your mind/i.test(el.textContent)
  );
  if (!createPostBtn) throw new Error("DealersOrbit: 'What’s on your mind' button not found");
  createPostBtn.click();
  await new Promise(r => setTimeout(r, 1200));

  // Step 2: wait for the full composer dialog (contenteditable) to appear
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 8000;
    const check = setInterval(() => {
      if (document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]')) {
        clearInterval(check);
        resolve();
      } else if (Date.now() > deadline) {
        clearInterval(check);
        reject(new Error("DealersOrbit: composer did not open"));
      }
    }, 300);
  });
  await new Promise(r => setTimeout(r, 500));
  console.log("DealersOrbit: composer opened");
}

async function addCaptionToPost(caption) {
  await waitForPageVisible();
  // After photo attachment Facebook transitions to photo-post mode — a new dialog
  // layer replaces the text composer. Scope the search to the active dialog so we
  // don't accidentally write into the home-feed "What's on your mind?" box behind it.
  const dialog =
    document.querySelector('[role="dialog"]') ||
    document.querySelector('[aria-modal="true"]');

  const editor =
    dialog?.querySelector('div[contenteditable="true"][data-lexical-editor="true"]') ||
    document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]');

  if (!editor) throw new Error("DealersOrbit: caption editor not found");
  // Enabling the AI label scrolled the composer down to the switch; scroll the
  // caption box back into view before typing so the fill happens on-screen.
  editor.scrollIntoView({ behavior: 'smooth', block: 'center' });
  await new Promise(r => setTimeout(r, 400));
  editor.focus();
  await new Promise(r => setTimeout(r, 300));
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  await new Promise(r => setTimeout(r, 100));

  // The popup wrote the caption to the real clipboard (in user-gesture context).
  // execCommand('paste') with clipboardRead permission pastes the real clipboard
  // into the focused Lexical editor, which preserves newlines as paragraphs.
  document.execCommand('paste', false, null);

  await new Promise(r => setTimeout(r, 400));
  console.log("DealersOrbit: caption inserted");
}

// A group feed page can contain MULTIPLE data-lexical-editor elements (the
// collapsed "Write something" box in the feed PLUS the opened composer), so the
// generic first-match querySelector in addCaptionToPost often targets the wrong
// (hidden) one — the reason group captions never landed while regular posts did.
// Target the VISIBLE active composer (prefer the one whose placeholder mentions
// a post, else the last visible editor), keep the real-clipboard paste that
// preserves line breaks, and fall back to insertText if paste doesn't land.
async function fillGroupCaption(caption) {
  await waitForPageVisible();
  const editors = Array.from(
    document.querySelectorAll('div[contenteditable="true"][data-lexical-editor="true"]')
  );
  const isVisible = el => el.offsetParent !== null && el.getClientRects().length > 0;
  const visible = editors.filter(isVisible);
  const editor =
    visible.find(el => /post/i.test(el.getAttribute('aria-placeholder') || '')) ||
    visible[visible.length - 1] ||
    editors[editors.length - 1];

  if (!editor) throw new Error('DealersOrbit: group caption editor not found');

  editor.focus();
  await sleep(300);
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  await sleep(100);

  // Primary: paste the real clipboard (the popup wrote the caption there) —
  // Lexical preserves newlines as paragraphs on a real paste.
  document.execCommand('paste', false, null);
  await sleep(500);

  // Fallback: some group composers block programmatic paste — insert directly.
  if (!(editor.textContent || '').trim()) {
    editor.focus();
    document.execCommand('insertText', false, caption);
    await sleep(400);
  }

  console.log('DealersOrbit: group caption len =', (editor.textContent || '').length);
}

// Marketplace description is a <textarea> (React-controlled). Fill it instantly
// with one execCommand('insertText') — same selectAll/delete + execCommand
// approach as addCaptionToPost, but insertText (no clipboard dependency) and in
// a single shot instead of humanType's per-character loop.
async function fillMarketplaceDescription(description) {
  await waitForPageVisible();
  const textarea =
    document.querySelector('textarea[aria-label="Description"]') ||
    document.querySelector('textarea[name="description"]') ||
    document.querySelector('textarea');

  if (!textarea) {
    console.log('DealersOrbit: description field not found');
    return false;
  }

  textarea.focus();
  await sleep(200);

  // Clear any existing content
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  await sleep(50);

  // Instant fill — whole string at once (newlines preserved)
  document.execCommand('insertText', false, description);

  // Fire the same events humanType ends with so React registers the value
  textarea.dispatchEvent(new InputEvent('input', {
    data: description, inputType: 'insertText', bubbles: true,
  }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(200);

  console.log('DealersOrbit: description filled instantly');
  return true;
}

/**
 * Fetch a photo and return it as a File object.
 * Tries a direct fetch first (works for CDNs that send permissive CORS headers).
 * If that fails — CORS block, 403 hotlink protection, or any network error —
 * falls back silently to the background service worker, which runs in the
 * extension context and is not subject to CORS restrictions.
 */
async function fetchPhotoFile(url, filename) {
  try {
    const resp = await fetch(url);
    if (resp.ok) {
      const blob = await resp.blob();
      return new File([blob], filename, { type: blob.type || 'image/jpeg' });
    }
  } catch (_) {}

  // Direct fetch failed — proxy through background (bypasses CORS/hotlink).
  // Background returns base64 string because Chrome message passing uses JSON
  // and cannot transfer ArrayBuffers directly.
  return new Promise(resolve => {
    chrome.runtime.sendMessage(
      { type: 'FETCH_FILES', files: [{ url, isVideo: false }] },
      (resp) => {
        const result = resp?.results?.[0];
        if (!result?.ok || !result.base64) { resolve(null); return; }
        try {
          const binary = atob(result.base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: result.contentType || 'image/jpeg' });
          resolve(new File([blob], filename, { type: blob.type }));
        } catch (_) { resolve(null); }
      }
    );
  });
}

// Pick the best media file input currently in the DOM (dialog-scoped + a
// video-accepting input preferred). Returns null if none is present yet.
function pickPostFileInput() {
  const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
  if (!inputs.length) return null;
  const inDialog = inputs.filter(i => i.closest('[role="dialog"]'));
  const pool = inDialog.length ? inDialog : inputs;
  return pool.find(i => /video/i.test(i.accept || '')) ||
         pool.find(i => i.multiple) ||
         pool[0];
}

// The new FB "Create Post" UI hides the media <input type=file> behind an
// "Add photos or videos" role=button and only mounts the real input once it's
// clicked. Older composers (and the unchanged Groups flow) expose the input
// directly, so we try to find it first and only click the button when nothing
// is available — keeping the Groups flow behaviour identical.
async function revealPostFileInput(timeoutMs = 6000) {
  let input = pickPostFileInput();
  if (input) return input;

  const mediaBtn = Array.from(document.querySelectorAll('[role="button"]'))
    .find(el => /add photos or videos/i.test(el.textContent || ''));
  if (mediaBtn) {
    console.log('DealersOrbit: clicking "Add photos or videos" to mount file input');
    mediaBtn.click();
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(300);
    input = pickPostFileInput();
    if (input) return input;
  }
  return null;
}

async function uploadFilesToPost(photos, videoUrl) {
  const photoUrls = photos || [];

  if (photoUrls.length === 0 && !videoUrl) {
    console.log("DealersOrbit: no files to upload, skipping");
    return;
  }

  const fileInput = await revealPostFileInput();

  if (!fileInput) throw new Error("DealersOrbit: file input not found on page");

  console.log("DealersOrbit: file input accept:", fileInput.accept);
  const acceptsVideo = /video/i.test(fileInput.accept);

  if (videoUrl && acceptsVideo && photoUrls.length > 0) {
    // ── Two-pass: video first, then photos once Facebook finishes processing ──

    // Start downloading photos in the background while we deal with video
    const photoDownloadPromise = Promise.all(
      photoUrls.map((url, i) => fetchPhotoFile(url, `photo-${i + 1}.jpg`))
    );

    // Pass 1: inject video only → opens the composer
    console.log('DealersOrbit: Downloading video...');
    try {
      const resp = await fetch(videoUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        console.log('DealersOrbit: video size:', (blob.size / 1024 / 1024).toFixed(1), 'MB');
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'vehicle-ad.mp4', { type: 'video/mp4' }));
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        console.log('DealersOrbit: Video injected — waiting for composer...');
      } else {
        console.log('DealersOrbit: video download failed:', resp.status);
      }
    } catch (err) {
      console.log('DealersOrbit: video fetch error:', err.message);
    }

    // Wait for the Lexical editor (composer) to open
    await new Promise((resolve) => {
      const deadline = Date.now() + 15000;
      const check = setInterval(() => {
        const editor = document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]');
        if (editor || Date.now() > deadline) { clearInterval(check); resolve(); }
      }, 300);
    });

    // Wait for Facebook to finish processing the video, THEN inject photos.
    // Signal = a <video> element appears in the dialog (thumbnail rendered) with
    // no active upload spinner/progressbar, stable across two polls.
    // NOTE: do NOT gate on a broad innerText.includes('processing') — the Post/
    // Groups composer keeps the word "processing" in persistent chrome/help text,
    // so that check never clears and we'd wait the full 45s deadline every time
    // (Marketplace uses a different flow, so it wasn't affected). See the FB gap fix.
    console.log('DealersOrbit: Waiting for Facebook to finish processing video...');
    // Proceed as soon as the <video> element is embedded (that's FB signalling the
    // upload is done enough to add more media), then a short fixed settle. Do NOT
    // gate on "processing" text or a progressbar/aria-busy — those persist in the
    // Post/Groups composer and made us wait the full 45s every time. The <video>
    // presence is the reliable signal; 45s is only a fallback if it never appears.
    const _waitStart = Date.now();
    await new Promise((resolve) => {
      const deadline = Date.now() + 45000;
      let stable = 0;
      let ticks = 0;
      const check = setInterval(() => {
        ticks += 1;
        // FB renders the uploaded video's <video> OUTSIDE [role="dialog"], so scan
        // the whole page. The uploaded preview uses a blob:/mediastream: source
        // (feed videos use https), which distinguishes it from unrelated page videos.
        const vids = Array.from(document.querySelectorAll('video'));
        const uploaded = vids.find(v => {
          const s = v.currentSrc || v.src || '';
          return s.startsWith('blob:') || s.startsWith('mediastream:');
        });
        const elapsed = Math.round((Date.now() - _waitStart) / 1000);
        if (ticks % 4 === 0 || uploaded) {
          const srcs = vids.map(v => (v.currentSrc || v.src || '(no src)').slice(0, 28)).join(' | ');
          console.log(`DealersOrbit [vid-wait] ${elapsed}s: videos=${vids.length} uploaded=${!!uploaded} srcs=[${srcs}]`);
        }
        if (uploaded) {
          stable += 1;
          if (stable >= 2) {
            console.log(`DealersOrbit [vid-wait] proceeding after ${elapsed}s (uploaded video ready)`);
            clearInterval(check); resolve();
          }
        } else {
          stable = 0;
        }
        if (Date.now() > deadline) {
          const srcs = vids.map(v => (v.currentSrc || v.src || '(no src)').slice(0, 40)).join(' | ');
          console.log(`DealersOrbit [vid-wait] HIT 45s DEADLINE — no blob/mediastream video found. videos=${vids.length} srcs=[${srcs}] — paste this back.`);
          clearInterval(check); resolve();
        }
      }, 500);
    });
    await sleep(3000);  // brief settle so FB finalizes before injecting photos
    console.log('DealersOrbit: Video processed — injecting photos now...');

    // Pass 2: find the file input inside the now-open composer and add photos
    const photoFiles = (await photoDownloadPromise).filter(Boolean);
    if (photoFiles.length > 0) {
      // After the composer opens, reuse the mounted input (or re-mount it via the
      // "Add photos or videos" button if Facebook swapped it out) to add photos.
      const composerInput = pickPostFileInput() || await revealPostFileInput(5000) || fileInput;

      if (composerInput) {
        const dt = new DataTransfer();
        photoFiles.forEach(f => dt.items.add(f));
        composerInput.files = dt.files;
        composerInput.dispatchEvent(new Event('change', { bubbles: true }));
        composerInput.dispatchEvent(new Event('input', { bubbles: true }));
        console.log(`DealersOrbit: ${photoFiles.length} photos added after video`);
        await sleep(3000);
      } else {
        console.log('DealersOrbit: Could not find composer input for photos');
      }
    }

  } else {
    // No video (or photos-only) — single pass, original behaviour
    const allFiles = [];

    if (videoUrl && acceptsVideo) {
      try {
        const resp = await fetch(videoUrl);
        if (resp.ok) {
          const blob = await resp.blob();
          allFiles.push(new File([blob], 'vehicle-ad.mp4', { type: 'video/mp4' }));
        }
      } catch (err) {
        console.log('DealersOrbit: video fetch error:', err.message);
      }
    }

    for (let i = 0; i < photoUrls.length; i++) {
      const file = await fetchPhotoFile(photoUrls[i], `photo-${i + 1}.jpg`);
      if (file) allFiles.push(file);
    }

    if (allFiles.length > 0) {
      const dt = new DataTransfer();
      allFiles.forEach(f => dt.items.add(f));
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      fileInput.dispatchEvent(new Event('input', { bubbles: true }));
      console.log(`DealersOrbit: attached ${allFiles.length} files`);
    }

    // Wait for composer
    await new Promise((resolve) => {
      const deadline = Date.now() + 12000;
      const check = setInterval(() => {
        const editor = document.querySelector('div[contenteditable="true"][data-lexical-editor="true"]');
        if (editor || Date.now() > deadline) { clearInterval(check); resolve(); }
      }, 300);
    });
  }

  await sleep(1000);
  console.log("DealersOrbit: photo composer ready");
}

function showDealersOrbitBanner(message) {
  document.querySelector(".dealersorbit-post-banner")?.remove();

  const banner = document.createElement("div");
  banner.className = "dealersorbit-post-banner";
  banner.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    background: #4267B2;
    color: white;
    padding: 14px 18px;
    border-radius: 10px;
    font-family: -apple-system, sans-serif;
    font-size: 14px;
    font-weight: 600;
    z-index: 999999;
    box-shadow: 0 4px 16px rgba(0,0,0,0.35);
    min-width: 260px;
    max-width: 320px;
    line-height: 1.5;
  `;
  banner.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
      <span style="font-size:18px">📘</span>
      <strong>DealersOrbit FB Post</strong>
    </div>
    <div class="dealersorbit-banner-msg" style="font-weight:400;font-size:13px">${message}</div>
  `;
  document.body.appendChild(banner);
  return banner;
}

function updateBanner(message, type = 'working') {
  const banner = document.querySelector(".dealersorbit-post-banner");
  if (!banner) return;

  const msgEl = banner.querySelector(".dealersorbit-banner-msg");
  if (msgEl) msgEl.textContent = message;

  if (type === 'success') {
    banner.style.background = '#16a34a';
    if (!banner.querySelector('#dealersorbit-post-dismiss')) {
      const btn = document.createElement('button');
      btn.id = 'dealersorbit-post-dismiss';
      btn.textContent = 'Dismiss';
      btn.style.cssText = `
        margin-top:8px;background:transparent;color:white;
        border:1px solid rgba(255,255,255,0.5);padding:4px 10px;
        border-radius:4px;cursor:pointer;font-size:12px;display:block
      `;
      btn.onclick = () => banner.remove();
      banner.appendChild(btn);
    }
    setTimeout(() => banner.remove(), 10000);
  } else if (type === 'error') {
    banner.style.background = '#dc2626';
    if (!banner.querySelector('#dealersorbit-post-dismiss')) {
      const btn = document.createElement('button');
      btn.id = 'dealersorbit-post-dismiss';
      btn.textContent = 'Dismiss';
      btn.style.cssText = `
        margin-top:8px;background:transparent;color:white;
        border:1px solid rgba(255,255,255,0.5);padding:4px 10px;
        border-radius:4px;cursor:pointer;font-size:12px;display:block
      `;
      btn.onclick = () => banner.remove();
      banner.appendChild(btn);
    }
  }
}

async function tryFacebookPostFlow() {
  const { fb_post } = await chrome.storage.local.get("fb_post");
  if (!fb_post) return;
  const age = Date.now() - new Date(fb_post.created_at).getTime();
  if (age > 10 * 60 * 1000) return;

  console.log("DealersOrbit: FB Post flow started", fb_post);
  showDealersOrbitBanner("Don't click anything — DealersOrbit is filling in your listing.");

  try {
    // Support both new flat `photos` array (from modal) and old exterior/interior split
    const flatPhotos = fb_post.photos && fb_post.photos.length > 0
      ? fb_post.photos
      : [...(fb_post.exterior_photos || []), ...(fb_post.interior_photos || [])];

    const hasMedia = fb_post.video_url || flatPhotos.length > 0;

    if (hasMedia) {
      // Setting files on the home-feed input triggers Facebook to open the
      // photo post composer directly — skip openPostComposer() to avoid a
      // second dialog being created for the text post.
      updateBanner("Uploading media...");
      await uploadFilesToPost(flatPhotos, fb_post.video_url || null);
    } else {
      updateBanner("Opening post composer...");
      await openPostComposer();
    }

    updateBanner("Setting privacy to Public...");
    await ensurePublicPrivacy();

    updateBanner("Adding AI label...");
    await enableAiLabel();

    updateBanner("Adding caption...");
    await addCaptionToPost(fb_post.caption);

    await chrome.storage.local.remove("fb_post");
    // vehicle MUST be included — the FB_POST_COMPLETE handler only records the
    // posted_fb_post event when message.vehicle is present.
    chrome.runtime.sendMessage({
      type: "FB_POST_COMPLETE",
      job_id: fb_post.job_id,
      vehicle: fb_post.vehicle,
    });
    chrome.runtime.sendMessage({
      type: "MARK_LISTING_POSTED",
      vehicle: fb_post.vehicle,
      listing_url: fb_post.vehicle?.listing_url,
    });

    updateBanner("✓ Post ready! Review and click Post.", "success");
    console.log("DealersOrbit: FB Post flow complete");

  } catch (err) {
    console.error("DealersOrbit: FB Post flow failed:", err);
    updateBanner(`❌ ${err.message}`, "error");
  }
}

// Reel flow — triggered by ?dealersorbit_reel=1. Uploads ONLY the video (no
// photos). Facebook turns a standalone video into a Reel automatically, so there
// is no separate Reels entry point. Reuses the FB Post composer helpers.
async function tryFacebookReelFlow() {
  const { fb_reel_post } = await chrome.storage.local.get("fb_reel_post");
  if (!fb_reel_post) return;
  const age = Date.now() - new Date(fb_reel_post.created_at).getTime();
  if (age > 10 * 60 * 1000) return;

  console.log("DealersOrbit: FB Reel flow started", fb_reel_post);
  showDealersOrbitBanner("Don't click anything — DealersOrbit is setting up your Reel.");

  try {
    if (!fb_reel_post.video_url) {
      throw new Error("No video to post as a Reel");
    }

    // Video only — pass an empty photo array so uploadFilesToPost uploads just
    // the video (a standalone video becomes a Reel on Facebook).
    updateBanner("Uploading video...");
    await uploadFilesToPost([], fb_reel_post.video_url);

    updateBanner("Setting privacy to Public...");
    await ensurePublicPrivacy();

    updateBanner("Adding AI label...");
    await enableAiLabel();

    updateBanner("Adding caption...");
    await addCaptionToPost(fb_reel_post.caption);

    await chrome.storage.local.remove("fb_reel_post");
    // vehicle MUST be included — the FB_REEL_POST_COMPLETE handler only records
    // the posted_fb_reel event when message.vehicle is present.
    chrome.runtime.sendMessage({
      type: "FB_REEL_POST_COMPLETE",
      job_id: fb_reel_post.job_id,
      vehicle: fb_reel_post.vehicle,
    });
    chrome.runtime.sendMessage({
      type: "MARK_LISTING_POSTED",
      vehicle: fb_reel_post.vehicle,
      listing_url: fb_reel_post.vehicle?.listing_url,
    });

    updateBanner("✓ Reel ready! Review and click Post.", "success");
    console.log("DealersOrbit: FB Reel flow complete");

  } catch (err) {
    console.error("DealersOrbit: FB Reel flow failed:", err);
    updateBanner(`❌ ${err.message}`, "error");
  }
}

async function clickFirstGroup() {
  console.log('DealersOrbit: Looking for first group in sidebar...');

  // Find group items by looking for 'Last active' sibling text (sidebar items have this)
  const allSpans = document.querySelectorAll('span');
  let firstGroupEl = null;

  for (const span of allSpans) {
    if (span.textContent?.includes('Last active') &&
        span.closest('[role="listitem"], [role="link"], a')) {
      const clickable = span.closest('a, [role="link"]');
      if (clickable) {
        firstGroupEl = clickable;
        break;
      }
    }
  }

  // Fallback: any /groups/<id> link that isn't a feed/discover/joins page
  if (!firstGroupEl) {
    const groupLinks = document.querySelectorAll('a[href*="/groups/"]');
    for (const link of groupLinks) {
      const href = link.getAttribute('href') || '';
      if (href.includes('/groups/') &&
          !href.match(/\/groups\/?$/) &&
          !href.includes('/groups/feed') &&
          !href.includes('/groups/discover') &&
          !href.includes('/groups/joins')) {
        firstGroupEl = link;
        break;
      }
    }
  }

  if (!firstGroupEl) {
    console.log('DealersOrbit: No groups found in sidebar');
    return false;
  }

  const groupName = firstGroupEl.textContent?.trim().split('\n')[0] || 'Unknown Group';
  console.log(`DealersOrbit: Clicking group: ${groupName}`);
  firstGroupEl.click();
  await sleep(3000);
  return true;
}

async function clickWriteSomethingInGroup() {
  console.log('DealersOrbit: Looking for Write something button...');

  const allButtons = document.querySelectorAll('[role="button"]');
  let writeBtn = null;

  for (const btn of allButtons) {
    if (btn.textContent?.includes('Write something')) {
      writeBtn = btn;
      break;
    }
  }

  if (!writeBtn) {
    console.log('DealersOrbit: Write something button not found');
    return false;
  }

  console.log('DealersOrbit: Clicking Write something...');
  writeBtn.click();
  await sleep(2000);
  return true;
}

async function scrollToAddGroupsButton() {
  const allSpans = document.querySelectorAll('span');
  for (const span of allSpans) {
    if (span.textContent?.trim() === 'Add groups') {
      span.scrollIntoView({ behavior: 'smooth', block: 'center' });
      console.log('DealersOrbit: Scrolled to Add groups button');
      return;
    }
  }
}

async function tryFacebookGroupsFlow() {
  console.log('DealersOrbit: Starting Facebook Groups post flow...');

  const { fb_groups_post } = await chrome.storage.local.get('fb_groups_post');
  if (!fb_groups_post) {
    console.log('DealersOrbit: No fb_groups_post data found');
    return;
  }

  showDealersOrbitBanner("Don't click anything — DealersOrbit is filling in your listing.");

  try {
    updateBanner('👥 DealersOrbit: Selecting first group...');
    const groupClicked = await clickFirstGroup();

    if (!groupClicked) {
      updateBanner('❌ No groups found. Make sure you are a member of Facebook groups.', 'error');
      return;
    }

    await sleep(3000);
    updateBanner('👥 DealersOrbit: Opening post composer...');

    const composerOpened = await clickWriteSomethingInGroup();

    if (!composerOpened) {
      updateBanner('❌ Could not open composer. Try clicking Write something manually.', 'error');
      return;
    }

    await sleep(2000);

    // Upload media FIRST, caption LAST — mirrors the working FB Post flow.
    // uploadFilesToPost does a two-pass video upload that re-renders the group
    // composer; a caption typed BEFORE that gets wiped by the re-render. Adding
    // it after the composer has settled makes it stick (photos/video already
    // worked here, so upload order is safe).
    updateBanner('👥 DealersOrbit: Uploading photos & video...');
    await uploadFilesToPost(fb_groups_post.photos, fb_groups_post.video_url);
    await sleep(800);

    updateBanner('👥 DealersOrbit: Adding caption...');
    await fillGroupCaption(fb_groups_post.caption);
    await sleep(500);

    updateBanner('✅ Ready! Click Add Groups to share to more groups, then click Post.', 'success');
    await scrollToAddGroupsButton();
    setTimeout(() => document.querySelector('.dealersorbit-post-banner')?.remove(), 6000);

    await chrome.storage.local.remove('fb_groups_post');
    // vehicle MUST be included — the FB_GROUPS_POST_COMPLETE handler only records
    // the posted_fb_groups event when message.vehicle is present.
    chrome.runtime.sendMessage({
      type: 'FB_GROUPS_POST_COMPLETE',
      vehicle: fb_groups_post.vehicle,
      groups_count: fb_groups_post.groups_count || 0,
    });
    chrome.runtime.sendMessage({
      type: 'MARK_LISTING_POSTED',
      vehicle: fb_groups_post.vehicle,
      listing_url: fb_groups_post.vehicle?.listing_url,
    });

  } catch (err) {
    console.error('DealersOrbit: Groups flow error:', err);
    updateBanner(`❌ Error: ${err.message}. Please try again.`, 'error');
  }
}

async function tryFacebookAutoFill() {
  const url = window.location.href;
  if (!url.includes("facebook.com/marketplace/create")) return;

  const { fb_listing } = await chrome.storage.local.get("fb_listing");
  if (!fb_listing) return;

  const age = Date.now() - new Date(fb_listing.created_at).getTime();
  if (age > 600000) return;

  console.log("DealersOrbit: Waiting for Facebook form to load...");
  await waitForElement('[aria-label="Location"]', 15000);
  await sleep(3000);

  const v = fb_listing.vehicle;
  console.log("DealersOrbit: Starting form fill...", v);
  showDealersOrbitBanner("Don't click anything — DealersOrbit is filling in your listing.");

  try {

  // ── Step 1: Upload video first ────────────────────────────
  await uploadVideoToFacebook(fb_listing);
  await sleep(2000);

  // ── Step 1b: Upload photos after video ────────────────────
  await uploadPhotosToFacebook(fb_listing);
  await sleep(2000);

  // ── Step 2: Vehicle type (MUST come before Make/Model) ────
  await fillDropdown("Vehicle type", "Car/Truck");
  await sleep(2000); // wait for Make/Model fields to appear

  // ── Step 3: Year ──────────────────────────────────────────
  if (v.year) {
    await fillDropdown("Year", v.year);
    await sleep(1500);
  }

  // ── Step 4: Make ──────────────────────────────────────────
  if (v.make) {
    const makeFormatted = toTitleCase(v.make);

    // Wait until Make combobox is present
    let makeEl = null;
    for (let i = 0; i < 10; i++) {
      const comboboxes = Array.from(document.querySelectorAll('[role="combobox"]'));
      makeEl = comboboxes.find(el => el.innerText?.trim() === "Make");
      if (makeEl) break;
      await sleep(500);
    }

    if (makeEl) {
      makeEl.click();
      await sleep(1500);

      const options = Array.from(document.querySelectorAll('[role="option"]'));
      console.log(`DealersOrbit: Make options found: ${options.length}`);

      const match = options.find(el =>
        el.innerText?.trim().toLowerCase() === makeFormatted.toLowerCase()
      );

      if (match) {
        match.click();
        console.log(`DealersOrbit: ✓ Make → ${makeFormatted}`);
        await sleep(2500); // wait for Model field to appear
      } else {
        console.log(`DealersOrbit: ✗ Make "${makeFormatted}" not found in options`);
        document.body.click();
        await sleep(500);
      }
    } else {
      console.log("DealersOrbit: ✗ Make combobox not found");
    }
  }

  // ── Step 5: Model ─────────────────────────────────────────
  if (v.model) {
    // Wait for Model input to appear after Make is selected
    let modelInput = null;
    for (let i = 0; i < 10; i++) {
      const allInputs = Array.from(document.querySelectorAll('input[type="text"]'))
        .filter(el => !['Location', 'Search Facebook'].includes(el.getAttribute('aria-label')));
      modelInput = allInputs.find(el => {
        const label = el.closest('[class]')?.previousElementSibling?.innerText || '';
        const parent = el.parentElement?.parentElement?.innerText || '';
        return label.includes('Model') || parent.includes('Model');
      });
      if (modelInput) break;
      await sleep(500);
    }

    if (modelInput) {
      modelInput.focus();
      await sleep(300);

      // Type using native value setter so React picks it up
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      nativeSetter.call(modelInput, v.model);
      modelInput.dispatchEvent(new Event('input', { bubbles: true }));
      modelInput.dispatchEvent(new Event('change', { bubbles: true }));

      console.log(`DealersOrbit: ✓ Model → ${v.model}`);
      await sleep(500);
    } else {
      console.log("DealersOrbit: ✗ Model input not found");
    }
  }

  // ── Step 6: Mileage ───────────────────────────────────────
  await sleep(500);
  if (v.mileage) {
    const mileageNum = v.mileage.replace(/[^0-9]/g, "");
    const allInputs = Array.from(document.querySelectorAll('input[type="text"]'))
      .filter(el => !['Location', 'Search Facebook'].includes(el.getAttribute('aria-label')));
    const mileageInput = allInputs.find(el => {
      const label = el.closest('[class]')?.previousElementSibling?.innerText || '';
      return label.toLowerCase().includes('mileage') || label.toLowerCase().includes('miles');
    }) || allInputs[2];
    if (mileageInput) {
      await humanType(mileageInput, mileageNum);
      await sleep(500);
    }
  }

  // ── Step 7: Price ─────────────────────────────────────────
  await sleep(500);
  if (fb_listing.price) {
    const priceNum = fb_listing.price.replace(/[^0-9]/g, "");
    const allInputs = Array.from(document.querySelectorAll('input[type="text"]'))
      .filter(el => !['Location', 'Search Facebook'].includes(el.getAttribute('aria-label')));
    const priceInput = allInputs.find(el => {
      const label = el.closest('[class]')?.previousElementSibling?.innerText || '';
      return label.toLowerCase().includes('price');
    }) || allInputs[1];
    if (priceInput) {
      await humanType(priceInput, priceNum);
      await sleep(500);
    }
  }

  // ── Step 8: Body style ────────────────────────────────────
  await sleep(1000);
  // Prefer extracted body_style from JBA spec table; fall back to model-name guess
  const bodyStyle = mapToFacebookBodyStyle(
    fb_listing.vehicle?.body_style || fb_listing.vehicle?.vehicle_type
  ) || mapToFacebookBodyStyle(guessBodyStyle(v.model || ""));
  console.log(`DealersOrbit: body style: ${fb_listing.vehicle?.body_style} → ${bodyStyle}`);
  await fillDropdown("Body style", bodyStyle || "Other");
  await sleep(1000);

  // ── Step 9: Exterior and Interior color ─────────────────
  const exteriorFbColor = mapToFacebookColor(fb_listing.vehicle?.exterior_color);
  const interiorFbColor = mapToFacebookColor(fb_listing.vehicle?.interior_color);

  console.log(`DealersOrbit: exterior color: ${fb_listing.vehicle?.exterior_color} → ${exteriorFbColor}`);
  console.log(`DealersOrbit: interior color: ${fb_listing.vehicle?.interior_color} → ${interiorFbColor}`);

  if (exteriorFbColor) {
    await fillDropdown("Exterior color", exteriorFbColor);
    await sleep(500);
  }
  if (interiorFbColor) {
    await fillDropdown("Interior color", interiorFbColor);
    await sleep(500);
  }

  // ── Step 10: Clean title checkbox ────────────────────────
  const cleanTitleCheckbox = document.querySelector(
    'input[type="checkbox"][name="title_status"], ' +
    'input[aria-label="This vehicle has a clean title."]'
  );
  if (cleanTitleCheckbox && cleanTitleCheckbox.getAttribute('aria-checked') !== 'true') {
    cleanTitleCheckbox.click();
    console.log("DealersOrbit: ✓ Clean title checked");
    await sleep(500);
  }

  // ── Step 11: Vehicle condition ─────────────────────────────
  await fillDropdown("Vehicle condition", "Excellent");
  await sleep(1000);

  // ── Step 12: Fuel type ────────────────────────────────────
  await fillDropdown("Fuel type", guessFuelType(v.make || "", v.model || ""));
  await sleep(1000);

  // ── Step 13: Description ──────────────────────────────────
  await sleep(1000);
  if (fb_listing.description) {
    await fillMarketplaceDescription(fb_listing.description);
  }

  // Form-fill done. Fire IMMEDIATELY — no manual "I've Posted" gate (matches the
  // FB Post / FB Groups flows). Two independent messages:
  //  1) MARK_LISTING_POSTED  → register the sold-check (VIN-deduped, idempotent)
  //  2) MARKETPLACE_POST_COMPLETE → record the posted_marketplace event (always)
  chrome.runtime.sendMessage({
    type: "MARK_LISTING_POSTED",
    vehicle: v,
    listing_url: v?.listing_url,
  });
  chrome.runtime.sendMessage({
    type: "MARKETPLACE_POST_COMPLETE",
    vehicle: v,
  });
  // Clear the payload so a page refresh within the 10-min window can't re-fire
  // the fill/record (mirrors fb_post / fb_groups_post cleanup in the other flows).
  await chrome.storage.local.remove("fb_listing");

  document.querySelector(".dealersorbit-post-banner")?.remove();
  showFbAutoFillToast();
  console.log("DealersOrbit: Form fill complete — posting recorded.");

  } catch (err) {
    console.error("DealersOrbit: Marketplace fill failed:", err);
    document.querySelector(".dealersorbit-post-banner")?.remove();
  }
}

// ── Exterior/Interior color ────────────────────────────────
// TODO: Extract color from VIN decode or add color picker to review screen
// Skipping for now — user can select manually


async function fillDropdown(labelText, optionText) {
  await waitForPageVisible();
  const comboboxes = Array.from(document.querySelectorAll('[role="combobox"]'));
  console.log(`DealersOrbit: Looking for "${labelText}" among ${comboboxes.length} comboboxes:`,
    comboboxes.map(el => el.innerText?.trim().slice(0, 20)));

  const trigger = comboboxes.find(el =>
    el.innerText?.trim().toLowerCase().startsWith(labelText.toLowerCase())
  );
  // ... rest unchanged

  if (!trigger) {
    console.log(`DealersOrbit: Dropdown "${labelText}" not found`);
    return false;
  }

  // Scroll the field into view so the user can watch each dropdown fill in
  // (inputs auto-scroll on focus, but comboboxes don't — this keeps the lower
  // half of the form from filling off-screen and looking frozen).
  trigger.scrollIntoView({ behavior: 'smooth', block: 'center' });
  await sleep(400);

  trigger.click();
  await sleep(1500); // wait longer for options to load

  // Try multiple times — options may load slowly
  for (let attempt = 0; attempt < 3; attempt++) {
    const options = Array.from(document.querySelectorAll(
      '[role="option"], [role="menuitem"], [role="listitem"]'
    ));

    if (options.length > 0) {
      // Try exact match first
      let match = options.find(el =>
        el.innerText?.trim().toLowerCase() === optionText.toLowerCase()
      );
      // Then partial match
      if (!match) {
        match = options.find(el =>
          el.innerText?.trim().toLowerCase().includes(optionText.toLowerCase())
        );
      }
      // Then word match
      if (!match) {
        const words = optionText.toLowerCase().split(' ');
        match = options.find(el =>
          words.some(w => w.length > 3 &&
            el.innerText?.trim().toLowerCase().includes(w))
        );
      }

      if (match) {
        match.click();
        console.log(`DealersOrbit: ✓ "${labelText}" → "${match.innerText?.trim()}"`);
        await sleep(500);
        return true;
      }
    }

    await sleep(800); // wait and try again
  }

  // Close dropdown
  document.body.click();
  await sleep(300);
  console.log(`DealersOrbit: ✗ No match for "${optionText}" in "${labelText}" dropdown`);
  return false;
}


async function uploadPhotosToFacebook(fbListing) {
  // Use only reviewed photos — exterior, interior, additional
  // NOT unclassified/other
  const reviewedPhotos = fbListing.reviewed_photos || [];
  const photoUrls = reviewedPhotos.length > 0
    ? reviewedPhotos
    : (fbListing.vehicle?.photos_for_video || []).slice(0, 20);

  if (!photoUrls.length) return;

  // Find the photo upload button
  const uploadBtn = Array.from(document.querySelectorAll('[role="button"]'))
    .find(el => el.innerText?.includes("Add photos") ||
      el.innerText?.includes("drag and drop"));

  const fileInput = document.querySelector('input[type="file"][accept*="image"]');

  if (!fileInput) {
    console.log("DealersOrbit: Photo file input not found");
    return;
  }

  console.log(`DealersOrbit: Downloading ${Math.min(photoUrls.length, 20)} photos...`);

  try {
    // Download photos and convert to File objects
    const files = [];
    for (const url of photoUrls.slice(0, 20)) {
      const filename = url.split('/').pop().split('?')[0] || 'photo.jpg';
      const file = await fetchPhotoFile(url, filename);
      if (file) files.push(file);
      await sleep(100);
    }

    if (!files.length) return;

    // Create DataTransfer and add files
    const dt = new DataTransfer();
    files.forEach(f => dt.items.add(f));
    fileInput.files = dt.files;

    // Trigger change event so React picks it up
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    fileInput.dispatchEvent(new Event('input', { bubbles: true }));

    console.log(`DealersOrbit: Uploaded ${files.length} photos`);
    await sleep(2000);

  } catch (err) {
    console.error("DealersOrbit: Photo upload failed:", err);
  }
}

async function uploadVideoToFacebook(fbListing) {
  if (!fbListing.video_url) {
    console.log("DealersOrbit: No video URL — skipping video upload");
    return;
  }

  const videoInput = document.querySelector(
    'input[type="file"][accept*="video"]'
  );

  if (!videoInput) {
    console.log("DealersOrbit: Video file input not found");
    return;
  }

  console.log("DealersOrbit: Downloading video for Facebook upload...");

  try {
    const resp = await fetch(fbListing.video_url);
    if (!resp.ok) {
      console.log("DealersOrbit: Video download failed:", resp.status);
      return;
    }

    const blob = await resp.blob();
    const file = new File([blob], "vehicle-ad.mp4", { type: "video/mp4" });

    const dt = new DataTransfer();
    dt.items.add(file);
    videoInput.files = dt.files;

    videoInput.dispatchEvent(new Event("change", { bubbles: true }));
    videoInput.dispatchEvent(new Event("input", { bubbles: true }));

    console.log("DealersOrbit: ✓ Video uploaded to Facebook — waiting for processing...");
    await sleep(4000); // wait 4 seconds for Facebook to process

  } catch (err) {
    console.error("DealersOrbit: Video upload failed:", err);
  }
}

function mapToFacebookColor(colorStr) {
  if (!colorStr) return null;
  const c = colorStr.toLowerCase();

  const colorMap = [
    { fb: 'Black',     keywords: ['black', 'noir', 'ebony', 'onyx', 'midnight', 'carbon', 'phantom', 'jet'] },
    { fb: 'White',     keywords: ['white', 'pearl', 'ivory', 'cream', 'snow', 'frost', 'glacier', 'alpine', 'bright'] },
    { fb: 'Silver',    keywords: ['silver', 'metallic', 'chrome', 'platinum', 'sterling', 'aluminum', 'florett', 'lunar', 'stardust', 'blade', 'sonic'] },
    { fb: 'Gray',      keywords: ['gray', 'grey', 'graphite', 'slate', 'granite', 'storm', 'shadow', 'smoke', 'pewter', 'tungsten', 'machine'] },
    { fb: 'Charcoal',  keywords: ['charcoal', 'dark gray', 'dark grey', 'iron', 'magnetite', 'mineral'] },
    { fb: 'Blue',      keywords: ['blue', 'navy', 'sapphire', 'cobalt', 'azure', 'aqua', 'ocean', 'sky', 'aegean', 'portofino', 'atlantic', 'pacific', 'velocity', 'kinetic'] },
    { fb: 'Red',       keywords: ['red', 'crimson', 'scarlet', 'cherry', 'ruby', 'garnet', 'cardinal', 'flame', 'rally', 'radiant'] },
    { fb: 'Burgundy',  keywords: ['burgundy', 'maroon', 'wine', 'merlot', 'dark red', 'oxblood', 'sangria'] },
    { fb: 'Green',     keywords: ['green', 'forest', 'sage', 'olive', 'emerald', 'lime', 'hunter', 'jungle', 'army'] },
    { fb: 'Brown',     keywords: ['brown', 'bronze', 'copper', 'mocha', 'espresso', 'chestnut', 'walnut', 'cognac', 'terra'] },
    { fb: 'Tan',       keywords: ['tan', 'sand', 'desert', 'wheat', 'khaki', 'camel', 'parchment'] },
    { fb: 'Beige',     keywords: ['beige', 'champagne', 'vanilla', 'linen', 'cashmere', 'almond'] },
    { fb: 'Gold',      keywords: ['gold', 'golden', 'amber', 'harvest', 'canyon', 'metallic gold'] },
    { fb: 'Orange',    keywords: ['orange', 'tangerine', 'burnt', 'terra cotta', 'cayenne'] },
    { fb: 'Yellow',    keywords: ['yellow', 'lemon', 'solar', 'sunburst', 'canary', 'lightning'] },
    { fb: 'Purple',    keywords: ['purple', 'violet', 'plum', 'lavender', 'amethyst', 'grape'] },
    { fb: 'Pink',      keywords: ['pink', 'rose', 'blush', 'fuchsia', 'coral', 'salmon'] },
    { fb: 'Turquoise', keywords: ['turquoise', 'teal', 'cyan', 'seafoam', 'mint', 'caribbean'] },
    { fb: 'Off White', keywords: ['off white', 'off-white', 'eggshell', 'antique white'] },
  ];

  for (const mapping of colorMap) {
    for (const keyword of mapping.keywords) {
      if (c.includes(keyword)) return mapping.fb;
    }
  }

  // Fallback — try matching individual words
  const words = c.split(/[\s\-_]+/);
  for (const word of words) {
    for (const mapping of colorMap) {
      if (mapping.fb.toLowerCase() === word) return mapping.fb;
      if (mapping.keywords.includes(word)) return mapping.fb;
    }
  }

  return null;
}

function mapToFacebookBodyStyle(bodyStr) {
  if (!bodyStr) return null;
  const b = bodyStr.toLowerCase().trim();

  const bodyMap = [
    { fb: 'Coupe',       keywords: ['coupe', 'coup'] },
    { fb: 'Sedan',       keywords: ['sedan', 'saloon'] },
    { fb: 'Hatchback',   keywords: ['hatchback', 'hatch', '5-door', '3-door'] },
    { fb: 'SUV',         keywords: ['suv', 'sport utility', 'crossover', 'cuv'] },
    { fb: 'Truck',       keywords: ['truck', 'pickup', 'pick-up', 'pick up'] },
    { fb: 'Convertible', keywords: ['convertible', 'cabriolet', 'roadster', 'spyder', 'spider'] },
    { fb: 'Wagon',       keywords: ['wagon', 'estate', 'touring', 'sportwagon', 'sport wagon'] },
    { fb: 'Minivan',     keywords: ['minivan', 'mini van', 'van', 'minibus'] },
    { fb: 'Small Car',   keywords: ['small car', 'micro', 'mini', 'city car', 'subcompact'] },
  ];

  for (const mapping of bodyMap) {
    for (const keyword of mapping.keywords) {
      if (b.includes(keyword)) return mapping.fb;
    }
  }

  return 'Other';
}

function guessBodyStyle(model) {
  const m = model.toLowerCase();
  if (m.includes("suv") || m.includes("blazer") || m.includes("explorer") ||
    m.includes("tahoe") || m.includes("escalade") || m.includes("xt4") ||
    m.includes("xt5") || m.includes("telluride") || m.includes("sportage")) {
    return "SUV";
  }
  if (m.includes("truck") || m.includes("silverado") || m.includes("f-150") ||
    m.includes("ram") || m.includes("tacoma") || m.includes("tundra")) {
    return "Truck";
  }
  if (m.includes("van") || m.includes("minivan") || m.includes("odyssey") ||
    m.includes("sienna") || m.includes("carnival")) {
    return "Minivan";
  }
  if (m.includes("coupe") || m.includes("camaro") || m.includes("mustang") ||
    m.includes("corvette") || m.includes("challenger")) {
    return "Coupe";
  }
  if (m.includes("convert") || m.includes("cabrio") || m.includes("spider")) {
    return "Convertible";
  }
  // Default to Sedan for cars
  return "Sedan";
}

function guessFuelType(make, model) {
  const combined = (make + " " + model).toLowerCase();

  // Electric
  if (/\bev\b|electric|ioniq 6|ioniq 5|kia ev|niro ev|bolt ev|leaf|tesla/.test(combined)) {
    return "Electric";
  }
  // Hybrid
  if (/hybrid|plug.in|phev|prius|niro hybrid|rav4 hybrid|escape hybrid/.test(combined)) {
    return "Hybrid";
  }
  // Diesel
  if (/diesel|duramax|powerstroke|cummins/.test(combined)) {
    return "Diesel";
  }
  // Default — gasoline covers 95% of used car inventory
  return "Gasoline";
}

async function humanType(element, text) {
  await waitForPageVisible();
  element.focus();
  await sleep(300 + Math.random() * 300);

  // Clear existing value first
  element.select?.();
  document.execCommand("selectAll", false, null);
  document.execCommand("delete", false, null);

  for (const char of text) {
    // Full keyboard event sequence per character
    const events = [
      new KeyboardEvent("keydown", { key: char, bubbles: true, cancelable: true }),
      new KeyboardEvent("keypress", { key: char, bubbles: true, cancelable: true }),
    ];
    events.forEach(e => element.dispatchEvent(e));

    // Insert character
    document.execCommand("insertText", false, char);

    element.dispatchEvent(new InputEvent("input", {
      data: char,
      inputType: "insertText",
      bubbles: true,
    }));
    element.dispatchEvent(new KeyboardEvent("keyup", {
      key: char, bubbles: true
    }));

    // Random delay between keystrokes (50-150ms)
    await sleep(50 + Math.random() * 100);

    // Occasional longer pause (simulates natural typing rhythm)
    if (Math.random() < 0.05) {
      await sleep(200 + Math.random() * 300);
    }
  }

  element.dispatchEvent(new Event("change", { bubbles: true }));
  element.dispatchEvent(new Event("blur", { bubbles: true }));

  // Pause after finishing a field
  await sleep(800 + Math.random() * 1200);
}

async function selectDropdownOption(text) {
  // Wait for dropdown to appear and click matching option
  await sleep(500);
  const options = document.querySelectorAll('[role="option"], [role="listitem"], li');
  for (const opt of options) {
    if (opt.innerText?.toLowerCase().includes(text.toLowerCase())) {
      opt.click();
      await sleep(500);
      return true;
    }
  }
  return false;
}

async function waitForElement(selector, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const el = document.querySelector(selector);
    if (el) return el;
    await sleep(500);
  }
  return null;
}

// Non-blocking, auto-dismissing confirmation toast shown once the Marketplace
// form-fill completes. This REPLACES the old "I've Posted ✓" popup — the posting
// record now fires automatically at form-fill completion (see tryFacebookAutoFill),
// so there's no button to wait on. Purely informational; sends no messages.
function showFbAutoFillToast() {
  document.querySelector(".dealersorbit-fb-banner")?.remove();

  const banner = document.createElement("div");
  banner.className = "dealersorbit-fb-banner";
  banner.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    background: #16a34a;
    color: white;
    padding: 16px 20px;
    border-radius: 8px;
    font-family: -apple-system, sans-serif;
    font-size: 14px;
    font-weight: 600;
    z-index: 999999;
    box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    max-width: 300px;
    line-height: 1.5;
  `;
  banner.innerHTML = `
  ✓ <strong>DealersOrbit filled your listing!</strong><br>
  <span style="font-weight:400;font-size:13px">
    Review the details, then click <strong>Next</strong> / <strong>Publish</strong> to post.
  </span>`;

  document.body.appendChild(banner);
  setTimeout(() => banner.remove(), 12000);
}

function setNativeValue(element, value) {
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype, "value"
  )?.set || Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype, "value"
  )?.set;

  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Pauses autofill until the tab is visible again. Called at the top of every
// DOM-interaction function so autofill never fires clicks into a hidden window
// when the user tabs away momentarily (bug #5 fix).
function waitForPageVisible() {
  if (!document.hidden) return Promise.resolve();
  updateBanner('⏸ Paused — return to this tab to continue.', 'working');
  console.log('DealersOrbit: Autofill paused — tab hidden');
  return new Promise(resolve => {
    document.addEventListener('visibilitychange', function handler() {
      if (!document.hidden) {
        document.removeEventListener('visibilitychange', handler);
        updateBanner("Don't click anything — DealersOrbit is filling in your listing.");
        console.log('DealersOrbit: Autofill resumed');
        resolve();
      }
    });
  });
}

// ── Main ──────────────────────────────────────────────────────
async function init() {
  // Onboarding: detect if this is the detail page we're waiting for
  const { onboarding_waiting_detail, onboarding_detail_url } =
    await chrome.storage.local.get(['onboarding_waiting_detail', 'onboarding_detail_url']);

  if (onboarding_waiting_detail && onboarding_detail_url) {
    try {
      const stored  = new URL(onboarding_detail_url);
      const current = new URL(window.location.href);
      if (stored.hostname === current.hostname && stored.pathname === current.pathname) {
        console.log('DealersOrbit: Onboarding detail page detected');
        await chrome.storage.local.remove('onboarding_waiting_detail');
        chrome.runtime.sendMessage({ type: 'ONBOARDING_ON_DETAIL_PAGE' });
        await sleep(1500);
        startPhotoClickInterception();
      }
    } catch (_) {}
  }

  // Get config for this domain
  const config = await getDealershipConfig();

  if (!config) {
    // No per-user config (e.g. admin, who isn't a member of this dealership) — but
    // an eligible scanner can still "Scan whole inventory". Fetch the public dealer
    // config just to inject the scan button on inventory pages (phase 2).
    await maybeInjectAdminScanButton();
    return;
  }

  if (config.type === "cars_com") {
    if (!isVehiclePage()) return;

    // Cars.com VDPs always use /vehicledetail/ — use a direct check instead of the
    // generic isVdpPage() which falsely matches /shopping/new/, /shopping/certified-preowned/,
    // and /dealers/.../inventory/ via VDP_URL_PATTERNS (/new/, /certified/, /inventory/).
    if (window.location.pathname.toLowerCase().includes('/vehicledetail/')) {
      if (document.querySelector(`.${BUTTON_CLASS}`)) return;

      // Get all photos from thumbnail grid (all vehicle photos, not just 6 preview cards)
      const thumbImgs = Array.from(document.querySelectorAll('[part="thumbnail-grid"] button img'));
      const allPhotos = [...new Set(
        thumbImgs
          .map(img => (img.src || '').replace(/\?.*$/, ''))
          .filter(src => src && src.startsWith('http'))
      )];

      // Get structured vehicle data — try fuse-card data attribute, then generic page scrape
      const fuseCard = document.querySelector('fuse-card[data-vehicle-details]') ||
                       document.querySelector('fuse-card[data-listing-id]');
      let vehicleData = fuseCard ? scrapeCarsDotCom(fuseCard) : null;
      if (!vehicleData) vehicleData = scrapeVehicleFromPage();
      if (!vehicleData) return;

      // Thumbnail grid is authoritative for Cars.com — always prefer it over
      // scrapeVehicleFromPage which grabs every img including editorial junk
      if (allPhotos.length > 0) {
        vehicleData.photos = allPhotos.slice(0, 40);
      }
      vehicleData.listing_url = window.location.href;
      vehicleData.vdp_import  = true;

      const fixedBtn = createImportButton(vehicleData);
      fixedBtn.style.cssText += 'position:fixed;bottom:20px;right:20px;z-index:99999;box-shadow:0 4px 20px rgba(0,0,0,0.3);';
      document.body.appendChild(fixedBtn);

      // Also inject inline button near the listed price
      const priceAnchor = document.querySelector('h2.list-price') ||
                          document.querySelector('.price-location-stack__primary');
      if (priceAnchor) {
        const inlineBtn = createImportButton(vehicleData);
        inlineBtn.style.cssText += 'display:block;margin-top:12px;margin-bottom:8px;';
        priceAnchor.insertAdjacentElement('afterend', inlineBtn);
      }
      return;
    }

    const pageType = getPageType();
    if (pageType === "inventory") {
      // Optionally filter to only show buttons for the user's dealership
      const injectCarsDotCom = (cards) => {
        let filtered = cards;
        if (config._filter_dealer_name) {
          const filterLower = config._filter_dealer_name.toLowerCase();
          filtered = cards.filter(card => {
            const dealerEl = Array.from(card.querySelectorAll('.fuse-body-small'))
              .find(el => (el.getAttribute('style') || '').includes('text-weaker'));
            const cardDealer = dealerEl?.textContent?.trim().toLowerCase() || '';
            // No dealer label on this card type (e.g. dealer-specific page) — show button
            if (!cardDealer) return true;
            return cardDealer.includes(filterLower) ||
                   filterLower.includes(cardDealer.split(',')[0].trim());
          });
        }
        injectInventoryButtons(filtered);
      };

      const cards = findCarCards();
      if (cards.length > 0) {
        injectCarsDotCom(cards);
        const observer = new MutationObserver(() => injectCarsDotCom(findCarCards()));
        observer.observe(document.body, { childList: true, subtree: true });
      }
    } else {
      injectSingleListingButton();
    }
    return;
  }

  if (config.type === "cargurus") {
    if (!isVehiclePage()) return;

    // CarGurus VDPs use /details/{numericId}
    if (window.location.hostname === 'www.cargurus.com' &&
        window.location.pathname.includes('/details/')) {
      if (document.querySelector(`.${BUTTON_CLASS}`)) return;

      // Collect photos from the rendered gallery
      const cgPhotos = [];
      const mainImg = document.querySelector('img[alt="Vehicle Full Photo"]');
      const mainSrc = mainImg?.src?.split('?')[0];
      if (mainSrc?.includes('cargurus.com')) cgPhotos.push(mainSrc);
      document.querySelectorAll('button[aria-label^="View vehicle photo"] img').forEach(img => {
        const src = img.src?.split('?')[0].replace('296x222', '1024x768');
        if (src?.includes('cargurus.com') && !cgPhotos.includes(src)) cgPhotos.push(src);
      });

      // Build vehicle data from VDP page (already rendered)
      const cgTitle = document.querySelector('h1[data-cg-ft="vdp-listing-title"]')?.innerText?.trim() ||
                      document.title || '';
      const cgPrice = document.querySelector('[class*="priceContainer"] h2')
                             ?.textContent?.match(/\$[\d,]+/)?.[0] || null;
      const cgVin   = (document.body.innerText.match(/\b([A-HJ-NPR-Z0-9]{17})\b/) || [])[1] || null;
      const cgYear  = (cgTitle.match(/\b(19|20)\d{2}\b/) || [])[0] || null;
      const cgMake  = extractMake(cgTitle);

      const vehicleData = {
        vin:         cgVin,
        year:        cgYear,
        make:        cgMake,
        title:       cgTitle,
        price:       cgPrice,
        photos:      cgPhotos,
        listing_url: window.location.href,
        source_url:  window.location.href,
        scraped_at:  new Date().toISOString(),
        vdp_import:  true,
      };

      const fixedBtn = createImportButton(vehicleData);
      fixedBtn.style.cssText += 'position:fixed;bottom:20px;right:20px;z-index:99999;box-shadow:0 4px 20px rgba(0,0,0,0.3);';
      document.body.appendChild(fixedBtn);

      const priceAnchor = document.querySelector('[class*="priceContainer"]') ||
                          document.querySelector('h2');
      if (priceAnchor) {
        const inlineBtn = createImportButton(vehicleData);
        inlineBtn.style.cssText += 'display:block;margin-top:12px;margin-bottom:8px;';
        priceAnchor.insertAdjacentElement('afterend', inlineBtn);
      }
      return;
    }

    // Inventory pages (/search, /Cars/, /Cars/m-)
    const cards = findCarCards();
    if (cards.length > 0) {
      injectInventoryButtons(cards);
      const observer = new MutationObserver(() => injectInventoryButtons(findCarCards()));
      observer.observe(document.body, { childList: true, subtree: true });
    }
    return;
  }

  // Use dealership config
  const url = window.location.pathname;
  const cards = Array.from(
    document.querySelectorAll(config.inventory_page.card_selector)
  );
  // VDP check takes priority — VDPs often share URL prefixes with inventory (/used/)
  // so we check card count and VDP signals before falling back to url_patterns
  const hasMultipleCards = cards.length >= 2;
  const onVdp = !hasMultipleCards && isVdpPage();
  const isInventory = hasMultipleCards ||
    (!onVdp && config.inventory_page.url_patterns.some(p => url.includes(p)));

  function startInventoryMode(cfg) {
    const sel = cfg.inventory_page.card_selector;
    const existing = Array.from(document.querySelectorAll(sel));
    if (existing.length > 0) injectConfigDrivenButtons(existing, cfg);
    injectScanInventoryButton(cfg);  // manager/admin "Scan whole inventory" (phase 2)
    const observer = new MutationObserver(() => {
      injectConfigDrivenButtons(Array.from(document.querySelectorAll(sel)), cfg);
      injectScanInventoryButton(cfg);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (isInventory) {
    startInventoryMode(config);
  } else if (onVdp) {
    injectVdpButton(config);
  } else {
    // Cards may not have loaded yet (JS-heavy new car pages) — retry after 3s
    setTimeout(() => {
      const lateCards = Array.from(
        document.querySelectorAll(config.inventory_page.card_selector)
      );
      if (lateCards.length >= 2) {
        startInventoryMode(config);
      } else if (isVdpPage()) {
        injectVdpButton(config);
      }
    }, 3000);
  }
}


// Run on page load
// Small delay lets the page finish rendering dynamic content
setTimeout(init, 1500);
setTimeout(tryFacebookAutoFill, 2000);

// FB Post flow — triggered when popup opens facebook.com?dealersorbit_post=1
if (window.location.href.includes("facebook.com") &&
    new URLSearchParams(window.location.search).get("dealersorbit_post") === "1") {
  setTimeout(tryFacebookPostFlow, 1000);
}

// FB Groups post flow — triggered when popup opens facebook.com/groups/feed/?dealersorbit_groups=1
if (window.location.href.includes("facebook.com") &&
    new URLSearchParams(window.location.search).get("dealersorbit_groups") === "1") {
  console.log('DealersOrbit: FB groups post mode detected');
  setTimeout(tryFacebookGroupsFlow, 4000);
}

// FB Reel flow — triggered when popup opens facebook.com?dealersorbit_reel=1
if (window.location.href.includes("facebook.com") &&
    new URLSearchParams(window.location.search).get("dealersorbit_reel") === "1") {
  console.log('DealersOrbit: FB reel post mode detected');
  setTimeout(tryFacebookReelFlow, 1000);
}

// Also run when the URL changes (single-page apps)
let lastUrl = window.location.href;
new MutationObserver(() => {
  if (window.location.href !== lastUrl) {
    lastUrl = window.location.href;
    setTimeout(init, 1500);
  }
}).observe(document.body, { childList: true, subtree: true });

// ── Onboarding: message listener ─────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'START_CARD_DETECTION') {
    console.log('DealersOrbit: Card detection started');
    startCardClickInterception();
    sendResponse({ success: true });
    return true;
  }
  if (message.type === 'START_PHOTO_DETECTION') {
    console.log('DealersOrbit: Photo detection started');
    startPhotoClickInterception();
    sendResponse({ success: true });
    return true;
  }
});

// ── Onboarding: card click interception ──────────────────────
let cardInterceptionActive  = false;
let photoInterceptionActive = false;
let photoClickHandler       = null;
let onboardingState_cardSelector = null;

function startCardClickInterception() {
  if (cardInterceptionActive) return;
  cardInterceptionActive = true;

  const indicator = document.createElement('div');
  indicator.id = 'dealersorbit-watching';
  indicator.style.cssText = `
    position:fixed;bottom:20px;right:20px;
    background:#1a56db;color:white;
    padding:8px 14px;border-radius:20px;
    font-size:12px;font-family:-apple-system,sans-serif;font-weight:600;
    z-index:999999;box-shadow:0 2px 8px rgba(0,0,0,0.2);pointer-events:none;
  `;
  indicator.textContent = '🔍 DealersOrbit is watching — click any vehicle';
  document.body.appendChild(indicator);

  document.addEventListener('click', onCardClick, { capture: true });
}

async function onCardClick(e) {
  const link = e.target.closest('a[href]');
  if (!link) return;

  const href = link.getAttribute('href') || '';
  const isVehicleLink =
    href.includes('/used/') || href.includes('/inventory/') ||
    href.includes('/vehicle')  || href.includes('/vdp') ||
    href.includes('/car/')     || href.includes('/auto/') ||
    href.includes('/new/')     || href.includes('-for-sale');

  if (!isVehicleLink) return;

  const cardSelector = findRepeatingAncestor(link);
  if (cardSelector) {
    console.log('DealersOrbit: Found card selector:', cardSelector);
    onboardingState_cardSelector = cardSelector;
  }

  document.removeEventListener('click', onCardClick, { capture: true });
  document.getElementById('dealersorbit-watching')?.remove();
  cardInterceptionActive = false;

  chrome.runtime.sendMessage({
    type:         'CARD_CLICKED',
    cardSelector: cardSelector,
    detailUrl:    link.href,
  });
}

function findRepeatingAncestor(element) {
  let current = element;
  for (let i = 0; i < 8; i++) {
    current = current.parentElement;
    if (!current || current === document.body) break;

    const tag     = current.tagName.toLowerCase();
    const classes = Array.from(current.classList)
      .filter(c => c.length > 1 && !c.match(/^(active|hover|selected|first|last|open|show)$/i))
      .slice(0, 2)
      .join('.');

    if (!classes) continue;

    const selector = `${tag}.${classes}`;
    try {
      const matches = document.querySelectorAll(selector);
      if (matches.length >= 3) {
        const validCards = Array.from(matches).filter(el =>
          el.querySelector('img') && el.querySelector('a[href]')
        );
        if (validCards.length >= 3) return selector;
      }
    } catch (_) { continue; }
  }
  return null;
}

// ── Onboarding: photo click interception ─────────────────────
function startPhotoClickInterception() {
  if (photoInterceptionActive) return;
  photoInterceptionActive = true;

  let indicator = document.getElementById('dealersorbit-watching');
  if (indicator) {
    indicator.textContent = '📸 Click an exterior photo of the car';
  } else {
    indicator = document.createElement('div');
    indicator.id = 'dealersorbit-watching';
    indicator.style.cssText = `
      position:fixed;bottom:20px;right:20px;
      background:#1a56db;color:white;
      padding:8px 14px;border-radius:20px;
      font-size:12px;font-family:-apple-system,sans-serif;font-weight:600;
      z-index:999999;box-shadow:0 2px 8px rgba(0,0,0,0.2);pointer-events:none;
    `;
    indicator.textContent = '📸 Click an exterior photo of the car';
    document.body.appendChild(indicator);
  }

  let photoClickCount = 0;

  photoClickHandler = (e) => {
    const img = e.target.closest('img');
    if (!img) return;
    if (img.naturalWidth < 100 || img.naturalHeight < 100) return;

    const src      = img.getAttribute('data-src') || img.src || '';
    const selector = getImgSelector(img);

    photoClickCount++;

    if (photoClickCount === 1) {
      chrome.runtime.sendMessage({ type: 'PHOTO_CLICKED', photoType: 'exterior', src, selector });
      const ind = document.getElementById('dealersorbit-watching');
      if (ind) {
        ind.textContent = '✓ Exterior noted! Now click an interior photo (dashboard / seats)';
        ind.style.background = '#16a34a';
      }
    } else if (photoClickCount === 2) {
      chrome.runtime.sendMessage({ type: 'PHOTO_CLICKED', photoType: 'interior', src, selector });
      document.removeEventListener('click', photoClickHandler, { capture: true });
      document.getElementById('dealersorbit-watching')?.remove();
      photoInterceptionActive = false;
      chrome.runtime.sendMessage({ type: 'PHOTOS_DONE' });
    }
  };

  document.addEventListener('click', photoClickHandler, { capture: true });
}

function getImgSelector(img) {
  const parent = img.parentElement;
  if (!parent) return 'img';
  const parentTag     = parent.tagName.toLowerCase();
  const parentClasses = Array.from(parent.classList).slice(0, 2).join('.');
  return parentClasses ? `${parentTag}.${parentClasses} img` : 'img';
}