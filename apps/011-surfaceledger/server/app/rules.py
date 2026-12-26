"""Transparent severity rules, ported 1:1 from the app's src/lib.ts.

Passive only: these functions grade public-source evidence, they never probe.
"""
from __future__ import annotations

import math
import re
from datetime import datetime, timezone

SEV_WEIGHT = {"high": 25, "medium": 10, "low": 3, "info": 1}

CLOUD_SUFFIXES = [
    "github.io", "herokuapp.com", "azurewebsites.net", "cloudapp.net",
    "s3.amazonaws.com", "amazonaws.com", "netlify.app", "vercel.app",
    "pages.dev", "firebaseapp.com", "web.app", "appspot.com",
    "elasticbeanstalk.com", "readthedocs.io", "surge.sh", "bitbucket.io",
    "gitlab.io", "myshopify.com", "zendesk.com", "freshdesk.com",
    "ghost.io", "pantheonsite.io", "trafficmanager.net",
]

_DOMAIN_RE = re.compile(
    r"^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"
)


def normalize_domain(raw: str) -> str:
    s = raw.strip().lower()
    s = re.sub(r"^https?://", "", s).split("/")[0].split(":")[0].rstrip(".")
    if s.startswith("*."):
        s = s[2:]
    if s.startswith("www."):
        s = s[4:]
    return s


def is_valid_domain(s: str) -> bool:
    return bool(_DOMAIN_RE.match(s)) and ".." not in s


def clean_txt(data: str) -> str:
    return data.strip('"').replace('" "', "")


def parse_spf(txts: list[str]) -> dict:
    recs = [clean_txt(t) for t in txts if re.match(r"v=spf1\b", clean_txt(t), re.I)]
    rec = recs[0] if recs else None
    if len(recs) > 1:
        return {"present": True, "record": rec, "all": None, "weak": True,
                "reason": f"{len(recs)} SPF records published — receivers must "
                          "treat SPF as invalid (permerror). Keep exactly one."}
    if not rec:
        return {"present": False, "record": "", "all": None, "weak": True,
                "reason": "No SPF record — spoofing mail from this domain is easier."}
    m = re.search(r"([+\-~?])all\b", rec)
    all_mech = m.group(1) + "all" if m else None
    weak = all_mech in ("+all", "?all", None)
    reason = (f"SPF ends {all_mech or 'with no all mechanism'} — too permissive."
              if weak else f"SPF ends {all_mech}.")
    return {"present": True, "record": rec, "all": all_mech, "weak": weak, "reason": reason}


def parse_dmarc(txts: list[str]) -> dict:
    recs = [clean_txt(t) for t in txts if re.match(r"v=DMARC1\b", clean_txt(t), re.I)]
    rec = recs[0] if recs else None
    if len(recs) > 1:
        return {"present": True, "record": rec, "p": None, "sp": None, "pct": None,
                "weak": True,
                "reason": f"{len(recs)} DMARC records published — receivers ignore "
                          "DMARC when more than one exists. Keep exactly one."}
    if not rec:
        return {"present": False, "record": "", "p": None, "sp": None, "pct": None,
                "weak": True,
                "reason": "No DMARC record — spoofed mail has no policy or reporting."}

    def tag(k: str):
        m = re.search(rf"(?:^|;)\s*{k}=([^;]+)", rec, re.I)
        return m.group(1).strip().lower() if m else None

    p, sp = tag("p"), tag("sp")
    pct_raw = tag("pct")
    pct = int(pct_raw) if pct_raw and pct_raw.isdigit() else 100
    weak = p in ("none", None)
    reason = ("DMARC p=none — monitoring only, spoofed mail still delivered."
              if weak else f"DMARC p={p}" + (f", sp={sp}" if sp else "") + f", pct={pct}.")
    return {"present": True, "record": rec, "p": p, "sp": sp, "pct": pct,
            "weak": weak, "reason": reason}


def dangling_risk(cname: str, target_status: int | None, target_has_address: bool) -> dict:
    target = cname.rstrip(".").lower()
    suffix = next((s for s in CLOUD_SUFFIXES if target == s or target.endswith("." + s)), None)
    if not suffix:
        return {"risk": "none", "confidence": "n/a",
                "reason": "CNAME target is not a known claimable cloud suffix."}
    if target_status == 3:  # DNS NXDOMAIN
        return {"risk": "high", "confidence": "confirmed NXDOMAIN",
                "reason": f"CNAME → {target} ({suffix}) and target returns NXDOMAIN. "
                          "Classic takeover shape — verify the cloud resource is really "
                          "unclaimed before acting."}
    if not target_has_address:
        return {"risk": "medium", "confidence": "possible — no address, not NXDOMAIN proof",
                "reason": f"CNAME → {target} ({suffix}) with no A/AAAA answer. "
                          "Absence alone is not proof; check the provider."}
    return {"risk": "low", "confidence": "target resolves",
            "reason": f"CNAME → {target} ({suffix}) and target still resolves."}


def diff_hosts(prev: list[str], current: list[str]) -> dict:
    p, c = set(prev), set(current)
    return {"added": sorted(c - p), "removed": sorted(p - c), "kept": sorted(c & p)}


def days_until(iso: str | None, now: datetime | None = None) -> int | None:
    if not iso:
        return None
    try:
        t = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    now = now or datetime.now(timezone.utc)
    return math.ceil((t - now).total_seconds() / 86400)


def expiry_severity(kind: str, days: int | None) -> str | None:
    if days is None:
        return None
    if kind == "cert":
        if days < 0 or days <= 7:
            return "high"
        if days <= 30:
            return "medium"
        return None
    if days <= 30:
        return "high"
    if days <= 60:
        return "medium"
    return None


def risk_score(findings: list[dict]) -> dict:
    active = [f for f in findings if not f.get("suppressed")]
    counts = {sev: 0 for sev in SEV_WEIGHT}
    for f in active:
        counts[f["severity"]] += 1
    score = min(100, sum(SEV_WEIGHT[f["severity"]] for f in active))
    return {"score": score, "counts": counts,
            "formula": "high×25 + medium×10 + low×3 + info×1, capped 100. Suppressed excluded."}


def extract_hosts(issuances: list[dict], root: str) -> list[dict]:
    """Cert Spotter issuances -> host inventory with first/last seen + latest cert."""
    hosts: dict[str, dict] = {}
    for iss in issuances or []:
        for raw in iss.get("dns_names") or []:
            host = raw.lower().rstrip(".")
            if host != root and not host.endswith("." + root):
                continue
            nb, na = iss.get("not_before") or "", iss.get("not_after") or ""
            issuer = (iss.get("issuer") or {}).get("name")
            cur = hosts.get(host)
            if cur is None:
                hosts[host] = {"host": host, "first_seen": nb, "last_seen": nb,
                               "cert_not_after": na or None, "issuer": issuer,
                               "wildcard": host.startswith("*.")}
            else:
                if nb and (not cur["first_seen"] or nb < cur["first_seen"]):
                    cur["first_seen"] = nb
                if nb and nb > cur["last_seen"]:
                    cur["last_seen"] = nb
                if na and (not cur["cert_not_after"] or na > cur["cert_not_after"]):
                    cur["cert_not_after"], cur["issuer"] = na, issuer
    return [hosts[h] for h in sorted(hosts)]


def build_findings(domain: str, dns: dict, rdap: dict, assets: list[dict],
                   diff: dict, now: datetime | None = None) -> list[dict]:
    """Severity rules exactly as documented in the app README."""
    findings: list[dict] = []

    def add(severity, kind, title, detail, host=None):
        findings.append({"severity": severity, "kind": kind, "title": title,
                         "detail": detail, "host": host, "domain": domain})

    spf, dmarc = dns["spf"], dns["dmarc"]
    failed = set(dns.get("failed") or [])  # failed lookup = unknown, never "missing"
    if "TXT/SPF" in failed:
        pass
    elif not spf["present"]:
        add("medium", "spf-missing", "Missing SPF", spf["reason"])
    elif spf["weak"]:
        add("medium", "spf-weak", "Weak SPF", spf["reason"])
    if "DMARC" in failed:
        pass
    elif not dmarc["present"]:
        add("medium", "dmarc-missing", "Missing DMARC", dmarc["reason"])
    elif dmarc["weak"]:
        add("low", "dmarc-none", "DMARC p=none", dmarc["reason"])
    if "CAA" not in failed and not dns.get("caa"):
        add("low", "caa-missing", "Missing CAA",
            "No CAA record — any CA may issue certificates for this domain.")

    sev = expiry_severity("domain", days_until(rdap.get("expiry"), now))
    if sev:
        add(sev, "domain-expiry", "Domain expiring",
            f"Domain expires {rdap.get('expiry')} "
            f"({days_until(rdap.get('expiry'), now)}d).")

    for a in assets:
        sev = expiry_severity("cert", days_until(a.get("cert_not_after"), now))
        if sev:
            add(sev, "cert-expiry", "Certificate expiring",
                f"Latest CT cert for {a['host']} expires {a.get('cert_not_after')} "
                f"({days_until(a.get('cert_not_after'), now)}d). Issued ≠ served.",
                host=a["host"])
        d = a.get("dangling") or {}
        if d.get("risk") == "high":
            add("high", "dangling-cname", "Dangling CNAME",
                d["reason"] + f" Confidence: {d['confidence']}.", host=a["host"])
        elif d.get("risk") == "medium":
            add("medium", "dangling-cname-possible", "Possible dangling CNAME",
                d["reason"] + f" Confidence: {d['confidence']}.", host=a["host"])
        if a.get("wildcard"):
            add("info", "wildcard", "Wildcard certificate",
                f"{a['host']} appears in CT logs.", host=a["host"])

    for host in diff.get("added", []):
        add("info", "new-subdomain", "New subdomain",
            f"{host} was not in the previous snapshot.", host=host)
    for host in diff.get("gone", []):
        add("medium", "disappeared", "Asset disappeared",
            f"{host} missing in 2 consecutive scans (2-miss grace passed).", host=host)
    for host in diff.get("missing_once", []):
        add("info", "missing-once", "Missing once",
            f"{host} absent this scan; labelled, not alarmed (2-miss grace).", host=host)
    return findings


def is_null_mx(mx: list[str]) -> bool:
    """Null MX (RFC 7505): "0 ." = domain accepts no mail."""
    return bool(mx) and all(re.match(r"^\s*0\s+\.\s*$", m) for m in mx)
