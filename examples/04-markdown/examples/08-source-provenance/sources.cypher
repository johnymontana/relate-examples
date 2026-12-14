MATCH (a:Report)-[:CITES]->(s:Source)<-[:CITES]-(b:Report)
WHERE a.name < b.name RETURN a.name AS first,b.name AS second,s.name AS shared LIMIT 20
