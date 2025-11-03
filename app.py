from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional, Dict, Any

from flask import Flask, jsonify, request, send_file, render_template, abort, send_from_directory
from flask_cors import CORS
import mimetypes

BASE_DIR = Path(__file__).parent.resolve()
DATA_DIR = BASE_DIR / "data" / "bvh"
ANNOTATIONS_DIR = BASE_DIR / "annotations"
DB_PATH = BASE_DIR / "tasks.db"

TASK_LEASE_HOURS = int(os.getenv("TASK_LEASE_HOURS", "24"))

# 修正 Windows 上 Python mimetypes 可能将 .js 解析为 text/plain 的问题
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")

def create_app() -> Flask:
    app = Flask(__name__, static_folder="static", template_folder="templates")
    CORS(app)

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ANNOTATIONS_DIR.mkdir(parents=True, exist_ok=True)

    init_db()
    sync_tasks_from_disk()

    @app.get("/")
    def index():
        return render_template("index.html")

    # 显式为关键静态资源设置正确的 MIME，绕过系统 mimetypes 差异
    @app.get("/static/js/app.js")
    def static_app_js():
        return send_from_directory(BASE_DIR / "static" / "js", "app.js", mimetype="application/javascript")

    @app.get("/static/css/style.css")
    def static_style_css():
        return send_from_directory(BASE_DIR / "static" / "css", "style.css", mimetype="text/css")

    @app.after_request
    def ensure_mime_types(response):
        # 仅修正本服务静态资源被错误标记为 text/plain 的情况
        ctype = (response.headers.get("Content-Type") or "").lower()
        path = (request.path or "").lower()
        if path.startswith("/static/"):
            if path.endswith(".js") and ("javascript" not in ctype):
                response.headers["Content-Type"] = "application/javascript; charset=utf-8"
            elif path.endswith(".mjs") and ("javascript" not in ctype):
                response.headers["Content-Type"] = "text/javascript; charset=utf-8"
            elif path.endswith(".css") and ("text/css" not in ctype):
                response.headers["Content-Type"] = "text/css; charset=utf-8"
        return response

    @app.get("/api/next_task")
    def api_next_task():
        annotator = request.args.get("annotator")
        if not annotator:
            return jsonify({"error": "annotator is required"}), 400

        task = acquire_task(annotator)
        if not task:
            return jsonify({"task": None})

        return jsonify({
            "task": {
                "id": task["id"],
                "filename": task["filename"],
                "bvh_url": f"/api/task/{task['id']}/bvh",
                "status": task["status"],
                "assigned_to": task["assigned_to"],
                "assigned_at": task["assigned_at"],
            }
        })

    @app.get("/api/task/<int:task_id>/bvh")
    def api_get_bvh(task_id: int):
        task = get_task(task_id)
        if not task:
            abort(404)
        file_path = DATA_DIR / task["filename"]
        if not file_path.exists():
            abort(404)
        return send_file(file_path, mimetype="text/plain")

    @app.post("/api/submit_annotation")
    def api_submit_annotation():
        payload: Dict[str, Any] = request.get_json(force=True)
        required = ["task_id", "annotator", "start_frame", "end_frame", "in_place", "description"]
        missing = [k for k in required if k not in payload]
        if missing:
            return jsonify({"error": f"missing fields: {', '.join(missing)}"}), 400

        task = get_task(int(payload["task_id"]))
        if not task:
            return jsonify({"error": "task not found"}), 404

        # Save annotation JSON alongside original filename
        json_name = Path(task["filename"]).with_suffix(".json").name
        json_path = ANNOTATIONS_DIR / json_name

        annotation = {
            "task_id": task["id"],
            "filename": task["filename"],
            "annotator": payload["annotator"],
            "start_frame": int(payload["start_frame"]),
            "end_frame": int(payload["end_frame"]),
            "in_place": bool(payload["in_place"]),
            "description": str(payload["description"]).strip(),
            "submitted_at": datetime.utcnow().isoformat() + "Z",
        }

        with open(json_path, "w", encoding="utf-8") as f:
            json.dump(annotation, f, ensure_ascii=False, indent=2)

        mark_task_completed(task["id"], payload["annotator"])
        return jsonify({"ok": True})

    @app.post("/api/release_task")
    def api_release_task():
        payload: Dict[str, Any] = request.get_json(force=True)
        task_id = int(payload.get("task_id") or 0)
        annotator = payload.get("annotator")
        if not task_id or not annotator:
            return jsonify({"error": "task_id and annotator are required"}), 400
        release_task(task_id, annotator)
        return jsonify({"ok": True})

    @app.get("/api/stats")
    def api_stats():
        return jsonify(get_stats())

    @app.post("/api/resync")
    def api_resync():
        sync_tasks_from_disk()
        return jsonify({"ok": True, "stats": get_stats()})

    return app

def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db() -> None:
    with get_conn() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT UNIQUE NOT NULL,
                status TEXT NOT NULL DEFAULT 'unassigned',
                assigned_to TEXT,
                assigned_at TEXT,
                completed_at TEXT
            )
            """
        )
        conn.commit()

def sync_tasks_from_disk() -> None:
    files = sorted([p.name for p in DATA_DIR.glob("*.bvh")])
    if not files:
        return
    with get_conn() as conn:
        for name in files:
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO tasks (filename) VALUES (?)",
                    (name,),
                )
            except sqlite3.Error:
                continue
        conn.commit()

def get_task(task_id: int) -> Optional[sqlite3.Row]:
    with get_conn() as conn:
        cur = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        return cur.fetchone()

def now_iso() -> str:
    return datetime.utcnow().isoformat() + "Z"

def has_lease_expired(assigned_at_iso: Optional[str]) -> bool:
    if not assigned_at_iso:
        return True
    try:
        # Remove trailing Z if present
        ts = assigned_at_iso.rstrip("Z")
        assigned_dt = datetime.fromisoformat(ts)
    except Exception:
        return True
    return datetime.utcnow() - assigned_dt > timedelta(hours=TASK_LEASE_HOURS)

def acquire_task(annotator: str) -> Optional[sqlite3.Row]:
    with get_conn() as conn:
        # If annotator already has an assigned, not-completed task, return it
        cur = conn.execute(
            """
            SELECT * FROM tasks
            WHERE assigned_to = ? AND status = 'assigned'
            ORDER BY assigned_at ASC
            LIMIT 1
            """,
            (annotator,),
        )
        existing = cur.fetchone()
        if existing:
            return existing

        # Try to acquire an unassigned task first
        cur = conn.execute(
            "SELECT * FROM tasks WHERE status = 'unassigned' ORDER BY id ASC LIMIT 1"
        )
        row = cur.fetchone()
        if row:
            conn.execute(
                "UPDATE tasks SET status='assigned', assigned_to=?, assigned_at=? WHERE id=?",
                (annotator, now_iso(), row["id"]),
            )
            conn.commit()
            return get_task(row["id"])  # type: ignore

        # No unassigned; try to steal expired leases
        cur = conn.execute(
            "SELECT * FROM tasks WHERE status = 'assigned' ORDER BY assigned_at ASC"
        )
        for r in cur.fetchall():
            if has_lease_expired(r["assigned_at"]):
                conn.execute(
                    "UPDATE tasks SET assigned_to=?, assigned_at=? WHERE id=?",
                    (annotator, now_iso(), r["id"]),
                )
                conn.commit()
                return get_task(r["id"])  # type: ignore

        return None

def release_task(task_id: int, annotator: str) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE tasks
            SET status='unassigned', assigned_to=NULL, assigned_at=NULL
            WHERE id=? AND assigned_to=? AND status='assigned'
            """,
            (task_id, annotator),
        )
        conn.commit()

def mark_task_completed(task_id: int, annotator: str) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE tasks
            SET status='completed', completed_at=?, assigned_to=?, assigned_at=COALESCE(assigned_at, ?)
            WHERE id=?
            """,
            (now_iso(), annotator, now_iso(), task_id),
        )
        conn.commit()

def get_stats() -> Dict[str, Any]:
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
        unassigned = conn.execute("SELECT COUNT(*) FROM tasks WHERE status='unassigned'").fetchone()[0]
        assigned = conn.execute("SELECT COUNT(*) FROM tasks WHERE status='assigned'").fetchone()[0]
        completed = conn.execute("SELECT COUNT(*) FROM tasks WHERE status='completed'").fetchone()[0]
        return {
            "total": total,
            "unassigned": unassigned,
            "assigned": assigned,
            "completed": completed,
        }

if __name__ == "__main__":
    port = int(os.getenv("PORT", "8080"))
    host = os.getenv("HOST", "127.0.0.1")
    app = create_app()
    app.run(host=host, port=port, debug=True)