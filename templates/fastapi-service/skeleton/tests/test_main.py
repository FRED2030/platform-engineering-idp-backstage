from fastapi.testclient import TestClient

from app import main

client = TestClient(main.app)


def test_healthz():
    assert client.get("/healthz").json() == {"status": "ok"}


def test_info():
    body = client.get("/").json()
    assert body["service"] == "${{ values.name }}"
    assert "version" in body
{% if values.database | string == "true" %}

def test_ready_when_database_is_up(monkeypatch):
    monkeypatch.setattr(main, "database_ok", lambda: True)
    response = client.get("/readyz")
    assert response.status_code == 200
    assert response.json()["database"] == "up"


def test_not_ready_when_database_is_down(monkeypatch):
    monkeypatch.setattr(main, "database_ok", lambda: False)
    assert client.get("/readyz").status_code == 503


def test_database_check_fails_closed(monkeypatch):
    monkeypatch.setenv("DB_ENDPOINT", "127.0.0.1")
    monkeypatch.setenv("DB_PORT", "1")
    monkeypatch.setenv("DB_USERNAME", "app")
    monkeypatch.setenv("DB_PASSWORD", "x")
    assert main.database_ok() is False
{% else %}

def test_ready():
    assert client.get("/readyz").status_code == 200
{% endif -%}
