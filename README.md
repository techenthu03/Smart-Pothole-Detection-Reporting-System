# SmartHole web app (Review 3 prototype)

Two pages and a small backend.

- `index.html`      driver app: map, nearby potholes, distance + warning
- `dashboard.html`  municipality dashboard: list, map, status updates
- `server.py`       Flask + SQLite, the API both pages talk to
- `simulate_rover.py` pretends to be the rover until the hardware is ready

All pothole data in this version is dummy data around the Vandalur-Kelambakkam
road (coordinates are approximate). Nothing here comes from a real sensor yet.

## Run it

Easiest, no install: double-click `index.html` or `dashboard.html`.
It uses the dummy data in `js/seed.js` and keeps changes in the browser.
Needs internet for the map (Leaflet + OpenStreetMap tiles).

To run using demo data:
Live demo (dummy data, no backend): #For collaborators to easily locate the two dummy dashboards
Driver app: https://techenthu03.github.io/Smart-Pothole-Detection-Reporting-System/
Dashboard: https://techenthu03.github.io/Smart-Pothole-Detection-Reporting-System/dashboard.html

To run locally (with live server):
With the backend (shows the real flow):

    pip install flask
    python server.py

Then open http://127.0.0.1:5000/ and http://127.0.0.1:5000/dashboard.html
In a second terminal:  `python simulate_rover.py`
The new potholes show up on the dashboard and the driver map within a few seconds.

## Data format the rover has to send (POST /api/potholes)

    {
      "latitude": 12.8412, "longitude": 80.1522,
      "severity": "moderate",        // minor | moderate | severe
      "confidence": 0.84,            // YOLO confidence
      "imu_confirmed": true,         // MPU6050 saw a jolt at the same time
      "imu_peak_g": 2.1,
      "gps_valid": true,             // false = server refuses it
      "road": "optional text", "rover_id": "rover-01"
    }

A report within 15 m of an open pothole is merged into it (detections +1).
Status flow: reported, confirmed, under_repair, rectified.

## Folder

    index.html  dashboard.html  server.py  simulate_rover.py  seed.json
    css/  base.css  driver.css  dashboard.css
    js/   geo.js  store.js  driver.js  dashboard.js  seed.js
hello
