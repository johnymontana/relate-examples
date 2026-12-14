MATCH (m:Memory {scope:$scope, status:'accepted'})
WHERE NOT EXISTS {
  MATCH (:Memory {scope:$scope, status:'accepted'})-[:REPLACES]->(m)
}
OPTIONAL MATCH (m)-[:EVIDENCE]->(s:Source {scope:$scope})
RETURN m.name AS memory, m.instruction AS instruction, m.evidence AS evidence, s.name AS source
ORDER BY memory LIMIT 50
