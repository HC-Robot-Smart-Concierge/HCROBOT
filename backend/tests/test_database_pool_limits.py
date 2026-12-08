import asyncio
import os
import time
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.database import _resilient_asyncpg_connect, connection_pool_limits
from app.middlewares.error_handler import GlobalExceptionMiddleware


def test_supabase_session_pool_fits_below_provider_client_limit():
    limits = connection_pool_limits('postgresql+asyncpg://user:pass@aws-0-test.pooler.supabase.com:5432/postgres')
    assert limits == {"pool_size": 3, "max_overflow": 2}
    assert sum(limits.values()) < 15


def test_transaction_pooler_and_direct_database_keep_existing_limits():
    for url in [
        'postgresql+asyncpg://user:pass@aws-0-test.pooler.supabase.com:6543/postgres',
        'postgresql+asyncpg://user:pass@localhost:5432/postgres',
    ]:
        assert connection_pool_limits(url) == {"pool_size": 10, "max_overflow": 10}


def test_resilient_asyncpg_connect_retries_timeout():
    mock_conn = object()
    connect_mock = AsyncMock(side_effect=[TimeoutError(), TimeoutError(), mock_conn])
    with patch("asyncpg.connect", connect_mock):
        result = asyncio.run(_resilient_asyncpg_connect(host="example.com", timeout=4))
    assert result is mock_conn
    assert connect_mock.await_count == 3


def test_global_exception_middleware_logs_without_closure_nameerror(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    app = FastAPI()
    app.add_middleware(GlobalExceptionMiddleware)

    @app.get("/boom")
    async def boom():
        raise TimeoutError()

    with TestClient(app) as client:
        response = client.get("/boom")
        assert response.status_code == 500
        assert response.json()["error_code"] == "INTERNAL_SERVER_ERROR"
        time.sleep(0.15)

    log_file = tmp_path / "unhandled_exception.log"
    assert os.path.exists(log_file)
    assert "TimeoutError:" in log_file.read_text(encoding="utf-8")
