MATCH (:adr)-[:REFERENCES]->(a:adr)
RETURN a.name AS decision,count(*) AS citations ORDER BY citations DESC,decision LIMIT 10
