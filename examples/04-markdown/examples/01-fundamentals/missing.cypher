MATCH (r:Runbook)
WHERE NOT EXISTS {
  MATCH (r)-[:USES]->(d:Decision) WHERE d.status = 'accepted'
}
RETURN r.name AS runbook LIMIT 20
