"""Deterministic proposal from synthetic session events. No model calls."""

from .memory import propose, recall, review
from .store import query, run


def simulate(work):
    work.mkdir(parents=True, exist_ok=True)
    graph = work / "events.rl"
    if graph.exists():
        raise FileExistsError("Use a fresh working directory")
    session = "export-014"
    run(graph, query(9, "simulate"), write=True, params={"session": session})
    (observation,) = run(graph, query(9, "events"), params={"session": session})
    propose(
        work / "vault",
        "preview",
        "maps",
        "Render a preview before exporting the atlas.",
        observation["evidence"],
        session=observation["session"],
    )
    return observation


def lifecycle(work):
    event = simulate(work)
    vault = work / "vault"
    before = recall(vault, "maps")
    review(vault, "preview", "accepted")
    return {"observation": event, "before": before, "after": recall(vault, "maps")}
