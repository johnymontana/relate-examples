MATCH (new:Decision)-[:SUPERSEDES]->(old:Decision)
WHERE new.status = 'accepted'
  AND (old.status IS NULL OR old.status <> 'superseded')
RETURN old.name AS decision, old.status AS recordedStatus,
       new.name AS replacement
ORDER BY decision, replacement
