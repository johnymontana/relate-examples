CREATE (a:Event {session:$session,action:'export',outcome:'clipped',
                 detail:'Labels clipped in the first export. Preview caught the overlap.'})
       -[:NEXT]->(b:Event {session:$session,action:'preview',outcome:'fixed'})
       -[:NEXT]->(c:Event {session:$session,action:'export',outcome:'ok'})
