MATCH (m:metrics)
UNWIND m.sources AS s
MATCH (p:policies)
WHERE s.resource = 'policies/' + p.name + '.md'
RETURN m.name AS metric,p.name AS policy ORDER BY metric,policy LIMIT 10
