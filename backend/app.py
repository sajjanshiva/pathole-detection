"""
PotholeWatch — Flask backend

Pages
  /               citizen app (dashboard, report, reports, areas, map, safe route, about)
  /admin          admin app (login required)
  /admin/login    admin login

Public API
  POST /api/detect              run YOLO on a photo and record the pothole
  GET  /api/incidents           all potholes
  GET  /api/stats               dashboard numbers
  GET  /api/areas               area-wise summary
  GET  /api/geocode/search      place search by name
  GET  /api/geocode/reverse     area name for a point
  POST /api/route               fastest vs safer route
  GET  /api/health              server, model and storage status

Admin API (login required)
  POST /api/admin/login | /api/admin/logout   GET /api/admin/me
  POST /api/admin/incidents/<id>/status       change status (+ after photo)
"""

import os
import base64
import hmac
import uuid
import logging
import secrets
from datetime import datetime
from functools import wraps

from dotenv import load_dotenv

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
load_dotenv(os.path.join(BASE_DIR, '.env'))

from flask import Flask, jsonify, redirect, render_template, request, send_from_directory, session  # noqa: E402

import db  # noqa: E402
import geo  # noqa: E402
from detection import model_available, run_detection  # noqa: E402

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(name)s - %(message)s')
logger = logging.getLogger('PotholeWatch')

UPLOADS_DIR = os.path.join(BASE_DIR, 'uploads')
os.makedirs(UPLOADS_DIR, exist_ok=True)

app = Flask(__name__,
            template_folder=os.path.join(BASE_DIR, 'templates'),
            static_folder=os.path.join(BASE_DIR, 'static'))

secret = os.environ.get('SECRET_KEY', '').strip()
if not secret:
    secret = secrets.token_hex(32)
    logger.warning('SECRET_KEY is not set in .env - admin logins will reset when the server restarts.')
app.secret_key = secret
app.config.update(
    MAX_CONTENT_LENGTH=16 * 1024 * 1024,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE='Lax',
)

ADMIN_USERNAME = os.environ.get('ADMIN_USERNAME', 'admin').strip()
ADMIN_PASSWORD = os.environ.get('ADMIN_PASSWORD', '').strip()
if not ADMIN_PASSWORD:
    logger.warning('ADMIN_PASSWORD is not set in .env - admin login is disabled.')


# ── Helpers ───────────────────────────────────────────────────

def error(message, status=400):
    return jsonify({'error': message}), status


def _float(value):
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return f if f == f else None  # drop NaN


def _valid_point(lat, lon):
    return lat is not None and lon is not None and not (lat == 0 and lon == 0) \
        and -90 <= lat <= 90 and -180 <= lon <= 180


def _filename(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:8]}_{datetime.now().strftime('%Y%m%d_%H%M%S')}.jpg"


def _write_upload(data: bytes, prefix: str) -> str:
    name = _filename(prefix)
    with open(os.path.join(UPLOADS_DIR, name), 'wb') as f:
        f.write(data)
    return name


def _store_photo(raw: bytes, prefix: str, max_side=1280):
    """Decode, shrink and re-encode an uploaded photo. Returns file name, or None if it is not an image."""
    import cv2
    import numpy as np
    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return None
    h, w = img.shape[:2]
    scale = min(1.0, max_side / float(max(h, w)))
    if scale < 1.0:
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return _write_upload(buf.tobytes(), prefix) if ok else None


def is_admin():
    return session.get('role') == 'admin'


def admin_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not is_admin():
            return error('Admin login required.', 401)
        return fn(*args, **kwargs)
    return wrapper


@app.errorhandler(db.DatabaseError)
def handle_db_error(e):
    return error(str(e), 503)


@app.errorhandler(geo.GeoError)
def handle_geo_error(e):
    return error(str(e), 502)


@app.errorhandler(413)
def too_large(_e):
    return error('That file is too large. Use a photo under 16 MB.', 413)


# ── Pages ─────────────────────────────────────────────────────

@app.get('/')
def index():
    return render_template('index.html')


@app.get('/admin')
def admin_page():
    if not is_admin():
        return redirect('/admin/login')
    return render_template('admin.html', admin_name=session.get('username', 'admin'))


@app.get('/admin/login')
def admin_login_page():
    if is_admin():
        return redirect('/admin')
    return render_template('login.html', login_enabled=bool(ADMIN_PASSWORD))


@app.get('/uploads/<path:filename>')
def serve_upload(filename):
    return send_from_directory(UPLOADS_DIR, filename, max_age=3600)


# ── Public API ────────────────────────────────────────────────

@app.get('/api/health')
def api_health():
    return jsonify({
        'ok': True,
        'model_loaded': model_available(),
        'storage': db.storage_mode(),
        'routing': 'openrouteservice' if os.environ.get('ORS_API_KEY', '').strip() else 'valhalla',
    })


@app.post('/api/detect')
def api_detect():
    data = request.get_json(silent=True) or {}
    image_b64 = data.get('image') or ''
    if not image_b64:
        return error('No image was sent.')
    if ',' in image_b64:
        image_b64 = image_b64.split(',', 1)[1]
    try:
        image_bytes = base64.b64decode(image_b64, validate=False)
    except (ValueError, TypeError):
        return error('The image could not be read.')

    lat, lon = _float(data.get('latitude')), _float(data.get('longitude'))
    area = str(data.get('area') or '').strip()[:80]
    region = str(data.get('region') or '').strip()[:80]
    device_id = str(data.get('device_id') or '').strip()[:64]
    source = 'upload' if data.get('source') == 'upload' else 'camera'

    if not model_available():
        return error('The AI model is not loaded. Put best.pt in the models/ folder and restart the server.', 503)

    detected, confidence, severity, box_count, annotated = run_detection(image_bytes)
    result = {'detected': bool(detected), 'confidence': float(confidence or 0.0), 'box_count': int(box_count)}
    if not detected:
        return jsonify(result)

    result['severity'] = severity
    result['annotated_image'] = 'data:image/jpeg;base64,' + base64.b64encode(annotated).decode('ascii')

    if not _valid_point(lat, lon):
        result.update(saved=False, message='Pothole found, but it was not saved because the location is missing.')
        return jsonify(result)

    if not area or area == 'Unknown area':
        place = geo.reverse_lookup(lat, lon)
        if place:
            area, region = place['area'], region or place['region']

    outcome = db.report_pothole(
        latitude=lat, longitude=lon, area=area or 'Unknown area', region=region,
        confidence=float(confidence), severity=severity, device_id=device_id, source=source,
        save_image=lambda: _write_upload(annotated, 'pothole'),
        new_id=f'PW-{uuid.uuid4().hex[:6].upper()}',
    )
    result.update(saved=True, **outcome)
    return jsonify(result)


@app.get('/api/incidents')
def api_incidents():
    return jsonify(db.fetch_incidents())


@app.get('/api/stats')
def api_stats():
    return jsonify(db.build_stats(db.fetch_incidents()))


@app.get('/api/areas')
def api_areas():
    return jsonify(db.build_areas(db.fetch_incidents()))


@app.get('/api/geocode/search')
def api_geocode_search():
    return jsonify(geo.search_places(request.args.get('q', '')))


@app.get('/api/geocode/reverse')
def api_geocode_reverse():
    lat, lon = _float(request.args.get('lat')), _float(request.args.get('lon'))
    if not _valid_point(lat, lon):
        return error('A valid latitude and longitude are required.')
    place = geo.reverse_lookup(lat, lon)
    if not place:
        return error('No area name found for this point.', 404)
    return jsonify(place)


@app.post('/api/route')
def api_route():
    data = request.get_json(silent=True) or {}
    try:
        start = [float(data['start'][0]), float(data['start'][1])]
        end = [float(data['end'][0]), float(data['end'][1])]
    except (KeyError, TypeError, ValueError, IndexError):
        return error('Choose both a start point and a destination.')
    if not (_valid_point(*start) and _valid_point(*end)):
        return error('Choose both a start point and a destination.')
    distance = db.haversine_m(start[0], start[1], end[0], end[1])
    if distance < 50:
        return error('Start and destination are the same place. Pick two different points.')
    if distance > 100000:
        return error('Routes are limited to 100 km. Pick points closer together.')
    return jsonify(geo.plan_route(start, end, db.fetch_incidents()))


# ── Admin API ─────────────────────────────────────────────────

@app.post('/api/admin/login')
def api_admin_login():
    if not ADMIN_PASSWORD:
        return error('Admin login is turned off. Set ADMIN_PASSWORD in .env and restart the server.', 403)
    data = request.get_json(silent=True) or {}
    username = str(data.get('username') or '').strip()
    password = str(data.get('password') or '')
    user_ok = hmac.compare_digest(username.encode(), ADMIN_USERNAME.encode())
    pass_ok = hmac.compare_digest(password.encode(), ADMIN_PASSWORD.encode())
    if not (user_ok and pass_ok):
        return error('Wrong username or password.', 401)
    session.clear()
    session['role'] = 'admin'
    session['username'] = username
    return jsonify({'ok': True})


@app.post('/api/admin/logout')
def api_admin_logout():
    session.clear()
    return jsonify({'ok': True})


@app.get('/api/admin/me')
def api_admin_me():
    return jsonify({'admin': is_admin(), 'username': session.get('username') if is_admin() else None})


@app.post('/api/admin/incidents/<inc_id>/status')
@admin_required
def api_admin_status(inc_id):
    status = request.form.get('status', '')
    if status not in db.STATUSES:
        return error('Status must be Reported, In Progress or Repaired.')
    incident = db.get_incident(inc_id)
    if not incident:
        return error('That pothole no longer exists.', 404)

    fields = {'status': status, 'status_updated_at': db.now_iso()}
    if status == 'Repaired':
        photo = request.files.get('after_image')
        if photo and photo.filename:
            name = _store_photo(photo.read(), 'repaired')
            if not name:
                return error('The after photo is not a valid image. Use a JPG or PNG.')
            fields['after_image_path'] = name
        elif not incident.get('after_image_path'):
            return error('Add an after photo to mark this pothole repaired.')
        if incident['status'] != 'Repaired' or not incident.get('repaired_at'):
            fields['repaired_at'] = db.now_iso()
    else:
        fields['after_image_path'] = None
        fields['repaired_at'] = None

    return jsonify(db.update_incident(inc_id, fields))


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    debug = os.environ.get('DEBUG', '0') == '1'
    logger.info(f'PotholeWatch running on http://localhost:{port}  (storage: {db.storage_mode()})')
    app.run(host='0.0.0.0', port=port, debug=debug)
