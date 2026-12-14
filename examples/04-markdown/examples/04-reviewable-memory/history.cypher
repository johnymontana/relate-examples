MATCH (m:Memory {name:$id})
OPTIONAL MATCH (m)-[:REPLACES*1..8]->(old:Memory)
WHERE old.scope = m.scope
RETURN m.name, m.status, m.instruction, m.evidence, old.name, old.instruction
LIMIT 30
