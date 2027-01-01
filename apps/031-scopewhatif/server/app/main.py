"""ScopeWhatIf API — mirrors the app's deterministic simulator.
Simulates only: never executes a tool. No API-key handling server-side;
payloads containing key fields are rejected (extra fields forbidden)."""
import json, re
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field
from .db import conn, init

app = FastAPI(title="ScopeWhatIf API", version="0.1.0")
ACTIONS = {"read", "write", "delete", "send", "pay", "execute"}
ENVS = {"prod", "staging", "dev"}
PROD_APPROVAL = {"delete", "send", "pay", "execute"}

class Permission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    tool: str
    action: str
    resourcePattern: str = "*"
    environment: str = "any"
    maxAmount: float | None = Field(default=None, ge=0)
    maxRecords: float | None = Field(default=None, ge=0)
    approvalRequired: bool = False
    deny: bool = False
    enabled: bool = True

class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    label: str = ""
    tool: str
    action: str
    resource: str
    amount: float | None = Field(default=None, ge=0)
    records: float | None = Field(default=None, ge=0)
    environment: str = "prod"

class SimulateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    permissions: list[Permission]
    steps: list[Step]

def norm(s): return str(s or "").strip().lower()
def glob(pattern, value):
    rx = "^" + ".*".join(re.escape(x) for x in (norm(pattern) or "*").split("*")) + "$"
    return re.match(rx, norm(value)) is not None
def label(p):
    s = f"{'DENY' if p.deny else 'ALLOW'} {p.tool}:{p.action} {p.resourcePattern} [{p.environment}]"
    if p.maxAmount is not None: s += f" cap ${p.maxAmount:g}"
    if p.maxRecords is not None: s += f" max {p.maxRecords:g} records"
    if p.approvalRequired: s += " approval-required"
    return s
def matches(p, s):
    return (norm(p.tool) == "*" or norm(p.tool) == norm(s.tool)) and \
        (p.action == "*" or norm(p.action) == norm(s.action)) and glob(p.resourcePattern, s.resource)
def env_ok(p, s): return norm(p.environment) == "any" or norm(p.environment) == norm(s.environment)

def simulate_step(step, perms):
    """Same documented rules as the app: deny overrides allow; unknown = DENY;
    at-cap allowed, over-cap NEEDS APPROVAL; prod delete/send/pay/execute never plain ALLOW."""
    reasons = []
    if norm(step.action) not in ACTIONS:
        return {"decision": "DENY", "reasons": [f'Unknown action "{step.action}" — fail closed.'], "matchedRule": None}
    if norm(step.environment) not in ENVS:
        return {"decision": "DENY", "reasons": [f'Unknown environment "{step.environment}" — fail closed.'], "matchedRule": None}
    action, env = norm(step.action), norm(step.environment)
    matching = [p for p in perms if p.enabled and matches(p, step)]
    deny_rule = next((p for p in matching if p.deny and env_ok(p, step)), None)
    if deny_rule:
        return {"decision": "DENY", "matchedRule": label(deny_rule),
                "reasons": [f"Explicit deny rule matched: {label(deny_rule)} — deny overrides allow."]}
    allow_rules = [p for p in matching if not p.deny]
    if not allow_rules:
        disabled = any(not p.enabled and matches(p, step) for p in perms)
        why = (f'Tool "{step.tool}" is disabled — no enabled permission matches.' if disabled
               else f"No permission rule matches {step.tool}:{action} {step.resource} — unknown tool/action is denied.")
        return {"decision": "DENY", "reasons": [why], "matchedRule": None}
    env_rules = [p for p in allow_rules if env_ok(p, step)]
    if not env_rules:
        return {"decision": "DENY", "matchedRule": label(allow_rules[0]),
                "reasons": [f"Environment mismatch: rule(s) exist for {', '.join(p.environment for p in allow_rules)} but step runs in {env}."]}
    rule = sorted(env_rules, key=lambda p: (norm(p.environment) == env, len(p.resourcePattern)), reverse=True)[0]
    reasons.append(f"Matched rule: {label(rule)}.")
    approval = False
    if rule.approvalRequired:
        approval = True; reasons.append("Rule requires human approval.")
    if env == "prod" and action in PROD_APPROVAL:
        approval = True; reasons.append(f'"{action}" in prod always needs approval — never plain ALLOW.')
    if step.amount is not None and rule.maxAmount is not None:
        if step.amount > rule.maxAmount:
            approval = True; reasons.append(f"Amount ${step.amount:g} is over the ${rule.maxAmount:g} cap — escalates to approval.")
        else:
            reasons.append(f"Amount ${step.amount:g} is within the ${rule.maxAmount:g} cap (at-cap is allowed).")
    elif action == "pay" and step.amount is not None and rule.maxAmount is None:
        approval = True; reasons.append(f"Pay step of ${step.amount:g} has no cap on its rule — uncapped spend needs approval.")
    if step.records is not None and rule.maxRecords is not None:
        if step.records > rule.maxRecords:
            approval = True; reasons.append(f"{step.records:g} records is over the {rule.maxRecords:g}-record limit — escalates to approval.")
        else:
            reasons.append(f"{step.records:g} records within the {rule.maxRecords:g}-record limit.")
    if not approval:
        reasons.append("Within all limits, no approval trigger.")
    return {"decision": "NEEDS APPROVAL" if approval else "ALLOW", "reasons": reasons, "matchedRule": label(rule)}

@app.on_event("startup")
def _startup(): init()

@app.get("/health")
def health(): return {"ok": True, "app": "ScopeWhatIf", "llm_calls": 0, "executes": False}

@app.post("/simulate")
def simulate(body: SimulateIn):
    results = [{**simulate_step(s, body.permissions), "step": s.model_dump()} for s in body.steps]
    counts = {d: sum(1 for r in results if r["decision"] == d) for d in ("ALLOW", "NEEDS APPROVAL", "DENY")}
    spend_allowed = sum(r["step"]["amount"] or 0 for r in results
                         if r["decision"] == "ALLOW" and norm(r["step"]["action"]) == "pay")
    spend_pending = sum(r["step"]["amount"] or 0 for r in results
                         if r["decision"] == "NEEDS APPROVAL" and norm(r["step"]["action"]) == "pay")
    try:  # log counts only — never step contents, never keys
        with conn() as c:
            c.execute("INSERT INTO simulation_log(allow,needs_approval,deny,spend_allowed,spend_pending) VALUES(?,?,?,?,?)",
                      (counts["ALLOW"], counts["NEEDS APPROVAL"], counts["DENY"], spend_allowed, spend_pending))
            c.commit()
    except Exception:
        pass
    return {"results": results, "counts": counts, "spendAllowed": spend_allowed,
            "spendPending": spend_pending, "executes": False, "llm_calls": 0}
