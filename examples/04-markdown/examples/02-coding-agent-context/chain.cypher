MATCH p = (d:Decision)-[:SUPERSEDES*1..8]->(old:Decision)
MATCH (old)-[:GOVERNS]->(:Component {name:'Exporter'})
WHERE d.status = 'accepted'
  AND NOT EXISTS {
    MATCH (:Decision {status:'accepted'})-[:SUPERSEDES]->(d)
  }
RETURN d.name AS decision, [n IN nodes(p) | n.name] AS route,
       d.body AS guidance
LIMIT 10
