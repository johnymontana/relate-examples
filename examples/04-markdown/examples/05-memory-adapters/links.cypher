MATCH (a:Note)-[r]->(b:Note)
RETURN a.path AS src, type(r) AS edge, b.path AS dest
ORDER BY src, edge, dest LIMIT 50
