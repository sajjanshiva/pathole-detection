# PotholeWatch

AI pothole detection and road health monitoring for Bengaluru.

Citizens photograph potholes with a phone camera or upload a photo. A YOLOv8 model checks the photo, repeat reports of the same pothole are merged, and every area gets a road health score. The city admin tracks each pothole from **Reported** to **In Progress** to **Repaired**, with before and after photos. A safe route planner compares the fastest route with one that avoids reported potholes.

---

## Contents

1. [Features](#features)
2. [Project structure](#project-structure)
3. [Setup](#setup)
4. [Running the app](#running-the-app)
5. [How it works](#how-it-works)
6. [API reference](#api-reference)
7. [Troubleshooting](#troubleshooting)

---

## Features

### Citizen side (no login)

| Page | What it does |
|---|---|
| **Dashboard** | Overall road health gauge (0–100), counts of open, high-priority and repaired potholes, severity and repair-progress bars, most affected areas, a density heatmap, latest reports, and recently repaired potholes with before/after photos. Refreshes itself every 30 seconds. |
| **Report pothole** | **Camera:** start/stop, front/back flip, *Manual* (capture → review → Retake or Check and report) or *Auto* (checks a frame every 3 s). Shows live GPS with accuracy and area name, plus session counts and a strip of potholes saved this session. **Upload photo:** drag and drop or choose a photo, then set its location by searching a place name, tapping the map, or using your GPS. Drag the pin to the exact spot. |
| **All reports** | Every pothole, with search, filters (status, severity, priority, area), sortable columns and 10 rows per page. Tap a row for details. |
| **Areas** | Road health for each area, with counts of Critical/Fair/Good areas, search, a health filter and sorting. Open an area to see its potholes on a map and in a list. |
| **Map** | Full-screen heatmap and pins colored by priority, with repaired potholes shown with a check mark. Toggle heatmap, pins and repaired potholes, use **Center on me**, and **Fit all potholes**. |
| **Safe route** | Pick a start and destination by search or by tapping the map. Shows the fastest route and a safer route with time, distance, pothole counts and road health. |
| **About** | How detection, severity, merging, priority, the health score, repair status and routing work. |

**Pothole details** (from any list, popup or card) show the photo (before and after once repaired), severity, priority, report count, AI confidence, dates, a repair timeline, a small map, and an *Open in Google Maps* link.

### Admin side (`/admin`, login required)

- **Overview:** counts by status, a *Needs attention* list (open potholes, highest priority first), and areas ranked by road health.
- **Manage potholes:** the same filters as *All reports*, plus **Update status** on every row. Marking a pothole **Repaired** requires an *after* photo.
- One admin account set in `.env`. There is no signup and no password reset.

### General

- Dark and light themes with a toggle that remembers your choice.
- Responsive layout: a sidebar on laptops, and a bottom navigation bar with a **More** sheet on phones. Tables turn into cards on small screens.
- Animations respect the device's *reduce motion* setting.

---

## Project structure

```
.
├── backend/
│   ├── app.py            Flask app: pages, public API, admin API
│   ├── db.py             Storage (Supabase or local JSON), merge, duplicate-count
│   │                     protection, priority, health score, dashboard/area stats
│   ├── detection.py      YOLOv8 model loading, inference, severity
│   └── geo.py            Place search, area names (cached), safe route planner
├── data/
│   └── incidents.json    Local database used when Supabase is not set up
├── models/               Put your trained model here (best.pt)  ← not in the zip
├── static/
│   ├── css/
│   │   ├── base.css      Colors, themes, typography, shared components
│   │   └── pages.css     Layout and page styles
│   └── js/
│       ├── main.js       Citizen app entry point
│       ├── admin.js      Admin app
│       ├── login.js      Admin login
│       ├── core/         api, gps, maps, modal, place search, router, store, table, ui
│       └── pages/        dashboard, report, reports, areas, mapview, route
├── supabase/
│   └── schema.sql        Run once in a new Supabase project
├── templates/
│   ├── index.html        Citizen app
│   ├── admin.html        Admin app
│   ├── login.html        Admin login
│   └── partials/         Shared <head> and icon set
├── uploads/              Pothole and repair photos (created automatically)
├── .env.example          Copy to .env and fill in
├── create_zip.py         Makes a clean zip to share
└── requirements.txt
```

---

## Setup

### 1. Python environment

Use Python 3.10 or newer.

```bash
python -m venv venv

# Windows (PowerShell)
venv\Scripts\Activate.ps1
# Windows (CMD)
venv\Scripts\activate.bat
# macOS / Linux
source venv/bin/activate

pip install -r requirements.txt
```

### 2. Model

Copy your trained YOLOv8 model into `models/`:

```
models/best.pt
```

The app looks for `best.pt`, then `pothole_model.pt`, then any other `.pt` file in `models/`. Without a model, the app still opens, but reports return *"The AI model is not loaded"*.

### 3. Settings (`.env`)

Copy `.env.example` to `.env` and fill it in:

| Setting | What to put |
|---|---|
| `ADMIN_USERNAME` | Admin login name, e.g. `admin` |
| `ADMIN_PASSWORD` | Admin password. If empty, admin login is turned off. |
| `SECRET_KEY` | Any long random text. Keeps the admin logged in across server restarts. |
| `SUPABASE_URL` | Your Supabase project URL. Leave empty to use local storage. |
| `SUPABASE_KEY` | Your Supabase **service_role** key. Leave empty to use local storage. |
| `ORS_API_KEY` | Free OpenRouteService key for the safe route planner (optional). |
| `GEOCODE_COUNTRY` | Country for place search, `in` by default. Leave empty for worldwide. |
| `DUPLICATE_COOLDOWN_MINUTES` | How long before the same device can add to one pothole's count again. Default `10`. |
| `PORT`, `DEBUG` | Server port (default `5000`) and debug mode (`1` = on). |

To make a random `SECRET_KEY`:

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

**Never share `.env`.** It contains your keys and admin password.

### 4. Database

You can use either option. The app decides from `.env`.

**Option A: Supabase (recommended)**

1. Create a **new** project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, then **New query**. Paste all of `supabase/schema.sql` and click **Run**.
3. Open your project's API settings and copy:
   - the **Project URL** into `SUPABASE_URL`
   - the **service_role** key into `SUPABASE_KEY`
4. Restart the server. The sidebar should say *AI ready, Supabase connected*.

The table has Row Level Security turned on with no public policies. Only the Flask backend, using the service_role key, can read or write it. The service_role key is safe in `.env` because it never reaches the browser. Never paste it into frontend code.

**Option B: Local storage (no setup)**

Leave `SUPABASE_URL` and `SUPABASE_KEY` empty. Potholes are saved in `data/incidents.json`. This is handy as an offline backup.

> Photos are stored in the local `uploads/` folder in both modes. The database stores only the file names, so keep the `uploads/` folder together with the data.

### 5. Safe route key (optional but recommended)

1. Sign up for free at [openrouteservice.org](https://openrouteservice.org). No card is needed.
2. Create a key in the dashboard and put it in `ORS_API_KEY`.

With a key, the planner asks for a route that **avoids** the zones around open Severe and Moderate potholes. Without a key, it uses the public OSRM server, which only offers alternative routes and can't steer around potholes, so the "safer" option is less likely to appear.

---

## Running the app

```bash
cd backend
python app.py
```

| Open | For |
|---|---|
| <http://localhost:5000> | Citizen app |
| <http://localhost:5000/admin> | Admin login (also linked as **Admin** in the footer and in the phone **More** menu) |

**Camera and GPS need a secure page.** They work on `http://localhost` on the laptop running the server. On a phone, the browser only allows them over **https**, so opening the laptop's IP address over plain http won't give camera access. Photo upload with map or search location works in either case.

**Internet is needed for** map tiles, fonts, place search, area names and routing. Detection itself runs on your laptop.

---

## How it works

### Detection and severity

- Photos are checked by YOLOv8. A detection needs at least **25%** confidence.
- Severity comes from how much of the photo the largest pothole box covers, or from the confidence:

| Severity | Rule |
|---|---|
| Severe | box ≥ 7% of the frame, or confidence ≥ 85% |
| Moderate | box ≥ 2.5% of the frame, or confidence ≥ 55% |
| Minor | anything smaller |

- The saved photo has the detection boxes drawn on it.
- Camera frames are resized to 640 px wide before sending. Uploaded photos are resized to 1280 px on their longest side.

### Merging repeat reports (10 m)

- A report within **10 metres** of an **open** pothole counts as the same pothole.
  - Its report count goes up by 1.
  - Severity and confidence keep the higher value.
  - Priority is recalculated.
  - **The first photo is kept.** Photos from repeat reports are not saved.
- Repaired potholes are not matched. A new report at a repaired spot creates a new pothole, because the road broke again.

### Duplicate-count protection

- Each browser gets a random device ID, stored in its local storage.
- The same device can add to one pothole's report count **once every 10 minutes** (`DUPLICATE_COOLDOWN_MINUTES`).
- A different device still counts. This stops one person, or auto-scan mode, from pushing a pothole to High priority.

The cooldown is kept in server memory, so it resets when the server restarts.

### Priority

| Priority | Rule |
|---|---|
| High | 10+ reports, or Severe with 5+ reports |
| Medium | 4+ reports, or Moderate with 3+ reports |
| Low | everything else |

### Area road health (0–100)

- Each **open** pothole adds damage:
  - Severe 2.4, Moderate 1.2, Minor 0.5.
  - Multiplied by a report factor: `1 + log10(reports) × 0.45`.
- `score = 100 / (1 + total damage / 140)`.
- **Repaired potholes don't count**, so an area's score goes up after repairs.
- The overall score on the dashboard is the average of all area scores.

| Status | Score |
|---|---|
| Good | 80–100 |
| Fair | 50–79 |
| Critical | below 50 |

**Areas** are named from the pothole's location using OpenStreetMap, using the suburb or neighbourhood, for example *Koramangala*. Names are cached in `data/geocode_cache.json`. If no name is found, the area is shown as *Unknown area*.

### Repair status

- **Reported** → **In Progress** → **Repaired**.
- Marking a pothole Repaired requires an after photo, and the repair date is recorded.
- Moving a pothole back to Reported or In Progress clears its after photo and repair date.
- Everyone can see before and after photos in:
  - map popups,
  - pothole details,
  - the dashboard's *Recently repaired* section.

### Safe route

1. The fastest route is requested.
2. Open potholes within **25 m** of the route are counted.
3. With an ORS key, a second route is requested that avoids small zones around open Severe and Moderate potholes on the fastest route. If no road exists around them, the planner retries avoiding Severe potholes only.
4. Without a key, OSRM alternative routes are compared, and the one with the least pothole damage is chosen.
5. A safer route is shown only if it really has less pothole damage. Otherwise the app explains why only one route is shown.

**Route road health** uses the same severity weights and report factor as the area score, divided by route length in km: `score = 100 / (1 + damage per km / 5.5)`. Without dividing by length, every route would score around 95–100 and the comparison would mean nothing. About 1 severe pothole per km gives a score of roughly 70.

---

## API reference

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | Model, storage and routing status |
| POST | `/api/detect` | JSON: `image` (base64 JPEG), `latitude`, `longitude`, `area`, `region`, `device_id`, `source` (`camera` or `upload`) |
| GET | `/api/incidents` | All potholes, newest first |
| GET | `/api/stats` | Dashboard numbers |
| GET | `/api/areas` | Area-wise summary |
| GET | `/api/geocode/search?q=` | Place search (Nominatim, 1 request/second, cached) |
| GET | `/api/geocode/reverse?lat=&lon=` | Area name for a point (cached) |
| POST | `/api/route` | JSON: `start: [lat, lon]`, `end: [lat, lon]` (max 100 km) |
| POST | `/api/admin/login` | JSON: `username`, `password` |
| POST | `/api/admin/logout` | |
| GET | `/api/admin/me` | Whether the session is an admin |
| POST | `/api/admin/incidents/<id>/status` | Admin only. Form data: `status`, and `after_image` (file) when the status is Repaired |

---

## Troubleshooting

| Problem | Fix |
|---|---|
| *The AI model is not loaded* | Put `best.pt` in `models/` and restart the server. |
| Camera or location doesn't start on a phone | The phone browser needs https. Use photo upload with map or search location instead. |
| Camera permission denied | Allow the camera for the site in the browser's address bar or settings, then reload. |
| Maps are grey | Map tiles need internet. Check the connection. |
| *Could not connect to Supabase* | Check `SUPABASE_URL` and `SUPABASE_KEY`, and that `schema.sql` was run. To work offline, empty both keys to use local storage. |
| Admin login says it's turned off | Set `ADMIN_PASSWORD` in `.env` and restart. |
| Logged out after every restart | Set `SECRET_KEY` in `.env`. |
| No safer route appears | Add an `ORS_API_KEY`. Also check that there are open Severe or Moderate potholes on the fastest route. |
| Place search finds nothing | Try a nearby landmark or a larger area name, or tap the map instead. |
| A report says *Already counted from this device* | That device reported the same pothole in the last 10 minutes. This is intended. |

To share the project without the model, uploads or `.env`, run `python create_zip.py`.
