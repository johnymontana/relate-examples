MATCH (a:adr)-[:REFERENCES]->(old:adr)<-[:SUPERSEDES]-(n:adr)
WHERE a.status = 'accepted' AND old.status = 'superseded'
  AND n.status = 'accepted'
  AND NOT (a)-[:SUPERSEDES]->(old)
  AND NOT (a)-[:REFERENCES]->(n)
RETURN a.name AS reader, old.name AS retired, n.name AS replacement,
       a.date AS citingDate, n.date AS replacementDate,
       CASE
         WHEN a.date IS NULL OR n.date IS NULL THEN 'unknown'
         WHEN n.date > a.date THEN 'later'
         WHEN n.date < a.date THEN 'earlier'
         ELSE 'same'
       END AS timing
ORDER BY reader, retired, replacement
