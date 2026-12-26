"""Preview user-supplied scenario values without writing a portfolio valuation."""

import asyncio

from fastapi import APIRouter, Depends, HTTPException

from app.dependencies import store_dependency
from app.schemas.xva import ExposureSnapshot, NettingSet, XvaPreview, XvaPreviewRequest
from app.services.xva import calculate, snapshot

router = APIRouter(prefix="/api/xva", tags=["xVA"])


@router.post("/snapshots")
async def preview_snapshot(
    selection: NettingSet, store=Depends(store_dependency)
) -> ExposureSnapshot:
    try:
        return snapshot(store, selection)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/previews")
async def preview_xva(request: XvaPreviewRequest, store=Depends(store_dependency)) -> XvaPreview:
    try:
        source = snapshot(store, request.selection) if request.selection is not None else None
        return await asyncio.to_thread(calculate, request, source)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
