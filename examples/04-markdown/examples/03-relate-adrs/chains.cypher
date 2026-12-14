MATCH (a:adr)-[:SUPERSEDES]->(b:adr)-[:SUPERSEDES]->(c:adr)
RETURN a.name AS latest,b.name AS middle,c.name AS earliest ORDER BY latest,middle,earliest LIMIT 20
