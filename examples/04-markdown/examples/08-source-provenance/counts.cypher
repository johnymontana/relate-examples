MATCH (r:Report)-[:CITES]->(s:Source)
RETURN count(DISTINCT r) AS reports, count(DISTINCT s) AS citedSources
