"""Local review of the current app and the new design with a disposable store.

Run from the repository root with backend/.venv/bin/python docs/astroquant/preview.py
after building the frontend. This launcher does not change the installed app.
"""

import argparse
import os
import sys
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DIST = ROOT / "frontend" / "dist"

BANNER = """
<div style="display:flex;gap:18px;padding:8px 24px;background:#21262d;
            color:#c9d1d9;font-size:13px;flex-wrap:wrap">
  <strong style="color:#edbc41">DAL Studio · 本机评审</strong>
  <span>临时数据 · 停止服务后清空 · 示例估值日 2022-09-15</span>
  <a style="color:#75c6ef" href="/prototype.html" target="_blank" rel="noopener">
    打开设计原型与扩展工具 ↗
  </a>
</div>
"""


def review_app() -> FastAPI:
    # Import only after selecting the disposable store. app.main initializes it.
    os.environ.update(
        DAL_STUDIO_STORE="memory",
        WEBUI_CORS_ORIGINS="",
        WEBUI_SEED_DEMO="1",
    )
    sys.path.insert(0, str(ROOT / "backend"))
    from app.services.dal_gateway import DalGateway

    # Use the ValuationPanel example date before the shared gateway is created.
    # All original templates have matured by 2026.
    DalGateway().set_evaluation_date(2022, 9, 15)
    from app.main import app
    from app.services.store import is_memory_mode

    if not is_memory_mode():
        raise RuntimeError("Preview requires the memory store")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])
    app.mount("/assets", StaticFiles(directory=DIST / "assets"))

    # Keep the review copy usable without fetching the app's external web fonts.
    async def studio() -> HTMLResponse:
        shell = (DIST / "index.html").read_text(encoding="utf-8")
        return HTMLResponse(
            shell.replace("<body>", "<body>" + BANNER),
            headers={"Content-Security-Policy": "style-src 'self' 'unsafe-inline'"},
        )

    for path in (
        "/",
        "/dashboard",
        "/portfolios",
        "/trades",
        "/products",
        "/models",
        "/valuations",
        "/curves",
        "/curves/runs/{run_id}",
        "/curves/build-runs/{run_id}",
    ):
        app.add_api_route(path, studio, include_in_schema=False)

    source = (HERE / "prototype.html").read_text(encoding="utf-8")

    @app.get("/prototype.html", include_in_schema=False)
    async def prototype() -> HTMLResponse:
        return HTMLResponse(
            source.replace(
                '<html lang="zh-CN">', '<html lang="zh-CN" data-review="memory">'
            ),
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/index.html", include_in_schema=False)
    async def articles() -> FileResponse:
        return FileResponse(HERE / "index.html")

    @app.get("/dal-studio-plan.md", include_in_schema=False)
    async def plan() -> FileResponse:
        return FileResponse(HERE / "dal-studio-plan.md")

    @app.get("/astroquant.xlsx", include_in_schema=False)
    async def workbook() -> FileResponse:
        return FileResponse(HERE / "astroquant.xlsx")

    return app


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--port", type=int, default=8765)
    port = args.parse_args().port
    if not (DIST / "index.html").exists():
        args.error("Build the current application with (cd frontend && npm run build)")
    print(f"DAL Studio  http://127.0.0.1:{port}/products", flush=True)
    print(f"Product Builder  http://127.0.0.1:{port}/prototype.html", flush=True)
    uvicorn.run(review_app(), host="127.0.0.1", port=port)
