from datetime import timedelta

import pytest

from app.api.dependencies.auth import SESSION_COOKIE_NAME
from app.utils.security import create_access_token


@pytest.mark.asyncio
@pytest.mark.parametrize("session", ["missing", "expired", "invalid", "valid"])
async def test_admin_page_requires_session_cookie(client, auth_headers, session):
    if session == "expired":
        client.cookies.set(SESSION_COOKIE_NAME, create_access_token({"sub": "admin"}, timedelta(minutes=-10)))
    elif session == "invalid":
        client.cookies.set(SESSION_COOKIE_NAME, "invalid")
    elif session == "valid":
        client.cookies.set(SESSION_COOKIE_NAME, auth_headers["Authorization"].split()[1])

    response = await client.get("/admin", headers=auth_headers, follow_redirects=False)
    assert response.headers["cache-control"] == "no-store"
    if session == "valid":
        assert response.status_code == 200
        assert "admin-20261230.js" in response.text
        assert 'id="article-import-modal"' in response.text
        assert 'id="login-modal"' in response.text
    else:
        assert response.status_code == 303
        assert response.headers["location"] == "/?login=admin"
    visits = await client.get("/api/v1/logs/visits", headers=auth_headers)
    assert visits.json()["total"] == 0
