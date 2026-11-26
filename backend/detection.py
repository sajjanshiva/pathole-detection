"""
detection.py
Loads YOLOv8 pothole model and runs inference on image frames.
Finds best.pt, pothole_model.pt, or any other .pt file in models/
Calculates confidence, bounding box dimensions, and severity rating (Severe / Moderate / Minor).
"""

import os
import io
import glob
import logging
import numpy as np

logger = logging.getLogger(__name__)

MODELS_DIR = os.path.join(os.path.dirname(__file__), '..', 'models')
# Sensitive threshold (0.25) so phone screen tests, gallery photos, and road potholes are reliably detected
CONFIDENCE_THRESHOLD = 0.25

_model = None
_model_path_used = None


def find_model_path() -> str | None:
    """Find the best available model file in the models directory."""
    priority_names = ['pothole_model.pt', 'best.pt', 'new-best.pt']
    for name in priority_names:
        p = os.path.join(MODELS_DIR, name)
        if os.path.exists(p):
            return p

    # Fallback to any .pt file in the models dir
    pt_files = glob.glob(os.path.join(MODELS_DIR, '*.pt'))
    if pt_files:
        return pt_files[0]

    return None


def get_model():
    """Load and cache YOLO model."""
    global _model, _model_path_used
    if _model is not None:
        return _model

    model_path = find_model_path()
    if not model_path:
        logger.warning(
            f"No .pt model file found in {MODELS_DIR}. "
            "Please place your 'best.pt' or 'pothole_model.pt' model inside the models/ folder."
        )
        return None

    try:
        from ultralytics import YOLO
        _model = YOLO(model_path)
        _model_path_used = model_path
        logger.info(f"Loaded YOLO model from: {model_path}")
        return _model
    except Exception as e:
        logger.error(f"Error loading YOLO model from {model_path}: {e}")
        return None


def calculate_severity(box_area_ratio: float, confidence: float) -> str:
    """
    Calculate severity level based on pothole bounding box size and AI confidence.
    - Severe: Large pothole (>7% frame area) or very high confidence (>0.85)
    - Moderate: Medium pothole (>2.5% frame area) or confidence >0.55
    - Minor: Small pothole / low confidence
    """
    if box_area_ratio >= 0.07 or confidence >= 0.85:
        return "Severe"
    elif box_area_ratio >= 0.025 or confidence >= 0.55:
        return "Moderate"
    else:
        return "Minor"


def run_detection(image_bytes: bytes):
    """
    Run YOLO inference on image bytes.

    Returns
    -------
    detected : bool
    best_confidence : float
    severity : str ("Severe", "Moderate", "Minor")
    box_count : int
    annotated_bytes : bytes
    """
    import cv2

    nparr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

    if img is None:
        logger.error("Failed to decode incoming image bytes.")
        return False, 0.0, "Minor", 0, image_bytes

    h, w = img.shape[:2]
    img_area = float(w * h)

    model = get_model()
    if model is None:
        logger.info("Model not found in models/ - returning original frame without inference.")
        return False, 0.0, "Minor", 0, image_bytes

    try:
        results = model(img, imgsz=640, conf=CONFIDENCE_THRESHOLD, verbose=False)
        detected = False
        best_confidence = 0.0
        max_box_ratio = 0.0
        box_count = 0

        for result in results:
            boxes = result.boxes
            if boxes is None:
                continue

            for box in boxes:
                conf = float(box.conf[0])
                if conf >= CONFIDENCE_THRESHOLD:
                    detected = True
                    box_count += 1
                    if conf > best_confidence:
                        best_confidence = conf

                    # Box coordinates: [x1, y1, x2, y2]
                    xyxy = box.xyxy[0].cpu().numpy()
                    bw = max(0.0, float(xyxy[2] - xyxy[0]))
                    bh = max(0.0, float(xyxy[3] - xyxy[1]))
                    box_area = bw * bh
                    ratio = box_area / max(img_area, 1.0)
                    if ratio > max_box_ratio:
                        max_box_ratio = ratio

        if detected:
            severity = calculate_severity(max_box_ratio, best_confidence)
            # Render bounding boxes onto image
            annotated_img = results[0].plot()
            success, buffer = cv2.imencode('.jpg', annotated_img, [cv2.IMWRITE_JPEG_QUALITY, 85])
            annotated_bytes = buffer.tobytes() if success else image_bytes
            logger.info(f"Pothole DETECTED! Boxes: {box_count}, Max Conf: {best_confidence:.3f}, Severity: {severity}")
            return True, round(best_confidence, 4), severity, box_count, annotated_bytes

        logger.info(f"No pothole detected. Max confidence found: {best_confidence:.3f}")
        return False, round(best_confidence, 4), "Minor", 0, image_bytes

    except Exception as e:
        logger.error(f"Inference error: {e}", exc_info=True)
        return False, 0.0, "Minor", 0, image_bytes


# Attempt lazy load at start
try:
    get_model()
except Exception:
    pass


def model_available() -> bool:
    """True when a YOLO model file was found and loaded."""
    return get_model() is not None
