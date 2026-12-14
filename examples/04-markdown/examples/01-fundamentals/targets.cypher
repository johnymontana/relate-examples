MATCH (r:Runbook)
OPTIONAL MATCH (r)-[:USES]->(d)
WITH r, d
WHERE NOT (d:Decision) OR d.status IS NULL OR d.status <> 'accepted'
RETURN r.name AS runbook, d.name AS target, labels(d)[0] AS label, d.status AS status
ORDER BY runbook, target LIMIT 20
