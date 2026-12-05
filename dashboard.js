// Municipality dashboard: list, map and status updates for reported potholes.
(() => {
  const $ = id => document.getElementById(id);

  const SPOTS = [
    [12.8332, 80.1650, "Vandalur-Kelambakkam Rd"],
    [12.8731, 80.0952, "Vandalur-Kelambakkam Rd"],
    [12.8412, 80.0575, "GST Road, Guduvancheri"],
    [12.7869, 80.2201, "Kelambakkam Bus Stand Rd"],
    [12.8625, 80.0702, "Urapakkam Main Rd"],
    [12.8084, 80.0330, "GST Road, Potheri"]
  ];

  let statusFilter = "";
  let selected = null;
  let lastSent = null;
  let firstLoad = true;
  const fresh = new Map();      // id -> time the highlight ends
  let known = null;

  const hasMap = typeof L !== "undefined";
  let map, layer;
  const markers = {};
  if (hasMap) {
    map = L.map("map").setView([12.84, 80.12], 12);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: "&copy; OpenStreetMap contributors"
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
  } else {
    $("map").textContent = "Map needs an internet connection (Leaflet + OpenStreetMap tiles).";
  }

  const fmt = iso => new Date(iso).toLocaleString("en-IN", {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit"
  });
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + " min ago";
    if (m < 60 * 24) return Math.round(m / 60) + " h ago";
    return Math.round(m / 1440) + " d ago";
  }
  function toast(text) {
    const t = $("toast");
    t.textContent = text;
    t.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove("show"), 2800);
  }
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // ---- filtering and sorting ----
  function visible() {
    const q = $("q").value.trim().toLowerCase();
    const sev = $("fSev").value;
    let list = Store.all().filter(p =>
      (!statusFilter || p.status === statusFilter) &&
      (!sev || p.severity === sev) &&
      (!q || p.id.toLowerCase().includes(q) || p.road.toLowerCase().includes(q)));
    const order = $("sort").value;
    const score = p => (p.status === "rectified" ? 0 : 100) +
      Store.SEV_RANK[p.severity] * 10 + Math.min(p.detections, 9);
    if (order === "priority") list.sort((a, b) => score(b) - score(a) || new Date(b.last_seen) - new Date(a.last_seen));
    else if (order === "new") list.sort((a, b) => new Date(b.last_seen) - new Date(a.last_seen));
    else list.sort((a, b) => new Date(a.first_seen) - new Date(b.first_seen));
    return list;
  }

  // ---- stats strip ----
  function renderStats() {
    const all = Store.all();
    const nav = $("stats");
    nav.replaceChildren();
    const defs = [["", "All potholes", all.length]].concat(
      Store.STATUSES.map(s => [s, Store.STATUS_LABEL[s], all.filter(p => p.status === s).length]));
    defs.forEach(([key, label, n]) => {
      const b = el("button");
      b.type = "button";
      b.setAttribute("aria-pressed", String(statusFilter === key));
      b.append(el("b", null, n), el("span", null, label));
      b.addEventListener("click", () => { statusFilter = key; render(); });
      nav.append(b);
    });
    const open = all.filter(p => p.severity === "severe" && p.status !== "rectified").length;
    const plain = el("div", "plain");
    plain.append(el("b", null, open), el("span", null, "severe and still open"));
    nav.append(plain);
  }

  // ---- table ----
  function renderTable(list) {
    const body = $("rows");
    body.replaceChildren();
    $("empty").hidden = list.length > 0;
    const now = Date.now();
    list.forEach(p => {
      const tr = document.createElement("tr");
      tr.setAttribute("aria-selected", String(p.id === selected));
      if (fresh.has(p.id) && fresh.get(p.id) > now) tr.className = "fresh";
      const sev = el("span", "sev " + p.severity, p.severity);
      const tag = el("span", "tag " + p.status, Store.STATUS_LABEL[p.status]);
      const cells = [
        el("td", "id", p.id), el("td", null, p.road),
        el("td"), el("td"), el("td", "when", ago(p.last_seen)), el("td", "num", p.detections + "x")
      ];
      cells[2].append(sev);
      cells[3].append(tag);
      cells.forEach(c => tr.append(c));
      tr.addEventListener("click", () => select(p.id, true));
      body.append(tr);
    });
  }

  // ---- map ----
  function renderMap(list) {
    if (!hasMap) return;
    layer.clearLayers();
    Object.keys(markers).forEach(k => delete markers[k]);
    list.forEach(p => {
      const done = p.status === "rectified";
      const isSel = p.id === selected;
      const m = L.circleMarker([p.latitude, p.longitude], {
        radius: ({ minor: 7, moderate: 9, severe: 11 })[p.severity] + (isSel ? 3 : 0),
        color: isSel ? "#1f4e8c" : "#1e2227",
        weight: isSel ? 4 : 2,
        dashArray: p.status === "under_repair" ? "3 3" : null,
        fillColor: done ? "#9aa3ac" : Store.SEV_COLOR[p.severity],
        fillOpacity: done ? 0.55 : 0.95
      });
      m.on("click", () => select(p.id, false));
      m.bindTooltip(p.id + " " + p.severity);
      layer.addLayer(m);
      markers[p.id] = m;
    });
    if (firstLoad && list.length) {
      map.fitBounds(L.latLngBounds(list.map(p => [p.latitude, p.longitude])), { padding: [30, 30] });
      firstLoad = false;
    }
  }

  // ---- detail panel ----
  function renderDetail() {
    const box = $("detail");
    box.replaceChildren();
    const p = Store.all().find(x => x.id === selected);
    if (!p) {
      box.append(el("p", "none", "Select a pothole from the list or the map to see its details."));
      return;
    }
    const head = el("header");
    head.append(el("h2", null, p.id), el("span", "tag " + p.status, Store.STATUS_LABEL[p.status]));
    box.append(head, el("div", "road", p.road));

    const ctl = el("div", "setstatus");
    const lab = el("label", null, "Change status");
    lab.htmlFor = "stSel";
    const sel = el("select");
    sel.id = "stSel";
    Store.STATUSES.forEach(s => {
      const o = el("option", null, Store.STATUS_LABEL[s]);
      o.value = s;
      if (s === p.status) o.selected = true;
      sel.append(o);
    });
    sel.addEventListener("change", async () => {
      await Store.setStatus(p.id, sel.value, "Control room");
      toast(p.id + " marked " + Store.STATUS_LABEL[sel.value].toLowerCase());
    });
    ctl.append(lab, sel);
    box.append(ctl);

    const dl = el("dl", "facts");
    const add = (k, v) => { dl.append(el("dt", null, k)); const d = el("dd"); d.append(v); dl.append(d); };
    const link = el("a", null, p.latitude.toFixed(5) + ", " + p.longitude.toFixed(5));
    link.href = "https://www.google.com/maps?q=" + p.latitude + "," + p.longitude;
    link.target = "_blank"; link.rel = "noopener";
    add("Coordinates", link);
    add("Severity", el("span", "sev " + p.severity, p.severity));
    add("Camera confidence", document.createTextNode(Math.round(p.confidence * 100) + "%"));
    add("Vibration check", document.createTextNode(
      (p.imu_confirmed ? "Confirmed" : "Not confirmed") + ", peak " + p.imu_peak_g.toFixed(2) + " g"));
    add("Detections", document.createTextNode(p.detections + (p.detections === 1 ? " time" : " times")));
    add("First seen", document.createTextNode(fmt(p.first_seen)));
    add("Last seen", document.createTextNode(fmt(p.last_seen)));
    box.append(dl);

    box.append(el("h3", null, "Status history"));
    const ul = el("ul", "history");
    p.history.slice().reverse().forEach(h => {
      const li = el("li", null, Store.STATUS_LABEL[h.status]);
      li.append(el("small", null, fmt(h.at) + ", " + h.by));
      ul.append(li);
    });
    box.append(ul);
  }

  function select(id, panMap) {
    selected = id;
    render();
    const p = Store.all().find(x => x.id === id);
    if (p && hasMap && panMap) map.setView([p.latitude, p.longitude], Math.max(map.getZoom(), 16));
  }

  function render() {
    const now = Store.all();
    if (known) {
      now.forEach(p => { if (!known.has(p.id)) { fresh.set(p.id, Date.now() + 8000); setTimeout(render, 8100); } });
    }
    known = new Set(now.map(p => p.id));
    const list = visible();
    renderStats();
    renderTable(list);
    renderMap(list);
    renderDetail();
    $("logout").hidden = Store.mode() !== "api";
    $("src").textContent = Store.mode() === "api" ? "live server data" : "demo data in this browser";
  }

  // ---- fake rover reports (what the real rover will send) ----
  function newReport() {
    const open = Store.all();
    const free = SPOTS.filter(s => !open.some(p => Geo.dist({ lat: p.latitude, lon: p.longitude }, { lat: s[0], lon: s[1] }) < 60));
    const spot = (free.length ? free : SPOTS)[Math.floor(Math.random() * (free.length || SPOTS.length))];
    const sev = ["minor", "moderate", "moderate", "severe"][Math.floor(Math.random() * 4)];
    const ev = {
      latitude: +(spot[0] + (Math.random() - 0.5) * 0.0006).toFixed(6),
      longitude: +(spot[1] + (Math.random() - 0.5) * 0.0006).toFixed(6),
      road: spot[2], severity: sev,
      confidence: +(0.62 + Math.random() * 0.33).toFixed(2),
      imu_confirmed: true,
      imu_peak_g: +(sev === "minor" ? 1.1 + Math.random() * 0.4 : 1.6 + Math.random() * 1.3).toFixed(2),
      gps_valid: true, rover_id: "rover-01"
    };
    lastSent = ev;
    Store.addEvent(ev).then(r => {
      toast(r.merged ? "Merged into " + r.id : "New report " + r.id + " received");
      if (!r.merged) select(r.id, true);
    });
  }
  function redetect() {
    if (!lastSent) { toast("Send a rover report first."); return; }
    // roughly 4 m from the previous detection, so it counts as the same pothole
    const ev = Object.assign({}, lastSent, {
      latitude: +(lastSent.latitude + 0.00003).toFixed(6),
      confidence: Math.min(0.99, +(lastSent.confidence + 0.03).toFixed(2))
    });
    Store.addEvent(ev).then(r => toast(r.merged ? "Same pothole, merged into " + r.id : "Saved as " + r.id));
  }

  function exportCsv() {
    const cols = ["id", "road", "latitude", "longitude", "severity", "confidence", "status", "detections", "first_seen", "last_seen"];
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    const lines = [cols.join(",")].concat(visible().map(p => cols.map(c => q(p[c])).join(",")));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = "potholes.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  $("q").addEventListener("input", render);
  $("fSev").addEventListener("change", render);
  $("sort").addEventListener("change", render);
  $("simNew").addEventListener("click", newReport);
  $("simDup").addEventListener("click", redetect);
  $("csv").addEventListener("click", exportCsv);
  $("reset").addEventListener("click", async () => {
    selected = null; lastSent = null; fresh.clear(); known = null; lastSig = "";
    await Store.reset();
    toast("Demo data reset");
  });

  // the store polls every few seconds; only redraw when something actually changed
  let lastSig = "";
  Store.onChange(() => {
    const sig = JSON.stringify(Store.all());
    if (sig !== lastSig) { lastSig = sig; render(); }
  });
  Store.init();
  setInterval(render, 60000);   // keeps the "x min ago" labels fresh
})();
