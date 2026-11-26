"""
geo.py — place search, area names, and the pothole-safe route planner.

  * Place search + reverse lookup: OpenStreetMap Nominatim (free, no key).
    Calls are throttled to 1 per second and area names are cached on disk.
  * Routing cascade:
    1. OpenRouteService when ORS_API_KEY is set (can avoid pothole zones).
    2. Valhalla (free, no key, native polygon avoidance).
    3. OSRM public demo server (last-resort generic fallback, no key).
"""

import os
import json
import math
import time
import logging
import threading

import requests

from db import damage_load, has_location, health_status, is_open

logger = logging.getLogger(__name__)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CACHE_FILE = os.path.join(BASE_DIR, 'data', 'geocode_cache.json')

USER_AGENT = os.environ.get('APP_USER_AGENT', 'PotholeWatch/3.0 (student road-safety project)')
NOMINATIM = 'https://nominatim.openstreetmap.org'
ORS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car/geojson'
VALHALLA_URL = os.environ.get('VALHALLA_URL', 'https://valhalla1.openstreetmap.de/route')
OSRM_URL = 'https://router.project-osrm.org/route/v1/driving'

ROUTE_HAZARD_RADIUS_M = 25.0      # pothole counts for a route if this close to it
AVOID_BOX_HALF_M = 25.0           # half-size of the square avoided around a pothole
ENDPOINT_CLEARANCE_M = 80.0       # never avoid potholes right at start/end
MAX_AVOID_ZONES = 60
MAX_DETOUR_RATIO = 1.6            # a safer route may take at most 60% longer than the fastest
REROUTE_HEALTH_BELOW = 80         # look for a detour only if route health is below this...
                                  # ...or the route has a Severe / High-priority pothole

_nominatim_lock = threading.Lock()
_last_call = 0.0
_cache_lock = threading.Lock()
_reverse_cache = None
_search_cache = {}


class GeoError(Exception):
    pass


# ── Nominatim helpers ─────────────────────────────────────────

def _nominatim_get(path: str, params: dict):
    global _last_call
    with _nominatim_lock:
        wait = 1.1 - (time.time() - _last_call)
        if wait > 0:
            time.sleep(wait)
        try:
            r = requests.get(f'{NOMINATIM}/{path}', params=params, timeout=10,
                             headers={'User-Agent': USER_AGENT, 'Accept-Language': 'en'})
        finally:
            _last_call = time.time()
    r.raise_for_status()
    return r.json()


def _load_cache():
    global _reverse_cache
    if _reverse_cache is None:
        try:
            with open(CACHE_FILE, 'r', encoding='utf-8') as f:
                _reverse_cache = json.load(f)
        except Exception:  # noqa: BLE001
            _reverse_cache = {}
    return _reverse_cache


def _save_cache():
    try:
        os.makedirs(os.path.dirname(CACHE_FILE), exist_ok=True)
        with open(CACHE_FILE, 'w', encoding='utf-8') as f:
            json.dump(_reverse_cache, f)
    except Exception as e:  # noqa: BLE001
        logger.warning(f'Could not write geocode cache: {e}')


def search_places(query: str, limit: int = 6) -> list:
    q = (query or '').strip()
    if len(q) < 3:
        return []
    key = q.lower()
    if key in _search_cache:
        return _search_cache[key]
    params = {'q': q, 'format': 'jsonv2', 'limit': limit, 'addressdetails': 1}
    country = os.environ.get('GEOCODE_COUNTRY', 'in').strip()
    if country:
        params['countrycodes'] = country
    try:
        data = _nominatim_get('search', params)
    except Exception as e:  # noqa: BLE001
        logger.warning(f'Place search failed: {e}')
        raise GeoError('Place search is unavailable right now. Check the internet connection.')
    results = []
    for item in data:
        label = item.get('display_name', '')
        results.append({
            'name': item.get('name') or label.split(',')[0],
            'label': label,
            'lat': float(item['lat']),
            'lon': float(item['lon']),
        })
    _search_cache[key] = results
    return results


def _area_from_address(addr: dict):
    area = (addr.get('suburb') or addr.get('neighbourhood') or addr.get('city_district')
            or addr.get('quarter') or addr.get('residential') or addr.get('village')
            or addr.get('town') or addr.get('city') or 'Unknown area')
    region = addr.get('city') or addr.get('state_district') or addr.get('county') or addr.get('state') or ''
    return area, region


def reverse_lookup(lat: float, lon: float):
    """Area name for a point. Cached to ~11 m so the same spot never hits the API twice."""
    key = f'{lat:.4f},{lon:.4f}'
    with _cache_lock:
        cache = _load_cache()
        if key in cache:
            return cache[key]
    try:
        data = _nominatim_get('reverse', {'lat': lat, 'lon': lon, 'format': 'jsonv2',
                                          'zoom': 16, 'addressdetails': 1})
    except Exception as e:  # noqa: BLE001
        logger.warning(f'Reverse lookup failed: {e}')
        return None
    addr = data.get('address') or {}
    if not addr:
        return None
    area, region = _area_from_address(addr)
    result = {'area': area, 'region': region, 'label': data.get('display_name', '')}
    with _cache_lock:
        _load_cache()[key] = result
        _save_cache()
    return result


# ── Distance from a pothole to a route line ───────────────────

def _point_segment_m(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def distance_to_route_m(lat, lon, coords):
    """coords: [[lat, lon], ...]. Flat-earth approximation, accurate at city scale."""
    kx = 111320.0 * math.cos(math.radians(lat))
    ky = 110540.0
    best = float('inf')
    prev = None
    for clat, clon in coords:
        cur = ((clon - lon) * kx, (clat - lat) * ky)
        if prev is not None:
            d = _point_segment_m(0.0, 0.0, prev[0], prev[1], cur[0], cur[1])
            if d < best:
                best = d
        prev = cur
    return best


def _bbox(coords, margin_deg=0.0006):
    lats = [c[0] for c in coords]
    lons = [c[1] for c in coords]
    return min(lats) - margin_deg, max(lats) + margin_deg, min(lons) - margin_deg, max(lons) + margin_deg


def potholes_near_route(coords, potholes, radius_m=ROUTE_HAZARD_RADIUS_M):
    if not coords:
        return []
    s, n, w, e = _bbox(coords)
    near = []
    for p in potholes:
        if not (s <= p['latitude'] <= n and w <= p['longitude'] <= e):
            continue
        if distance_to_route_m(p['latitude'], p['longitude'], coords) <= radius_m:
            near.append(p)
    return near


def score_route(route: dict, potholes: list) -> dict:
    """
    Route health uses the same severity weights and report factor as the area
    score, divided by route length, because a 15 km route should not look worse
    than a 2 km one just for being long.
    """
    near = potholes_near_route(route['geometry'], potholes)
    km = max(route['distance_m'] / 1000.0, 0.5)
    density = damage_load(near) / km
    score = int(round(100.0 / (1.0 + density / 5.5)))
    route.update({
        'hazards': {
            'Severe': sum(1 for p in near if p['severity'] == 'Severe'),
            'Moderate': sum(1 for p in near if p['severity'] == 'Moderate'),
            'Minor': sum(1 for p in near if p['severity'] == 'Minor'),
            'total': len(near),
        },
        'hazard_load': round(damage_load(near), 2),
        'pothole_ids': [p['id'] for p in near],
        'health_score': score,
        'health_status': health_status(score),
    })
    return route


# ── Routing providers ─────────────────────────────────────────

def _ors_request(start, end, avoid=None):
    key = os.environ.get('ORS_API_KEY', '').strip()
    body = {'coordinates': [[start[1], start[0]], [end[1], end[0]]], 'instructions': False}
    if avoid:
        body['options'] = {'avoid_polygons': avoid}
    r = requests.post(ORS_URL, json=body, timeout=20, headers={
        'Authorization': key, 'Content-Type': 'application/json',
        'Accept': 'application/geo+json', 'User-Agent': USER_AGENT})
    if r.status_code >= 400:
        raise GeoError(f'OpenRouteService error {r.status_code}: {r.text[:200]}')
    feat = r.json()['features'][0]
    summary = feat.get('properties', {}).get('summary', {})
    return {
        'geometry': [[c[1], c[0]] for c in feat['geometry']['coordinates']],
        'distance_m': float(summary.get('distance', 0.0)),
        'duration_s': float(summary.get('duration', 0.0)),
    }


def _avoid_polygons(potholes, start, end):
    zones = []
    for p in potholes:
        if haversine_like(p, start) < ENDPOINT_CLEARANCE_M or haversine_like(p, end) < ENDPOINT_CLEARANCE_M:
            continue
        dlat = AVOID_BOX_HALF_M / 110540.0
        dlon = AVOID_BOX_HALF_M / (111320.0 * math.cos(math.radians(p['latitude'])))
        lat, lon = p['latitude'], p['longitude']
        ring = [[lon - dlon, lat - dlat], [lon + dlon, lat - dlat], [lon + dlon, lat + dlat],
                [lon - dlon, lat + dlat], [lon - dlon, lat - dlat]]
        zones.append([ring])
        if len(zones) >= MAX_AVOID_ZONES:
            break
    return {'type': 'MultiPolygon', 'coordinates': zones} if zones else None


def haversine_like(p, point):
    kx = 111320.0 * math.cos(math.radians(point[0]))
    return math.hypot((p['longitude'] - point[1]) * kx, (p['latitude'] - point[0]) * 110540.0)


# ── Valhalla provider (free, keyless, native obstacle avoidance) ──

def _decode_polyline6(encoded: str):
    """Decodes a Valhalla polyline6 string into a list of [lat, lon] coordinates."""
    coords = []
    index = 0
    lat = 0
    lng = 0
    length = len(encoded)
    factor = 1e6

    while index < length:
        result = 0
        shift = 0
        while True:
            byte = ord(encoded[index]) - 63
            index += 1
            result |= (byte & 0x1F) << shift
            shift += 5
            if byte < 0x20:
                break
        lat += ~(result >> 1) if (result & 1) else (result >> 1)

        result = 0
        shift = 0
        while True:
            byte = ord(encoded[index]) - 63
            index += 1
            result |= (byte & 0x1F) << shift
            shift += 5
            if byte < 0x20:
                break
        lng += ~(result >> 1) if (result & 1) else (result >> 1)

        coords.append([round(lat / factor, 6), round(lng / factor, 6)])
    return coords


def _valhalla_avoid_rings(potholes, start, end):
    """
    Returns a list of polygon coordinate rings formatted for Valhalla's exclude_polygons:
    Each polygon is [[lon, lat], [lon, lat], ...].
    """
    rings = []
    for p in potholes:
        if haversine_like(p, start) < ENDPOINT_CLEARANCE_M or haversine_like(p, end) < ENDPOINT_CLEARANCE_M:
            continue
        dlat = AVOID_BOX_HALF_M / 110540.0
        dlon = AVOID_BOX_HALF_M / (111320.0 * math.cos(math.radians(p['latitude'])))
        lat, lon = p['latitude'], p['longitude']
        ring = [
            [round(lon - dlon, 6), round(lat - dlat, 6)],
            [round(lon + dlon, 6), round(lat - dlat, 6)],
            [round(lon + dlon, 6), round(lat + dlat, 6)],
            [round(lon - dlon, 6), round(lat + dlat, 6)],
            [round(lon - dlon, 6), round(lat - dlat, 6)],
        ]
        rings.append(ring)
        if len(rings) >= MAX_AVOID_ZONES:
            break
    return rings if rings else None


def _valhalla_routes(start, end, exclude_polygons=None, alternates=0):
    """Returns a list of routes: the best route first, then any alternatives."""
    body = {
        'locations': [{'lat': start[0], 'lon': start[1]}, {'lat': end[0], 'lon': end[1]}],
        'costing': 'auto',
        'directions_options': {'units': 'kilometers'},
    }
    if exclude_polygons:
        body['exclude_polygons'] = exclude_polygons
    if alternates:
        body['alternates'] = alternates

    r = requests.post(VALHALLA_URL, json=body, timeout=25, headers={
        'Content-Type': 'application/json', 'User-Agent': USER_AGENT
    })
    if r.status_code >= 400:
        raise GeoError(f'Valhalla error {r.status_code}: {r.text[:200]}')
    data = r.json()
    trips = [data.get('trip')] + [a.get('trip') for a in data.get('alternates', []) or []]
    routes = []
    for trip in trips:
        if not trip or not trip.get('legs'):
            continue
        shape = trip['legs'][0].get('shape', '')
        if not shape:
            continue
        summary = trip.get('summary', {})
        routes.append({
            'geometry': _decode_polyline6(shape),
            'distance_m': float(summary.get('length', 0.0)) * 1000.0,
            'duration_s': float(summary.get('time', 0.0)),
        })
    if not routes:
        raise GeoError('No road route found by Valhalla.')
    return routes


def _valhalla_base(start, end):
    """Fastest route plus up to two natural alternatives (if the server supports them)."""
    try:
        return _valhalla_routes(start, end, alternates=2)
    except GeoError:
        return _valhalla_routes(start, end)


def _valhalla_avoid(start, end, rings):
    return _valhalla_routes(start, end, rings)[0]


# ── OSRM provider (last-resort backup, alternatives only) ─────

def _osrm_base(start, end):
    url = f'{OSRM_URL}/{start[1]},{start[0]};{end[1]},{end[0]}'
    r = requests.get(url, params={'overview': 'full', 'geometries': 'geojson', 'alternatives': 3},
                     timeout=20, headers={'User-Agent': USER_AGENT})
    if r.status_code >= 400:
        raise GeoError(f'OSRM error {r.status_code}')
    data = r.json()
    if data.get('code') != 'Ok' or not data.get('routes'):
        raise GeoError('No road route was found between these points.')
    return [{
        'geometry': [[c[1], c[0]] for c in rt['geometry']['coordinates']],
        'distance_m': float(rt['distance']),
        'duration_s': float(rt['duration']),
    } for rt in data['routes']]


# ── Choosing which routes to show ─────────────────────────────

SEVERITY_RANK = {'Severe': 3, 'Moderate': 2, 'Minor': 1}


def _needs_detour(fastest, on_route):
    """Only reroute for real damage: a Severe or High-priority pothole, or poor route health."""
    if any(p['severity'] == 'Severe' or p['priority'] == 'High' for p in on_route):
        return True
    return fastest['health_score'] < REROUTE_HEALTH_BELOW


def _avoid_groups(on_route):
    """Sets of potholes to try to avoid, from 'avoid the most' to 'avoid only the worst'."""
    worst_first = sorted(on_route, key=lambda p: (SEVERITY_RANK.get(p['severity'], 1),
                                                  int(p.get('report_count') or 1)), reverse=True)
    candidates = [
        [p for p in on_route if p['severity'] in ('Severe', 'Moderate') or p['priority'] == 'High'],
        [p for p in on_route if p['severity'] == 'Severe' or p['priority'] == 'High'],
        worst_first[:max(1, len(worst_first) // 2)],
    ]
    groups, seen = [], set()
    for g in candidates:
        key = frozenset(p['id'] for p in g)
        if g and key not in seen:
            seen.add(key)
            groups.append(g)
    return groups


def _same_route(a, b):
    def close(x, y):
        return abs(x - y) <= 0.02 * max(x, y, 1)
    return (close(a['distance_m'], b['distance_m']) and close(a['duration_s'], b['duration_s'])
            and a['hazards']['total'] == b['hazards']['total'])


def _pick_routes(fastest, candidates):
    """Keep routes that pass less pothole damage AND take at most 60% longer than the fastest."""
    limit = fastest['duration_s'] * MAX_DETOUR_RATIO
    ok, too_long = [], False
    for c in candidates:
        if c['hazard_load'] >= fastest['hazard_load']:
            continue
        if c['duration_s'] > limit:
            too_long = True
            continue
        if _same_route(c, fastest) or any(_same_route(c, o) for o in ok):
            continue
        ok.append(c)
    if not ok:
        return [], too_long

    safest = min(ok, key=lambda r: (r['hazard_load'], r['duration_s']))
    quicker = [r for r in ok if r is not safest and r['duration_s'] < safest['duration_s']]
    if quicker:
        balanced = min(quicker, key=lambda r: r['duration_s'])
        return [balanced, safest], too_long
    return [safest], too_long


def _plan(base_fn, avoid_fn, zones_fn, start, end, potholes):
    """
    base_fn(start, end)          -> [fastest, alternatives...]
    avoid_fn(start, end, zones)  -> one route avoiding the zones (None if not supported)
    """
    base = [score_route(r, potholes) for r in base_fn(start, end)]
    fastest, candidates = base[0], base[1:]
    on_route = [p for p in potholes if p['id'] in set(fastest['pothole_ids'])]

    if not on_route:
        return fastest, [], 'No open potholes on the fastest route.'
    if not _needs_detour(fastest, on_route):
        return fastest, [], 'The fastest route has only a few minor potholes, so no detour is needed.'

    if avoid_fn:
        for group in _avoid_groups(on_route):
            zones = zones_fn(group, start, end)
            if not zones:
                continue
            try:
                candidates.append(score_route(avoid_fn(start, end, zones), potholes))
            except (GeoError, requests.RequestException) as e:
                logger.info(f'Avoid-route attempt failed: {e}')

    picked, too_long = _pick_routes(fastest, candidates)
    if picked:
        return fastest, picked, None
    if too_long:
        return fastest, [], ('Routes that avoid these potholes take more than 60% longer, '
                             'so the fastest route is suggested.')
    return fastest, [], 'No road avoids these potholes, so the fastest route is also the safest one available.'


def plan_route(start, end, incidents):
    potholes = [i for i in incidents if is_open(i) and has_location(i)]
    has_ors_key = bool(os.environ.get('ORS_API_KEY', '').strip())
    providers = []
    if has_ors_key:
        providers.append(('openrouteservice',
                          lambda s, e: [_ors_request(s, e)], _ors_request, _avoid_polygons))
    providers.append(('valhalla', _valhalla_base, _valhalla_avoid, _valhalla_avoid_rings))
    providers.append(('osrm', _osrm_base, None, None))

    result, provider = None, None
    for name, base_fn, avoid_fn, zones_fn in providers:
        try:
            result = _plan(base_fn, avoid_fn, zones_fn, start, end, potholes)
            provider = name
            break
        except (GeoError, requests.RequestException) as e:
            logger.warning(f'{name} failed ({e}); trying the next routing service.')
    if result is None:
        raise GeoError('The routing services could not be reached. Check the internet connection.')

    fastest, others, note = result
    fastest.update({'id': 'fastest', 'label': 'Fastest route'})
    routes = [fastest]
    if len(others) == 2:
        others[0].update({'id': 'balanced', 'label': 'Balanced route'})
        others[1].update({'id': 'safer', 'label': 'Safest route'})
    elif len(others) == 1:
        others[0].update({'id': 'safer', 'label': 'Safer route'})
    routes.extend(others)
    return {'provider': provider, 'routes': routes, 'note': note}