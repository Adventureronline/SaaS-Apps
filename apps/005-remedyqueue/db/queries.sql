-- RemedyQueue reporting queries (SQLite dialect; see queries.postgres.sql)
-- Priority heuristic mirrors the app exactly: CVSS band 25 + EPSS band 20
-- + KEV 25 + exposure 15 + importance 15 = 100. Unknown CVSS/EPSS score 0
-- points here but are flagged in the app UI, never treated as zero risk.
-- Open = new / triaged / in-progress (legacy open / in_progress included).

-- 1) Priority queue: open findings, worst first (KEV is always P1 in the app)
SELECT f.cve_id, a.name AS asset, f.severity, f.cvss, f.epss, f.kev,
       f.owner, f.status, f.due_on,
       (CASE WHEN f.cvss >= 9 THEN 25 WHEN f.cvss >= 7 THEN 18
             WHEN f.cvss >= 4 THEN 10 WHEN f.cvss > 0 THEN 4 ELSE 0 END
      + CASE WHEN f.epss >= 0.5 THEN 20 WHEN f.epss >= 0.1 THEN 14
             WHEN f.epss >= 0.01 THEN 7 WHEN f.epss >= 0.001 THEN 2 ELSE 0 END
      + CASE WHEN f.kev = 1 THEN 25 ELSE 0 END
      + CASE COALESCE(f.exposure, a.exposure)
             WHEN 'internet' THEN 15 WHEN 'internal' THEN 5 ELSE 0 END
      + CASE COALESCE(f.importance, a.criticality)
             WHEN 'critical' THEN 15 WHEN 'high' THEN 10 ELSE 3 END
       ) AS priority_score
FROM findings f JOIN assets a ON a.id = f.asset_id
WHERE f.status IN ('new','triaged','in-progress','open','in_progress')
ORDER BY f.kev DESC, priority_score DESC, f.due_on ASC;

-- 2) SLA overdue: past due and still open, most overdue first
SELECT f.cve_id, a.name AS asset, f.owner, f.severity, f.kev, f.due_on,
       CAST(julianday('now') - julianday(f.due_on) AS INTEGER) AS days_overdue
FROM findings f JOIN assets a ON a.id = f.asset_id
WHERE f.status IN ('new','triaged','in-progress','open','in_progress')
  AND f.due_on IS NOT NULL AND f.due_on < date('now')
ORDER BY days_overdue DESC;

-- 3) Owner workload: open / overdue / KEV per owner
SELECT COALESCE(NULLIF(f.owner,''),'(unassigned)') AS owner,
       COUNT(*) AS open_findings,
       SUM(CASE WHEN f.due_on < date('now') THEN 1 ELSE 0 END) AS overdue,
       SUM(f.kev) AS kev_open
FROM findings f
WHERE f.status IN ('new','triaged','in-progress','open','in_progress')
GROUP BY owner ORDER BY overdue DESC, open_findings DESC;

-- 4) SLA compliance %: fixed on time / all fixed with a due date
--    (denominator is fixed findings only - not the app's "open inside SLA")
SELECT ROUND(100.0 * SUM(CASE WHEN fixed_on <= due_on THEN 1 ELSE 0 END)
             / NULLIF(COUNT(*),0), 1) AS sla_compliance_pct,
       COUNT(*) AS fixed_with_due_date
FROM findings
WHERE status IN ('fixed','verified') AND due_on IS NOT NULL AND fixed_on IS NOT NULL;

-- 5) Aging buckets for open findings (all buckets, in order, zeros kept)
SELECT b.bucket, COUNT(f.id) AS findings
FROM (SELECT '0-7d' AS bucket, 1 AS ord UNION ALL SELECT '8-30d', 2
      UNION ALL SELECT '31-90d', 3 UNION ALL SELECT '90d+', 4) b
LEFT JOIN findings f
  ON f.status IN ('new','triaged','in-progress','open','in_progress')
 AND b.bucket = CASE
      WHEN CAST(julianday('now') - julianday(f.discovered_on) AS INTEGER) <= 7 THEN '0-7d'
      WHEN CAST(julianday('now') - julianday(f.discovered_on) AS INTEGER) <= 30 THEN '8-30d'
      WHEN CAST(julianday('now') - julianday(f.discovered_on) AS INTEGER) <= 90 THEN '31-90d'
      ELSE '90d+' END
GROUP BY b.bucket, b.ord ORDER BY b.ord;
