"""
SmartHole backend (prototype).

Run:   python server.py
Open:  http://127.0.0.1:5000/            driver app
       http://127.0.0.1:5000/dashboard.html   municipality dashboard

The rover (or simulate_rover.py) sends detections with POST /api/potholes.
The dashboard changes status with PATCH /api/potholes/<id>.
"""
import json
import math
import os
import sqlite3
from datetime import datetime, timedelta, timezone

from functools import wraps

from flask import Flask, jsonify, redirect, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE, "potholes.db")
IST = timezone(timedelta(hours=5, minutes=30))

STATUSES = ["reported", "confirmed", "under_repair", "rectified"]
SEVERITIES = ["minor", "moderate", "severe"]
SAME_POTHOLE_M = 15      # detections closer than this are treated as one pothole

app = Flask(__name__, static_folder=None)
app.secret_key = "smarthole-demo-secret"      # needed for sessions, change for anything real

# demo accounts for the municipality side
USERS = {
    "officer1": generate_password_hash("pothole123"),
    "admin": generate_password_hash("admin123"),
}
ROVER_KEY = "rover-demo-key"    # the rover sends this in the X-Rover-Key header


def login_required(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        if not session.get("user"):
            return jsonify(error="login required"), 401
        return f(*args, **kwargs)
    return wrapper


# ---------- database ----------
def db():
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    return con


def init_db(reseed=False):
    con = db()
    if reseed:
        con.execute("DROP TABLE IF EXISTS potholes")
    con.execute("""
        CREATE TABLE IF NOT EXISTS potholes (
            id TEXT PRIMARY KEY,
            latitude REAL NOT NULL,
            longitude REAL NOT NULL,
            road TEXT,
            severity TEXT NOT NULL,
            confidence REAL,
            imu_confirmed INTEGER,
            imu_peak_g REAL,
            status TEXT NOT NULL,
            detections INTEGER NOT NULL,
            first_seen TEXT NOT NULL,
            last_seen TEXT NOT NULL,
            history TEXT NOT NULL
        )""")
    if con.execute("SELECT COUNT(*) FROM potholes").fetchone()[0] == 0:
        with open(os.path.join(BASE, "seed.json")) as f:
            for p in json.load(f):
                con.execute(
                    "INSERT INTO potholes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (p["id"], p["latitude"], p["longitude"], p["road"], p["severity"],
                     p["confidence"], int(p["imu_confirmed"]), p["imu_peak_g"], p["status"],
                     p["detections"], p["first_seen"], p["last_seen"], json.dumps(p["history"])))
    con.commit()
    con.close()


def row_to_dict(r):
    d = dict(r)
    d["imu_confirmed"] = bool(d["imu_confirmed"])
    d["history"] = json.loads(d["history"])
    return d


def distance_m(lat1, lon1, lat2, lon2):
    """haversine distance in metres"""
    R = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def now_iso():
    return datetime.now(IST).isoformat(timespec="seconds")


# ---------- API ----------
@app.get("/api/potholes")
def list_potholes():
    status = request.args.get("status")
    severity = request.args.get("severity")
    road = request.args.get("road")
    if status and status not in STATUSES:
        return jsonify(error="status must be one of " + ", ".join(STATUSES)), 400
    if severity and severity not in SEVERITIES:
        return jsonify(error="severity must be one of " + ", ".join(SEVERITIES)), 400
    clauses, params = [], []
    if status:
        clauses.append("status = ?")
        params.append(status)
    if severity:
        clauses.append("severity = ?")
        params.append(severity)
    if road:
        clauses.append("road LIKE ?")
        params.append(f"%{road}%")
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    con = db()
    rows = con.execute(f"SELECT * FROM potholes{where} ORDER BY id", params).fetchall()
    con.close()
    return jsonify([row_to_dict(r) for r in rows])


@app.get("/api/stats")
def stats():
    con = db()
    total = con.execute("SELECT COUNT(*) FROM potholes").fetchone()[0]
    total_detections = con.execute("SELECT COALESCE(SUM(detections), 0) FROM potholes").fetchone()[0]
    by_status = {s: 0 for s in STATUSES}
    for status, n in con.execute("SELECT status, COUNT(*) FROM potholes GROUP BY status"):
        by_status[status] = n
    by_severity = {s: 0 for s in SEVERITIES}
    for severity, n in con.execute("SELECT severity, COUNT(*) FROM potholes GROUP BY severity"):
        by_severity[severity] = n
    by_road = {road: n for road, n in con.execute("SELECT road, COUNT(*) FROM potholes GROUP BY road")}
    con.close()
    return jsonify(
        total=total,
        open=total - by_status["rectified"],
        total_detections=total_detections,
        by_status=by_status,
        by_severity=by_severity,
        by_road=by_road,
    )


@app.post("/api/potholes")
def add_pothole():
    # the rover uses its key, the dashboard's test button uses the login
    if request.headers.get("X-Rover-Key") != ROVER_KEY and not session.get("user"):
        return jsonify(error="missing or wrong rover key"), 401
    ev = request.get_json(silent=True) or {}

    # the project doc says: never save a pothole with a fake coordinate
    if ev.get("gps_valid") is False:
        return jsonify(error="no valid GPS fix, keep the record on the rover and retry"), 422
    try:
        lat, lon = float(ev["latitude"]), float(ev["longitude"])
    except (KeyError, TypeError, ValueError):
        return jsonify(error="latitude and longitude are required numbers"), 400
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return jsonify(error="coordinates out of range"), 400

    severity = ev.get("severity", "minor")
    if severity not in SEVERITIES:
        return jsonify(error="severity must be one of " + ", ".join(SEVERITIES)), 400
    confidence = float(ev.get("confidence", 0))
    ts = ev.get("timestamp") or now_iso()

    con = db()
    open_rows = con.execute("SELECT * FROM potholes WHERE status != 'rectified'").fetchall()
    for r in open_rows:
        if distance_m(lat, lon, r["latitude"], r["longitude"]) <= SAME_POTHOLE_M:
            sev = severity if SEVERITIES.index(severity) > SEVERITIES.index(r["severity"]) else r["severity"]
            con.execute(
                "UPDATE potholes SET detections = detections + 1, last_seen = ?, "
                "confidence = MAX(confidence, ?), severity = ? WHERE id = ?",
                (ts, confidence, sev, r["id"]))
            con.commit()
            con.close()
            return jsonify(merged=True, id=r["id"]), 200

    n = con.execute("SELECT COALESCE(MAX(CAST(SUBSTR(id, 4) AS INTEGER)), 0) FROM potholes").fetchone()[0] + 1
    new_id = "PH-%03d" % n
    history = [{"status": "reported", "at": ts, "by": ev.get("rover_id", "rover-01")}]
    con.execute(
        "INSERT INTO potholes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (new_id, lat, lon, ev.get("road", "Unnamed road"), severity, confidence,
         int(bool(ev.get("imu_confirmed", False))), float(ev.get("imu_peak_g", 0)),
         "reported", 1, ts, ts, json.dumps(history)))
    con.commit()
    con.close()
    return jsonify(merged=False, id=new_id), 201


@app.patch("/api/potholes/<pid>")
@login_required
def update_status(pid):
    body = request.get_json(silent=True) or {}
    status = body.get("status")
    if status not in STATUSES:
        return jsonify(error="status must be one of " + ", ".join(STATUSES)), 400
    con = db()
    r = con.execute("SELECT * FROM potholes WHERE id = ?", (pid,)).fetchone()
    if r is None:
        con.close()
        return jsonify(error="no such pothole"), 404
    if r["status"] != status:
        history = json.loads(r["history"])
        history.append({"status": status, "at": now_iso(), "by": session["user"]})
        con.execute("UPDATE potholes SET status = ?, history = ? WHERE id = ?",
                    (status, json.dumps(history), pid))
        con.commit()
    r = con.execute("SELECT * FROM potholes WHERE id = ?", (pid,)).fetchone()
    con.close()
    return jsonify(row_to_dict(r))


@app.post("/api/reset")
@login_required
def reset():
    init_db(reseed=True)
    return jsonify(ok=True)


# ---------- pages ----------
@app.get("/")
def driver_page():
    return send_from_directory(BASE, "index.html")


@app.get("/dashboard.html")
def dashboard_page():
    if not session.get("user"):
        return redirect("/login")
    return send_from_directory(BASE, "dashboard.html")


@app.get("/login")
def login_page():
    return send_from_directory(BASE, "login.html")


@app.post("/login")
def login():
    name = request.form.get("username", "").strip()
    pw = request.form.get("password", "")
    if name in USERS and check_password_hash(USERS[name], pw):
        session["user"] = name
        return redirect("/dashboard.html")
    return redirect("/login?error=1")


@app.get("/logout")
def logout():
    session.clear()
    return redirect("/login")


@app.get("/css/<path:name>")
def css(name):
    return send_from_directory(os.path.join(BASE, "css"), name)


@app.get("/js/<path:name>")
def js(name):
    return send_from_directory(os.path.join(BASE, "js"), name)


if __name__ == "__main__":
    init_db()
    # host 0.0.0.0 so a phone on the same wifi can open http://<laptop-ip>:5000
    app.run(host="0.0.0.0", port=5000, debug=True)
