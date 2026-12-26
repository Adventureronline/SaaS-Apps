-- RemedyQueue reporting queries (SQLite dialect; Postgres notes inline)
-- Priority heuristic mirrors the app: CVSS band 25 + EPSS 20 + KEV 25
-- + exposure 15 + asset criticality 15 = 100. Unknown CVSS/EPSS scores 0
-- points here but is flagged, never treated as zero risk in the app UI.

-- 1) Priority queue: open findings, worst first
SELECT f.cve_id, a.name AS asset, f.severity, f.cvss, f.epss, f.kev,
       f.owner, f.due_on,
       (CASE WHEN f.cvss >= 9 THEN 25 WHEN f.cvss >= 7 THEN 18
             WHEN f.cvss >= 4 THEN 10 WHEN f.cvss IS NOT NULL THEN 4 ELSE 0 END
      + CAST(COALESCE(f.epss,0) * 20 AS INTEGER)
      + CASE WHEN f.kev = 1 THEN 25 ELSE 0 END
      + CASE a.exposure WHEN 'internet' THEN 15 WHEN 'internal' THEN 7 ELSE 0 END
      + CASE a.criticality WHEN 'critical' THEN 15 WHEN 'high' THEN 10
                           WHEN 'normal' THEN 5 ELSE 0 END) AS priority_score
FROM findings f JOIN assets a ON a.id = f.asset_id
WHERE f.status IN ('open','in_progress')
ORDER BY priority_score DESC, f.due_on ASC;

-- 2) SLA overdue: past due and still open, most overdue first
--    Postgres: replace julianday() diff with (CURRENT_DATE - due_on).
SELECT f.cve_id, a.name AS asset, f.owner, f.severity, f.kev, f.due_on,
       CAST(julianday('now') - julianday(f.due_on) AS INTEGER) AS days_overdue
FROM findings f JOIN assets a ON a.id = f.asset_id
WHERE f.status IN ('open','in_progress')
  AND f.due_on IS NOT NULL AND f.due_on < date('now')
ORDER BY days_overdue DESC;

-- 3) Owner workload: open / overdue / KEV per owner
SELECT COALESCE(f.owner,'(unassigned)') AS owner,
       COUNT(*) AS open_findings,
       SUM(CASE WHEN f.due_on < date('now') THEN 1 ELSE 0 END) AS overdue,
       SUM(f.kev) AS kev_open
FROM findings f
WHERE f.status IN ('open','in_progress')
GROUP BY owner ORDER BY overdue DESC, open_findings DESC;

-- 4) SLA compliance %: fixed on time / all fixed with a due date
SELECT ROUND(100.0 * SUM(CASE WHEN fixed_on <= due_on THEN 1 ELSE 0 END)
             / NULLIF(COUNT(*),0), 1) AS sla_compliance_pct,
       COUNT(*) AS fixed_with_due_date
FROM findings
WHERE status = 'fixed' AND due_on IS NOT NULL AND fixed_on IS NOT NULL;

-- 5) Aging buckets for open findings
SELECT CASE WHEN age <= 7 THEN '0-7d' WHEN age <= 30 THEN '8-30d'
            WHEN age <= 90 THEN '31-90d' ELSE '90d+' END AS bucket,
       COUNT(*) AS findings
FROM (SELECT CAST(julianday('now') - julianday(discovered_on) AS INTEGER) AS age
      FROM findings WHERE status IN ('open','in_progress'))
GROUP BY bucket;
