"""RunbookRehearsal API — mirrors the app's gap/drill scoring (v0.2.0).
Verdict integrity: skip never reads as pass, critical-path RTO/RPO,
wall-clock timing. Rehearsal only; key fields rejected (extra forbidden).
Negative durations rejected. Counts only are logged."""
import math

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field
from . import db

app = FastAPI(title="RunbookRehearsal API", version="0.2.0")

PLACEHOLDERS = {"", "tbd", "none", "n/a", "na", "unknown", "-", "--", "?", "todo",
                "to do", "pending", "unassigned", "nobody", "someone", "team", "x", "."}


def is_placeholder(v):
    return str(v or "").strip().lower().rstrip(".:") in PLACEHOLDERS


def js_round(n):
    """JS Math.round (half up), not Python banker's rounding."""
    return math.floor(n + 0.5)


def round1(n):
    return js_round(n * 10) / 10


class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    title: str
    owner: str = ""
    expectedMinutes: float | None = Field(default=None, ge=0)
    dependsOn: list[str] = Field(default_factory=list)
    verification: str = ""
    rollback: str = ""
    body: str | None = None


class Runbook(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = "rb"
    title: str = "Runbook"
    service: str = ""
    rtoMinutes: float | None = Field(default=None, ge=0)
    rpoMinutes: float | None = Field(default=None, ge=0)
    cadenceDays: float | None = Field(default=None, ge=0)
    steps: list[Step] = Field(default_factory=list)


class Result(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str = "pending"
    actualMinutes: float | None = Field(default=None, ge=0)
    notes: str = ""
    evidenceNote: str | None = None
    evidenceUrl: str | None = None
    evidenceAt: str | None = None


class DrillIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runbook: Runbook
    results: dict[str, Result] = Field(default_factory=dict)
    wallClockMinutes: float | None = Field(default=None, ge=0)
    rpoActualMinutes: float | None = Field(default=None, ge=0)


def validate_deps(rb: Runbook):
    ids = {s.id for s in rb.steps}
    by_id = {s.id: s for s in rb.steps}
    missing, self_deps, cycles = [], [], []
    for s in rb.steps:
        for d in s.dependsOn:
            if d == s.id:
                self_deps.append(s.title)
            elif d not in ids:
                missing.append({"step": s.title, "dep": d})
    mark, stack, order = {}, [], []

    def visit(sid):
        mark[sid] = 1
        stack.append(sid)
        for d in by_id[sid].dependsOn:
            if d not in ids or d == sid:
                continue
            if mark.get(d) == 1:
                cycles.append([by_id[x].title for x in stack[stack.index(d):]] + [by_id[d].title])
            elif not mark.get(d):
                visit(d)
        stack.pop()
        mark[sid] = 2
        order.append(sid)

    for s in rb.steps:
        if not mark.get(s.id):
            visit(s.id)
    broken = bool(cycles or self_deps or missing)
    return {"missing": missing, "selfDeps": self_deps, "cycles": cycles,
            "order": None if broken else order}


def critical_path(rb: Runbook):
    if not rb.steps or any(s.expectedMinutes is None for s in rb.steps):
        return {"minutes": None, "path": []}
    if validate_deps(rb)["order"] is None:
        return {"minutes": None, "path": []}
    by_id = {s.id: s for s in rb.steps}
    memo = {}

    def solve(sid):
        if sid in memo:
            return memo[sid]
        s = by_id[sid]
        best_total, best_path = 0, []
        for d in s.dependsOn:
            total, path = solve(d)
            if total > best_total:
                best_total, best_path = total, path
        memo[sid] = (best_total + s.expectedMinutes, best_path + [s.title])
        return memo[sid]

    best = (0, [])
    for s in rb.steps:
        r = solve(s.id)
        if r[0] > best[0]:
            best = r
    return {"minutes": round1(best[0]), "path": best[1]}


def gaps(rb: Runbook):
    no_owner = [s.title for s in rb.steps if is_placeholder(s.owner)]
    no_ver = [s.title for s in rb.steps if is_placeholder(s.verification)]
    no_rb = [s.title for s in rb.steps if is_placeholder(s.rollback)]
    no_exp = [s.title for s in rb.steps if s.expectedMinutes is None]
    expected_total = round1(sum(s.expectedMinutes for s in rb.steps)) if rb.steps and not no_exp else None
    cp = critical_path(rb)
    rto_feasible = None if rb.rtoMinutes is None or cp["minutes"] is None else cp["minutes"] <= rb.rtoMinutes
    if not rb.steps:
        return {"total": 0, "noOwner": no_owner, "noVerification": no_ver, "noRollback": no_rb,
                "noExpected": no_exp, "expectedTotal": None, "expectedCritical": None,
                "criticalPath": [], "rtoFeasible": None, "readiness": None,
                "deductions": ["No steps — readiness unknown"]}
    dep = validate_deps(rb)
    deductions, score = [], 100

    def per(n, w, label):
        nonlocal score
        if n:
            d = max(1, js_round(n / len(rb.steps) * w))
            score -= d
            deductions.append(f"−{d} {label} ({n}/{len(rb.steps)})")

    per(len(no_owner), 25, "steps without owner")
    per(len(no_ver), 30, "steps without verification check")
    per(len(no_rb), 25, "steps without rollback")
    per(len(no_exp), 10, "steps without expected duration")
    if dep["missing"]:
        score -= 10
        deductions.append(f"−10 missing dependencies ({len(dep['missing'])})")
    if dep["cycles"] or dep["selfDeps"]:
        score -= 20
        deductions.append("−20 dependency cycle/self-dependency")
    if rb.rtoMinutes is None:
        score -= 5
        deductions.append("−5 no RTO target set")
    if rto_feasible is False:
        score -= 15
        deductions.append(f"−15 expected critical path {cp['minutes']} min already exceeds RTO {rb.rtoMinutes} min — infeasible before drilling")
    readiness = max(0, min(99 if deductions else 100, score))
    return {"total": len(rb.steps), "noOwner": no_owner, "noVerification": no_ver,
            "noRollback": no_rb, "noExpected": no_exp, "expectedTotal": expected_total,
            "expectedCritical": cp["minutes"], "criticalPath": cp["path"],
            "rtoFeasible": rto_feasible, "readiness": readiness, "deductions": deductions}


def drill_score(rb: Runbook, results: dict[str, Result], wall=None, rpo_actual=None):
    counts = {"pass": 0, "fail": 0, "blocked": 0, "skip": 0, "pending": 0}
    actual, unknown = 0.0, 0
    for s in rb.steps:
        r = results.get(s.id)
        st = r.status if r and r.status in counts else "pending"
        counts[st] += 1
        if st in ("pass", "fail"):
            if r is None or r.actualMinutes is None:
                unknown += 1
            else:
                actual += r.actualMinutes
    total = len(rb.steps)
    decided = counts["pass"] + counts["fail"] + counts["blocked"]
    pass_rate = js_round(counts["pass"] / total * 100) if total and decided else None
    complete = bool(total) and not counts["pending"] and not counts["skip"] \
        and not counts["blocked"] and not counts["fail"]
    actual_total = round1(actual) if total and decided and not unknown \
        and not counts["pending"] and not counts["blocked"] and not counts["skip"] else None
    rto_basis = (wall if wall is not None else actual_total) if complete else None
    if rb.rtoMinutes is None or rto_basis is None:
        rto = "unknown"
    else:
        rto = "met" if rto_basis <= rb.rtoMinutes else "exceeded"
    if rb.rpoMinutes is None or rpo_actual is None or not complete:
        rpo = "unknown"
    else:
        rpo = "met" if rpo_actual <= rb.rpoMinutes else "exceeded"
    if not total:
        verdict = "No steps — result unknown"
    elif not decided and not counts["skip"]:
        verdict = "Not drilled yet — result unknown"
    elif counts["fail"] or counts["blocked"]:
        verdict = "Gaps found — fix and re-drill"
    elif counts["pending"]:
        verdict = f"Incomplete — {counts['pending']} step(s) not attempted"
    elif counts["skip"]:
        verdict = f"Incomplete — {counts['skip']} step(s) skipped, not a pass"
    elif rto == "exceeded":
        verdict = "All steps passed but RTO exceeded"
    elif rto == "met":
        verdict = "Drill passed within RTO"
    else:
        verdict = "Steps passed — RTO unknown"
    g = gaps(rb)
    return {**counts, "total": total, "passRate": pass_rate, "actualTotal": actual_total,
            "actualUnknown": unknown, "wallClockMinutes": wall, "rtoBasisMinutes": rto_basis,
            "expectedTotal": g["expectedTotal"], "expectedCritical": g["expectedCritical"],
            "rto": rto, "rpo": rpo, "complete": complete, "verdict": verdict}


@app.on_event("startup")
def startup():
    db.init()


@app.get("/health")
def health():
    return {"ok": True, "app": "RunbookRehearsal", "version": "0.2.0", "llm_calls": 0}


@app.post("/analyze")
def analyze(rb: Runbook):
    g = gaps(rb)
    try:
        db.insert_log(g["total"], g["readiness"], 0, 0, 0)
    except Exception:
        pass
    return {"gaps": g, "dependencies": validate_deps(rb)}


@app.post("/drill-score")
def score(payload: DrillIn):
    sc = drill_score(payload.runbook, payload.results,
                     payload.wallClockMinutes, payload.rpoActualMinutes)
    try:
        db.insert_log(len(payload.runbook.steps), gaps(payload.runbook)["readiness"],
                      sc["pass"], sc["fail"], sc["blocked"])
    except Exception:
        pass
    return sc
