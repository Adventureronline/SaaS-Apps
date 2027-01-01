"""RunbookRehearsal API — mirrors the app's gap/drill scoring (v0.1.0).
Rehearsal only. No secret handling server-side; payloads containing key
fields are rejected (extra fields forbidden). Counts only are logged."""
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field
from . import db

app = FastAPI(title="RunbookRehearsal API", version="0.1.0")


class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    title: str
    owner: str = ""
    expectedMinutes: float | None = None
    dependsOn: list[str] = Field(default_factory=list)
    verification: str = ""
    rollback: str = ""


class Runbook(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = "rb"
    title: str = "Runbook"
    service: str = ""
    rtoMinutes: float | None = None
    cadenceDays: float | None = None
    steps: list[Step] = Field(default_factory=list)


class Result(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str = "pending"
    actualMinutes: float | None = None
    notes: str = ""


class DrillIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runbook: Runbook
    results: dict[str, Result] = Field(default_factory=dict)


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
    return {"missing": missing, "selfDeps": self_deps, "cycles": cycles,
            "order": None if cycles or self_deps else order}


def gaps(rb: Runbook):
    no_owner = [s.title for s in rb.steps if not s.owner.strip()]
    no_ver = [s.title for s in rb.steps if not s.verification.strip()]
    no_rb = [s.title for s in rb.steps if not s.rollback.strip()]
    no_exp = [s.title for s in rb.steps if s.expectedMinutes is None]
    expected_total = sum(s.expectedMinutes for s in rb.steps) if rb.steps and not no_exp else None
    if not rb.steps:
        return {"total": 0, "noOwner": no_owner, "noVerification": no_ver, "noRollback": no_rb,
                "noExpected": no_exp, "expectedTotal": None, "readiness": None,
                "deductions": ["No steps — readiness unknown"]}
    dep = validate_deps(rb)
    deductions, score = [], 100

    def per(n, w, label):
        nonlocal score
        if n:
            d = round(n / len(rb.steps) * w)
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
    return {"total": len(rb.steps), "noOwner": no_owner, "noVerification": no_ver,
            "noRollback": no_rb, "noExpected": no_exp, "expectedTotal": expected_total,
            "readiness": max(0, score), "deductions": deductions}


def drill_score(rb: Runbook, results: dict[str, Result]):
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
    decided = counts["pass"] + counts["fail"] + counts["blocked"]
    pass_rate = round(counts["pass"] / decided * 100) if decided else None
    complete = counts["pending"] == 0 and counts["blocked"] == 0
    actual_total = actual if decided and not unknown and not counts["pending"] and not counts["blocked"] else None
    if rb.rtoMinutes is None or actual_total is None or not complete:
        rto = "unknown"
    else:
        rto = "met" if actual_total <= rb.rtoMinutes else "exceeded"
    if not decided:
        verdict = "Not drilled yet — result unknown"
    elif counts["fail"] or counts["blocked"]:
        verdict = "Gaps found — fix and re-drill"
    elif counts["pending"]:
        verdict = "Drill incomplete"
    elif rto == "exceeded":
        verdict = "All steps passed but RTO exceeded"
    elif rto == "met":
        verdict = "Drill passed within RTO"
    else:
        verdict = "Steps passed — RTO unknown"
    return {**counts, "passRate": pass_rate, "actualTotal": actual_total,
            "actualUnknown": unknown, "expectedTotal": gaps(rb)["expectedTotal"],
            "rto": rto, "verdict": verdict}


@app.on_event("startup")
def startup():
    db.init()


@app.get("/health")
def health():
    return {"ok": True, "app": "RunbookRehearsal", "version": "0.1.0", "llm_calls": 0}


@app.post("/analyze")
def analyze(rb: Runbook):
    g = gaps(rb)
    try:
        with db.conn() as c:
            c.execute("INSERT INTO drill_log(steps,readiness,pass,fail,blocked) VALUES (?,?,?,?,?)",
                      (g["total"], g["readiness"], 0, 0, 0))
            c.commit()
    except Exception:
        pass
    return {"gaps": g, "dependencies": validate_deps(rb)}


@app.post("/drill-score")
def score(payload: DrillIn):
    sc = drill_score(payload.runbook, payload.results)
    try:
        with db.conn() as c:
            c.execute("INSERT INTO drill_log(steps,readiness,pass,fail,blocked) VALUES (?,?,?,?,?)",
                      (len(payload.runbook.steps), gaps(payload.runbook)["readiness"],
                       sc["pass"], sc["fail"], sc["blocked"]))
            c.commit()
    except Exception:
        pass
    return sc
