MATCH (r:Requirement {status:'accepted'})
WHERE NOT EXISTS { MATCH (:Test)-[:VERIFIES]->(r) }
RETURN r.name AS requirement, r.body AS description
ORDER BY requirement LIMIT 20
