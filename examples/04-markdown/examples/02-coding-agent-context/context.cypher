MATCH (n:Decision)-[:SUPERSEDES]->(old:Decision)
      -[:GOVERNS]->(c:Component {name:$component})
WHERE n.status = 'accepted' AND old.status = 'superseded'
OPTIONAL MATCH (n)-[:REFERENCES]->(r:Requirement)
OPTIONAL MATCH (r)<-[:VERIFIES]-(t:Test)
RETURN c.name AS component, n.name AS decision, n.body AS guidance,
       r.body AS requirement, t.name AS test, t.body AS check
LIMIT 10
