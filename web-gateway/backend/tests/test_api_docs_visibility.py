"""The interactive docs and the OpenAPI schema are served only outside production."""

from __future__ import annotations

import importlib

import pytest
from fastapi.testclient import TestClient

import main
from app.core.config import settings

PATHS = ("/docs", "/redoc", f"{settings.API_V1_PREFIX}/openapi.json")


@pytest.fixture
def app_in(monkeypatch):
    def build(environment: str):
        monkeypatch.setattr(settings, "ENVIRONMENT", environment)
        return importlib.reload(main).app

    yield build
    monkeypatch.undo()
    importlib.reload(main)


@pytest.mark.parametrize("path", PATHS)
def test_production_serves_no_api_docs(app_in, path):
    assert TestClient(app_in("production")).get(path).status_code == 404


@pytest.mark.parametrize("path", PATHS)
def test_development_still_serves_them(app_in, path):
    assert TestClient(app_in("development")).get(path).status_code == 200
