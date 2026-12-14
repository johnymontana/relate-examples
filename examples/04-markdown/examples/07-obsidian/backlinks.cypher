MATCH (a:Note)-[:WIKILINK]->(b:Note)
WHERE b.path = 'Maps/Trails.md'
RETURN a.path AS backlink, b.path AS destination, b.tags AS tags
ORDER BY backlink LIMIT 20
