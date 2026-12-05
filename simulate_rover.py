"""
Stand-in for the rover while the hardware isn't ready.
Sends pothole detections to the server in the same format the real
Raspberry Pi + ESP32 code will use later.

    python simulate_rover.py                 # sends a few reports
    python simulate_rover.py --url http://192.168.1.5:5000
"""
import argparse
import json
import random
import time
import urllib.error
import urllib.request

SPOTS = [
    (12.8332, 80.1650, "Vandalur-Kelambakkam Rd"),
    (12.8731, 80.0952, "Vandalur-Kelambakkam Rd"),
    (12.8412, 80.0575, "GST Road, Guduvancheri"),
    (12.7869, 80.2201, "Kelambakkam Bus Stand Rd"),
    (12.8625, 80.0702, "Urapakkam Main Rd"),
]


def send(url, event):
    req = urllib.request.Request(
        url + "/api/potholes",
        data=json.dumps(event).encode(),
        headers={"Content-Type": "application/json", "X-Rover-Key": "rover-demo-key"},
        method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def make_event(lat, lon, road):
    severity = random.choice(["minor", "moderate", "moderate", "severe"])
    return {
        "rover_id": "rover-01",
        "latitude": round(lat + random.uniform(-0.0003, 0.0003), 6),
        "longitude": round(lon + random.uniform(-0.0003, 0.0003), 6),
        "road": road,
        "severity": severity,
        "confidence": round(random.uniform(0.62, 0.95), 2),
        "imu_confirmed": True,
        "imu_peak_g": round(random.uniform(1.2, 2.8), 2),
        "gps_valid": True,
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:5000")
    ap.add_argument("--count", type=int, default=3)
    args = ap.parse_args()

    for lat, lon, road in random.sample(SPOTS, args.count):
        ev = make_event(lat, lon, road)
        print("sending", ev["severity"], ev["latitude"], ev["longitude"])
        print("  ->", send(args.url, ev))
        time.sleep(1)

        # same pothole seen again a few metres later: the server should merge it
        again = dict(ev, latitude=round(ev["latitude"] + 0.00003, 6))
        print("  again ->", send(args.url, again))
        time.sleep(1)

    # a detection without a GPS fix must be rejected
    print("no gps fix ->", send(args.url, dict(make_event(*SPOTS[0]), gps_valid=False)))
