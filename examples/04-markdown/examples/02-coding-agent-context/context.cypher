MATCH (n:Decision)-[:SUPERSEDES]->(old:Decision)-[:GOVERNS]->(c:Component {name:$component})
WHERE n.status = 'accepted' AND old.status = 'superseded'
OPTIONAL MATCH (n)-[:REFERENCES]->(r:Requirement)<-[:VERIFIES]-(t:Test)
RETURN c.name AS component, n.name AS decision, n.body AS guidance, t.name AS test
LIMIT 10
