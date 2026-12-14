MATCH (a:adr) WHERE NOT EXISTS { MATCH (:adr)-[:REFERENCES]->(a) }
RETURN a.name AS decision ORDER BY decision LIMIT 20
