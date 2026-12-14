MATCH (a:Event {session:$session})-[:NEXT]->(b:Event)-[:NEXT]->(c:Event)
WHERE a.outcome = 'clipped' AND b.action = 'preview' AND c.outcome = 'ok'
RETURN a.session AS session,a.detail AS evidence,b.action AS remedy LIMIT 1
