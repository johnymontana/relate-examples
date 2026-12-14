MATCH (a:adr) RETURN a.area AS area,a.status AS status,count(*) AS decisions ORDER BY area,status LIMIT 50
