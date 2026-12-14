MATCH (a:Note)-[:LINKS_TO]->(b:Note {status:'deprecated'})
RETURN a.path AS reader,b.path AS retired ORDER BY reader LIMIT 20
