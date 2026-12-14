MATCH (d:Decision)-[r:SUPERSEDES]->(:Decision {name:'ADR-07'})
WHERE d.status = 'accepted' AND r.aspect = 'delivery'
RETURN d.name AS decision, d.body AS guidance ORDER BY decision LIMIT 10
