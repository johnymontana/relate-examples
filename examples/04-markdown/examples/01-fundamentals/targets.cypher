MATCH (r:Runbook)
OPTIONAL MATCH (r)-[:USES]->(d:Decision)
WITH r, d
WHERE d.status IS NULL OR d.status <> 'accepted'
RETURN r.name AS runbook, d.name AS target, d.status AS status
ORDER BY runbook, target LIMIT 20
