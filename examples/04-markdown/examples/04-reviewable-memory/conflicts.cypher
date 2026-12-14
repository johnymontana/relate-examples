MATCH (a:Memory)-[:REPLACES]->(old:Memory)<-[:REPLACES]-(b:Memory)
WHERE old.scope = $scope AND a.scope = old.scope AND b.scope = old.scope
  AND a.status = 'accepted' AND b.status = 'accepted' AND a.name < b.name
RETURN old.name AS original, a.name AS first, b.name AS second
ORDER BY original, first, second LIMIT 20
