MATCH (trip:Note)-[:WIKILINK]->(route:Note)-[:WIKILINK]->(notice:Note)
WHERE 'trip' IN trip.tags AND 'routes' IN route.tags AND notice.status = 'closed'
RETURN trip.path AS plan, route.path AS route, notice.path AS notice
ORDER BY plan LIMIT 20
