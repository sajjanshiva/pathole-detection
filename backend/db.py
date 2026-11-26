"""
db.py — storage and road-health logic for PotholeWatch.

Storage
  * Supabase, when SUPABASE_URL and SUPABASE_KEY are set in .env
  * Local JSON file (data/incidents.json) when they are empty

Logic
  * 10 m merge: a report within 10 m of an open pothole is the same pothole
  * Duplicate-count protection: the same device can add to a pothole's
    report count only once per cooldown window
  * Priority from report count + severity
  * Area road health score (0-100), ignoring repaired potholes
"""

import os
import json
import math
import time
import logging
import threading
from collections import Counter
from datetime import datetime, timezone

logger = logging.getLogger(__name__)

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
LOCAL_DB_FILE = os.path.join(BASE_DIR, 'data', 'incidents.json')
TABLE_NAME = 'potholes'

STATUSES = ('Reported', 'In Progress', 'Repaired')
SEVERITY_ORDER = {'Minor': 1, 'Moderate': 2, 'Severe': 3}
SEVERITY_WEIGHT = {'Severe': 2.4, 'Moderate': 1.2, 'Minor': 0.5}

MERGE_RADIUS_M = 10.0
DUPLICATE_COOLDOWN_S = int(os.environ.get('DUPLICATE_COOLDOWN_MINUTES', '10')) * 60


class DatabaseError(Exception):
    """Raised when the configured database cannot be read or written."""


_lock = threading.Lock()
_client = None
_client_checked = False
_recent_reports = {}  # (incident_id, device_id) -> unix time of last counted report


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Geometry ──────────────────────────────────────────────────

def haversine_m(lat1, lon1, lat2, lon2) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def has_location(inc) -> bool:
    try:
        lat, lon = float(inc.get('latitude') or 0), float(inc.get('longitude') or 0)
    except (TypeError, ValueError):
        return False
    return not (lat == 0 and lon == 0) and -90 <= lat <= 90 and -180 <= lon <= 180


def is_open(inc) -> bool:
    return inc.get('status', 'Reported') != 'Repaired'


# ── Scoring ───────────────────────────────────────────────────

def calculate_priority(report_count: int, severity: str) -> str:
    """High: 10+ reports, or Severe with 5+.  Medium: 4+ reports, or Moderate with 3+.  Else Low."""
    if report_count >= 10 or (severity == 'Severe' and report_count >= 5):
        return 'High'
    if report_count >= 4 or (severity == 'Moderate' and report_count >= 3):
        return 'Medium'
    return 'Low'


def damage_load(incidents) -> float:
    """Severity weight x report factor, summed over the given potholes."""
    load = 0.0
    for inc in incidents:
        weight = SEVERITY_WEIGHT.get(inc.get('severity'), 1.2)
        reports = max(1, int(inc.get('report_count') or 1))
        load += weight * (1.0 + math.log10(reports) * 0.45)
    return load


def health_status(score: int) -> str:
    if score >= 80:
        return 'Good'
    if score >= 50:
        return 'Fair'
    return 'Critical'


def calculate_area_health(incidents) -> tuple:
    """Area road health 0-100. Repaired potholes do not count."""
    open_ones = [i for i in incidents if is_open(i)]
    if not open_ones:
        return 100, 'Good'
    score = int(round(100.0 / (1.0 + damage_load(open_ones) / 140.0)))
    score = max(0, min(100, score))
    return score, health_status(score)


# ── Storage backends ──────────────────────────────────────────

def _get_client():
    global _client, _client_checked
    if _client_checked:
        return _client
    _client_checked = True
    url = os.environ.get('SUPABASE_URL', '').strip()
    key = os.environ.get('SUPABASE_KEY', '').strip()
    if not url or not key:
        logger.info('Supabase not configured - using local storage (data/incidents.json).')
        return None
    try:
        from supabase import create_client
        _client = create_client(url, key)
        logger.info('Connected to Supabase.')
    except Exception as e:  # noqa: BLE001
        logger.error(f'Supabase connection failed: {e}')
        raise DatabaseError('Could not connect to Supabase. Check SUPABASE_URL and SUPABASE_KEY in .env.')
    return _client


def storage_mode() -> str:
    try:
        return 'supabase' if _get_client() else 'local'
    except DatabaseError:
        return 'supabase (error)'


def _load_local() -> list:
    if not os.path.exists(LOCAL_DB_FILE):
        return []
    try:
        with open(LOCAL_DB_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception as e:  # noqa: BLE001
        logger.error(f'Could not read {LOCAL_DB_FILE}: {e}')
        return []


def _save_local(incidents: list):
    os.makedirs(os.path.dirname(LOCAL_DB_FILE), exist_ok=True)
    tmp = LOCAL_DB_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(incidents, f, indent=2, ensure_ascii=False)
    os.replace(tmp, LOCAL_DB_FILE)


def _normalize(row: dict) -> dict:
    row = dict(row)
    row['report_count'] = int(row.get('report_count') or 1)
    row['severity'] = row.get('severity') if row.get('severity') in SEVERITY_ORDER else 'Moderate'
    row['status'] = row.get('status') if row.get('status') in STATUSES else 'Reported'
    row['priority'] = row.get('priority') or calculate_priority(row['report_count'], row['severity'])
    row['area'] = row.get('area') or 'Unknown area'
    row['region'] = row.get('region') or ''
    row['confidence'] = float(row.get('confidence') or 0.0)
    row['latitude'] = float(row.get('latitude') or 0.0)
    row['longitude'] = float(row.get('longitude') or 0.0)
    for k in ('image_path', 'after_image_path', 'repaired_at', 'status_updated_at', 'updated_at', 'created_at', 'source'):
        row.setdefault(k, None)
    return row


def fetch_incidents(limit: int = 2000) -> list:
    client = _get_client()
    if client:
        try:
            res = client.table(TABLE_NAME).select('*').order('created_at', desc=True).limit(limit).execute()
            rows = res.data or []
        except Exception as e:  # noqa: BLE001
            logger.error(f'Supabase read failed: {e}')
            raise DatabaseError('Could not read potholes from Supabase.')
    else:
        rows = _load_local()
        rows.sort(key=lambda r: r.get('created_at') or '', reverse=True)
        rows = rows[:limit]
    return [_normalize(r) for r in rows]


def get_incident(inc_id: str):
    client = _get_client()
    if client:
        try:
            res = client.table(TABLE_NAME).select('*').eq('id', inc_id).limit(1).execute()
        except Exception as e:  # noqa: BLE001
            logger.error(f'Supabase read failed: {e}')
            raise DatabaseError('Could not read the pothole from Supabase.')
        return _normalize(res.data[0]) if res.data else None
    for row in _load_local():
        if str(row.get('id')) == str(inc_id):
            return _normalize(row)
    return None


def _insert(incident: dict):
    client = _get_client()
    if client:
        try:
            client.table(TABLE_NAME).insert(incident).execute()
        except Exception as e:  # noqa: BLE001
            logger.error(f'Supabase insert failed: {e}')
            raise DatabaseError('Could not save the pothole to Supabase.')
        return
    rows = _load_local()
    rows.insert(0, incident)
    _save_local(rows)


def update_incident(inc_id: str, fields: dict):
    with _lock:
        client = _get_client()
        if client:
            try:
                client.table(TABLE_NAME).update(fields).eq('id', inc_id).execute()
            except Exception as e:  # noqa: BLE001
                logger.error(f'Supabase update failed: {e}')
                raise DatabaseError('Could not update the pothole in Supabase.')
            return get_incident(inc_id)
        rows = _load_local()
        for row in rows:
            if str(row.get('id')) == str(inc_id):
                row.update(fields)
                _save_local(rows)
                return _normalize(row)
        return None


# ── Reporting (merge + duplicate-count protection) ────────────

def _recently_counted(inc_id: str, device_id: str) -> bool:
    if not device_id:
        return False
    ts = _recent_reports.get((inc_id, device_id))
    return ts is not None and (time.time() - ts) < DUPLICATE_COOLDOWN_S


def _mark_counted(inc_id: str, device_id: str):
    if device_id:
        _recent_reports[(inc_id, device_id)] = time.time()
    # keep the map small
    if len(_recent_reports) > 5000:
        cutoff = time.time() - DUPLICATE_COOLDOWN_S
        for k in [k for k, v in _recent_reports.items() if v < cutoff]:
            _recent_reports.pop(k, None)


def report_pothole(*, latitude, longitude, area, region, confidence, severity,
                   device_id, source, save_image, new_id):
    """
    Record a detection.
      * Within 10 m of an open pothole -> merge (report count +1, keeps the first photo)
      * Same device again inside the cooldown -> nothing changes (counted=False)
      * Otherwise -> new pothole with this photo
    `save_image` is called only for new potholes and returns the saved file name.
    """
    with _lock:
        match, best = None, MERGE_RADIUS_M
        for inc in fetch_incidents():
            if not is_open(inc) or not has_location(inc):
                continue
            d = haversine_m(latitude, longitude, inc['latitude'], inc['longitude'])
            if d <= best:
                match, best = inc, d

        if match:
            if _recently_counted(match['id'], device_id):
                return {'incident': match, 'is_duplicate': True, 'counted': False}

            count = match['report_count'] + 1
            sev = severity if SEVERITY_ORDER[severity] >= SEVERITY_ORDER[match['severity']] else match['severity']
            fields = {
                'report_count': count,
                'severity': sev,
                'priority': calculate_priority(count, sev),
                'confidence': round(max(match['confidence'], confidence), 4),
                'updated_at': now_iso(),
            }
            client = _get_client()
            if client:
                try:
                    client.table(TABLE_NAME).update(fields).eq('id', match['id']).execute()
                except Exception as e:  # noqa: BLE001
                    logger.error(f'Supabase update failed: {e}')
                    raise DatabaseError('Could not update the pothole in Supabase.')
            else:
                rows = _load_local()
                for row in rows:
                    if str(row.get('id')) == str(match['id']):
                        row.update(fields)
                _save_local(rows)
            match.update(fields)
            _mark_counted(match['id'], device_id)
            return {'incident': match, 'is_duplicate': True, 'counted': True}

        ts = now_iso()
        incident = {
            'id': new_id,
            'created_at': ts,
            'updated_at': ts,
            'area': area or 'Unknown area',
            'region': region or '',
            'latitude': latitude,
            'longitude': longitude,
            'confidence': round(confidence, 4),
            'severity': severity,
            'priority': calculate_priority(1, severity),
            'report_count': 1,
            'image_path': save_image(),
            'status': 'Reported',
            'status_updated_at': ts,
            'after_image_path': None,
            'repaired_at': None,
            'source': source,
        }
        _insert(incident)
        _mark_counted(incident['id'], device_id)
        return {'incident': _normalize(incident), 'is_duplicate': False, 'counted': True}


# ── Aggregates for dashboard and areas ────────────────────────

def build_areas(incidents: list) -> list:
    groups = {}
    for inc in incidents:
        groups.setdefault(inc['area'], []).append(inc)

    areas = []
    for name, items in groups.items():
        open_items = [i for i in items if is_open(i)]
        score, status = calculate_area_health(items)
        located = [i for i in items if has_location(i)]
        regions = Counter(i['region'] for i in items if i.get('region'))
        areas.append({
            'area': name,
            'region': regions.most_common(1)[0][0] if regions else '',
            'total': len(items),
            'open': len(open_items),
            'reported': sum(1 for i in items if i['status'] == 'Reported'),
            'in_progress': sum(1 for i in items if i['status'] == 'In Progress'),
            'repaired': sum(1 for i in items if i['status'] == 'Repaired'),
            'severe': sum(1 for i in open_items if i['severity'] == 'Severe'),
            'moderate': sum(1 for i in open_items if i['severity'] == 'Moderate'),
            'minor': sum(1 for i in open_items if i['severity'] == 'Minor'),
            'high_priority': sum(1 for i in open_items if i['priority'] == 'High'),
            'reports': sum(i['report_count'] for i in items),
            'health_score': score,
            'health_status': status,
            'last_reported': max((i.get('created_at') or '' for i in items), default=None),
            'center': [
                sum(i['latitude'] for i in located) / len(located),
                sum(i['longitude'] for i in located) / len(located),
            ] if located else None,
        })
    areas.sort(key=lambda a: (-a['open'], a['health_score'], a['area']))
    return areas


def build_stats(incidents: list) -> dict:
    open_items = [i for i in incidents if is_open(i)]
    areas = build_areas(incidents)
    overall = int(round(sum(a['health_score'] for a in areas) / len(areas))) if areas else 100

    repaired = [i for i in incidents if i['status'] == 'Repaired']
    repaired.sort(key=lambda i: i.get('repaired_at') or '', reverse=True)

    return {
        'total': len(incidents),
        'open': len(open_items),
        'high_priority': sum(1 for i in open_items if i['priority'] == 'High'),
        'medium_priority': sum(1 for i in open_items if i['priority'] == 'Medium'),
        'low_priority': sum(1 for i in open_items if i['priority'] == 'Low'),
        'status_counts': {s: sum(1 for i in incidents if i['status'] == s) for s in STATUSES},
        'severity_open': {
            'Severe': sum(1 for i in open_items if i['severity'] == 'Severe'),
            'Moderate': sum(1 for i in open_items if i['severity'] == 'Moderate'),
            'Minor': sum(1 for i in open_items if i['severity'] == 'Minor'),
        },
        'overall_health_score': overall,
        'overall_health_status': health_status(overall),
        'areas_monitored': len(areas),
        'avg_confidence': round(sum(i['confidence'] for i in incidents) / len(incidents) * 100, 1) if incidents else 0.0,
        'top_areas': areas[:6],
        'recently_repaired': repaired[:6],
        'generated_at': now_iso(),
    }
