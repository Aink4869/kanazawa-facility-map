const FALLBACK = { lat: 36.5658, lng: 136.6596 };
const NEAR_METERS = 3000;
const WALK_METERS_PER_MINUTE = 80;
const TEXT_SIZE_KEY = "kanazawa-resilience-text-size";
const ACCURACY_WARN_M = 50;
const ACCURACY_BAD_M = 100;
const FETCH_TIMEOUT_MS = 8000;
const PLACEHOLDER = new URL("../assets/placeholder.svg", import.meta.url).href;
const DATA_URL = new URL("../data/facilities.geojson", import.meta.url);

const CATEGORIES = [
  { id: 1, label: "水飲み場", color: "#084E96" },
  { id: 2, label: "一般自動販売機", color: "#8A3C00" },
  { id: 3, label: "災害対応型自動販売機", color: "#8E0015" },
  { id: 4, label: "公衆トイレ", color: "#085C42" },
  { id: 5, label: "指定避難場所", color: "#3F1278" }
];

const AVAILABILITY = [
  { id: "available", label: "利用可" },
  { id: "unavailable", label: "利用不可" },
  { id: "unknown", label: "未確認" }
];

const CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map((cat) => [cat.id, cat]));

const state = {
  categories: new Set(CATEGORIES.map((cat) => cat.id)),
  availability: new Set(AVAILABILITY.map((item) => item.id)),
  features: [],
  markers: new Map(),
  selectedId: null,
  selectedFeature: null,
  userLatLng: null,
  userAccuracy: null,
  preferMapCenter: false,
  userInteracted: false,
  locating: false,
  pendingExplicit: false,
  farNoticeShown: false,
  online: navigator.onLine,
  slowNetwork: false,
  offlineReady: false
};

let map = null;
let facilityLayer = null;
let userLayer = null;
let tileLayer = null;
let syncLayout = () => {};
let toastTimer = 0;

const detailDialog = document.querySelector("#detail-dialog");
const listDialog = document.querySelector("#list-dialog");
const safetyDialog = document.querySelector("#safety-dialog");

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === "";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

function straightLineMeters(a, b) {
  const earth = 6371000;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return "未確認";
  if (meters < 1000) return `${Math.round(meters)}m`;
  return `${(meters / 1000).toFixed(1)}km`;
}

function formatWalk(meters) {
  if (!Number.isFinite(meters)) return "未確認";
  const minutes = meters / WALK_METERS_PER_MINUTE;
  if (minutes < 1) return "1分未満";
  return `約${Math.round(minutes)}分`;
}

function pointOf(feature) {
  const [lng, lat] = feature.geometry.coordinates;
  return { lat, lng };
}

function availabilityOf(feature) {
  const value = feature.properties.availability_status;
  return AVAILABILITY.some((item) => item.id === value) ? value : "unknown";
}

function availabilityLabel(status) {
  return AVAILABILITY.find((item) => item.id === status)?.label || "未確認";
}

function currentOrigin() {
  const center = map.getCenter();
  const centerOrigin = {
    latlng: { lat: center.lat, lng: center.lng },
    kind: "center",
    text: "地図の中心"
  };
  if (!state.userLatLng || state.preferMapCenter) return centerOrigin;
  if (Number.isFinite(state.userAccuracy) && state.userAccuracy > ACCURACY_BAD_M) {
    return centerOrigin;
  }
  return { latlng: state.userLatLng, kind: "user", text: "現在地" };
}

function mapsDirectionUrl(from, to) {
  const url = new URL("https://www.google.com/maps/dir/");
  url.searchParams.set("api", "1");
  url.searchParams.set("origin", `${from.lat.toFixed(6)},${from.lng.toFixed(6)}`);
  url.searchParams.set("destination", `${to.lat.toFixed(6)},${to.lng.toFixed(6)}`);
  url.searchParams.set("travelmode", "walking");
  return url.toString();
}

function notify(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.classList.remove("is-visible");
    toast.textContent = "";
  }, 7000);
}

function setLoading(visible, text = "読み込み中…", showRetry = false) {
  const overlay = document.querySelector("#loading-overlay");
  const label = document.querySelector("#loading-text");
  const retry = document.querySelector("#retry-load");
  overlay.hidden = !visible;
  label.textContent = text;
  retry.hidden = !showRetry;
}

function updateStatusBar() {
  const net = document.querySelector("#net-status");
  const gps = document.querySelector("#gps-status");
  const cache = document.querySelector("#cache-status");

  net.className = "pill";
  if (!state.online) {
    net.textContent = "オフライン";
    net.classList.add("is-offline");
  } else if (state.slowNetwork) {
    net.textContent = "通信遅";
    net.classList.add("is-warn");
  } else {
    net.textContent = "オンライン";
    net.classList.add("is-ok");
  }

  gps.className = "pill";
  if (!state.userLatLng) {
    gps.textContent = "GPS未取得";
  } else if (!Number.isFinite(state.userAccuracy)) {
    gps.textContent = "GPS精度不明";
    gps.classList.add("is-warn");
  } else if (state.userAccuracy > ACCURACY_BAD_M) {
    gps.textContent = `GPS±${Math.round(state.userAccuracy)}m`;
    gps.classList.add("is-bad");
  } else if (state.userAccuracy > ACCURACY_WARN_M) {
    gps.textContent = `GPS±${Math.round(state.userAccuracy)}m`;
    gps.classList.add("is-warn");
  } else {
    gps.textContent = `GPS±${Math.round(state.userAccuracy)}m`;
    gps.classList.add("is-ok");
  }

  cache.className = "pill";
  if (state.offlineReady) {
    cache.textContent = "保存済";
    cache.classList.add("is-ok");
  } else {
    cache.textContent = "保存未";
    cache.classList.add("is-warn");
  }
}

function svgFor(cat) {
  const fill = cat.color;
  const common = 'viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false"';
  let body = "";
  if (cat.id === 1) {
    body = `<circle cx="24" cy="24" r="21" fill="${fill}" stroke="#ffffff" stroke-width="3"/><path fill="#ffffff" d="M24 9c0 0-8.5 10.5-8.5 15.5a8.5 8.5 0 0 0 17 0C32.5 19.5 24 9 24 9z"/>`;
  } else if (cat.id === 2) {
    body = `<rect x="11" y="3" width="26" height="42" rx="3" fill="${fill}" stroke="#ffffff" stroke-width="3"/><rect x="15" y="8" width="18" height="12" fill="#ffffff"/><circle cx="24" cy="28" r="2.4" fill="#ffffff"/><rect x="16" y="34" width="16" height="3" rx="1" fill="#ffffff"/>`;
  } else if (cat.id === 3) {
    body = `<path fill="${fill}" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" d="M24 3 43 10.5V24c0 10.5-7.6 16.8-19 19.5C12.6 40.8 5 34.5 5 24V10.5L24 3z"/><path d="M24 15v16M16 23h16" fill="none" stroke="#ffffff" stroke-width="3.5" stroke-linecap="round"/>`;
  } else if (cat.id === 4) {
    body = `<rect x="4" y="4" width="40" height="40" rx="12" fill="${fill}" stroke="#ffffff" stroke-width="3"/><circle cx="24" cy="16" r="4" fill="#ffffff"/><path fill="#ffffff" d="M16 22h16l-2 7h-3v11h-6V29h-3z"/>`;
  } else {
    body = `<path fill="${fill}" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" d="M24 5 42 21h-5v22H11V21H6Z"/><rect x="20" y="30" width="8" height="13" fill="#ffffff"/>`;
  }
  return `<svg ${common}>${body}</svg>`;
}

function locationSvg() {
  return `<svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false"><circle cx="24" cy="24" r="16" fill="#d6e6f8" stroke="#084E96" stroke-width="2"/><circle cx="24" cy="24" r="7" fill="#084E96" stroke="#ffffff" stroke-width="3"/></svg>`;
}

function unknownBadge() {
  const badge = document.createElement("span");
  badge.className = "unknown";
  badge.textContent = "未確認";
  return badge;
}

function appendValue(parent, value) {
  if (isBlank(value)) {
    parent.append(unknownBadge());
    return;
  }
  const text = document.createElement("span");
  text.textContent = String(value);
  parent.append(text);
}

function makeChip(label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "chip";
  const check = document.createElement("span");
  check.className = "check";
  check.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "label";
  text.textContent = label;
  button.append(check, text);
  return button;
}

function renderLegend() {
  const list = document.querySelector("#legend-list");
  list.replaceChildren();
  for (const cat of CATEGORIES) {
    const item = document.createElement("li");
    item.insertAdjacentHTML("beforeend", svgFor(cat));
    const label = document.createElement("span");
    label.textContent = cat.label;
    item.append(label);
    list.append(item);
  }
  const here = document.createElement("li");
  here.insertAdjacentHTML("beforeend", locationSvg());
  const hereLabel = document.createElement("span");
  hereLabel.textContent = "現在地";
  here.append(hereLabel);
  list.append(here);
}

function renderCategoryButtons() {
  const row = document.querySelector("#category-filters");
  row.replaceChildren();
  for (const cat of CATEGORIES) {
    const button = makeChip(cat.label);
    button.dataset.category = String(cat.id);
    button.style.setProperty("--chip", cat.color);
    button.addEventListener("click", () => {
      if (state.categories.has(cat.id)) state.categories.delete(cat.id);
      else state.categories.add(cat.id);
      syncFilterButtons();
      syncMarkers();
    });
    row.append(button);
  }
}

function renderAvailabilityButtons() {
  const row = document.querySelector("#availability-filters");
  row.replaceChildren();
  for (const item of AVAILABILITY) {
    const button = makeChip(item.label);
    button.dataset.availability = item.id;
    button.style.setProperty("--chip", item.id === "available" ? "#085C42" : item.id === "unavailable" ? "#8E0015" : "#8a6a00");
    button.addEventListener("click", () => {
      if (state.availability.has(item.id)) state.availability.delete(item.id);
      else state.availability.add(item.id);
      syncFilterButtons();
      syncMarkers();
    });
    row.append(button);
  }
}

function syncFilterButtons() {
  document.querySelectorAll("#category-filters .chip").forEach((button) => {
    const id = Number(button.dataset.category);
    button.setAttribute("aria-pressed", state.categories.has(id) ? "true" : "false");
  });
  document.querySelectorAll("#availability-filters .chip").forEach((button) => {
    const id = button.dataset.availability;
    button.setAttribute("aria-pressed", state.availability.has(id) ? "true" : "false");
  });
}

function showAll() {
  state.categories = new Set(CATEGORIES.map((cat) => cat.id));
  state.availability = new Set(AVAILABILITY.map((item) => item.id));
  syncFilterButtons();
  syncMarkers();
}

function isVisible(feature) {
  const props = feature.properties;
  if (!state.categories.has(Number(props.category))) return false;
  if (!state.availability.has(availabilityOf(feature))) return false;
  return true;
}

function visibleFeatures() {
  return state.features.filter(isVisible);
}

function updateCount() {
  const count = document.querySelector("#result-count");
  const total = state.features.length;
  const shown = visibleFeatures().length;
  if (!total) {
    count.textContent = "施設データを読み込めませんでした。";
    return;
  }
  count.textContent = shown === total
    ? `${shown}件を表示中`
    : `${shown}件を表示中（全${total}件）`;
}

function applyTextSize(size) {
  const large = size === "large";
  document.documentElement.dataset.textSize = large ? "large" : "normal";
  const button = document.querySelector("#text-size");
  button.setAttribute("aria-pressed", large ? "true" : "false");
  button.textContent = large ? "文字大" : "文字";
  try {
    localStorage.setItem(TEXT_SIZE_KEY, large ? "large" : "normal");
  } catch (error) {
    /* ignore */
  }
  syncLayout();
}

function observeLayout() {
  const chrome = document.querySelector("#top-chrome");
  const dock = document.querySelector("#dock");
  const apply = () => {
    document.documentElement.style.setProperty("--chrome-h", `${chrome.offsetHeight}px`);
    document.documentElement.style.setProperty("--dock-h", `${dock.offsetHeight}px`);
    if (map) map.invalidateSize();
  };
  const observer = new ResizeObserver(apply);
  observer.observe(chrome);
  observer.observe(dock);
  syncLayout = apply;
  apply();
}

function moveTo(latlng, zoom) {
  const targetZoom = zoom ?? Math.max(map.getZoom(), 16);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) map.setView(latlng, targetZoom);
  else map.flyTo(latlng, targetZoom, { duration: 0.6 });
}

function createMap() {
  map = L.map("map", { zoomControl: false, attributionControl: true });
  map.setView([FALLBACK.lat, FALLBACK.lng], 15);
  L.control.zoom({ position: "topright", zoomInTitle: "拡大", zoomOutTitle: "縮小" }).addTo(map);
  tileLayer = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer">国土地理院</a>',
    maxZoom: 18,
    maxNativeZoom: 18,
    errorTileUrl: ""
  }).addTo(map);
  tileLayer.on("tileerror", () => {
    if (!state.online) {
      /* 未保存タイルは空白のまま。アプリと施設は維持 */
    }
  });
  facilityLayer = L.layerGroup().addTo(map);
  userLayer = L.layerGroup().addTo(map);
  map.on("dragstart", () => {
    state.userInteracted = true;
  });
}

function drawUser() {
  userLayer.clearLayers();
  if (!state.userLatLng) return;
  const latlng = [state.userLatLng.lat, state.userLatLng.lng];
  if (Number.isFinite(state.userAccuracy) && state.userAccuracy > 0 && state.userAccuracy <= 1000) {
    L.circle(latlng, {
      radius: state.userAccuracy,
      color: state.userAccuracy > ACCURACY_BAD_M ? "#8E0015" : "#084E96",
      weight: 1,
      fillColor: state.userAccuracy > ACCURACY_BAD_M ? "#8E0015" : "#084E96",
      fillOpacity: 0.15,
      interactive: false
    }).addTo(userLayer);
  }
  L.circleMarker(latlng, {
    radius: 8,
    color: "#ffffff",
    weight: 3,
    fillColor: "#084E96",
    fillOpacity: 1,
    interactive: false
  }).bindTooltip("現在地", { direction: "top", opacity: 1, className: "map-tip" }).addTo(userLayer);
}

function fitInitial() {
  if (!map || state.features.length === 0 || state.userInteracted) return;
  const latlngs = state.features.map((feature) => {
    const point = pointOf(feature);
    return [point.lat, point.lng];
  });
  if (state.userLatLng && straightLineMeters(state.userLatLng, FALLBACK) <= NEAR_METERS) {
    latlngs.push([state.userLatLng.lat, state.userLatLng.lng]);
  }
  const dock = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dock-h")) || 220;
  const mapHeight = map.getSize().y || 400;
  const bottomPad = Math.min(dock, Math.max(72, mapHeight * 0.34));
  map.fitBounds(latlngs, {
    paddingTopLeft: [16, 16],
    paddingBottomRight: [16, bottomPad],
    maxZoom: 16,
    animate: false
  });
}

function handlePosition(latlng, accuracy, explicit) {
  state.userLatLng = latlng;
  state.userAccuracy = accuracy;
  drawUser();
  updateStatusBar();

  if (Number.isFinite(accuracy) && accuracy > ACCURACY_BAD_M) {
    notify(`現在地の精度が約${Math.round(accuracy)}mと粗いため、近い順・距離は参考値です。「距離基準を地図中心に」も使えます。`);
    state.preferMapCenter = true;
  } else if (Number.isFinite(accuracy) && accuracy > ACCURACY_WARN_M) {
    notify(`現在地の精度は約${Math.round(accuracy)}mです。近い施設の順番がずれることがあります。`);
  }

  const near = straightLineMeters(latlng, FALLBACK) <= NEAR_METERS;
  if (explicit) {
    state.userInteracted = true;
    moveTo(latlng, Math.max(map.getZoom(), 16));
  } else if (near) {
    fitInitial();
  } else if (!state.farNoticeShown) {
    state.farNoticeShown = true;
    notify("現在地を取得しました。施設データは金沢城公園周辺のため、地図はそちらを表示しています。");
  }
  refreshOpenPanels();
}

function requestLocation(explicit) {
  if (!navigator.geolocation) {
    notify("この端末では位置情報を利用できません。");
    return;
  }
  if (explicit) state.pendingExplicit = true;
  if (state.locating) return;
  state.locating = true;
  const askedExplicitly = explicit || state.pendingExplicit;
  navigator.geolocation.getCurrentPosition(
    (position) => {
      state.locating = false;
      const shouldMove = state.pendingExplicit;
      state.pendingExplicit = false;
      handlePosition(
        { lat: position.coords.latitude, lng: position.coords.longitude },
        position.coords.accuracy,
        shouldMove
      );
    },
    () => {
      state.locating = false;
      const shouldMove = state.pendingExplicit;
      state.pendingExplicit = false;
      if (state.userLatLng && shouldMove) {
        moveTo(state.userLatLng, Math.max(map.getZoom(), 16));
        notify("現在地を更新できなかったため、直前の位置へ移動しました。");
        return;
      }
      notify("現在地を取得できていません。地図を手動で操作してください。");
      updateStatusBar();
    },
    { enableHighAccuracy: true, timeout: state.online ? 10000 : 5000, maximumAge: askedExplicitly ? 0 : 60000 }
  );
}

function validFeature(feature) {
  const coordinates = feature?.geometry?.coordinates;
  const category = Number(feature?.properties?.category);
  return feature?.geometry?.type === "Point"
    && Array.isArray(coordinates)
    && Number.isFinite(coordinates[0])
    && Number.isFinite(coordinates[1])
    && CATEGORY_BY_ID[category]
    && !isBlank(feature.properties.id)
    && !isBlank(feature.properties.name);
}

async function fetchWithTimeout(url, ms) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-cache" });
    const elapsed = performance.now() - started;
    state.slowNetwork = state.online && elapsed > 2500;
    updateStatusBar();
    return response;
  } finally {
    window.clearTimeout(timer);
  }
}

async function loadFacilities() {
  if (location.protocol === "file:") throw new Error("file");
  const response = await fetchWithTimeout(DATA_URL, FETCH_TIMEOUT_MS);
  if (!response.ok) throw new Error("http");
  const data = await response.json();
  if (!data || data.type !== "FeatureCollection" || !Array.isArray(data.features)) {
    throw new Error("shape");
  }
  return data.features.filter(validFeature);
}

function prepareMarkerElement(marker, feature) {
  const element = marker.getElement();
  if (!element) return;
  if (element.dataset.ready !== "1") {
    element.dataset.ready = "1";
    element.setAttribute("role", "button");
    element.tabIndex = 0;
    const cat = CATEGORY_BY_ID[Number(feature.properties.category)];
    element.setAttribute("aria-label", `${feature.properties.name}、${cat.label}`);
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openDetail(feature);
      }
    });
  }
  const selected = feature.properties.id === state.selectedId;
  element.classList.toggle("is-selected", selected);
  element.classList.toggle("is-unavailable", availabilityOf(feature) === "unavailable");
  if (selected) element.setAttribute("aria-current", "true");
  else element.removeAttribute("aria-current");
}

function createMarkers() {
  facilityLayer.clearLayers();
  state.markers.clear();
  for (const feature of state.features) {
    const point = pointOf(feature);
    const cat = CATEGORY_BY_ID[Number(feature.properties.category)];
    const marker = L.marker([point.lat, point.lng], {
      icon: L.divIcon({
        className: "facility-marker",
        html: svgFor(cat),
        iconSize: [40, 40],
        iconAnchor: [20, 20]
      }),
      keyboard: false,
      riseOnHover: true
    });
    marker.on("click", () => openDetail(feature));
    marker.on("add", () => prepareMarkerElement(marker, feature));
    marker.bindTooltip(escapeHtml(feature.properties.name), {
      direction: "top",
      offset: [0, -16],
      opacity: 1,
      className: "map-tip"
    });
    state.markers.set(feature.properties.id, marker);
  }
}

function syncMarkers() {
  for (const feature of state.features) {
    const marker = state.markers.get(feature.properties.id);
    if (!marker) continue;
    const visible = isVisible(feature);
    const shown = facilityLayer.hasLayer(marker);
    if (visible && !shown) marker.addTo(facilityLayer);
    if (!visible && shown) facilityLayer.removeLayer(marker);
    if (visible) prepareMarkerElement(marker, feature);
  }
  updateCount();
  if (state.selectedFeature && !isVisible(state.selectedFeature) && detailDialog.open) {
    detailDialog.close();
  }
  if (listDialog.open) renderList();
}

function addRow(dl, label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  appendValue(dd, value);
  dl.append(dt, dd);
}

function addSection(parent, title) {
  const heading = document.createElement("h3");
  heading.textContent = title;
  const dl = document.createElement("dl");
  parent.append(heading, dl);
  return dl;
}

function fillDistance(feature) {
  const box = document.querySelector("#distance-box");
  if (!box || !map) return;
  box.replaceChildren();
  const origin = currentOrigin();
  const meters = straightLineMeters(origin.latlng, pointOf(feature));
  const heading = document.createElement("h3");
  heading.textContent = origin.kind === "user" ? "現在地からの距離" : "地図の中心からの距離";
  const distance = document.createElement("p");
  distance.className = "distance-value";
  distance.textContent = `直線距離 ${formatDistance(meters)}（道のりではない）`;
  const walk = document.createElement("p");
  walk.textContent = `推定徒歩時間 ${formatWalk(meters)}`;
  const hint = document.createElement("p");
  hint.className = "hint";
  if (origin.kind === "user" && state.userAccuracy > ACCURACY_WARN_M) {
    hint.textContent = `GPS精度が約${Math.round(state.userAccuracy)}mのため、距離は参考値である。分速80m換算。`;
  } else {
    hint.textContent = "推定徒歩時間は分速80m換算の目安であり、坂道・信号・迂回は含まない。";
  }

  const link = document.createElement("a");
  link.className = "btn";
  link.textContent = "Googleマップで徒歩経路を開く";
  const caution = document.createElement("p");
  caution.className = "notice notice-road";

  if (!state.online) {
    link.href = "#";
    link.classList.add("muted-link");
    link.setAttribute("aria-disabled", "true");
    caution.textContent = "オフラインのため Googleマップ連携は使えない。直線距離のみ利用できる。";
  } else {
    link.href = mapsDirectionUrl(origin.latlng, pointOf(feature));
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    caution.textContent = "別タブで開く。APIキーは不要だが、通信とGoogle側サービスに依存する。通行安全性は保証しない。";
  }
  box.append(heading, distance, walk, hint, link, caution);
}

function renderDetail(feature) {
  const root = document.querySelector("#detail-sheet");
  const sheet = document.createElement("div");
  sheet.className = "sheet-scroll";
  const props = feature.properties;
  const cat = CATEGORY_BY_ID[Number(props.category)];
  const status = availabilityOf(feature);

  const handle = document.createElement("div");
  handle.className = "handle";
  handle.setAttribute("aria-hidden", "true");

  const kicker = document.createElement("p");
  kicker.className = "kicker";
  kicker.insertAdjacentHTML("beforeend", svgFor(cat));
  const kickerText = document.createElement("span");
  kickerText.textContent = cat.label;
  kicker.append(kickerText);

  const title = document.createElement("h2");
  title.id = "detail-title";
  title.tabIndex = -1;
  title.textContent = props.name;

  const statusBadge = document.createElement("p");
  statusBadge.className = `availability ${status}`;
  statusBadge.textContent = `利用可否: ${availabilityLabel(status)}`;

  const statusNote = document.createElement("p");
  statusNote.className = "hint";
  statusNote.textContent = isBlank(props.availability_note)
    ? "管理者更新の静的値である。行政のリアルタイム開設情報ではない。"
    : String(props.availability_note);

  const checked = document.createElement("p");
  checked.className = "source";
  checked.textContent = isBlank(props.status_checked_at)
    ? "利用可否の確認日時: 未確認"
    : `利用可否の確認日時: ${props.status_checked_at}`;

  const equipment = addSection(sheet, "設備・条件");
  addRow(equipment, "屋根", props.has_roof);
  addRow(equipment, "料金", props.fee_type);
  addRow(equipment, "利用可能時間", props.available_hours);

  if (cat.id === 5) {
    const designation = addSection(sheet, "指定の区分");
    addRow(designation, "区分", props.evacuation_type);
    const note = document.createElement("p");
    note.className = "notice notice-evac";
    note.textContent = "平時の指定情報である。いま開設中の避難所とは別である。";
    sheet.append(note);
  }

  const notesHeading = document.createElement("h3");
  notesHeading.textContent = "備考";
  const notes = document.createElement("p");
  if (isBlank(props.notes)) notes.append(unknownBadge());
  else notes.textContent = props.notes;

  const distanceBox = document.createElement("div");
  distanceBox.id = "distance-box";

  const close = document.createElement("button");
  close.type = "button";
  close.className = "btn-close";
  close.textContent = "閉じる";
  close.addEventListener("click", () => detailDialog.close());

  sheet.prepend(checked);
  sheet.prepend(statusNote);
  sheet.prepend(statusBadge);
  sheet.prepend(title);
  sheet.prepend(kicker);
  sheet.prepend(handle);
  sheet.append(notesHeading, notes, distanceBox);
  root.replaceChildren(sheet, close);
  fillDistance(feature);
}

function openDetail(feature) {
  state.selectedId = feature.properties.id;
  state.selectedFeature = feature;
  for (const item of state.features) {
    const marker = state.markers.get(item.properties.id);
    if (marker) prepareMarkerElement(marker, item);
  }
  const point = pointOf(feature);
  map.panTo([point.lat, point.lng], {
    animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  });
  renderDetail(feature);
  if (listDialog.open) listDialog.close();
  if (!detailDialog.open) detailDialog.showModal();
  document.querySelector("#detail-title")?.focus();
}

function renderList() {
  const root = document.querySelector("#list-sheet");
  const sheet = document.createElement("div");
  sheet.className = "sheet-scroll";
  const origin = currentOrigin();
  const rows = visibleFeatures()
    .map((feature) => ({
      feature,
      meters: straightLineMeters(origin.latlng, pointOf(feature))
    }))
    .sort((a, b) => a.meters - b.meters || a.feature.properties.name.localeCompare(b.feature.properties.name, "ja"));

  const handle = document.createElement("div");
  handle.className = "handle";
  handle.setAttribute("aria-hidden", "true");
  const title = document.createElement("h2");
  title.id = "list-title";
  title.tabIndex = -1;
  title.textContent = "近い施設";
  const note = document.createElement("p");
  note.className = "list-note";
  note.textContent = origin.kind === "user"
    ? "基準は現在地。並びは直線距離である。"
    : "基準は地図の中心。GPS精度が粗い場合や手動切替時に使う。";
  sheet.append(handle, title, note);

  const list = document.createElement("ul");
  list.className = "list";
  for (const row of rows) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "list-item";
    const icon = document.createElement("span");
    icon.className = "list-icon";
    const cat = CATEGORY_BY_ID[Number(row.feature.properties.category)];
    icon.insertAdjacentHTML("beforeend", svgFor(cat));
    const text = document.createElement("span");
    const name = document.createElement("span");
    name.className = "list-name";
    name.textContent = row.feature.properties.name;
    const meta = document.createElement("span");
    meta.className = "list-meta";
    meta.textContent = `${cat.label} / ${availabilityLabel(availabilityOf(row.feature))} / ${formatDistance(row.meters)}`;
    text.append(name, meta);
    button.append(icon, text);
    button.addEventListener("click", () => openDetail(row.feature));
    item.append(button);
    list.append(item);
  }
  sheet.append(list);

  const close = document.createElement("button");
  close.type = "button";
  close.className = "btn-close";
  close.textContent = "閉じる";
  close.addEventListener("click", () => listDialog.close());
  root.replaceChildren(sheet, close);
}

function refreshOpenPanels() {
  if (state.selectedFeature && detailDialog.open) fillDistance(state.selectedFeature);
  if (listDialog.open) renderList();
}

function lon2tile(lon, zoom) {
  return Math.floor((lon + 180) / 360 * 2 ** zoom);
}

function lat2tile(lat, zoom) {
  const rad = lat * Math.PI / 180;
  return Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * 2 ** zoom);
}

function collectTileUrls(bounds, zooms) {
  const urls = [];
  for (const zoom of zooms) {
    const xMin = lon2tile(bounds.getWest(), zoom);
    const xMax = lon2tile(bounds.getEast(), zoom);
    const yMin = lat2tile(bounds.getNorth(), zoom);
    const yMax = lat2tile(bounds.getSouth(), zoom);
    for (let x = xMin; x <= xMax; x += 1) {
      for (let y = yMin; y <= yMax; y += 1) {
        urls.push(`https://cyberjapandata.gsi.go.jp/xyz/pale/${zoom}/${x}/${y}.png`);
      }
    }
  }
  return urls;
}

async function saveCurrentAreaOffline() {
  if (!state.online) {
    notify("オフラインのため、新たな地図範囲は保存できない。すでに保存済みの範囲のみ表示できる。");
    return;
  }
  if (!("serviceWorker" in navigator) || !navigator.serviceWorker.controller) {
    notify("Service Workerが有効になってから、もう一度押してください。");
    return;
  }
  setLoading(true, "表示中の範囲の地図タイルを保存しています…");
  const bounds = map.getBounds().pad(0.15);
  const urls = collectTileUrls(bounds, [14, 15, 16]);
  navigator.serviceWorker.controller.postMessage({ type: "CACHE_TILE_URLS", urls });
  notify(`${urls.length}枚のタイル保存を開始した。完了後にオフライン再表示できる。`);
}

function bindNetwork() {
  const sync = () => {
    state.online = navigator.onLine;
    updateStatusBar();
    refreshOpenPanels();
    if (!state.online) {
      notify("オフラインになった。保存済みのアプリ・施設データ・地図タイルは引き続き使える。");
    } else {
      notify("オンラインに復帰した。");
    }
  };
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
}

function bindBackdrop(dialog) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

function bindStaticUi() {
  const filterDialog = document.querySelector("#filter-dialog");
  const moreDialog = document.querySelector("#more-dialog");
  const cautionPanel = document.querySelector("#caution-panel");
  const legendPanel = document.querySelector("#legend-panel");

  document.querySelector("#text-size").addEventListener("click", () => {
    const next = document.documentElement.dataset.textSize === "large" ? "normal" : "large";
    applyTextSize(next);
  });
  document.querySelector("#toggle-caution").addEventListener("click", () => {
    const open = cautionPanel.hasAttribute("hidden");
    cautionPanel.toggleAttribute("hidden", !open);
    document.querySelector("#toggle-caution").setAttribute("aria-expanded", open ? "true" : "false");
    syncLayout();
  });
  document.querySelector("#toggle-legend").addEventListener("click", () => {
    const open = legendPanel.hasAttribute("hidden");
    legendPanel.toggleAttribute("hidden", !open);
    document.querySelector("#toggle-legend").setAttribute("aria-expanded", open ? "true" : "false");
  });
  document.querySelector("#open-safety").addEventListener("click", () => {
    if (!state.online) {
      notify("オフラインのため行政サイトを開けない。通信回復後に開いてください。");
      return;
    }
    if (!safetyDialog.open) safetyDialog.showModal();
  });
  document.querySelector("#close-safety").addEventListener("click", () => safetyDialog.close());
  document.querySelector("#open-filters").addEventListener("click", () => {
    if (!filterDialog.open) filterDialog.showModal();
  });
  document.querySelector("#close-filters").addEventListener("click", () => filterDialog.close());
  document.querySelector("#open-more").addEventListener("click", () => {
    if (!moreDialog.open) moreDialog.showModal();
  });
  document.querySelector("#close-more").addEventListener("click", () => moreDialog.close());
  document.querySelector("#show-all").addEventListener("click", () => {
    showAll();
    notify("種別と利用可否の絞り込みを解除した。");
  });
  document.querySelector("#open-list").addEventListener("click", () => {
    renderList();
    if (!listDialog.open) listDialog.showModal();
    document.querySelector("#list-title")?.focus();
  });
  document.querySelector("#locate").addEventListener("click", () => requestLocation(true));
  document.querySelector("#save-offline").addEventListener("click", () => {
    moreDialog.close();
    saveCurrentAreaOffline().catch((error) => {
      console.error(error);
      setLoading(false);
      notify("地図範囲の保存に失敗した。通信状態を確認して再試行してください。");
    });
  });
  document.querySelector("#use-map-center").addEventListener("click", () => {
    state.preferMapCenter = true;
    moreDialog.close();
    notify("距離と近い順の基準を地図の中心にした。");
    refreshOpenPanels();
  });
  document.querySelector("#retry-load").addEventListener("click", () => {
    loadAndRender();
  });
  detailDialog.addEventListener("close", () => {
    state.selectedId = null;
    state.selectedFeature = null;
    for (const feature of state.features) {
      const marker = state.markers.get(feature.properties.id);
      if (marker) prepareMarkerElement(marker, feature);
    }
  });
  bindBackdrop(detailDialog);
  bindBackdrop(listDialog);
  bindBackdrop(safetyDialog);
  bindBackdrop(filterDialog);
  bindBackdrop(moreDialog);
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    state.offlineReady = Boolean(registration.active || registration.installing || registration.waiting);
    updateStatusBar();
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "TILE_PREFETCH_DONE") {
        state.offlineReady = true;
        updateStatusBar();
        setLoading(false);
        notify(`地図タイルの保存処理が終わった（依頼数 ${event.data.count}）。通信切断後に再表示を確認できる。`);
      }
    });
  } catch (error) {
    console.error(error);
    notify("オフライン用の準備登録に失敗した。HTTP配信で開き直してください。");
  }
}

async function loadAndRender() {
  setLoading(true, state.online ? "施設データを読み込み中…" : "キャッシュから施設データを読み込み中…");
  try {
    state.features = await loadFacilities();
  } catch (error) {
    console.error(error);
    updateCount();
    if (error.message === "file") {
      setLoading(true, "file:// では動作しない。ローカルサーバーで開いてください。", false);
      notify("ローカルサーバーかHTTPSで開いてください。");
    } else if (error.name === "AbortError") {
      state.slowNetwork = true;
      updateStatusBar();
      setLoading(true, "通信が遅い、または途切れた。再試行できる。", true);
      notify("読み込みがタイムアウトした。再試行するか、電波の良い場所で開いてください。");
    } else {
      setLoading(true, "施設データを読めなかった。再試行できる。", true);
      notify("施設データを読み込めなかった。");
    }
    return;
  }

  if (state.features.length === 0) {
    setLoading(true, "表示できる施設データがない。", false);
    return;
  }

  createMarkers();
  syncFilterButtons();
  syncMarkers();
  setLoading(false);
  requestAnimationFrame(() => fitInitial());
  if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
    state.offlineReady = true;
    updateStatusBar();
  }
}

async function init() {
  const stored = (() => {
    try {
      return localStorage.getItem(TEXT_SIZE_KEY) === "large" ? "large" : "normal";
    } catch (error) {
      return "normal";
    }
  })();
  applyTextSize(stored);
  bindStaticUi();
  bindNetwork();
  renderLegend();
  renderCategoryButtons();
  renderAvailabilityButtons();
  syncFilterButtons();
  observeLayout();
  updateStatusBar();

  if (typeof L === "undefined") {
    setLoading(true, "地図ライブラリを読み込めなかった。", true);
    return;
  }

  createMap();
  syncLayout();
  await registerServiceWorker();
  requestLocation(false);
  await loadAndRender();
}

init().catch((error) => {
  console.error(error);
  setLoading(true, "画面準備中に問題が起きた。再読み込みしてください。", true);
});
