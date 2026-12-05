// Driver companion app.
// Shows the road ahead, measures the distance to open potholes in front of the
// vehicle and raises a warning. Position comes from the demo route or phone GPS.
(() => {
  const $ = id => document.getElementById(id);

  if (typeof L === "undefined") {
    $("note").textContent = "The map library did not load. Leaflet and the map tiles need an internet connection.";
    return;
  }

  // a stretch of the Vandalur-Kelambakkam road near campus (approximate coordinates)
  const ROUTE = [
    [12.8462, 80.1425], [12.8445, 80.1462], [12.8428, 80.1493],
    [12.8412, 80.1522], [12.8398, 80.1553]
  ].map(([lat, lon]) => ({ lat, lon }));

  const DEMO_KMH = 30;
  const WARN_AT = { severe: 250, moderate: 180, minor: 120 };  // metres
  const DANGER_AT = 60;
  const LOOK_AHEAD = 600;
  const CONE = 50;   // a pothole counts as "ahead" if it is within 50 degrees of our heading

  const segLen = ROUTE.slice(0, -1).map((p, i) => Geo.dist(p, ROUTE[i + 1]));
  const routeLen = segLen.reduce((a, b) => a + b, 0);

  function pointAt(d) {
    let left = d;
    for (let i = 0; i < segLen.length; i++) {
      if (left <= segLen[i] || i === segLen.length - 1) {
        const t = Math.min(left / segLen[i], 1);
        const a = ROUTE[i], b = ROUTE[i + 1];
        return {
          lat: a.lat + (b.lat - a.lat) * t,
          lon: a.lon + (b.lon - a.lon) * t,
          heading: Geo.bearing(a, b)
        };
      }
      left -= segLen[i];
    }
  }

  // ---- map ----
  const map = L.map("map").setView([ROUTE[0].lat, ROUTE[0].lon], 16);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);
  L.polyline(ROUTE.map(p => [p.lat, p.lon]), {
    color: "#1f4e8c", weight: 5, opacity: 0.45, dashArray: "2 9"
  }).addTo(map);
  map.fitBounds(ROUTE.map(p => [p.lat, p.lon]), { padding: [60, 60] });

  const potholeLayer = L.layerGroup().addTo(map);
  const carIcon = L.divIcon({
    className: "car",
    html: '<svg viewBox="0 0 26 26"><path d="M13 2 L22 23 L13 18 L4 23 Z" fill="#1f4e8c" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>',
    iconSize: [26, 26], iconAnchor: [13, 13]
  });
  let car = null;

  // ---- state ----
  let v = { lat: ROUTE[0].lat, lon: ROUTE[0].lon, heading: pointAt(0).heading, speed: 0 };
  let mode = "idle";        // idle | demo | gps
  let running = false;
  let s = 0;                // metres along the demo route
  let trip = 0;
  let lastLevel = "clear";
  let sig = "";

  function placeCar() {
    if (!car) car = L.marker([v.lat, v.lon], { icon: carIcon, zIndexOffset: 1000 }).addTo(map);
    car.setLatLng([v.lat, v.lon]);
    const svg = car.getElement() && car.getElement().querySelector("svg");
    if (svg && v.heading != null) svg.style.transform = "rotate(" + v.heading + "deg)";
  }

  function drawPotholes() {
    const now = Store.all();
    const newSig = now.map(p => p.id + p.status + p.severity + p.detections).join("|");
    if (newSig === sig) return;          // don't redraw (and close popups) if nothing changed
    sig = newSig;
    potholeLayer.clearLayers();
    now.forEach(p => {
      const done = p.status === "rectified";
      const size = { minor: 7, moderate: 9, severe: 11 }[p.severity];
      const m = L.circleMarker([p.latitude, p.longitude], {
        radius: done ? 5 : size, color: "#1e2227", weight: done ? 1 : 2,
        fillColor: done ? "#9aa3ac" : Store.SEV_COLOR[p.severity],
        fillOpacity: done ? 0.6 : 0.95
      });
      const box = document.createElement("div");
      const h = document.createElement("b");
      h.textContent = p.id + "  " + p.severity;
      const l1 = document.createElement("div");
      l1.textContent = p.road;
      const l2 = document.createElement("div");
      l2.textContent = Store.STATUS_LABEL[p.status] + ", seen " + p.detections + "x";
      box.append(h, l1, l2);
      m.bindPopup(box);
      potholeLayer.addLayer(m);
    });
  }

  // ---- alert logic ----
  function evaluate() {
    const here = { lat: v.lat, lon: v.lon };
    const ahead = [];
    let open = 0;
    Store.all().forEach(p => {
      if (p.status === "rectified") return;
      open++;
      const pos = { lat: p.latitude, lon: p.longitude };
      const d = Geo.dist(here, pos);
      if (d > LOOK_AHEAD) return;
      if (v.heading != null && Geo.angleDiff(Geo.bearing(here, pos), v.heading) > CONE) return;
      ahead.push({ p, d });
    });
    ahead.sort((a, b) => a.d - b.d);

    $("open").textContent = open;
    $("spd").textContent = Math.round(v.speed);
    $("trip").textContent = Math.round(trip);
    renderAlert(ahead[0]);
    renderList(ahead.slice(0, 5));
  }

  const WARN_TEXT = {
    severe: "Severe pothole ahead. Ease off now.",
    moderate: "Pothole ahead. Reduce speed.",
    minor: "Rough patch ahead."
  };
  const DANGER_TEXT = {
    severe: "Slow down. Severe pothole just ahead.",
    moderate: "Slow down. Pothole just ahead.",
    minor: "Rough patch just ahead."
  };

  function renderAlert(next) {
    const box = $("alert");
    let level = "clear";
    if (!next) {
      $("msg").textContent = mode === "idle"
        ? "Start the demo drive or switch on GPS."
        : "No open potholes within " + LOOK_AHEAD + " m ahead.";
      $("big").innerHTML = "--";
      $("what").textContent = "";
      $("gauge").style.width = "0";
    } else {
      const { p, d } = next;
      if (d <= DANGER_AT) level = "danger";
      else if (d <= WARN_AT[p.severity]) level = "warn";
      let text = level === "danger" ? DANGER_TEXT[p.severity]
               : level === "warn" ? WARN_TEXT[p.severity]
               : "Next pothole on your road.";
      if (p.status === "under_repair" && level !== "clear") text += " Repair work in progress.";
      $("msg").textContent = text;
      $("big").innerHTML = Math.round(d) + "<span>m</span>";
      $("what").textContent = p.severity + " pothole on " + p.road;
      $("gauge").style.width = Math.max(0, Math.min(1, (LOOK_AHEAD - d) / LOOK_AHEAD)) * 100 + "%";
    }
    box.dataset.level = level;
    if (level !== lastLevel && level !== "clear") alertCue(level);
    lastLevel = level;
  }

  function renderList(rows) {
    const ul = $("list");
    ul.replaceChildren();
    if (!rows.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "Nothing reported ahead.";
      ul.append(li);
      return;
    }
    rows.forEach(({ p, d }) => {
      const li = document.createElement("li");
      const road = document.createElement("div");
      road.className = "road";
      road.textContent = p.road;
      const dist = document.createElement("div");
      dist.className = "d";
      dist.textContent = Geo.fmtDist(d);
      const meta = document.createElement("div");
      const sev = document.createElement("span");
      sev.className = "sev " + p.severity;
      sev.textContent = p.severity;
      const tag = document.createElement("span");
      tag.className = "tag " + p.status;
      tag.textContent = Store.STATUS_LABEL[p.status];
      meta.append(sev, " ", tag);
      li.append(road, dist, meta);
      ul.append(li);
    });
  }

  // ---- beep / vibrate when the warning level goes up ----
  let audio = null;
  function alertCue(level) {
    if (navigator.vibrate) navigator.vibrate(level === "danger" ? [200, 100, 200] : 150);
    if (!$("sound").checked || !audio) return;
    const times = level === "danger" ? 2 : 1;
    for (let i = 0; i < times; i++) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = level === "danger" ? 880 : 620;
      g.gain.value = 0.15;
      o.connect(g); g.connect(audio.destination);
      const t = audio.currentTime + i * 0.25;
      o.start(t); o.stop(t + 0.15);
    }
  }
  $("sound").addEventListener("change", e => {
    if (e.target.checked && !audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audio = new AC();
    }
  });

  // ---- demo drive ----
  function setDriveLabel() {
    $("drive").textContent = mode === "demo" && running ? "Pause" :
      mode === "demo" && s > 0 && s < routeLen ? "Resume" : "Start demo drive";
  }

  function tick() {
    if (mode !== "demo" || !running) return;
    const dt = 0.1;
    const mps = DEMO_KMH / 3.6 * ($("fast").checked ? 4 : 1);
    s = Math.min(s + mps * dt, routeLen);
    const pt = pointAt(s);
    v = { lat: pt.lat, lon: pt.lon, heading: pt.heading, speed: DEMO_KMH };
    trip = s;
    if (s >= routeLen) {
      running = false;
      v.speed = 0;
      $("note").textContent = "End of the demo route. Press Restart to run it again.";
      setDriveLabel();
    }
    placeCar();
    map.panTo([v.lat, v.lon], { animate: false });
    evaluate();
  }
  setInterval(tick, 100);

  function stopGps() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    $("gps").textContent = "Use my GPS";
  }

  $("drive").addEventListener("click", () => {
    if (mode !== "demo") {
      stopGps();
      mode = "demo";
      s = 0; trip = 0;
    }
    running = !running;
    if (running && s >= routeLen) { s = 0; trip = 0; }
    $("note").textContent = running ? "Demo drive at " + DEMO_KMH + " km/h along the Vandalur-Kelambakkam road." : "";
    setDriveLabel();
  });

  $("restart").addEventListener("click", () => {
    stopGps();
    mode = "demo";
    s = 0; trip = 0; running = true;
    const pt = pointAt(0);
    v = { lat: pt.lat, lon: pt.lon, heading: pt.heading, speed: DEMO_KMH };
    lastLevel = "clear";
    map.fitBounds(ROUTE.map(p => [p.lat, p.lon]), { padding: [60, 60] });
    $("note").textContent = "";
    setDriveLabel();
  });

  // ---- real GPS (phone) ----
  let watchId = null;
  let lastFix = null;

  $("gps").addEventListener("click", () => {
    if (watchId !== null) { stopGps(); mode = "idle"; evaluate(); return; }
    if (!navigator.geolocation) {
      $("note").textContent = "This browser has no GPS support.";
      return;
    }
    running = false; setDriveLabel();
    mode = "gps"; lastFix = null; v.heading = null; v.speed = 0; trip = 0;
    $("gps").textContent = "Stop GPS";
    $("note").textContent = "Waiting for a GPS fix. The heading is known once you start moving.";
    let first = true;
    watchId = navigator.geolocation.watchPosition(pos => {
      const c = pos.coords, cur = { lat: c.latitude, lon: c.longitude };
      if (lastFix) {
        const moved = Geo.dist(lastFix, cur);
        if (moved >= 3) {
          v.heading = (c.heading != null && !isNaN(c.heading)) ? c.heading : Geo.bearing(lastFix, cur);
          trip += moved;
          lastFix = cur;
        }
      } else lastFix = cur;
      v.lat = cur.lat; v.lon = cur.lon;
      v.speed = c.speed != null ? c.speed * 3.6 : 0;
      placeCar();
      if (first) { map.setView([v.lat, v.lon], 17); first = false; $("note").textContent = ""; }
      else map.panTo([v.lat, v.lon]);
      evaluate();
    }, err => {
      $("note").textContent = "Could not get location: " + err.message + " (GPS needs https or localhost).";
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
  });

  // ---- start ----
  Store.onChange(() => {
    $("src").textContent = Store.mode() === "api" ? "live server" : "demo data";
    drawPotholes();
    evaluate();
  });
  placeCar();
  Store.init();
})();
