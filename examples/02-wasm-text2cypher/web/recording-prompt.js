// @ts-check

/**
 * The Companies 1.0.0 description from the historical prompt dialects. Only the
 * document's own description is archived here. A changed schema, rule, or worked
 * example still changes the prompt hash checked by the recording transport.
 * @param {Record<string, any>} doc
 * @param {string} [version]
 */
export function documentForRecording(doc, version) {
  if (doc.id !== 'companies' || doc.version !== '1.0.0' || (version !== '1.3.0' && version !== '1.6.0')) return doc;
  const description = `Organizations and what surrounds them, in a slice of Neo4j's companies2 demo database (Diffbot's
knowledge graph with SEC filings, patents and news): the 150 most prominent organizations and the
organizations and people that invested in them, their chief executives, board members and
founders, funding rounds, yearly revenue, SEC filings, offices with their cities, regions and
countries, two industry taxonomies (Diffbot categories and NAICS codes), patents with their
citations and CPC classes, the technologies they use, and news articles split into chunks that are
searchable by meaning. The document describes each element in plain words, with its direction,
units, vocabularies and the traps a query writer meets, and its custom extension carries rules,
value ranges and a cookbook of worked Cypher queries for Relate ${version}. Amounts are in the currency
stored next to them, links between companies were extracted automatically and are noisy, and
nothing is checked against any other source.`;
  return { ...doc, description };
}
