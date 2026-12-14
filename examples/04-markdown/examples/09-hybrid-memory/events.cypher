MATCH (a:Event {session:$session, action:'export', outcome:'clipped'})
      -[:NEXT]->(b:Event {session:$session, action:'preview', outcome:'fixed'})
      -[:NEXT]->(c:Event {session:$session, action:'export', outcome:'ok'})
RETURN a.session AS session, a.detail AS evidence, b.action AS remedy
LIMIT 1
