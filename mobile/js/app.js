const FALLBACK = { lat: 36.5658, lng: 136.6596 };
const NEAR_METERS = 3000;
const WALK_METERS_PER_MINUTE = 80;
const STORAGE_KEY = "kanazawa-webgis-mobile-prefs-v1";
const PLACEHOLDER = new URL("../assets/placeholder.svg", document.baseURI).href;
const DATA_URL = new URL("../data/facilities.geojson?v=20251211b", document.baseURI);
const OSRM_URL = "https://router.project-osrm.org/route/v1/foot";

const CATEGORIES = [
  {
    id: 1,
    label: "水飲み場",
    short: "給水",
    desc: "水の補給・水分補給",
    color: "#084E96",
    keywords: ["水飲み場", "給水", "水", "みず"]
  },
  {
    id: 2,
    label: "一般自動販売機",
    short: "一般自販機",
    desc: "飲料の購入",
    color: "#8A3C00",
    keywords: ["自動販売機", "自販機", "一般", "じはんき"]
  },
  {
    id: 3,
    label: "災害対応型自動販売機",
    short: "災害対応型自販機",
    desc: "停電時等の非常時利用を想定",
    color: "#8E0015",
    keywords: ["災害対応", "災害", "自販機", "自動販売機"]
  },
  {
    id: 4,
    label: "公衆トイレ",
    short: "公衆トイレ",
    desc: "トイレ・手洗い",
    color: "#085C42",
    keywords: ["トイレ", "公衆トイレ", "便所", "restroom", "toilet"]
  },
  {
    id: 5,
    label: "指定避難場所",
    short: "指定避難場所",
    desc: "一時的な避難・待機",
    color: "#3F1278",
    keywords: ["避難", "避難場所", "指定避難", "shelter"]
  },
  {
    id: 6,
    label: "AED",
    short: "AED",
    desc: "救命用の除細動器",
    color: "#0B7A45",
    keywords: ["AED", "aed", "除細動", "救命", "救急"]
  },
  {
    id: 7,
    label: "公衆電話",
    short: "公衆電話",
    desc: "災害時の連絡手段",
    color: "#1F4E79",
    keywords: ["公衆電話", "電話", "でんわ", "phone", "公衆"]
  }
];

const CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map((cat) => [cat.id, cat]));
const DISASTER_PRIORITY = new Set([1, 3, 5, 6, 7]);

const state = {
  categories: new Set(CATEGORIES.map((cat) => cat.id)),
  roof: false,
  free: false,
  nearOnly: false,
  query: "",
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
  initialLocationNoticeShown: false,
  routeLayer: null,
  routeMeta: null,
  watchId: null,
  liteMode: false,
  powerMode: false,
  disasterMode: false,
  chromeOpen: true,
  detailExpanded: false,
  routePicking: false,
  routeTarget: null,
  routeStart: null,
  routeGoal: null,
  routeStops: [],
  routeSummaryOpen: false,
  pendingRouteHere: false,
  endpointLayer: null
};

let map = null;
let facilityLayer = null;
let userLayer = null;
let syncLayout = () => {};
let toastTimer = 0;
let routeAbort = null;

const listDialog = document.querySelector("#list-dialog");
const settingsDialog = document.querySelector("#settings-dialog");
const safetyDialog = document.querySelector("#safety-dialog");
const menuDialog = document.querySelector("#menu-dialog");
const detailPanel = document.querySelector("#detail-panel");
const dock = document.querySelector("#dock");
const pickBanner = document.querySelector("#pick-banner");
const routeSummary = document.querySelector("#route-summary");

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
  parent.append(document.createTextNode(String(value)));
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

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    state.liteMode = Boolean(data.liteMode);
    state.powerMode = Boolean(data.powerMode);
    state.disasterMode = Boolean(data.disasterMode);
    if (data.textSize === "large") {
      document.documentElement.dataset.textSize = "large";
    }
  } catch (error) {
    /* ignore */
  }
}

function savePrefs() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      liteMode: state.liteMode,
      powerMode: state.powerMode,
      disasterMode: state.disasterMode,
      textSize: document.documentElement.dataset.textSize === "large" ? "large" : "normal"
    }));
  } catch (error) {
    /* ignore */
  }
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
  } else if (cat.id === 5) {
    body = `
      <path fill="${fill}" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" d="M24 5 42 21h-5v22H11V21H6Z"/>
      <rect x="20" y="30" width="8" height="13" fill="#ffffff"/>`;
  } else if (cat.id === 6) {
    body = `
      <circle cx="24" cy="24" r="21" fill="${fill}" stroke="#ffffff" stroke-width="3"/>
      <path fill="#ffffff" d="M24 12c-5.2 5.4-8.5 9.2-8.5 13.2a8.5 8.5 0 0 0 17 0C32.5 21.2 29.2 17.4 24 12z"/>
      <path d="M22 22h4l-3 5h3l-5 8 2-7h-3z" fill="${fill}"/>`;
  } else {
    body = `
      <rect x="8" y="4" width="32" height="40" rx="6" fill="${fill}" stroke="#ffffff" stroke-width="3"/>
      <circle cx="24" cy="20" r="7" fill="none" stroke="#ffffff" stroke-width="3"/>
      <rect x="20" y="30" width="8" height="8" rx="2" fill="#ffffff"/>`;
  }
  return `<svg ${common}>${body}</svg>`;
}

function observeLayout() {
  const header = document.querySelector("#app-header");
  const apply = () => {
    const chromeHidden = document.body.classList.contains("chrome-hidden");
    const headerH = chromeHidden ? 0 : header.offsetHeight;
    const dockH = chromeHidden ? 0 : dock.offsetHeight;
    document.documentElement.style.setProperty("--header-h", `${headerH}px`);
    document.documentElement.style.setProperty("--dock-h", `${dockH}px`);
    const detailH = detailPanel.hidden ? 0 : detailPanel.offsetHeight;
    document.documentElement.style.setProperty("--detail-h", `${detailH}px`);
    const pickH = pickBanner.hidden ? 0 : pickBanner.offsetHeight + 8;
    document.documentElement.style.setProperty("--pick-h", `${pickH}px`);
    const summaryH = (!pickBanner.hidden || routeSummary.hidden) ? 0 : routeSummary.offsetHeight + 8;
    document.documentElement.style.setProperty("--summary-h", `${summaryH}px`);
    if (map) map.invalidateSize({ animate: false });
  };
  const observer = new ResizeObserver(apply);
  observer.observe(header);
  observer.observe(detailPanel);
  observer.observe(dock);
  observer.observe(pickBanner);
  observer.observe(routeSummary);
  window.addEventListener("resize", apply);
  syncLayout = apply;
  apply();
}

function setChromeOpen(open) {
  state.chromeOpen = open;
  document.body.classList.toggle("chrome-hidden", !open);
  const button = document.querySelector("#toggle-chrome");
  button.setAttribute("aria-expanded", open ? "true" : "false");
  button.textContent = open ? "地図を広く" : "操作を出す";
  syncLayout();
}

function moveTo(latlng, zoom) {
  const targetZoom = zoom ?? Math.max(map.getZoom(), 16);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) map.setView(latlng, targetZoom);
  else map.flyTo(latlng, targetZoom, { duration: 0.55 });
}

function createMap() {
  map = L.map("map", {
    zoomControl: false,
    attributionControl: true
  });
  map.setView([FALLBACK.lat, FALLBACK.lng], 15);
  L.control.zoom({
    position: "bottomright",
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
  state.routeLayer = L.layerGroup().addTo(map);
  state.endpointLayer = L.layerGroup().addTo(map);
  map.on("dragstart", () => {
    state.userInteracted = true;
  });
  map.on("click", (event) => {
    if (!state.routeTarget) return;
    const label = state.routeTarget === "goal" ? "地図で選んだゴール" : "地図で選んだスタート";
    setRouteEndpoint(event.latlng, label);
  });
  map.on("contextmenu", (event) => {
    if (!state.routeTarget) return;
    L.DomEvent.preventDefault(event.originalEvent);
    const label = state.routeTarget === "goal" ? "地図で選んだゴール" : "地図で選んだスタート";
    setRouteEndpoint(event.latlng, label);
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
    fillColor: "#1a73e8",
    fillOpacity: 1,
    interactive: false
  }).bindTooltip("現在地", {
    direction: "top",
    opacity: 1,
    className: "map-tip",
    permanent: true,
    offset: [0, -10]
  }).addTo(userLayer);
}

function clearRouteLine() {
  if (routeAbort) {
    routeAbort.abort();
    routeAbort = null;
  }
  state.routeMeta = null;
  if (state.routeLayer) state.routeLayer.clearLayers();
}

function clearRoute() {
  clearRouteLine();
  state.routeStart = null;
  state.routeGoal = null;
  state.routeTarget = null;
  state.routeStops = [];
  state.routeSummaryOpen = false;
  state.routePicking = false;
  state.pendingRouteHere = false;
  if (state.endpointLayer) state.endpointLayer.clearLayers();
  document.body.classList.remove("route-picking", "route-aiming", "route-summary-open");
  pickBanner.hidden = true;
  routeSummary.hidden = true;
  routeSummary.classList.remove("is-open");
  updateRouteMenuUi();
  syncLayout();
}

function pinIcon(text, kind) {
  return L.divIcon({
    className: `route-pin route-pin-${kind}`,
    html: `<span>${escapeHtml(text)}</span>`,
    iconSize: [84, 32],
    iconAnchor: [42, 32]
  });
}

function drawEndpoints() {
  if (!state.endpointLayer) return;
  state.endpointLayer.clearLayers();
  if (state.routeStart) {
    L.marker([state.routeStart.lat, state.routeStart.lng], {
      icon: pinIcon("スタート", "start"),
      keyboard: false,
      interactive: false,
      zIndexOffset: 800
    }).addTo(state.endpointLayer);
  }
  if (state.routeGoal) {
    L.marker([state.routeGoal.lat, state.routeGoal.lng], {
      icon: pinIcon("ゴール", "goal"),
      keyboard: false,
      interactive: false,
      zIndexOffset: 820
    }).addTo(state.endpointLayer);
  }
}

function pointsMatch(a, b) {
  if (!a || !b) return false;
  return Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;
}

function routeStatusText() {
  if (state.routeTarget === "start") {
    return state.routeGoal
      ? `ゴールは「${state.routeGoal.label}」です。地図か施設をタップしてスタートを選んでください。`
      : "地図か施設をタップしてスタートを選んでください。";
  }
  if (state.routeTarget === "goal") {
    return state.routeStart
      ? `スタートは「${state.routeStart.label}」です。地図か施設をタップしてゴールを選んでください。`
      : "地図か施設をタップしてゴールを選んでください。";
  }
  if (state.routeStart && state.routeGoal && state.routeMeta) {
    const kind = state.routeMeta.kind === "road" ? "道路沿い" : "直線";
    const stops = state.routeStops.length ? ` · 立ち寄り${state.routeStops.length}件` : "";
    return `約${formatDistance(state.routeMeta.meters)} · 徒歩${formatWalk(state.routeMeta.meters)}（${kind}）${stops}`;
  }
  if (state.routeStart && state.routeGoal) {
    return "ルートを計算中…";
  }
  if (state.routeStart || state.routeGoal) {
    return "メニューから、もう一方の地点を選んでください。";
  }
  return "まだ地点が決まっていません。";
}

function distancePointToSegment(point, a, b) {
  const ab = straightLineMeters(a, b);
  if (ab < 1) return straightLineMeters(point, a);
  const steps = Math.max(2, Math.ceil(ab / 20));
  let best = Infinity;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const sample = {
      lat: a.lat + (b.lat - a.lat) * t,
      lng: a.lng + (b.lng - a.lng) * t
    };
    best = Math.min(best, straightLineMeters(point, sample));
  }
  return best;
}

function distanceToRoute(point, latlngs) {
  if (!latlngs?.length) return Infinity;
  let best = Infinity;
  for (let i = 0; i < latlngs.length - 1; i += 1) {
    const a = { lat: latlngs[i][0], lng: latlngs[i][1] };
    const b = { lat: latlngs[i + 1][0], lng: latlngs[i + 1][1] };
    best = Math.min(best, distancePointToSegment(point, a, b));
  }
  return best;
}

function progressAlongRoute(point, latlngs) {
  if (!latlngs?.length) return 0;
  let best = Infinity;
  let progress = 0;
  let walked = 0;
  for (let i = 0; i < latlngs.length - 1; i += 1) {
    const a = { lat: latlngs[i][0], lng: latlngs[i][1] };
    const b = { lat: latlngs[i + 1][0], lng: latlngs[i + 1][1] };
    const seg = straightLineMeters(a, b);
    const steps = Math.max(2, Math.ceil(seg / 20));
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const sample = {
        lat: a.lat + (b.lat - a.lat) * t,
        lng: a.lng + (b.lng - a.lng) * t
      };
      const dist = straightLineMeters(point, sample);
      if (dist < best) {
        best = dist;
        progress = walked + seg * t;
      }
    }
    walked += seg;
  }
  return progress;
}

function findFacilitiesAlongRoute(latlngs, maxMeters = 55) {
  if (!latlngs?.length) return [];
  const endpoints = [state.routeStart, state.routeGoal].filter(Boolean);
  const hits = [];
  for (const feature of state.features) {
    if (!isVisible(feature)) continue;
    const point = pointOf(feature);
    if (endpoints.some((end) => pointsMatch(end, point))) continue;
    const offset = distanceToRoute(point, latlngs);
    if (offset > maxMeters) continue;
    const cat = CATEGORY_BY_ID[Number(feature.properties.category)];
    hits.push({
      feature,
      offset,
      along: progressAlongRoute(point, latlngs),
      cat
    });
  }
  hits.sort((a, b) => a.along - b.along || a.offset - b.offset);
  return hits.slice(0, 8);
}

function setRouteSummaryOpen(open) {
  state.routeSummaryOpen = open;
  routeSummary.classList.toggle("is-open", open);
  document.body.classList.toggle("route-summary-open", open);
  const body = document.querySelector("#route-summary-body");
  const toggle = document.querySelector("#route-summary-toggle");
  const hint = document.querySelector("#route-summary-hint");
  if (body) body.hidden = !open;
  if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  if (hint) hint.textContent = open ? "たたんで地図を広く" : "ひらいて詳細";
  syncLayout();
}

function renderRouteSummary() {
  const metrics = document.querySelector("#route-summary-metrics");
  const body = document.querySelector("#route-summary-body");
  if (!metrics || !body) return;

  if (!(state.routeStart && state.routeGoal)) {
    metrics.textContent = "地点未設定";
    body.replaceChildren();
    return;
  }

  if (!state.routeMeta) {
    metrics.textContent = "計算中…";
    body.replaceChildren();
    return;
  }

  const kind = state.routeMeta.kind === "road" ? "道路沿い" : "直線";
  const stopCount = state.routeStops.length;
  metrics.textContent = stopCount
    ? `約${formatDistance(state.routeMeta.meters)} · 徒歩${formatWalk(state.routeMeta.meters)} · 立ち寄り${stopCount}件`
    : `約${formatDistance(state.routeMeta.meters)} · 徒歩${formatWalk(state.routeMeta.meters)}`;

  const wrap = document.createElement("div");

  const facts = document.createElement("div");
  facts.className = "route-fact-grid";
  const factSpecs = [
    ["距離", `約${formatDistance(state.routeMeta.meters)}`],
    ["徒歩目安", formatWalk(state.routeMeta.meters)],
    ["経路の種類", kind],
    ["立ち寄り", stopCount ? `${stopCount}件` : "なし"]
  ];
  for (const [label, value] of factSpecs) {
    const fact = document.createElement("div");
    fact.className = "route-fact";
    const dt = document.createElement("span");
    dt.className = "route-fact-label";
    dt.textContent = label;
    const dd = document.createElement("strong");
    dd.className = "route-fact-value";
    dd.textContent = value;
    fact.append(dt, dd);
    facts.append(fact);
  }
  wrap.append(facts);

  const ends = document.createElement("ul");
  ends.className = "route-endpoint-list";
  for (const [badge, point, kindClass] of [
    ["スタート", state.routeStart, "is-start"],
    ["ゴール", state.routeGoal, "is-goal"]
  ]) {
    const item = document.createElement("li");
    item.className = "route-endpoint-item";
    const mark = document.createElement("span");
    mark.className = `route-endpoint-badge ${kindClass}`;
    mark.textContent = badge;
    const name = document.createElement("span");
    name.className = "route-endpoint-name";
    name.textContent = point.label;
    item.append(mark, name);
    ends.append(item);
  }
  wrap.append(ends);

  if (state.routeStops.length) {
    const title = document.createElement("h3");
    title.className = "side-sub";
    title.textContent = "ルート沿いの立ち寄り施設";
    const list = document.createElement("ul");
    list.className = "route-stop-list";
    for (const stop of state.routeStops) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "route-stop-btn";
      const mark = document.createElement("span");
      mark.className = "route-stop-badge";
      mark.textContent = stop.cat.short;
      const copy = document.createElement("span");
      const name = document.createElement("span");
      name.className = "route-stop-name";
      name.textContent = stop.feature.properties.name;
      const meta = document.createElement("span");
      meta.className = "route-stop-meta";
      meta.textContent = `ルートから約${formatDistance(stop.offset)}`;
      copy.append(name, meta);
      button.append(mark, copy);
      button.addEventListener("click", () => openDetail(stop.feature));
      item.append(button);
      list.append(item);
    }
    wrap.append(title, list);
  } else {
    const empty = document.createElement("p");
    empty.className = "route-empty-stops";
    empty.textContent = "このルートの近くに、表示中の立ち寄り施設はありません。";
    wrap.append(empty);
  }

  body.replaceChildren(wrap);
  const bodyEl = document.querySelector("#route-summary-body");
  const toggle = document.querySelector("#route-summary-toggle");
  const hint = document.querySelector("#route-summary-hint");
  routeSummary.classList.toggle("is-open", state.routeSummaryOpen);
  document.body.classList.toggle("route-summary-open", state.routeSummaryOpen);
  if (bodyEl) bodyEl.hidden = !state.routeSummaryOpen;
  if (toggle) toggle.setAttribute("aria-expanded", state.routeSummaryOpen ? "true" : "false");
  if (hint) hint.textContent = state.routeSummaryOpen ? "たたんで地図を広く" : "ひらいて詳細";
}

function updateRouteMenuUi() {
  const startLabel = document.querySelector("#route-start-label");
  const goalLabel = document.querySelector("#route-goal-label");
  const menuStatus = document.querySelector("#route-menu-status");
  if (startLabel) startLabel.textContent = state.routeStart?.label || "未設定";
  if (goalLabel) goalLabel.textContent = state.routeGoal?.label || "未設定";
  if (menuStatus) menuStatus.textContent = routeStatusText();
}

function updateRouteChrome() {
  const aiming = state.routeTarget === "start" || state.routeTarget === "goal";
  document.body.classList.toggle("route-picking", state.routePicking);
  document.body.classList.toggle("route-aiming", aiming);
  pickBanner.hidden = !aiming;
  if (aiming) {
    document.querySelector("#pick-status").textContent = routeStatusText();
    routeSummary.hidden = true;
    setRouteSummaryOpen(false);
  } else if (state.routeStart && state.routeGoal) {
    routeSummary.hidden = false;
    renderRouteSummary();
  } else {
    routeSummary.hidden = true;
    setRouteSummaryOpen(false);
  }
  updateRouteMenuUi();
  syncLayout();
}

function startMapPick(target) {
  if (!map) {
    notify("地図の準備ができてから指定できます。");
    return;
  }
  closeDetail();
  if (menuDialog.open) menuDialog.close();
  state.routeTarget = target;
  state.routePicking = true;
  setChromeOpen(false);
  updateRouteChrome();
  notify(target === "start"
    ? "スタート地点を地図または施設アイコンで選んでください。"
    : "ゴール地点を地図または施設アイコンで選んでください。");
}

function cancelMapPick() {
  state.routeTarget = null;
  state.routePicking = Boolean(state.routeStart || state.routeGoal);
  state.pendingRouteHere = false;
  updateRouteChrome();
}

function assignFacilityToRoute(feature, target) {
  const point = pointOf(feature);
  state.routeTarget = target;
  setRouteEndpoint(point, feature.properties.name);
}

function setRouteEndpoint(latlng, label) {
  const point = { lat: latlng.lat, lng: latlng.lng, label };
  const target = state.routeTarget || (state.routeStart ? "goal" : "start");
  if (target === "goal") state.routeGoal = point;
  else state.routeStart = point;
  state.routeTarget = null;
  state.routePicking = Boolean(state.routeStart || state.routeGoal);
  if (!detailPanel.hidden) closeDetail();
  setChromeOpen(false);
  drawEndpoints();
  updateRouteChrome();
  if (state.routeStart && state.routeGoal) {
    showRouteBetween();
  } else {
    notify(state.routeStart
      ? "スタートを設定しました。メニューからゴールを選んでください。"
      : "ゴールを設定しました。メニューからスタートを選んでください。");
    openMenu({ focusRoute: true });
  }
}

function useHereForStart() {
  if (!map) {
    notify("地図の準備ができてから指定できます。");
    return;
  }
  state.routeTarget = "start";
  if (!state.userLatLng) {
    state.pendingRouteHere = true;
    if (menuDialog.open) menuDialog.close();
    updateRouteChrome();
    requestLocation(true);
    notify("現在地を取得しています。取得できたらスタートに使います。");
    return;
  }
  setRouteEndpoint(state.userLatLng, "現在地");
}

function drawRouteLine(latlngs, dashed = false) {
  state.routeLayer.clearLayers();
  L.polyline(latlngs, {
    color: "#1a73e8",
    weight: 5,
    opacity: 0.92,
    dashArray: dashed ? "8 10" : null,
    lineJoin: "round",
    lineCap: "round"
  }).addTo(state.routeLayer);
}

async function fetchWalkingRoute(from, to) {
  const url = `${OSRM_URL}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
  routeAbort = new AbortController();
  const response = await fetch(url, { signal: routeAbort.signal });
  if (!response.ok) throw new Error("route-http");
  const data = await response.json();
  const route = data?.routes?.[0];
  if (!route?.geometry?.coordinates?.length) throw new Error("route-empty");
  const latlngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
  return {
    latlngs,
    meters: route.distance,
    kind: "road"
  };
}

function applyRouteResult(latlngs, meters, kind) {
  drawRouteLine(latlngs, kind !== "road");
  state.routeMeta = { latlngs, meters, kind };
  state.routeStops = findFacilitiesAlongRoute(latlngs);
  state.routeSummaryOpen = false;
  updateRouteChrome();
  if (state.selectedFeature && !detailPanel.hidden) updateDetailDistance(state.selectedFeature);
}

async function showRouteBetween() {
  if (!map || !state.routeStart || !state.routeGoal) return;
  const from = state.routeStart;
  const to = state.routeGoal;
  clearRouteLine();
  const straightLine = [[from.lat, from.lng], [to.lat, to.lng]];
  applyRouteResult(straightLine, straightLineMeters(from, to), "straight");

  try {
    const route = await fetchWalkingRoute(from, to);
    if (!state.routeStart || !state.routeGoal) return;
    if (!pointsMatch(state.routeStart, from) || !pointsMatch(state.routeGoal, to)) return;
    applyRouteResult(route.latlngs, route.meters, "road");
    const bounds = L.latLngBounds(route.latlngs);
    const padBottom = (routeSummary.hidden ? 16 : Math.min(72, routeSummary.offsetHeight) + 16)
      + (detailPanel.hidden ? 16 : Math.max(16, detailPanel.offsetHeight * 0.35));
    map.fitBounds(bounds, {
      paddingTopLeft: [24, 24],
      paddingBottomRight: [24, padBottom],
      maxZoom: 17,
      animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    });
    notify("ルート結果を出しました。詳細は下のバーからひらけます。");
  } catch (error) {
    if (error?.name === "AbortError") return;
    updateRouteChrome();
    notify("道路ルートを取得できませんでした。直線の目安を表示しています。");
  }
}

async function showRouteTo(feature) {
  if (!map) return;
  closeDetail();
  setChromeOpen(false);
  const dest = pointOf(feature);
  state.routeGoal = { lat: dest.lat, lng: dest.lng, label: feature.properties.name };
  if (!state.routeStart) {
    const origin = currentOrigin();
    state.routeStart = {
      lat: origin.latlng.lat,
      lng: origin.latlng.lng,
      label: origin.kind === "user" ? "現在地" : "地図の中心"
    };
  }
  state.routeTarget = null;
  state.routePicking = true;
  drawEndpoints();
  updateRouteChrome();
  await showRouteBetween();
}

function fitInitial() {
  if (!map || state.features.length === 0 || state.userInteracted) return;
  const visible = visibleFeatures();
  const source = visible.length ? visible : state.features;
  const latlngs = source.map((feature) => {
    const point = pointOf(feature);
    return [point.lat, point.lng];
  });
  if (state.userLatLng && straightLineMeters(state.userLatLng, FALLBACK) <= NEAR_METERS) {
    latlngs.push([state.userLatLng.lat, state.userLatLng.lng]);
  }
  map.fitBounds(latlngs, {
    padding: [28, 28],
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
    notify("現在地を取得しました。施設データは金沢城周辺のため、地図はそちらを表示しています。「現在地」で移動できます。");
  }
  if (state.selectedFeature && !detailPanel.hidden) updateDetailDistance(state.selectedFeature);
  if (listDialog.open) renderList();
  if (state.nearOnly) syncMarkers();
  if (state.pendingRouteHere && state.routePicking) {
    state.pendingRouteHere = false;
    setRouteEndpoint(latlng, "現在地");
  }
}

function geoOptions(explicit) {
  if (state.powerMode) {
    return {
      enableHighAccuracy: false,
      timeout: 12000,
      maximumAge: explicit ? 60000 : 300000
    };
  }
  return {
    enableHighAccuracy: true,
    timeout: 10000,
    maximumAge: explicit ? 0 : 15000
  };
}

function requestLocation(explicit) {
  if (!navigator.geolocation) {
    notify("この端末では位置情報を利用できません。地図を手動で操作してください。");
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
        notify("現在地を取得できていません。位置情報の許可を確認するか、地図を手動で操作してください。");
      }
    },
    geoOptions(askedExplicitly)
  );
}

function setupWatch() {
  if (state.watchId !== null && navigator.geolocation?.clearWatch) {
    navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }
  if (!navigator.geolocation?.watchPosition || state.powerMode) return;
  state.watchId = navigator.geolocation.watchPosition(
    (position) => {
      handlePosition(
        { lat: position.coords.latitude, lng: position.coords.longitude },
        position.coords.accuracy,
        false
      );
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 20000, timeout: 20000 }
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
  if (location.protocol === "file:") throw new Error("file");
  const response = await fetch(DATA_URL, { cache: "no-cache" });
  if (!response.ok) throw new Error("http");
  const data = await response.json();
  if (!data || data.type !== "FeatureCollection" || !Array.isArray(data.features)) {
    throw new Error("shape");
  }
  return data.features.filter(validFeature);
}

function matchesQuery(feature) {
  const q = state.query.trim().toLowerCase();
  if (!q) return true;
  const props = feature.properties;
  const cat = CATEGORY_BY_ID[Number(props.category)];
  const hay = [
    props.name,
    cat.label,
    cat.short,
    ...(cat.keywords || []),
    props.notes,
    props.fee_type,
    props.has_roof,
    props.disaster_status
  ].filter(Boolean).join(" ").toLowerCase();
  return hay.includes(q);
}

function isVisible(feature) {
  const props = feature.properties;
  const catId = Number(props.category);
  if (!state.categories.has(catId)) return false;
  if (state.disasterMode && !DISASTER_PRIORITY.has(catId) && state.categories.size > 0) {
    /* disaster mode still respects explicit category toggles; default set already filtered */
  }
  if (state.roof && props.has_roof !== "あり") return false;
  if (state.free && props.fee_type !== "無料") return false;
  if (!matchesQuery(feature)) return false;
  if (state.nearOnly) {
    const origin = currentOrigin();
    if (straightLineMeters(origin.latlng, pointOf(feature)) > 800) return false;
  }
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
  if (state.query.trim()) {
    count.textContent = `検索結果 ${shown}件（全${total}件）`;
    return;
  }
  count.textContent = shown === total
    ? `${shown}件を表示中`
    : `${shown}件を表示中（全${total}件）`;
}

function renderCategoryButtons() {
  const root = document.querySelector("#category-filters");
  root.replaceChildren();
  for (const cat of CATEGORIES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cat-item";
    button.dataset.category = String(cat.id);
    button.setAttribute("aria-pressed", state.categories.has(cat.id) ? "true" : "false");
    button.insertAdjacentHTML("beforeend", svgFor(cat));
    const copy = document.createElement("span");
    copy.className = "cat-copy";
    const name = document.createElement("span");
    name.className = "cat-name";
    name.textContent = cat.short;
    const desc = document.createElement("span");
    desc.className = "cat-desc";
    desc.textContent = cat.desc;
    copy.append(name, desc);
    const check = document.createElement("span");
    check.className = "cat-check";
    check.setAttribute("aria-hidden", "true");
    button.append(copy, check);
    button.addEventListener("click", () => toggleCategory(cat.id));
    root.append(button);
  }
}

function setupConditionFilters() {
  const row = document.querySelector("#condition-filters");
  row.replaceChildren();
  const specs = [];
  if (state.features.some((feature) => feature.properties.has_roof === "あり")) {
    specs.push({ key: "roof", label: "屋根あり" });
  }
  if (state.features.some((feature) => feature.properties.fee_type === "無料")) {
    specs.push({ key: "free", label: "無料" });
  }
  specs.push({ key: "nearOnly", label: "現在地から近い" });
  for (const spec of specs) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.dataset.key = spec.key;
    button.textContent = spec.label;
    button.setAttribute("aria-pressed", state[spec.key] ? "true" : "false");
    button.addEventListener("click", () => {
      state[spec.key] = !state[spec.key];
      if (spec.key === "nearOnly" && state.nearOnly && !state.userLatLng) {
        notify("現在地が未取得のため、地図の中心から近い施設を表示します。");
      }
      syncFilterButtons();
      syncMarkers();
    });
    row.append(button);
  }
}

function syncFilterButtons() {
  document.querySelectorAll("#category-filters .cat-item").forEach((button) => {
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

function applyDisasterMode(on) {
  state.disasterMode = on;
  if (on) {
    state.categories = new Set(DISASTER_PRIORITY);
  } else {
    state.categories = new Set(CATEGORIES.map((cat) => cat.id));
  }
  syncFilterButtons();
  syncMarkers();
  savePrefs();
}

function showAll() {
  state.categories = new Set(
    state.disasterMode ? DISASTER_PRIORITY : CATEGORIES.map((cat) => cat.id)
  );
  state.roof = false;
  state.free = false;
  state.nearOnly = false;
  state.query = "";
  const input = document.querySelector("#search-input");
  input.value = "";
  document.querySelector("#clear-search").hidden = true;
  syncFilterButtons();
  syncMarkers();
  clearRoute();
  closeDetail();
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
        activateFacility(feature);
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
    marker.on("click", (event) => {
      L.DomEvent.stopPropagation(event);
      activateFacility(feature);
    });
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
  if (state.selectedFeature && !isVisible(state.selectedFeature)) {
    closeDetail();
  }
  if (listDialog.open) renderList();
}

function photoSource(url) {
  if (isBlank(url)) return PLACEHOLDER;
  const value = String(url).trim();
  if (/^https?:\/\//i.test(value)) return value;
  // ルート相対（/assets/...）は PC版・スマホ版のどちらからでも同じ場所を指す
  if (value.startsWith("/")) return new URL(value, window.location.origin).href;
  return new URL(value, window.location.href).href;
}

function updateDetailDistance(feature) {
  const box = document.querySelector("#detail-distance");
  if (!box || !map) return;
  const point = pointOf(feature);
  const routedHere = state.routeMeta && state.routeStart && state.routeGoal && pointsMatch(state.routeGoal, point);
  const origin = currentOrigin();
  const from = routedHere ? state.routeStart.label : (origin.kind === "user" ? "現在地" : "地図の中心");
  const meters = routedHere ? state.routeMeta.meters : straightLineMeters(origin.latlng, point);
  const kind = routedHere && state.routeMeta.kind === "road" ? "道路沿い" : "直線距離";
  box.innerHTML = "";
  const line = document.createElement("p");
  line.className = "detail-distance";
  line.innerHTML = `${escapeHtml(from)}から <strong>約${escapeHtml(formatDistance(meters))}</strong> · 徒歩${escapeHtml(formatWalk(meters))} <span class="hint">（${kind}の目安）</span>`;
  box.append(line);
}

function activateFacility(feature) {
  if (state.routeTarget) {
    const point = pointOf(feature);
    setRouteEndpoint(point, feature.properties.name);
    return;
  }
  openDetail(feature);
}

function renderDetail(feature) {
  const root = document.querySelector("#detail-inner");
  const props = feature.properties;
  const cat = CATEGORY_BY_ID[Number(props.category)];
  const hasPhoto = !isBlank(props.photo_url);

  const summary = document.createElement("div");
  summary.className = "detail-summary";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "detail-toggle";
  toggle.setAttribute("aria-controls", "detail-extra");

  const titleRow = document.createElement("div");
  titleRow.className = "detail-title-row";

  const titleMain = document.createElement("div");
  titleMain.className = "detail-title-main";

  const title = document.createElement("h2");
  title.className = "detail-name";
  title.id = "detail-title";
  title.tabIndex = -1;
  title.textContent = props.name;

  const meta = document.createElement("div");
  meta.className = "detail-meta";
  const catPill = document.createElement("span");
  catPill.className = "pill pill-cat";
  catPill.style.background = cat.color;
  catPill.textContent = cat.short;
  meta.append(catPill);

  titleMain.append(title, meta);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn-close-detail";
  closeBtn.setAttribute("aria-label", "詳細を閉じる");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", closeDetail);
  titleRow.append(titleMain, closeBtn);

  const top = document.createElement("div");
  top.className = "detail-top";

  const photoWrap = document.createElement("div");
  photoWrap.className = "detail-photo-wrap";
  const image = document.createElement("img");
  image.className = "detail-photo";
  image.src = photoSource(props.photo_url);
  image.alt = hasPhoto ? `${props.name}の写真` : "写真は未確認のため、代わりの画像を表示しています";
  image.addEventListener("error", () => {
    if (image.dataset.fallback === "1") return;
    image.dataset.fallback = "1";
    image.src = PLACEHOLDER;
  });
  photoWrap.append(image);

  const tags = document.createElement("div");
  tags.className = "detail-tags";
  if (props.has_roof === "あり") {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "屋根あり";
    tags.append(tag);
  }
  if (props.fee_type === "無料") {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "無料";
    tags.append(tag);
  }
  if (!isBlank(props.disaster_status)) {
    const tag = document.createElement("span");
    tag.className = "tag tag-ok";
    tag.textContent = props.disaster_status;
    tags.append(tag);
  }

  const distance = document.createElement("div");
  distance.id = "detail-distance";
  top.append(photoWrap, tags, distance);

  const actions = document.createElement("div");
  actions.className = "detail-actions";

  const startBtn = document.createElement("button");
  startBtn.type = "button";
  startBtn.className = "btn-endpoint btn-endpoint-start";
  startBtn.textContent = "スタートにする";
  startBtn.addEventListener("click", () => assignFacilityToRoute(feature, "start"));

  const goalBtn = document.createElement("button");
  goalBtn.type = "button";
  goalBtn.className = "btn-endpoint btn-endpoint-goal";
  goalBtn.textContent = "ゴールにする";
  goalBtn.addEventListener("click", () => assignFacilityToRoute(feature, "goal"));

  const routeBtn = document.createElement("button");
  routeBtn.type = "button";
  routeBtn.className = "btn-route btn-route-full";
  routeBtn.textContent = "現在地からここへ";
  routeBtn.addEventListener("click", () => showRouteTo(feature));

  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "btn-endpoint btn-route-full";
  menuBtn.textContent = "メニューのルートへ";
  menuBtn.addEventListener("click", () => {
    closeDetail();
    openMenu({ focusRoute: true });
  });

  const expandBtn = document.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "btn-endpoint btn-route-full";

  const syncDetailExpandUi = () => {
    document.body.classList.toggle("detail-collapsed", !state.detailExpanded);
    toggle.setAttribute("aria-expanded", state.detailExpanded ? "true" : "false");
    toggle.setAttribute("aria-label", state.detailExpanded ? "詳細をしまう" : "詳細を見る");
    expandBtn.textContent = state.detailExpanded ? "詳細をしまう" : "くわしく見る";
  };

  toggle.addEventListener("click", () => {
    state.detailExpanded = !state.detailExpanded;
    syncDetailExpandUi();
    syncLayout();
  });
  expandBtn.addEventListener("click", () => toggle.click());

  actions.append(startBtn, goalBtn, routeBtn, menuBtn, expandBtn);
  syncDetailExpandUi();

  const extra = document.createElement("div");
  extra.className = "detail-extra";
  extra.id = "detail-extra";
  const dl = document.createElement("dl");
  const rows = [
    ["利用可能時間", props.available_hours],
    ["屋根", props.has_roof],
    ["料金", props.fee_type],
    ["災害時の目安", props.disaster_status],
    ["備考", props.notes],
    ["現地確認日", props.surveyed_date],
    ["データ更新日", props.updated_date],
    ["情報の出どころ", props.data_source]
  ];
  if (cat.id === 5) {
    rows.splice(3, 0, ["指定の区分", props.evacuation_type]);
  }
  for (const [label, value] of rows) {
    const row = document.createElement("div");
    row.className = "detail-row";
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    appendValue(dd, value);
    row.append(dt, dd);
    dl.append(row);
  }
  extra.append(dl);

  if (cat.id === 3) {
    const note = document.createElement("p");
    note.className = "notice";
    note.textContent = "災害対応型であっても、災害時の稼働を保証するものではありません。停電・断水・在庫切れなどで使えないことがあります。";
    extra.append(note);
  }
  if (cat.id === 5) {
    const note = document.createElement("p");
    note.className = "notice notice-evac";
    note.textContent = "指定避難場所（平時の指定）の情報です。いま開設中の避難所とは別です。行政の最新情報を確認してください。";
    extra.append(note);
  }
  if (cat.id === 6) {
    const note = document.createElement("p");
    note.className = "notice";
    note.textContent = "AEDの設置・利用可否は時間帯や建物の開閉で変わります。119番通報と合わせて、現場の表示を確認してください。";
    extra.append(note);
  }
  if (cat.id === 7) {
    const note = document.createElement("p");
    note.className = "notice";
    note.textContent = "公衆電話は通話料が必要な場合があります。災害時は優先電話として使えることがありますが、必ず使えるとは限りません。";
    extra.append(note);
  }

  summary.append(toggle, titleRow, top, actions);
  root.replaceChildren(summary, extra);
  updateDetailDistance(feature);
}

function openDetail(feature, options = {}) {
  state.selectedId = feature.properties.id;
  state.selectedFeature = feature;
  state.detailExpanded = false;
  setRouteSummaryOpen(false);
  setChromeOpen(false);
  refreshSelection();
  const point = pointOf(feature);
  map.panTo([point.lat, point.lng], {
    animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  });
  renderDetail(feature);
  detailPanel.hidden = false;
  document.body.classList.add("detail-open");
  syncLayout();
  if (listDialog.open) listDialog.close();
  if (menuDialog.open) menuDialog.close();
  document.querySelector("#detail-title")?.focus();
  if (options.withRoute) showRouteTo(feature);
}

function openMenu(options = {}) {
  updateRouteMenuUi();
  if (!menuDialog.open) menuDialog.showModal();
  if (options.focusRoute) {
    document.querySelector("#route-menu-title")?.scrollIntoView({ block: "start" });
  }
}

function closeDetail() {
  detailPanel.hidden = true;
  document.body.classList.remove("detail-open", "detail-collapsed");
  state.selectedId = null;
  state.selectedFeature = null;
  if (!state.routePicking) clearRouteLine();
  refreshSelection();
  syncLayout();
}

function renderList() {
  const root = document.querySelector("#list-sheet");
  const sheet = document.createElement("div");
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
  note.className = "hint";
  note.textContent = origin.kind === "user"
    ? "現在地からの直線距離で並べています。道のりではありません。"
    : "現在地未取得のため、地図の中心からの直線距離で並べています。";
  sheet.append(handle, title, note);

  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.textContent = "条件に合う施設はありません。「すべて」で種別と条件を戻せます。";
    sheet.append(empty);
  } else {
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
      meta.textContent = `${cat.short} / ${formatDistance(row.meters)} / 徒歩${formatWalk(row.meters)}`;
      text.append(name, meta);
      button.append(icon, text);
      button.addEventListener("click", () => openDetail(row.feature));
      item.append(button);
      list.append(item);
    }
    sheet.append(list);
  }
  root.replaceChildren(sheet);
}

function openList() {
  renderList();
  if (!listDialog.open) listDialog.showModal();
  document.querySelector("#list-title")?.focus();
}

function syncSettingsUi() {
  const textBtn = document.querySelector("#text-size");
  const large = document.documentElement.dataset.textSize === "large";
  textBtn.setAttribute("aria-pressed", large ? "true" : "false");
  textBtn.textContent = large ? "大" : "標準";

  const liteBtn = document.querySelector("#lite-mode");
  liteBtn.setAttribute("aria-pressed", state.liteMode ? "true" : "false");
  liteBtn.textContent = state.liteMode ? "オン" : "オフ";
  document.body.classList.toggle("lite-mode", state.liteMode);

  const powerBtn = document.querySelector("#power-mode");
  powerBtn.setAttribute("aria-pressed", state.powerMode ? "true" : "false");
  powerBtn.textContent = state.powerMode ? "オン" : "オフ";

  const disasterBtn = document.querySelector("#disaster-mode");
  disasterBtn.setAttribute("aria-pressed", state.disasterMode ? "true" : "false");
  disasterBtn.textContent = state.disasterMode ? "オン" : "オフ";
}

function applySearch(value) {
  state.query = value;
  document.querySelector("#clear-search").hidden = !value.trim();
  syncMarkers();
}

function bindBackdrop(dialog) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

function bindStaticUi() {
  document.querySelector("#toggle-chrome").addEventListener("click", () => {
    setChromeOpen(!state.chromeOpen);
  });

  document.querySelector("#toggle-caution").addEventListener("click", () => {
    const panel = document.querySelector("#caution-panel");
    const open = panel.hidden;
    panel.hidden = !open;
    document.querySelector("#toggle-caution").setAttribute("aria-expanded", open ? "true" : "false");
    syncLayout();
  });

  document.querySelector("#search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    applySearch(document.querySelector("#search-input").value);
    const hits = visibleFeatures();
    if (hits.length === 1) openDetail(hits[0]);
    else if (hits.length > 1) openList();
    else notify("該当する施設が見つかりませんでした。");
  });
  document.querySelector("#search-input").addEventListener("input", (event) => {
    applySearch(event.target.value);
  });
  document.querySelector("#clear-search").addEventListener("click", () => {
    document.querySelector("#search-input").value = "";
    applySearch("");
  });

  document.querySelector("#locate").addEventListener("click", () => requestLocation(true));
  document.querySelector("#locate-float").addEventListener("click", () => requestLocation(true));
  document.querySelector("#open-list").addEventListener("click", () => {
    if (!map) return notify("地図の準備ができてから表示できます。");
    openList();
  });
  document.querySelector("#open-menu").addEventListener("click", () => openMenu());
  document.querySelector("#close-menu").addEventListener("click", () => menuDialog.close());
  document.querySelector("#show-all").addEventListener("click", showAll);
  document.querySelector("#menu-pick-start").addEventListener("click", () => startMapPick("start"));
  document.querySelector("#menu-pick-goal").addEventListener("click", () => startMapPick("goal"));
  document.querySelector("#menu-route-here").addEventListener("click", useHereForStart);
  document.querySelector("#menu-route-reset").addEventListener("click", () => {
    clearRoute();
    updateRouteMenuUi();
    notify("ルートをやり直しました。メニューから地点を選び直してください。");
  });
  document.querySelector("#menu-route-clear").addEventListener("click", () => {
    clearRoute();
    notify("ルート表示を消しました。");
  });
  document.querySelector("#pick-cancel").addEventListener("click", cancelMapPick);
  document.querySelector("#route-summary-toggle").addEventListener("click", () => {
    if (routeSummary.hidden) return;
    setRouteSummaryOpen(!state.routeSummaryOpen);
  });
  document.querySelector("#route-summary-clear").addEventListener("click", () => {
    clearRoute();
    notify("ルート表示を消しました。");
  });

  document.querySelector("#open-safety").addEventListener("click", () => {
    if (menuDialog.open) menuDialog.close();
    if (!safetyDialog.open) safetyDialog.showModal();
  });
  document.querySelector("#close-safety").addEventListener("click", () => safetyDialog.close());
  document.querySelector("#open-settings").addEventListener("click", () => {
    syncSettingsUi();
    if (!settingsDialog.open) settingsDialog.showModal();
  });
  document.querySelector("#close-settings").addEventListener("click", () => settingsDialog.close());
  document.querySelector("#close-list").addEventListener("click", () => listDialog.close());

  document.querySelector("#text-size").addEventListener("click", () => {
    const next = document.documentElement.dataset.textSize === "large" ? "normal" : "large";
    document.documentElement.dataset.textSize = next;
    syncSettingsUi();
    syncLayout();
    savePrefs();
  });
  document.querySelector("#lite-mode").addEventListener("click", () => {
    state.liteMode = !state.liteMode;
    syncSettingsUi();
    if (state.selectedFeature) renderDetail(state.selectedFeature);
    savePrefs();
  });
  document.querySelector("#power-mode").addEventListener("click", () => {
    state.powerMode = !state.powerMode;
    syncSettingsUi();
    setupWatch();
    savePrefs();
    notify(state.powerMode
      ? "省電力モードです。位置取得の頻度と精度を抑えます。"
      : "省電力モードを解除しました。");
  });
  document.querySelector("#disaster-mode").addEventListener("click", () => {
    applyDisasterMode(!state.disasterMode);
    syncSettingsUi();
    notify(state.disasterMode
      ? "災害時モード：給水・災害対応型自販機・避難場所・AED・公衆電話を優先表示します。"
      : "災害時モードを解除しました。");
  });

  bindBackdrop(menuDialog);
  bindBackdrop(listDialog);
  bindBackdrop(settingsDialog);
  bindBackdrop(safetyDialog);
}

function markBootOk() {
  const banner = document.querySelector("#boot-banner");
  if (banner) {
    banner.hidden = true;
    banner.textContent = "";
  }
}

async function loadAndRender() {
  const count = document.querySelector("#result-count");
  if (count) count.textContent = "施設データを読み込み中…";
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
  markBootOk();
  createMarkers();
  setupConditionFilters();
  if (state.disasterMode) applyDisasterMode(true);
  else syncMarkers();
  requestAnimationFrame(() => fitInitial());
}

async function init() {
  loadPrefs();
  if (!localStorage.getItem(STORAGE_KEY)) {
    state.liteMode = false;
  }
  syncSettingsUi();
  bindStaticUi();
  renderCategoryButtons();
  observeLayout();
  if (typeof L === "undefined") {
    notify("地図ライブラリを読み込めませんでした。通信環境を確認して、再読み込みしてください。");
    return;
  }
  createMap();
  updateRouteChrome();
  syncLayout();
  requestLocation(false);
  setupWatch();
  await loadAndRender();
}

init().catch((error) => {
  console.error(error);
  notify("画面の準備中に問題が起きました。ページを再読み込みしてください。");
});
