MATCH (m:Memory {name:$id})
OPTIONAL MATCH (m)-[:REPLACES*1..8]->(old:Memory)
WHERE old.scope = m.scope
RETURN m.name AS proposal, m.status AS status, m.evidence AS evidence,
       old.name AS previous, old.status AS priorStatus, old.instruction AS priorInstruction
LIMIT 30
