MATCH (a:Note)-[:SOURCED_FROM]->(p:Note)<-[:SOURCED_FROM]-(b:Note)
WHERE a.original_type = 'Metric' AND b.original_type = 'Metric' AND a.path < b.path
RETURN a.path AS first,b.path AS second,p.path AS policy LIMIT 20
