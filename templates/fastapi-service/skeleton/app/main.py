"""${{ values.name }}: ${{ values.description }}"""

import logging
import os

from fastapi import FastAPI
{%- if values.database | string == "true" %}
from fastapi.responses import JSONResponse
{%- endif %}

SERVICE = "${{ values.name }}"
VERSION = os.getenv("APP_VERSION", "dev")

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger(SERVICE)

app = FastAPI(title=SERVICE, version=VERSION)
{% if values.database | string == "true" %}

def database_ok() -> bool:
    """Connection details come from the Secret written by the platform's Database API."""
    import psycopg

    try:
        with psycopg.connect(
            host=os.environ["DB_ENDPOINT"],
            port=os.environ.get("DB_PORT", "5432"),
            user=os.environ["DB_USERNAME"],
            password=os.environ["DB_PASSWORD"],
            dbname=os.environ.get("DB_NAME", "app"),
            connect_timeout=2,
        ) as conn:
            conn.execute("SELECT 1")
        return True
    except Exception:
        log.warning("database not reachable", exc_info=True)
        return False
{% endif %}

@app.get("/healthz")
def healthz() -> dict:
    """Liveness: the process is up. Never checks dependencies."""
    return {"status": "ok"}


@app.get("/readyz")
def readyz():
    """Readiness: ready to take traffic.{% if values.database | string == "true" %} Fails while the database is unreachable.{% endif %}"""
{%- if values.database | string == "true" %}
    if not database_ok():
        return JSONResponse({"status": "unavailable", "database": "down"}, status_code=503)
    return {"status": "ready", "database": "up"}
{%- else %}
    return {"status": "ready"}
{%- endif %}


@app.get("/")
def info() -> dict:
    return {"service": SERVICE, "version": VERSION, "owner": "${{ values.owner }}"}
