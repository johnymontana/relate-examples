MATCH (a:adr)-[:REFERENCES]->(old:adr)<-[:SUPERSEDES]-(n:adr)
WHERE a.status = 'accepted' AND old.status = 'superseded'
  AND n.status = 'accepted'
  AND NOT (a)-[:SUPERSEDES]->(old)
  AND NOT (a)-[:REFERENCES]->(n)
RETURN a.name AS reader, old.name AS retired, n.name AS replacement
ORDER BY reader, retired, replacement
