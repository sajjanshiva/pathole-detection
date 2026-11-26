"""
Make a clean zip of the project to share (no venv, model, uploads, .env or caches).
Run:  python create_zip.py
"""
import os
import zipfile

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, 'pothole-share.zip')

SKIP_DIRS = {'.git', '__pycache__', 'venv', '.venv', 'node_modules', '.idea', '.vscode'}
SKIP_FILES = {'.env', 'geocode_cache.json'}
SKIP_EXT = ('.pyc', '.pt', '.onnx', '.zip')


def main():
    with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED) as z:
        for root, dirs, files in os.walk(BASE):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            rel_root = os.path.relpath(root, BASE)
            for name in files:
                if name in SKIP_FILES or name.endswith(SKIP_EXT):
                    continue
                if rel_root.startswith('uploads') and name != '.gitkeep':
                    continue
                path = os.path.join(root, name)
                z.write(path, os.path.relpath(path, BASE))
    print(f'Created {OUT} ({os.path.getsize(OUT) // 1024} KB)')


if __name__ == '__main__':
    main()
