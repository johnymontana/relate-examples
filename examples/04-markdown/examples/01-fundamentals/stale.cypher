MATCH (r:Runbook)-[:USES]->(old:Decision)
      <-[:SUPERSEDES]-(new:Decision)
WHERE new.status = 'accepted'
RETURN r.name AS runbook, old.name AS uses,
       new.name AS replacement, new.body AS guidance
