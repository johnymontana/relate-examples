MATCH (d:Decision) WHERE d.status IN ['proposed','rejected']
RETURN d.name AS decision,d.status AS status,d.body AS reason ORDER BY decision LIMIT 10
