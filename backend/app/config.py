"""Environment settings shared by DAL Studio and Alembic."""

import os


def studio_env(key: str) -> str:
    """Allow existing deployments to keep their DAL_WEB_* settings."""
    return os.environ.get(f"DAL_STUDIO_{key}", os.environ.get(f"DAL_WEB_{key}", ""))
