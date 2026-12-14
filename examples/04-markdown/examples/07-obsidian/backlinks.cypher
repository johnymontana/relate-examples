MATCH (a:Note)-[:WIKILINK]->(b:Note)
RETURN a.path AS backlink,b.path AS destination,b.tags AS tags LIMIT 20
