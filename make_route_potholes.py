"""
PotholeWatch - create sample potholes ALONG the fastest route from A to B,
so the Safe Route page shows a different, safer route.

How to run (app must be running at http://127.0.0.1:5000):
    python make_route_potholes.py

It creates two files in the same folder:
    route_potholes.sql         -> run in Supabase SQL Editor
    remove_route_potholes.sql  -> run later to remove ONLY these potholes
"""
import math
import random
import datetime as dt

import requests

APP = "http://127.0.0.1:5000"
START_NAME = "Kengeri Metro Station"
END_NAME = "Rajarajeshwari Nagar Metro Station Parking"
# If a name is not found, put its coordinates here as (latitude, longitude):
START_COORDS = None
END_COORDS = None
NUM_POTHOLES = 25          # potholes placed on the route
KEEP_AWAY_ENDS = 0.15      # skip first/last 15% of the route (app ignores potholes near A/B)

PHOTOS = ["pothole_4533daba_20261021_215450.jpg", "pothole_49106d0b_20261022_001044.jpg",
          "pothole_501427c9_20261022_003955.jpg", "pothole_0d03e5a2_20261022_012044.jpg"]

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NOW = dt.datetime.now(IST) - dt.timedelta(hours=1)
START_DATE = NOW - dt.timedelta(days=55)
random.seed(77)


def search(name):
    """Try the full name first, then shorter versions of it."""
    words = name.split()
    tries = [" ".join(words[:n]) for n in range(len(words), 1, -1)]
    for query in tries:
        r = requests.get(f"{APP}/api/geocode/search", params={"q": query}, timeout=30)
        r.raise_for_status()
        results = r.json()
        if results:
            p = results[0]
            print(f"  {name}\n    searched '{query}' -> {p.get('name')} ({p['lat']:.5f}, {p['lon']:.5f})")
            return [p["lat"], p["lon"]]
    raise SystemExit(f"Place not found: {name}\n"
                     f"Fix: set START_COORDS / END_COORDS at the top of this file and run again.")


def haversine(a, b):
    R = 6371000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    x = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.atan2(math.sqrt(x), math.sqrt(1 - x))


def point_at(geometry, cum, target):
    """Point on the route line at distance `target` metres from the start."""
    for i in range(1, len(geometry)):
        if cum[i] >= target:
            seg = cum[i] - cum[i - 1] or 1
            t = (target - cum[i - 1]) / seg
            a, b = geometry[i - 1], geometry[i]
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    return geometry[-1]


def priority(n, sev):
    if n >= 10 or (sev == "Severe" and n >= 5):
        return "High"
    if n >= 4 or (sev == "Moderate" and n >= 3):
        return "Medium"
    return "Low"


def confidence(sev):
    lo, hi = {"Minor": (0.31, 0.54), "Moderate": (0.45, 0.82), "Severe": (0.58, 0.93)}[sev]
    return round(random.uniform(lo, hi), 2)


def area_name(lat, lon):
    try:
        r = requests.get(f"{APP}/api/geocode/reverse", params={"lat": lat, "lon": lon}, timeout=30)
        if r.ok:
            d = r.json()
            return d.get("area") or "Mysore Road", d.get("region") or "Karnataka"
    except requests.RequestException:
        pass
    return "Mysore Road", "Karnataka"


def q(v):
    if v is None:
        return "null"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


def main():
    print("1. Finding places...")
    start = list(START_COORDS) if START_COORDS else search(START_NAME)
    end = list(END_COORDS) if END_COORDS else search(END_NAME)

    print("2. Getting the fastest route from the app...")
    r = requests.post(f"{APP}/api/route", json={"start": start, "end": end}, timeout=60)
    r.raise_for_status()
    fastest = r.json()["routes"][0]
    geom = fastest["geometry"]                      # [[lat, lon], ...]
    cum = [0.0]
    for i in range(1, len(geom)):
        cum.append(cum[-1] + haversine(geom[i - 1], geom[i]))
    total = cum[-1]
    print(f"   Route length: {total / 1000:.2f} km, {len(geom)} points")

    print("3. Placing potholes on the route and looking up area names...")
    a, b = total * KEEP_AWAY_ENDS, total * (1 - KEEP_AWAY_ENDS)
    step = (b - a) / (NUM_POTHOLES - 1)
    rows = []
    for k in range(NUM_POTHOLES):
        d = a + k * step + random.uniform(-0.25, 0.25) * step
        lat, lon = point_at(geom, cum, d)
        area, region = area_name(lat, lon)
        sev = random.choices(["Minor", "Moderate", "Severe"], [20, 45, 35])[0]
        n = random.choice([1, 2, 2, 3, 3, 4, 5, 6, 7, 9, 11, 14])
        status = random.choices(["Reported", "In Progress"], [70, 30])[0]
        created = START_DATE + (NOW - START_DATE) * (1 - random.random() ** 1.5)
        created = created.replace(hour=random.choice([8, 9, 10, 18, 19, 20]),
                                  minute=random.randint(0, 59), second=random.randint(0, 59), microsecond=0)
        created = min(created, NOW - dt.timedelta(days=1))
        updated = created + (NOW - created) * random.uniform(0.2, 0.9) if n > 1 else created
        updated = updated.replace(microsecond=0)
        status_at = None
        if status == "In Progress":
            status_at = (updated + (NOW - updated) * random.uniform(0.2, 0.8)).replace(microsecond=0)
            updated = status_at
        rows.append({
            "id": "PW-%06X" % random.randint(0, 0xFFFFFF),
            "created_at": created.isoformat(), "updated_at": updated.isoformat(),
            "area": area, "region": region,
            "latitude": round(lat, 6), "longitude": round(lon, 6),
            "confidence": confidence(sev), "severity": sev, "priority": priority(n, sev),
            "report_count": n, "source": random.choice(["camera", "camera", "upload"]),
            "image_path": random.choice(PHOTOS), "status": status,
            "status_updated_at": status_at.isoformat() if status_at else None,
            "after_image_path": None, "repaired_at": None,
        })
        print(f"   {k + 1:2d}. {area:<22} {sev:<9} {n:2d} reports  {status}")

    cols = list(rows[0].keys())
    values = ",\n".join("(" + ", ".join(q(r[c]) for c in cols) + ")" for r in rows)
    with open("route_potholes.sql", "w", encoding="utf-8") as f:
        f.write(f"-- {NUM_POTHOLES} sample potholes on the fastest route: {START_NAME} -> {END_NAME}\n")
        f.write("insert into public.potholes (" + ", ".join(cols) + ") values\n" + values + "\non conflict (id) do nothing;\n")
    with open("remove_route_potholes.sql", "w", encoding="utf-8") as f:
        ids = ", ".join(q(r["id"]) for r in rows)
        f.write(f"-- Removes ONLY the route sample potholes\ndelete from public.potholes where id in ({ids});\n")
    print("\nDone. Created route_potholes.sql and remove_route_potholes.sql")


if __name__ == "__main__":
    main()