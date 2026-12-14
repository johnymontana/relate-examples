Before changing the map exporter, run the context query from this directory.

```sh
relate query -d vault --read-only --param 'component="Exporter"' "$(cat context.cypher)"
relate query -d vault --read-only "$(cat alternatives.cypher)"
```

Read the cited decision and test. Follow accepted guidance. Treat proposals as open questions. Cite the decision and describe the tests you ran.
