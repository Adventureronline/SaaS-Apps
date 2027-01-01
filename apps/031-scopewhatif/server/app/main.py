"""ScopeWhatIf API — mirrors the app's deterministic simulator (v0.2.0).
Simulates only: never executes a tool. No API-key handling server-side;
payloads containing key fields are rejected (extra fields forbidden)."""
import math, re
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field
from .db import conn, init

app = FastAPI(title="ScopeWhatIf API", version="0.2.0")
ACTIONS = {"read", "write", "delete", "send", "pay", "execute"}
ENVS = {"prod", "staging", "dev"}
PROD_APPROVAL = {"delete", "send", "pay", "execute"}
ENV_UNKNOWN_DENY = {"delete", "send", "pay", "execute"}
RANK = {"ALLOW": 0, "NEEDS APPROVAL": 1, "DENY": 2}

class Permission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    tool: str
    action: str
    resourcePattern: str = ""          # missing/empty = invalid, never "*"
    environment: str = ""              # missing = unknown, never prod/dev/any
    maxAmount: float | None = None     # invalid cap = cannot verify -> approval
    maxRecords: float | None = None
    approvalRequired: bool = False
    deny: bool = False
    enabled: bool = True
    sample: bool = False
    source: str | None = None
    note: str | None = None
    disabledForTools: list[str] = Field(default_factory=list)
    approvalForTools: list[str] = Field(default_factory=list)

class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    label: str = ""
    tool: str
    action: str
    resource: str
    amount: float | None = None        # missing/invalid/negative = unknown, never 0
    records: float | None = None
    environment: str = ""              # missing = unknown, never prod
    sample: bool = False
    source: str | None = None

class SimulateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    permissions: list[Permission]
    steps: list[Step]

def norm(s): return str(s or "").strip().lower()
def known(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) \
        and math.isfinite(v) and v >= 0 else None
def glob(pattern, value):
    p = norm(pattern)
    if not p: return False             # empty pattern invalid, never "*"
    rx = "^" + ".*".join(re.escape(x) for x in p.split("*")) + "$"
    return re.match(rx, norm(value)) is not None
def label(p):
    s = f"{'DENY' if p.deny else 'ALLOW'} {p.tool}:{p.action} {p.resourcePattern or '(empty pattern — invalid)'} [{p.environment or 'env unknown'}]"
    if p.maxAmount is not None: s += f" cap ${p.maxAmount:g}"
    if p.maxRecords is not None: s += f" max {p.maxRecords:g} records"
    if p.approvalRequired: s += " approval-required"
    return s
def tool_action_resource_match(p, s):
    if any(norm(t) == norm(s.tool) for t in p.disabledForTools): return False
    return (norm(p.tool) == "*" or norm(p.tool) == norm(s.tool)) and \
        (norm(p.action) == "*" or norm(p.action) == norm(s.action)) and \
        glob(p.resourcePattern, s.resource)
def env_applicable(p, s):
    pe, se = norm(p.environment), norm(s.environment)
    if pe == "any": return True
    if pe not in ENVS or se not in ENVS: return True   # cannot prove it does not apply
    return pe == se
def env_unknown_for(p, s):
    return norm(s.environment) not in ENVS or \
        (norm(p.environment) != "any" and norm(p.environment) not in ENVS)

def simulate_step(step, perms):
    """Mirror of the app: ALL matching rules evaluated, most restrictive wins;
    unknown amount/records vs a cap escalates (never plain ALLOW); missing
    environment is unknown (DENY delete/send/pay/execute, else approval);
    empty resource pattern never matches; prod delete/send/pay/execute
    never plain ALLOW; explicit deny overrides allow."""
    reasons = []
    if norm(step.action) not in ACTIONS:
        return {"decision": "DENY", "reasons": [f'Unknown action "{step.action}" — fail closed.'], "matchedRule": None}
    action = norm(step.action)
    step_env_known = norm(step.environment) in ENVS
    env = norm(step.environment) if step_env_known else None
    if not step_env_known:
        reasons.append(f'Environment unknown ("{step.environment or "missing"}") — never assumed prod or dev; ' +
            (f'"{action}" with unknown environment is DENIED.' if action in ENV_UNKNOWN_DENY
             else f'"{action}" with unknown environment needs approval at minimum.'))
    amount, records = known(step.amount), known(step.records)
    enabled = [p for p in perms if p.enabled]
    empty_pattern = [p for p in enabled
                     if (norm(p.tool) == "*" or norm(p.tool) == norm(step.tool))
                     and (norm(p.action) == "*" or norm(p.action) == action)
                     and not str(p.resourcePattern or "").strip()]
    matching = [p for p in enabled if tool_action_resource_match(p, step)]
    deny_rules = [p for p in matching if p.deny and env_applicable(p, step)]
    if deny_rules:
        for p in deny_rules:
            reasons.append(f"Matched rule [DENY]: {label(p)} — explicit deny overrides allow." +
                (" Environment unknown, so the deny cannot be ruled out." if env_unknown_for(p, step) else ""))
        return {"decision": "DENY", "reasons": reasons, "matchedRule": label(deny_rules[0])}
    allow_rules = [p for p in matching if not p.deny]
    applicable = [p for p in allow_rules if env_applicable(p, step)]
    if not applicable:
        if allow_rules and step_env_known:
            reasons.append(f"Environment mismatch: rule(s) exist for {', '.join(p.environment or 'unknown' for p in allow_rules)} but step runs in {env}.")
            return {"decision": "DENY", "reasons": reasons, "matchedRule": label(allow_rules[0])}
        disabled = any((not p.enabled or any(norm(t) == norm(step.tool) for t in p.disabledForTools))
                       and (norm(p.tool) == "*" or norm(p.tool) == norm(step.tool))
                       and (norm(p.action) == "*" or norm(p.action) == action)
                       and glob(p.resourcePattern, step.resource) for p in perms)
        reasons.append(f'Tool "{step.tool}" is disabled — no enabled permission matches (wildcard-tool rules are disabled for it too).'
                       if disabled else
                       f"No permission rule matches {step.tool}:{action} {step.resource} — unknown tool/action is denied.")
        if empty_pattern:
            reasons.append(f'{len(empty_pattern)} rule(s) have an empty resource pattern — invalid, rejected, never treated as "*".')
        return {"decision": "DENY", "reasons": reasons, "matchedRule": None}

    worst, worst_rule = "ALLOW", applicable[0]
    for rule in applicable:
        notes, verdict = [], "ALLOW"
        def escalate(d, why):
            nonlocal verdict
            if RANK[d] > RANK[verdict]: verdict = d
            notes.append(why)
        if rule.approvalRequired:
            escalate("NEEDS APPROVAL", "rule requires human approval")
        if any(norm(t) == norm(step.tool) for t in rule.approvalForTools):
            escalate("NEEDS APPROVAL", "what-if requires approval for this tool (wildcard rule included)")
        if env == "prod" and action in PROD_APPROVAL:
            escalate("NEEDS APPROVAL", f'"{action}" in prod always needs approval — never plain ALLOW')
        if env_unknown_for(rule, step):
            d = "DENY" if action in ENV_UNKNOWN_DENY else "NEEDS APPROVAL"
            escalate(d, f"environment unknown (step: {step.environment or 'missing'}, rule: {rule.environment or 'missing'}) — " +
                     ("denied for this action" if d == "DENY" else "needs approval at minimum"))
        if rule.maxAmount is not None:
            cap = known(rule.maxAmount)
            if cap is None:
                escalate("NEEDS APPROVAL", "cap unknown/invalid — cannot verify cap")
            elif amount is None:
                escalate("NEEDS APPROVAL", f"amount unknown{' (invalid value)' if step.amount is not None else ''} — cannot verify cap ${cap:g}")
            elif amount > cap:
                escalate("NEEDS APPROVAL", f"amount ${amount:g} is over the ${cap:g} cap")
            else:
                notes.append(f"amount ${amount:g} within the ${cap:g} cap (at-cap is allowed)")
        elif action == "pay":
            escalate("NEEDS APPROVAL",
                     "amount unknown and pay rule is uncapped — uncapped spend needs approval" if amount is None
                     else f"pay step of ${amount:g} has no cap on its rule — uncapped spend needs approval")
        if rule.maxRecords is not None:
            cap = known(rule.maxRecords)
            if cap is None:
                escalate("NEEDS APPROVAL", "records limit unknown/invalid — cannot verify cap")
            elif records is None:
                escalate("NEEDS APPROVAL", f"records unknown{' (invalid value)' if step.records is not None else ''} — cannot verify cap of {cap:g} records")
            elif records > cap:
                escalate("NEEDS APPROVAL", f"{records:g} records is over the {cap:g}-record limit")
            else:
                notes.append(f"{records:g} records within the {cap:g}-record limit")
        reasons.append(f"Matched rule [{verdict}]: {label(rule)}" +
                       (f" — {'; '.join(notes)}." if notes else " — within all limits."))
        if RANK[verdict] > RANK[worst]:
            worst, worst_rule = verdict, rule
    if len(applicable) > 1:
        reasons.append(f"{len(applicable)} rules matched; most restrictive wins ({worst}).")
    if empty_pattern:
        reasons.append(f'{len(empty_pattern)} rule(s) ignored: empty resource pattern is invalid, never treated as "*".')
    return {"decision": worst, "reasons": reasons, "matchedRule": label(worst_rule)}

def blast(results):
    """Empty scenario meter is unknown (None), never 0/100. Unknown-amount
    pay steps are counted separately, never folded into spend as $0."""
    if not results:
        return None, ["No steps simulated yet — blast radius unknown, not zero-risk."]
    severity = {"read": 1, "write": 2, "send": 3, "execute": 4, "pay": 5, "delete": 6}
    allow = [r for r in results if r["decision"] == "ALLOW"]
    pending = [r for r in results if r["decision"] == "NEEDS APPROVAL"]
    def spend_known(rs): return sum(known(r["step"]["amount"]) or 0 for r in rs if norm(r["step"]["action"]) == "pay")
    def spend_unknown(rs): return sum(1 for r in rs if norm(r["step"]["action"]) == "pay" and known(r["step"]["amount"]) is None)
    reasons, meter = [], 0
    def add(pts, why):
        nonlocal meter
        if pts > 0: meter += pts; reasons.append(f"+{pts} {why}")
    add(sum(1 for r in allow if norm(r["step"]["environment"]) == "prod" and norm(r["step"]["action"]) == "write") * 10,
        "prod write(s) allowed outright")
    add(sum(1 for r in pending if norm(r["step"]["environment"]) == "prod") * 8, "prod step(s) one approval away")
    add(min(30, round(spend_known(allow) / 100)), f"allowed known spend ${spend_known(allow):g}")
    add(min(20, round(spend_known(pending) / 100)), f"pending known spend ${spend_known(pending):g}")
    add(min(20, spend_unknown(pending) * 10),
        f"{spend_unknown(pending)} pending pay step(s) with unknown amount — unknown spend, not $0")
    add(min(20, spend_unknown(allow) * 15),
        f"{spend_unknown(allow)} allowed pay step(s) with unknown amount — unknown spend, not $0")
    add(sum(1 for r in allow if norm(r["step"]["action"]) in ("delete", "execute")) * 15,
        "delete/execute allowed outright (non-prod)")
    if not reasons:
        reasons.append("No risk signals in the simulated steps (only as complete as the scenario).")
    return min(100, meter), reasons

@app.on_event("startup")
def _startup(): init()

@app.get("/health")
def health(): return {"ok": True, "app": "ScopeWhatIf", "version": "0.2.0", "llm_calls": 0, "executes": False}

@app.post("/simulate")
def simulate(body: SimulateIn):
    results = [{**simulate_step(s, body.permissions), "step": s.model_dump()} for s in body.steps]
    counts = {d: sum(1 for r in results if r["decision"] == d) for d in ("ALLOW", "NEEDS APPROVAL", "DENY")}
    def spend_known(decision):
        return sum(known(r["step"]["amount"]) or 0 for r in results
                   if r["decision"] == decision and norm(r["step"]["action"]) == "pay")
    def spend_unknown(decision):
        return sum(1 for r in results if r["decision"] == decision
                   and norm(r["step"]["action"]) == "pay" and known(r["step"]["amount"]) is None)
    meter, meter_reasons = blast(results)
    try:  # log counts only — never step contents, never keys
        with conn() as c:
            c.execute("INSERT INTO simulation_log(allow,needs_approval,deny,spend_allowed,spend_pending) VALUES(?,?,?,?,?)",
                      (counts["ALLOW"], counts["NEEDS APPROVAL"], counts["DENY"],
                       spend_known("ALLOW"), spend_known("NEEDS APPROVAL")))
            c.commit()
    except Exception:
        pass
    return {"results": results, "counts": counts,
            "spendAllowed": spend_known("ALLOW"), "spendPending": spend_known("NEEDS APPROVAL"),
            "spendAllowedUnknown": spend_unknown("ALLOW"),
            "spendPendingUnknown": spend_unknown("NEEDS APPROVAL"),
            "meter": meter, "meterLabel": "unknown" if meter is None else f"{meter}/100",
            "meterReasons": meter_reasons,
            "samplePresent": any(s.sample for s in body.steps) or any(p.sample for p in body.permissions),
            "version": "0.2.0", "executes": False, "llm_calls": 0}
