"""Runtime concurrency control for the Mua integration."""
import json
import os
from pathlib import Path
import threading
import time
from fastapi import Depends
from pydantic import BaseModel, Field


class SchedulerUpdate(BaseModel):
    max_concurrency: int = Field(ge=1, le=8)


class RuntimeScheduler:
    def __init__(self, default, data_dir):
        self.path = Path(data_dir) / "mua-scheduler.json"
        self.cond = threading.Condition()
        self.active = 0
        self.limit = max(1, int(default))
        if self.path.exists():
            value = json.loads(self.path.read_text(encoding="utf-8"))
            self.limit = SchedulerUpdate(**value).max_concurrency

    def acquire(self, blocking=True, timeout=-1):
        deadline = None if timeout is None or timeout < 0 else time.monotonic() + timeout
        with self.cond:
            while self.active >= self.limit:
                if not blocking:
                    return False
                remaining = None if deadline is None else deadline - time.monotonic()
                if remaining is not None and remaining <= 0:
                    return False
                self.cond.wait(remaining)
            self.active += 1
            return True

    def release(self):
        with self.cond:
            if self.active <= 0:
                raise RuntimeError("并发槽位已释放")
            self.active -= 1
            self.cond.notify_all()

    def locked(self):
        with self.cond:
            return self.active > 0

    def settings(self):
        with self.cond:
            return {"max_concurrency": self.limit, "active": self.active}

    def update(self, value):
        with self.cond:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(value.model_dump_json(), encoding="utf-8")
            os.replace(tmp, self.path)
            self.limit = value.max_concurrency
            self.cond.notify_all()
            return self.settings()

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, *exc):
        self.release()


def install(app, auth, scheduler):
    def read():
        return scheduler.settings()

    def update(req: SchedulerUpdate):
        return scheduler.update(req)

    app.add_api_route("/admin/scheduler", read, methods=["GET"], dependencies=[Depends(auth)])
    app.add_api_route("/admin/scheduler", update, methods=["PATCH"], dependencies=[Depends(auth)])
