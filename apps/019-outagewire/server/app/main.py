import ipaddress, json, re, time, uuid
from datetime import datetime, timezone
from urllib.parse import urlparse
import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from .db import init, q

APP_VERSION = "0.3.0"
app = FastAPI(title="OutageWire API", version=APP_VERSION)
init()

PRESETS = [
 ("GitHub","https://www.githubstatus.com/api/v2/status.json","CI builds,Code hosting,Pull-request reviews","Platform","critical"),
 ("Cloudflare","https://www.cloudflarestatus.com/api/v2/status.json","CDN,DNS,Web application firewall","Platform","critical"),
 ("Discord","https://discordstatus.com/api/v2/status.json","Community,Support chat,Release announcements","Support","normal"),
 ("OpenAI","https://status.openai.com/api/v2/status.json","AI chat,Embeddings,Content moderation","AI","high"),
 ("Vercel","https://www.vercel-status.com/api/v2/status.json","Web hosting,Deploys,Preview environments","Platform","high"),
 ("Atlassian","https://status.atlassian.com/api/v2/status.json","Jira,Confluence,Incident comms","IT","normal"),
]
SYNONYMS = {"none":"none","operational":"none","ok":"none","up":"none","minor":"minor",
 "degraded":"minor","degraded_performance":"minor","partial":"minor","partial_outage":"major","major":"major",
 "major_outage":"major","critical":"critical","outage":"critical","down":"critical",
 "maintenance":"maintenance","under_maintenance":"maintenance","scheduled_maintenance":"maintenance"}
RANK = {"unknown":-1,"none":0,"maintenance":1,"minor":2,"major":3,"critical":4}
def normalize_indicator(raw):
    return SYNONYMS.get(re.sub(r"[\s-]+","_",str(raw or "").strip().lower()),"unknown")

class DepIn(BaseModel):
    name: str; status_url: str; features: str = ""; owner: str = "Platform"
    criticality: str = "high"; component_name: str = ""
class IncidentPatch(BaseModel):
    title: str | None = None; note: str | None = None
    impact: str | None = None; resolved: bool | None = None

def parse_components(payload):
    out = []
    if isinstance(payload, dict) and isinstance(payload.get("components"), list):
        for c in payload["components"]:
            if not isinstance(c, dict): continue
            name = str(c.get("name") or "").strip()[:120] or "(unnamed component)"
            out.append({"id": str(c.get("id") or name)[:120], "name": name,
                        "status": normalize_indicator(c.get("status")),
                        "raw_status": str(c.get("status") or "")[:60],
                        "group": bool(c.get("group"))})
    return out[:300]

def parse_status(payload):
    # Forgiving about casing/synonyms/components, never guesses operational.
    if not isinstance(payload, dict):
        return "unknown", "Unrecognised status payload"
    s = payload.get("status")
    if not isinstance(s, dict): s = {}
    ind = normalize_indicator(s.get("indicator"))
    desc = str(s.get("description") or "").strip()
    if ind == "unknown":
        known = [c["status"] for c in parse_components(payload) if c["status"] != "unknown"]
        if known:
            ind = max(known, key=lambda x: RANK[x])
            if not desc: desc = "Derived from component statuses"
    if not desc:
        desc = "All Systems Operational" if ind == "none" else "No description" if ind == "unknown" else f"Status: {ind}"
    return ind, desc

# --- SSRF guard (basic): public https hosts only ---------------------------
def is_blocked_host(hostname):
    h = (hostname or "").lower().rstrip(".")
    if not h or h == "localhost" or h.endswith((".localhost", ".local", ".internal")):
        return True
    if h in ("metadata.google.internal", "metadata"):
        return True
    try:
        ip = ipaddress.ip_address(h.strip("[]"))
        return not ip.is_global
    except ValueError:
        return bool(re.fullmatch(r"\d+", h) or re.fullmatch(r"0x[0-9a-f]+", h))

def safe_https_url(raw):
    try:
        u = urlparse(str(raw or "").strip())
    except Exception:
        return ""
    if u.scheme != "https" or u.username or u.password or is_blocked_host(u.hostname):
        return ""
    return str(raw).strip()

def statuspage_base(status_url):
    return re.sub(r"/api/v2/(status|summary|incidents)\.json$", "", status_url)

def validate_dep(d, ignore_id=None):
    name = " ".join(d.name.split())
    if not 2 <= len(name) <= 60: raise HTTPException(422, "name must be 2-60 characters")
    u = urlparse(d.status_url.strip())
    if u.scheme != "https":
        raise HTTPException(422, "status_url must be https (javascript:/http: refused)")
    if u.username or u.password: raise HTTPException(422, "status_url must not contain credentials")
    if is_blocked_host(u.hostname):
        raise HTTPException(422, "status_url host is localhost/private/metadata — public status pages only")
    if "." not in (u.hostname or ""): raise HTTPException(422, "status_url host looks incomplete")
    base = u.path.rstrip("/")
    if re.search(r"/api/v2/(status|summary|incidents)\.json$", base):
        base = re.sub(r"/api/v2/(status|summary|incidents)\.json$", "", base)
    elif base.endswith(".json"):
        raise HTTPException(422, "not a Statuspage feed — use the base URL or /api/v2/status.json")
    if d.criticality not in ("critical","high","normal"):
        raise HTTPException(422, "criticality must be critical, high or normal")
    clean_url = f"https://{u.netloc}{base}/api/v2/status.json"
    for row in q("SELECT id,name,status_url FROM dependencies"):
        if ignore_id and row["id"] == ignore_id: continue
        if row["status_url"].rstrip("/") == clean_url.rstrip("/"):
            raise HTTPException(409, "dependency with this status_url already exists")
        if row["name"].lower() == name.lower():
            raise HTTPException(409, "dependency with this name already exists")
    features = ",".join(dict.fromkeys(f.strip() for f in d.features.split(",") if f.strip()))
    return name, clean_url, features

# --- Real Statuspage incident history ---------------------------------------
IMPACTS = {"none":"minor","minor":"minor","major":"major","critical":"critical","maintenance":"minor"}
def _parse_ts(raw):
    try:
        return int(datetime.fromisoformat(str(raw).replace("Z", "+00:00")).timestamp() * 1000)
    except Exception:
        return None
def parse_incidents(payload, dep_id, source_url, checked_at):
    rows = payload.get("incidents") if isinstance(payload, dict) else None
    out = []
    for raw in rows if isinstance(rows, list) else []:
        if not isinstance(raw, dict): continue
        title = str(raw.get("name") or raw.get("title") or "").strip()[:300]
        started = _parse_ts(raw.get("started_at") or raw.get("created_at"))
        if not title or started is None: continue
        ext = str(raw.get("id") or "").strip()[:120]
        status = str(raw.get("status") or "").lower()
        resolved = _parse_ts(raw.get("resolved_at") or raw.get("completed_at")) \
            if status in ("resolved", "completed", "postmortem") else None
        out.append({"id": f"sp-{dep_id}-{ext}" if ext else f"sp-{dep_id}-{started}",
                    "dep_id": dep_id, "title": title, "started_at": started,
                    "resolved_at": resolved,
                    "impact": IMPACTS.get(str(raw.get("impact") or "").lower(), "major"),
                    "external_id": ext,
                    "link": safe_https_url(raw.get("shortlink") or raw.get("link") or ""),
                    "source_url": source_url, "checked_at": checked_at})
    return out

def merge_incident_rows(incoming):
    """Dedupe by external id: re-check updates in place, never duplicates."""
    added = updated = 0
    for inc in incoming:
        existing = None
        if inc["external_id"]:
            existing = q("SELECT * FROM incidents WHERE dep_id=? AND external_id=?",
                         (inc["dep_id"], inc["external_id"]), one=True)
        if not existing:
            existing = q("SELECT * FROM incidents WHERE id=?", (inc["id"],), one=True)
        if existing:
            q("""UPDATE incidents SET title=?, started_at=?, resolved_at=?, impact=?,
                 link=?, source_url=?, checked_at=? WHERE id=?""",
              (inc["title"], inc["started_at"], inc["resolved_at"], inc["impact"],
               inc["link"] or existing.get("link") or "", inc["source_url"],
               inc["checked_at"], existing["id"]))
            updated += 1
        else:
            q("""INSERT INTO incidents(id,dep_id,title,started_at,resolved_at,impact,note,
                 external_id,link,source_url,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
              (inc["id"], inc["dep_id"], inc["title"], inc["started_at"], inc["resolved_at"],
               inc["impact"], "", inc["external_id"], inc["link"], inc["source_url"],
               inc["checked_at"]))
            added += 1
    return added, updated

# --- Time-weighted uptime + MTTR (mirror of src/lib.ts) ---------------------
UPTIME_CAP_MS = 2 * 3600 * 1000
UPTIME_MIN_OBSERVED_MS = 60 * 1000
def uptime_pct(checks, now_ms):
    rows = sorted([c for c in checks if c["at"] <= now_ms], key=lambda c: c["at"])
    dedup = []
    for c in rows:
        if dedup and dedup[-1]["at"] == c["at"]: dedup[-1] = c
        else: dedup.append(c)
    up = known = 0
    for i, c in enumerate(dedup):
        end = dedup[i + 1]["at"] if i + 1 < len(dedup) else now_ms
        w = min(max(0, end - c["at"]), UPTIME_CAP_MS)
        if c["indicator"] == "unknown" or w <= 0: continue
        known += w
        if c["indicator"] == "none": up += w
    if known < UPTIME_MIN_OBSERVED_MS: return None, known
    return round(up / known * 1000) / 10, known

def incident_flags(inc, now_ms):
    flags = []
    if inc["started_at"] > now_ms: flags.append("starts in the future")
    if inc.get("resolved_at") is not None:
        if inc["resolved_at"] > now_ms: flags.append("resolves in the future")
        if inc["resolved_at"] <= inc["started_at"]: flags.append("resolved before/at start")
        if inc["resolved_at"] - inc["started_at"] > 365 * 24 * 3600 * 1000:
            flags.append("duration over a year — implausible")
    return flags

def mttr_min(incidents, now_ms):
    done = [i for i in incidents if i.get("resolved_at") is not None
            and not incident_flags(i, now_ms)]
    if not done: return None
    return round(sum(i["resolved_at"] - i["started_at"] for i in done) / len(done) / 60000)

def effective_indicator(dep, check):
    if not check: return "unknown"
    comp = (dep.get("component_name") or "").strip()
    if comp:
        try: components = json.loads(check.get("components_json") or "[]")
        except Exception: components = []
        for c in components:
            if c.get("name", "").lower() == comp.lower():
                return c.get("status", "unknown")
        return "unknown"  # mapped component missing/unknown != overall green
    return check["indicator"]

@app.get("/health")
def health(): return {"ok": True, "app": "outagewire", "version": APP_VERSION}

@app.get("/presets")
def presets(): return [{"name":n,"status_url":u,"features":f,"owner":o,"criticality":c} for n,u,f,o,c in PRESETS]

@app.post("/dependencies", status_code=201)
def add_dep(d: DepIn):
    name, clean_url, features = validate_dep(d)
    dep_id = uuid.uuid4().hex[:12]
    owner = d.owner.strip()[:40] or "Platform"
    q("INSERT INTO dependencies(id,name,status_url,features,owner,criticality,component_name) VALUES(?,?,?,?,?,?,?)",
      (dep_id, name, clean_url, features, owner, d.criticality, d.component_name.strip()[:120]))
    return {"id": dep_id, "name": name, "status_url": clean_url, "features": features,
            "owner": owner, "criticality": d.criticality,
            "component_name": d.component_name.strip()[:120]}

@app.get("/dependencies")
def list_deps(): return q("SELECT * FROM dependencies ORDER BY name")

@app.patch("/dependencies/{dep_id}")
def edit_dep(dep_id: str, d: DepIn):
    if not q("SELECT id FROM dependencies WHERE id=?", (dep_id,), one=True):
        raise HTTPException(404, "dependency not found")
    name, clean_url, features = validate_dep(d, ignore_id=dep_id)
    owner = d.owner.strip()[:40] or "Platform"
    q("""UPDATE dependencies SET name=?,status_url=?,features=?,owner=?,criticality=?,
         component_name=? WHERE id=?""",
      (name, clean_url, features, owner, d.criticality,
       d.component_name.strip()[:120], dep_id))
    return q("SELECT * FROM dependencies WHERE id=?", (dep_id,), one=True)

def _fetch_json(url):
    # No redirects: a public URL must not bounce the server at a private host.
    r = httpx.get(url, timeout=httpx.Timeout(8.0, connect=4.0),
                  follow_redirects=False, headers={"Accept": "application/json"})
    r.raise_for_status()
    try:
        return r.json()
    except ValueError:
        raise ValueError("Status page did not return JSON (not a Statuspage feed?)")

@app.post("/dependencies/{dep_id}/check")
def check(dep_id: str):
    dep = q("SELECT * FROM dependencies WHERE id=?", (dep_id,), one=True)
    if not dep: raise HTTPException(404, "dependency not found")
    if not safe_https_url(dep["status_url"]):
        raise HTTPException(422, "stored status_url is not a public https address — refused")
    base = statuspage_base(dep["status_url"])
    summary_url, incidents_url = base + "/api/v2/summary.json", base + "/api/v2/incidents.json"
    at = int(time.time() * 1000); t0 = time.time()
    components, feed_incidents, incidents_error = [], [], ""
    try:
        try:
            payload = _fetch_json(summary_url); source_url = summary_url
        except Exception:
            payload = _fetch_json(dep["status_url"]); source_url = dep["status_url"]
        ind, desc = parse_status(payload); err = ""
        components = parse_components(payload)
        feed_incidents = parse_incidents(payload, dep_id, source_url, at)
        latency = int((time.time() - t0) * 1000)
        try:
            hist = parse_incidents(_fetch_json(incidents_url), dep_id, incidents_url, at)
            by_ext = {i["external_id"] or i["id"]: i for i in feed_incidents}
            by_ext.update({i["external_id"] or i["id"]: i for i in hist})
            feed_incidents = list(by_ext.values())
        except Exception as e:
            incidents_error = f"Incident history unavailable: {e}"
    except httpx.TimeoutException:  # unknown, never guessed operational/outage
        ind, desc, err, latency, source_url = "unknown", "Check failed", \
            "Timed out after 8s waiting for the status page", None, dep["status_url"]
    except Exception as e:
        ind, desc, err, latency, source_url = "unknown", "Check failed", str(e), None, dep["status_url"]
    if incidents_error and not err: err = incidents_error
    q("""INSERT INTO checks(dep_id,at,indicator,description,latency_ms,error,source_url,components_json)
         VALUES(?,?,?,?,?,?,?,?)""",
      (dep_id, at, ind, desc, latency, err, source_url, json.dumps(components)))
    added, updated = merge_incident_rows(feed_incidents) if feed_incidents else (0, 0)
    eff = effective_indicator(dep, {"indicator": ind, "components_json": json.dumps(components)})
    incident = None
    if eff in ("major", "critical"):
        comp = (dep.get("component_name") or "").strip()
        title = f"{dep['name']}: {comp} component {eff}" if comp else f"{dep['name']}: {desc}"
        open_inc = q("SELECT * FROM incidents WHERE dep_id=? AND resolved_at IS NULL", (dep_id,), one=True)
        recent_dup = q("SELECT * FROM incidents WHERE dep_id=? AND lower(title)=lower(?) AND started_at>?",
                       (dep_id, title, at - 6*3600*1000), one=True)
        if not open_inc and not recent_dup:
            incident = uuid.uuid4().hex[:12]
            q("""INSERT INTO incidents(id,dep_id,title,started_at,impact,note,source_url,checked_at)
                 VALUES(?,?,?,?,?,?,?,?)""",
              (incident, dep_id, title, at, eff,
               "Auto-logged from live status check (vendor listed no incident)", source_url, at))
    known = [c["status"] for c in components if c["status"] != "unknown"]
    return {"dep_id": dep_id, "at": at, "indicator": ind, "effective_indicator": eff,
            "description": desc, "latency_ms": latency, "error": err,
            "source_url": source_url, "components": components,
            "worst_component_status": max(known, key=lambda x: RANK[x]) if known else "unknown",
            "incidents_added": added, "incidents_updated": updated,
            "incident_id": incident}

@app.get("/impact")
def impact():
    out = []
    for dep in q("SELECT * FROM dependencies"):
        last = q("SELECT * FROM checks WHERE dep_id=? ORDER BY at DESC LIMIT 1", (dep["id"],), one=True)
        eff = effective_indicator(dep, last)
        if eff in ("minor", "major", "critical", "maintenance"):
            for f in [x.strip() for x in dep["features"].split(",") if x.strip()]:
                out.append({"feature": f, "dependency": dep["name"], "indicator": eff})
    out.sort(key=lambda x: (-RANK[x["indicator"]], x["feature"]))
    return {"impacted": out, "count": len(out)}

@app.get("/metrics")
def metrics():
    now_ms = int(time.time() * 1000)
    incs = q("SELECT * FROM incidents")
    deps = []
    for dep in q("SELECT * FROM dependencies ORDER BY name"):
        checks = q("SELECT * FROM checks WHERE dep_id=? ORDER BY at", (dep["id"],))
        pct, known_ms = uptime_pct(checks, now_ms)
        last = checks[-1] if checks else None
        deps.append({"id": dep["id"], "name": dep["name"],
                     "indicator": effective_indicator(dep, last),
                     "uptime_pct": pct, "observed_ms": known_ms,
                     "source_url": last.get("source_url") if last else None,
                     "checked_at": last["at"] if last else None})
    return {"version": APP_VERSION, "mttr_min": mttr_min(incs, now_ms),
            "open_incidents": sum(1 for i in incs if i["resolved_at"] is None),
            "flagged_incidents": [{"id": i["id"], "flags": incident_flags(i, now_ms)}
                                  for i in incs if incident_flags(i, now_ms)],
            "dependencies": deps}

@app.get("/incidents")
def incidents():
    now_ms = int(time.time() * 1000)
    rows = q("SELECT * FROM incidents ORDER BY started_at DESC")
    for r in rows: r["flags"] = incident_flags(r, now_ms)
    return rows

@app.patch("/incidents/{incident_id}")
def edit_incident(incident_id: str, p: IncidentPatch):
    inc = q("SELECT * FROM incidents WHERE id=?", (incident_id,), one=True)
    if not inc: raise HTTPException(404, "incident not found")
    title = (p.title.strip()[:300] if p.title is not None else inc["title"])
    if len(title) < 3: raise HTTPException(422, "title too short")
    impact = p.impact if p.impact is not None else inc["impact"]
    if impact not in ("minor", "major", "critical"):
        raise HTTPException(422, "impact must be minor, major or critical")
    note = p.note[:1000] if p.note is not None else inc["note"]
    resolved = inc["resolved_at"]
    if p.resolved is True and resolved is None: resolved = int(time.time() * 1000)
    if p.resolved is False: resolved = None
    q("UPDATE incidents SET title=?,note=?,impact=?,resolved_at=? WHERE id=?",
      (title, note, impact, resolved, incident_id))
    return q("SELECT * FROM incidents WHERE id=?", (incident_id,), one=True)

@app.post("/incidents/{incident_id}/resolve")
def resolve(incident_id: str):
    inc = q("SELECT * FROM incidents WHERE id=?", (incident_id,), one=True)
    if not inc: raise HTTPException(404, "incident not found")
    if inc["resolved_at"]:  # idempotent: never extend a resolved duration/MTTR
        return {"id": incident_id, "resolved_at": inc["resolved_at"],
                "duration_min": round((inc["resolved_at"] - inc["started_at"]) / 60000)}
    at = int(time.time() * 1000)
    q("UPDATE incidents SET resolved_at=? WHERE id=?", (at, incident_id))
    return {"id": incident_id, "resolved_at": at,
            "duration_min": round((at - inc["started_at"]) / 60000)}

@app.get("/backup")
def backup():
    return {"app": "outagewire", "version": 2, "app_version": APP_VERSION,
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "contains_sample": False,  # server never stores sample data
            "dependencies": q("SELECT * FROM dependencies ORDER BY name"),
            "checks": q("SELECT * FROM checks ORDER BY dep_id, at"),
            "incidents": q("SELECT * FROM incidents ORDER BY started_at DESC")}

@app.post("/backup/import")
def backup_import(payload: dict):
    if payload.get("app") != "outagewire" or not isinstance(payload.get("dependencies"), list):
        raise HTTPException(422, "not an OutageWire backup")
    imported = {"dependencies": 0, "incidents_added": 0, "incidents_updated": 0, "skipped": 0}
    id_map = {}
    for d in payload["dependencies"][:200]:
        if not isinstance(d, dict): imported["skipped"] += 1; continue
        try:
            name, clean_url, features = validate_dep(DepIn(
                name=str(d.get("name") or ""), status_url=str(d.get("status_url") or d.get("statusUrl") or ""),
                features=str(d.get("features") or ""), owner=str(d.get("owner") or "Platform"),
                criticality=str(d.get("criticality") or "high"),
                component_name=str(d.get("component_name") or d.get("componentName") or "")))
        except HTTPException:
            # Already present (re-import) or hostile URL: map to existing, else skip.
            existing = q("SELECT id FROM dependencies WHERE lower(name)=lower(?)",
                         (str(d.get("name") or ""),), one=True)
            if existing and d.get("id"): id_map[str(d["id"])] = existing["id"]
            else: imported["skipped"] += 1
            continue
        dep_id = uuid.uuid4().hex[:12]
        q("""INSERT INTO dependencies(id,name,status_url,features,owner,criticality,component_name)
             VALUES(?,?,?,?,?,?,?)""",
          (dep_id, name, clean_url, features, str(d.get("owner") or "Platform")[:40],
           str(d.get("criticality") or "high"),
           str(d.get("component_name") or d.get("componentName") or "")[:120]))
        if d.get("id"): id_map[str(d["id"])] = dep_id
        imported["dependencies"] += 1
    incoming = []
    for i in (payload.get("incidents") or [])[:2000]:
        if not isinstance(i, dict): continue
        dep_id = id_map.get(str(i.get("dep_id") or i.get("depId") or ""))
        started = i.get("started_at") or i.get("startedAt")
        if not dep_id or not isinstance(started, (int, float)):
            imported["skipped"] += 1; continue
        incoming.append({"id": str(i.get("id") or uuid.uuid4().hex[:12])[:160],
                         "dep_id": dep_id, "title": str(i.get("title") or "Incident")[:300],
                         "started_at": int(started),
                         "resolved_at": int(i["resolved_at"] or i["resolvedAt"])
                             if isinstance(i.get("resolved_at") or i.get("resolvedAt"), (int, float)) else None,
                         "impact": i.get("impact") if i.get("impact") in ("minor","major","critical") else "major",
                         "external_id": str(i.get("external_id") or i.get("externalId") or "")[:120],
                         "link": safe_https_url(i.get("link") or ""),
                         "source_url": safe_https_url(i.get("source_url") or i.get("sourceUrl") or ""),
                         "checked_at": i.get("checked_at") or i.get("checkedAt")})
    added, updated = merge_incident_rows(incoming)
    imported["incidents_added"], imported["incidents_updated"] = added, updated
    return imported
