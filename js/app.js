const FALLBACK = { lat: 36.5658, lng: 136.6596 };
const NEAR_METERS = 3000;
const WALK_METERS_PER_MINUTE = 80;
const TEXT_SIZE_KEY = "kanazawa-facility-text-size";
const PLACEHOLDER = new URL("../assets/placeholder.svg", import.meta.url).href;
const DATA_URL = new URL("../data/facilities.geojson", import.meta.url);

const CATEGORIES = [
  { id: 1, label: "水飲み場", color: "#084E96" },
  { id: 2, label: "一般自動販売機", color: "#8A3C00" },
  { id: 3, label: "災害対応型自動販売機", color: "#8E0015" },
  { id: 4, label: "公衆トイレ", color: "#085C42" },
  { id: 5, label: "指定避難場所", color: "#3F1278" }
];

const CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map((cat) => [cat.id, cat]));

const state = {
  categories: new Set(CATEGORIES.map((cat) => cat.id)),
  roof: false,
  free: false,
  features: [],
  markers: new Map(),
  selectedId: null,
  selectedFeature: null,
  userLatLng: null,
  userAccuracy: null,
  userInteracted: false,
  locating: false,
  pendingExplicit: false,
  farNoticeShown: false,
  initialLocationNoticeShown: false
};

let map = null;
let facilityLayer = null;
let userLayer = null;
let syncLayout = () => {};
let toastTimer = 0;

const detailDialog = document.querySelector("#detail-dialog");
const listDialog = document.querySelector("#list-dialog");
const safetyDialog = document.querySelector("#safety-dialog");

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === "";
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

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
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

function currentOrigin() {
  if (state.userLatLng) {
    return { latlng: state.userLatLng, kind: "user", text: "現在地" };
  }
  const center = map.getCenter();
  return {
    latlng: { lat: center.lat, lng: center.lng },
    kind: "center",
    text: "地図の中心"
  };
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
  }, 6500);
}

function svgFor(cat) {
  const fill = cat.color;
  const common = 'viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false"';
  let body = "";
  if (cat.id === 1) {
    body = `
      <circle cx="24" cy="24" r="21" fill="${fill}" stroke="#ffffff" stroke-width="3"/>
      <path fill="#ffffff" d="M24 9c0 0-8.5 10.5-8.5 15.5a8.5 8.5 0 0 0 17 0C32.5 19.5 24 9 24 9z"/>`;
  } else if (cat.id === 2) {
    body = `
      <rect x="11" y="3" width="26" height="42" rx="3" fill="${fill}" stroke="#ffffff" stroke-width="3"/>
      <rect x="15" y="8" width="18" height="12" fill="#ffffff"/>
      <circle cx="24" cy="28" r="2.4" fill="#ffffff"/>
      <rect x="16" y="34" width="16" height="3" rx="1" fill="#ffffff"/>`;
  } else if (cat.id === 3) {
    body = `
      <path fill="${fill}" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" d="M24 3 43 10.5V24c0 10.5-7.6 16.8-19 19.5C12.6 40.8 5 34.5 5 24V10.5L24 3z"/>
      <path d="M24 15v16M16 23h16" fill="none" stroke="#ffffff" stroke-width="3.5" stroke-linecap="round"/>`;
  } else if (cat.id === 4) {
    body = `
      <rect x="4" y="4" width="40" height="40" rx="12" fill="${fill}" stroke="#ffffff" stroke-width="3"/>
      <circle cx="24" cy="16" r="4" fill="#ffffff"/>
      <path fill="#ffffff" d="M16 22h16l-2 7h-3v11h-6V29h-3z"/>`;
  } else {
    body = `
      <path fill="${fill}" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" d="M24 5 42 21h-5v22H11V21H6Z"/>
      <rect x="20" y="30" width="8" height="13" fill="#ffffff"/>`;
  }
  return `<svg ${common}>${body}</svg>`;
}

function locationSvg() {
  return `<svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false">
    <circle cx="24" cy="24" r="16" fill="#d6e6f8" stroke="#084E96" stroke-width="2"/>
    <circle cx="24" cy="24" r="7" fill="#084E96" stroke="#ffffff" stroke-width="3"/>
  </svg>`;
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

function renderCategoryButtons() {
  const row = document.querySelector("#category-filters");
  row.replaceChildren();
  for (const cat of CATEGORIES) {
    const button = makeChip(cat.label);
    button.dataset.category = String(cat.id);
    button.style.setProperty("--chip", cat.color);
    button.setAttribute("aria-label", cat.label);
    button.insertAdjacentHTML("afterbegin", svgFor(cat));
    button.addEventListener("click", () => toggleCategory(cat.id));
    row.append(button);
  }
  syncFilterButtons();
}

function setupConditionFilters() {
  const row = document.querySelector("#condition-filters");
  const label = document.querySelector("#condition-label");
  row.replaceChildren();
  const specs = [];
  if (state.features.some((feature) => feature.properties.has_roof === "あり")) {
    specs.push({ key: "roof", label: "屋根あり" });
  }
  if (state.features.some((feature) => feature.properties.fee_type === "無料")) {
    specs.push({ key: "free", label: "無料" });
  }
  label.hidden = specs.length === 0;
  for (const spec of specs) {
    const button = makeChip(spec.label);
    button.dataset.key = spec.key;
    button.style.setProperty("--chip", "#1a1a1a");
    button.addEventListener("click", () => {
      state[spec.key] = !state[spec.key];
      syncFilterButtons();
      syncMarkers();
    });
    row.append(button);
  }
  syncFilterButtons();
}

function syncFilterButtons() {
  document.querySelectorAll("#category-filters .chip").forEach((button) => {
    const id = Number(button.dataset.category);
    button.setAttribute("aria-pressed", state.categories.has(id) ? "true" : "false");
  });
  document.querySelectorAll("#condition-filters .chip").forEach((button) => {
    button.setAttribute("aria-pressed", state[button.dataset.key] ? "true" : "false");
  });
}

function toggleCategory(id) {
  if (state.categories.has(id)) state.categories.delete(id);
  else state.categories.add(id);
  syncFilterButtons();
  syncMarkers();
}

function showAll() {
  state.categories = new Set(CATEGORIES.map((cat) => cat.id));
  state.roof = false;
  state.free = false;
  syncFilterButtons();
  syncMarkers();
}

function isVisible(feature) {
  const props = feature.properties;
  if (!state.categories.has(Number(props.category))) return false;
  if (state.roof && props.has_roof !== "あり") return false;
  if (state.free && props.fee_type !== "無料") return false;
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
    : `${shown}件を表示中（全${total}件）。種別を選ぶか、「すべて表示」を押すと戻せます。`;
}

function storedTextSize() {
  try {
    return localStorage.getItem(TEXT_SIZE_KEY) === "large" ? "large" : "normal";
  } catch (error) {
    return "normal";
  }
}

function applyTextSize(size) {
  const large = size === "large";
  document.documentElement.dataset.textSize = large ? "large" : "normal";
  const button = document.querySelector("#text-size");
  button.setAttribute("aria-pressed", large ? "true" : "false");
  button.textContent = large ? "文字サイズ: 大" : "文字サイズ: 標準";
  try {
    localStorage.setItem(TEXT_SIZE_KEY, large ? "large" : "normal");
  } catch (error) {
    /* 保存できなくても表示の切り替えは続ける */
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
  map = L.map("map", {
    zoomControl: false,
    attributionControl: true
  });
  map.setView([FALLBACK.lat, FALLBACK.lng], 15);
  L.control.zoom({
    position: "topright",
    zoomInTitle: "拡大",
    zoomOutTitle: "縮小"
  }).addTo(map);
  L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer">国土地理院</a>',
    maxZoom: 18,
    maxNativeZoom: 18
  }).addTo(map);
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
      color: "#084E96",
      weight: 1,
      fillColor: "#084E96",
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
  }).bindTooltip("現在地", {
    direction: "top",
    opacity: 1,
    className: "map-tip"
  }).addTo(userLayer);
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
  const dock = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--dock-h")
  ) || 220;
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
  const near = straightLineMeters(latlng, FALLBACK) <= NEAR_METERS;
  if (explicit) {
    state.userInteracted = true;
    moveTo(latlng, Math.max(map.getZoom(), 16));
  } else if (near) {
    fitInitial();
  } else if (!state.farNoticeShown) {
    state.farNoticeShown = true;
    notify("現在地を取得しました。施設データは金沢城公園周辺のため、地図はそちらを表示しています。「現在地へ」で現在地に移動できます。");
  }
  refreshOpenPanels();
}

function requestLocation(explicit) {
  if (!navigator.geolocation) {
    notify("この端末では位置情報を利用できません。金沢城公園を中心に、地図を手動で操作してください。");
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
        notify("現在地を更新できなかったため、直前に取得した位置へ移動しました。");
        return;
      }
      if (!state.initialLocationNoticeShown || shouldMove) {
        state.initialLocationNoticeShown = true;
        notify("現在地を取得できていません。位置情報の許可を確認するか、金沢城公園を中心に地図を手動で操作してください。");
      }
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: askedExplicitly ? 0 : 15000 }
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

async function loadFacilities() {
  if (location.protocol === "file:") {
    throw new Error("file");
  }
  const response = await fetch(DATA_URL);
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
  if (selected) element.setAttribute("aria-current", "true");
  else element.removeAttribute("aria-current");
}

function refreshSelection() {
  for (const feature of state.features) {
    const marker = state.markers.get(feature.properties.id);
    if (marker) prepareMarkerElement(marker, feature);
  }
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
        iconSize: [48, 48],
        iconAnchor: [24, 24]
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

function photoSource(url) {
  if (isBlank(url)) return PLACEHOLDER;
  if (/^https?:\/\//i.test(String(url))) return String(url);
  return new URL(String(url), window.location.href).href;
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
  distance.textContent = `直線距離 ${formatDistance(meters)}（道のりではありません）`;
  const walk = document.createElement("p");
  walk.textContent = `推定徒歩時間 ${formatWalk(meters)}`;
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = origin.kind === "user"
    ? "出発点は現在地です。推定徒歩時間は分速80mで換算した目安で、坂道・信号・迂回は含みません。"
    : "現在地は未取得です。出発点は地図の中心です。推定徒歩時間は分速80mで換算した目安で、坂道・信号・迂回は含みません。";
  const link = document.createElement("a");
  link.className = "btn";
  link.href = mapsDirectionUrl(origin.latlng, pointOf(feature));
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Googleマップで徒歩経路を開く";
  const caution = document.createElement("p");
  caution.className = "notice notice-road";
  caution.textContent = "別タブで開きます。災害時の通行安全性は保証されません。";
  box.append(heading, distance, walk, hint, link, caution);
}

function renderDetail(feature) {
  const root = document.querySelector("#detail-sheet");
  const sheet = document.createElement("div");
  sheet.className = "sheet-scroll";
  const props = feature.properties;
  const cat = CATEGORY_BY_ID[Number(props.category)];
  const hasPhoto = !isBlank(props.photo_url);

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

  const figure = document.createElement("figure");
  const image = document.createElement("img");
  image.className = "photo";
  image.src = photoSource(props.photo_url);
  image.alt = hasPhoto
    ? `${props.name}の写真`
    : "写真は未確認のため、代わりの画像を表示しています";
  const caption = document.createElement("figcaption");
  caption.append("写真: ");
  if (hasPhoto) caption.append("登録あり");
  else caption.append(unknownBadge());
  image.addEventListener("error", () => {
    if (image.dataset.fallback === "1") return;
    image.dataset.fallback = "1";
    image.src = PLACEHOLDER;
    image.alt = "写真は未確認のため、代わりの画像を表示しています";
    caption.replaceChildren("写真: ", unknownBadge());
  });
  figure.append(image, caption);

  const equipment = addSection(sheet, "設備");
  addRow(equipment, "屋根", props.has_roof);
  const conditions = addSection(sheet, "利用条件");
  addRow(conditions, "料金", props.fee_type);
  addRow(conditions, "利用可能時間", props.available_hours);

  sheet.prepend(figure);
  sheet.prepend(title);
  sheet.prepend(kicker);
  sheet.prepend(handle);

  if (cat.id === 5) {
    const designation = addSection(sheet, "指定の区分");
    addRow(designation, "区分", props.evacuation_type);
    const note = document.createElement("p");
    note.className = "notice notice-evac";
    note.textContent = "ここに出ているのは、指定避難場所（平時の指定）の情報です。開設中の避難所（災害時の運用状況）とは別です。いま開設されているかどうかは、この地図では分かりません。金沢市など行政の最新情報を確認してください。";
    sheet.append(note);
  }

  const notesHeading = document.createElement("h3");
  notesHeading.textContent = "備考";
  const notes = document.createElement("p");
  if (isBlank(props.notes)) notes.append(unknownBadge());
  else notes.textContent = props.notes;
  sheet.append(notesHeading, notes);

  const surveyed = document.createElement("section");
  surveyed.className = "date-card survey";
  const surveyedHeading = document.createElement("h3");
  surveyedHeading.textContent = "現地確認日";
  const surveyedHint = document.createElement("p");
  surveyedHint.className = "hint";
  surveyedHint.textContent = "現地で調べた日です。データ更新日とは別の項目です。";
  const surveyedValue = document.createElement("p");
  surveyedValue.className = "date-value";
  if (isBlank(props.surveyed_date)) surveyedValue.append(unknownBadge());
  else {
    const time = document.createElement("time");
    time.dateTime = String(props.surveyed_date);
    time.textContent = String(props.surveyed_date);
    surveyedValue.append(time);
  }
  surveyed.append(surveyedHeading, surveyedHint, surveyedValue);

  const updated = document.createElement("section");
  updated.className = "date-card updated";
  const updatedHeading = document.createElement("h3");
  updatedHeading.textContent = "データ更新日";
  const updatedHint = document.createElement("p");
  updatedHint.className = "hint";
  updatedHint.textContent = "この記録を更新した日です。現地確認日とは別の項目です。";
  const updatedValue = document.createElement("p");
  updatedValue.className = "date-value";
  if (isBlank(props.updated_date)) updatedValue.append(unknownBadge());
  else {
    const time = document.createElement("time");
    time.dateTime = String(props.updated_date);
    time.textContent = String(props.updated_date);
    updatedValue.append(time);
  }
  updated.append(updatedHeading, updatedHint, updatedValue);
  sheet.append(surveyed, updated);

  const source = document.createElement("p");
  source.className = "source-line";
  source.append("情報の出どころ: ");
  appendValue(source, props.data_source);
  sheet.append(source);

  if (cat.id === 3) {
    const note = document.createElement("p");
    note.className = "notice notice-disaster";
    note.textContent = "災害対応型であっても、災害時の稼働を保証するものではありません。停電、断水、在庫切れなどで使えないことがあります。";
    sheet.append(note);
  }

  const distanceBox = document.createElement("div");
  distanceBox.id = "distance-box";
  sheet.append(distanceBox);

  const close = document.createElement("button");
  close.type = "button";
  close.className = "btn-close";
  close.textContent = "閉じる";
  close.addEventListener("click", () => detailDialog.close());
  root.replaceChildren(sheet, close);
  fillDistance(feature);
}

function openDetail(feature) {
  state.selectedId = feature.properties.id;
  state.selectedFeature = feature;
  refreshSelection();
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
  const activeId = document.activeElement?.dataset?.facilityId;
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
  note.textContent = "並び順は直線距離です。道のりではありません。";
  const basis = document.createElement("p");
  basis.textContent = origin.kind === "user"
    ? "いまの基準は現在地です。絞り込み中の施設だけを近い順に並べています。"
    : "現在地は未取得です。いまの基準は地図の中心です。絞り込み中の施設だけを近い順に並べています。";
  sheet.append(handle, title, note, basis);

  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.textContent = "条件に合う施設はありません。「すべて表示」で種別と利用条件を戻せます。";
    sheet.append(empty);
  } else {
    const list = document.createElement("ul");
    list.className = "list";
    for (const row of rows) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "list-item";
      button.dataset.facilityId = row.feature.properties.id;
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
      meta.textContent = `${cat.label} / 直線距離 ${formatDistance(row.meters)} / 推定徒歩 ${formatWalk(row.meters)}`;
      text.append(name, meta);
      button.append(icon, text);
      button.addEventListener("click", () => openDetail(row.feature));
      item.append(button);
      list.append(item);
    }
    sheet.append(list);
  }

  const close = document.createElement("button");
  close.type = "button";
  close.className = "btn-close";
  close.textContent = "閉じる";
  close.addEventListener("click", () => listDialog.close());
  root.replaceChildren(sheet, close);

  if (activeId) {
    sheet.querySelector(`[data-facility-id="${CSS.escape(activeId)}"]`)?.focus();
  }
}

function openList() {
  renderList();
  if (!listDialog.open) listDialog.showModal();
  document.querySelector("#list-title")?.focus();
}

function refreshOpenPanels() {
  if (state.selectedFeature && detailDialog.open) fillDistance(state.selectedFeature);
  if (listDialog.open) renderList();
}

function bindBackdrop(dialog) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

function bindStaticUi() {
  document.querySelector("#text-size").addEventListener("click", () => {
    const next = document.documentElement.dataset.textSize === "large" ? "normal" : "large";
    applyTextSize(next);
  });
  document.querySelector("#open-safety").addEventListener("click", () => {
    if (!safetyDialog.open) safetyDialog.showModal();
  });
  document.querySelector("#close-safety").addEventListener("click", () => {
    safetyDialog.close();
  });
  document.querySelector("#show-all").addEventListener("click", showAll);
  document.querySelector("#open-list").addEventListener("click", () => {
    if (!map) {
      notify("地図の準備ができてから、近い順を表示できます。");
      return;
    }
    openList();
  });
  document.querySelector("#locate").addEventListener("click", () => {
    if (!map) {
      notify("地図の準備ができていません。ページを再読み込みしてください。");
      return;
    }
    requestLocation(true);
  });
  detailDialog.addEventListener("close", () => {
    state.selectedId = null;
    state.selectedFeature = null;
    refreshSelection();
  });
  bindBackdrop(detailDialog);
  bindBackdrop(listDialog);
  bindBackdrop(safetyDialog);
}

async function loadAndRender() {
  try {
    state.features = await loadFacilities();
  } catch (error) {
    console.error(error);
    updateCount();
    if (error.message === "file") {
      notify("ファイルを直接開いているため、施設データを読み込めません。ローカルサーバーかGitHub Pagesで開いてください。");
    } else {
      notify("施設データを読み込めませんでした。ページを再読み込みしてください。");
    }
    return;
  }
  if (state.features.length === 0) {
    updateCount();
    notify("表示できる施設データがありません。");
    return;
  }
  createMarkers();
  setupConditionFilters();
  syncMarkers();
  requestAnimationFrame(() => fitInitial());
}

async function init() {
  applyTextSize(storedTextSize());
  bindStaticUi();
  renderLegend();
  renderCategoryButtons();
  observeLayout();
  if (typeof L === "undefined") {
    notify("地図ライブラリを読み込めませんでした。通信環境を確認して、再読み込みしてください。");
    return;
  }
  createMap();
  syncLayout();
  requestLocation(false);
  await loadAndRender();
}

init().catch((error) => {
  console.error(error);
  notify("画面の準備中に問題が起きました。ページを再読み込みしてください。");
});
