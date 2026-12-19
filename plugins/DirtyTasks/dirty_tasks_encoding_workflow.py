"""Small journal for encoding, exclusive publication, and scene attachment."""
from typing import Any, TypedDict

class OperationJournal(TypedDict, total=False):
    id: str
    sceneId: str
    fileId: str
    source: str
    destination: str
    status: str
    rule: dict[str, Any]

class Run(TypedDict):
    id: str
    status: str
    created: float
    settings: dict[str, Any]
    rulesDigest: str
    automatic: bool
    operations: list[OperationJournal]

RUN_TRANSITIONS = {
    # A queued run whose Stash task is gone can stop and release the file reservation.
    "queued": {"running", "failed", "queued", "reconciling", "paused", "cancelled", "recovery"},
    "running": {"reconciling", "recovery", "completed", "failed", "cancelled", "queued", "paused"},
    "paused": {"queued", "cancelled"},
    "reconciling": {"finalizing", "recovery", "reconciling", "queued", "paused", "cancelled"},
    "finalizing": {"queued", "recovery", "reconciling", "paused", "cancelled"},
    "recovery": {"queued", "reconciling", "cancelled", "paused", "recovery", "completed", "failed"},
    "completed": set(), "cancelled": set(), "failed": set(),
}

def transition_run(run, status, persist, *, expected=None):
    previous = run["status"]
    if expected is not None and previous != expected:
        return False
    if status not in RUN_TRANSITIONS.get(previous, set()):
        raise RuntimeError(f"Invalid encoding run transition: {previous} -> {status}")
    run["status"] = status
    persist("run", run)
    return True
