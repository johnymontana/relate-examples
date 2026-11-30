// @ts-check
/**
 * harness/lint-fixtures.mjs: what harness/lint.mjs checks web/lint.js and web/compare.js against.
 *
 *   LINT      {id, rule, query, expect}: the rules a query must raise, as a sorted list with a rule's
 *             name once per finding that rule must raise ([] = must be clean). `rule` is the rule the
 *             fixture is about; each rule has fixtures that must be flagged and fixtures that must not.
 *   SYNTAX    queries Relate's EXPLAIN is asked about: {id, query, ok}
 *   COMPARE   {id, question, schema, grounded, expect}: two queries run on the store and the kinds of
 *             difference web/compare.js must report, in order
 *
 * The traps are the ones a query writer meets in the data (the document's guidance and descriptions say
 * each in words): direction, links recorded from one side only, vocabularies, money in several
 * currencies, roles that share a label.
 */

/** @typedef {{id: string, rule: string, query: string, expect: string[]}} LintFixture */

/** @type {LintFixture[]} */
export const LINT = [
  // ---- unknown-label
  { id: 'label-company', rule: 'unknown-label', query: "MATCH (c:Company {name: 'Tesla'}) RETURN c.name", expect: ['unknown-label'] },
  { id: 'label-case', rule: 'unknown-label', query: 'MATCH (o:organization) RETURN count(o) AS n', expect: ['unknown-label'] },
  { id: 'label-in-test', rule: 'unknown-label', query: 'MATCH (o:Organization)-[:HAS_CEO]->(p:Person) WHERE p:Executive RETURN o.name AS org', expect: ['unknown-label'] },
  { id: 'label-shared-ok', rule: 'unknown-label', query: 'MATCH (c:City:Place)-[:IN_COUNTRY]->(k:Country) RETURN k.name AS country', expect: [] },
  { id: 'label-backticks-ok', rule: 'unknown-label', query: 'MATCH (o:`Organization`) RETURN o.name AS org LIMIT 3', expect: [] },
  { id: 'label-in-string-or-comment-ok', rule: 'unknown-label', query: "MATCH (o:Organization) // (x:Bogus)\n/* MATCH (y:Nothing) */\nWHERE o.summary = 'a (z:Missing) company'\nRETURN o.name AS org", expect: [] },

  // ---- unknown-type
  { id: 'type-owns', rule: 'unknown-type', query: "MATCH (a:Organization)-[:OWNS]->(b:Organization) RETURN b.name AS owned", expect: ['unknown-type'] },
  { id: 'type-competes', rule: 'unknown-type', query: "MATCH (a:Organization)-[:COMPETES_WITH]-(b:Organization) RETURN DISTINCT b.name AS rival", expect: ['unknown-type'] },
  { id: 'type-plural', rule: 'unknown-type', query: 'MATCH (a:Organization)-[:HAS_COMPETITORS]-(b) RETURN b.name AS rival', expect: ['unknown-type'] },
  { id: 'type-alternatives-ok', rule: 'unknown-type', query: 'MATCH (o:Organization)-[:APPLIED_FOR|ASSIGNED]->(p:Patent) RETURN DISTINCT p.name AS patent', expect: [] },
  { id: 'type-variable-length-ok', rule: 'unknown-type', query: "MATCH (n:NAICSCode {name: 'Software Publishers'})-[:BROADER*1..4]->(s:NAICSCode) RETURN s.name AS broader", expect: [] },

  // ---- unknown-property
  { id: 'property-employees', rule: 'unknown-property', query: 'MATCH (o:Organization) WHERE o.employees IS NOT NULL RETURN o.name AS org, o.employees AS staff', expect: ['unknown-property', 'unknown-property'] },
  { id: 'property-map-key', rule: 'unknown-property', query: "MATCH (o:Organization {headline: 'Tesla'}) RETURN o.name AS org", expect: ['unknown-property'] },
  { id: 'property-on-relationship', rule: 'unknown-property', query: 'MATCH (o:Organization)-[e:IN_CITY]->(c:City) WHERE e.headquarters RETURN c.name AS city', expect: ['unknown-property'] },
  { id: 'property-declared-ok', rule: 'unknown-property', query: 'MATCH (o:Organization)-[e:IN_CITY]->(c:City) WHERE o.nbEmployees > 100000 AND e.isHeadOffice = true RETURN c.name AS city, o.foundingDate.year AS founded', expect: [] },
  { id: 'property-function-namespace-ok', rule: 'unknown-property', query: 'MATCH (o:Organization) WHERE o.name STARTS WITH \'A\' RETURN date.truncate(\'year\', o.foundingDate) AS y', expect: [] },

  // ---- property-not-on-label
  { id: 'currency-on-organization', rule: 'property-not-on-label', query: 'MATCH (o:Organization) RETURN o.name AS org, o.currency AS currency', expect: ['property-not-on-label'] },
  { id: 'name-on-chunk', rule: 'property-not-on-label', query: 'MATCH (a:Article)-[:HAS_CHUNK]->(c:Chunk) RETURN c.name AS passage', expect: ['property-not-on-label'] },
  { id: 'amount-in-organization-map', rule: 'property-not-on-label', query: 'MATCH (o:Organization {amount: 5000000}) RETURN o.name AS org', expect: ['property-not-on-label'] },
  { id: 'investor-role-name-ok', rule: 'property-not-on-label', query: "MATCH (i:Investor)-[:INVESTED_IN]->(r:Investment) RETURN i.name AS investor, r.series AS series LIMIT 5", expect: [] },
  { id: 'place-role-name-ok', rule: 'property-not-on-label', query: 'MATCH (p:Place)-[:IN_COUNTRY]->(k:Country) RETURN p.name AS place, k.name AS country LIMIT 5', expect: [] },
  { id: 'organization-carries-investor-ok', rule: 'property-not-on-label', query: 'MATCH (o:Organization:Investor)-[:INVESTED_IN]->(r:Investment) RETURN o.name AS investor, o.summary AS kind, r.date AS date LIMIT 5', expect: [] },

  // ---- wrong-direction
  { id: 'direction-recipient', rule: 'wrong-direction', query: 'MATCH (r:Investment)-[:HAS_INVESTMENT]->(o:Organization) RETURN o.name AS org', expect: ['wrong-direction'] },
  { id: 'endpoints-person-ceo', rule: 'wrong-endpoints', query: "MATCH (p:Person {name: 'Tim Cook'})<-[:HAS_CEO]-(p2:Person) RETURN p2.name AS x", expect: ['wrong-endpoints'] },
  { id: 'direction-ceo-reversed', rule: 'wrong-direction', query: "MATCH (p:Person {name: 'Tim Cook'})-[:HAS_CEO]->(o:Organization) RETURN o.name AS org", expect: ['wrong-direction'] },
  { id: 'direction-mentions', rule: 'wrong-direction', query: "MATCH (o:Organization {name: 'Tesla'})-[:MENTIONS]->(a:Article) RETURN a.title AS title", expect: ['wrong-direction'] },
  { id: 'direction-in-city-leftwards', rule: 'wrong-direction', query: 'MATCH (c:City)<-[:IN_CITY]-(o:Organization) RETURN count(o) AS n', expect: [] },
  { id: 'direction-mentions-ok', rule: 'wrong-direction', query: "MATCH (o:Organization {name: 'Tesla'})<-[:MENTIONS]-(a:Article) RETURN a.title AS title", expect: [] },
  { id: 'direction-two-hops-ok', rule: 'wrong-direction', query: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_INVESTMENT]->(r:Investment)<-[:INVESTED_IN]-(i:Investor) RETURN i.name AS investor", expect: [] },
  { id: 'direction-unknown-ends-ok', rule: 'wrong-direction', query: 'MATCH (a)-[:HAS_CEO]->(b) RETURN b.name AS x', expect: [] },

  // ---- wrong-endpoints
  { id: 'endpoints-org-country', rule: 'wrong-endpoints', query: "MATCH (o:Organization {name: 'Tesla'})-[:IN_COUNTRY]->(k:Country) RETURN k.name AS country", expect: ['wrong-endpoints'] },
  { id: 'endpoints-investor-company', rule: 'wrong-endpoints', query: "MATCH (i:Investor {name: 'SoftBank'})-[:INVESTED_IN]->(c:Organization) RETURN c.name AS company", expect: ['wrong-endpoints'] },
  { id: 'endpoints-person-founded', rule: 'wrong-endpoints', query: 'MATCH (p:Person)-[:FOUNDED_BY]->(o:Organization) RETURN p.name AS founder', expect: ['wrong-direction'] },
  { id: 'endpoints-city-invested', rule: 'wrong-endpoints', query: 'MATCH (c:City)-[:INVESTED_IN]->(r:Investment) RETURN c.name AS city', expect: ['wrong-endpoints'] },
  { id: 'endpoints-undirected', rule: 'wrong-endpoints', query: 'MATCH (c:City)-[:HAS_CEO]-(p:Person) RETURN p.name AS ceo', expect: ['wrong-endpoints'] },
  { id: 'endpoints-city-place-country-ok', rule: 'wrong-endpoints', query: "MATCH (c:City:Place {name: 'Redmond'})-[:IN_COUNTRY]->(k:Country) RETURN k.name AS country", expect: [] },
  { id: 'endpoints-region-country-ok', rule: 'wrong-endpoints', query: 'MATCH (r:Region)-[:IN_COUNTRY]->(k:Country) RETURN r.name AS region, k.name AS country', expect: [] },
  { id: 'endpoints-person-investor-ok', rule: 'wrong-endpoints', query: 'MATCH (p:Person:Investor)-[:INVESTED_IN]->(r:Investment)<-[:HAS_INVESTMENT]-(o:Organization) RETURN p.name AS investor, o.name AS company', expect: [] },
  { id: 'endpoints-organization-investor-ok', rule: 'wrong-endpoints', query: 'MATCH (o:Organization)-[:INVESTED_IN]->(r:Investment) RETURN o.name AS investor, r.series AS series', expect: [] },
  { id: 'endpoints-chain-ok', rule: 'wrong-endpoints', query: 'MATCH (o:Organization)-[:IN_CITY]->(c:City)-[:IN_REGION]->(r:Region)<-[:IN_REGION]-(c2:City)-[:IN_COUNTRY]->(k:Country) RETURN k.name AS country', expect: [] },
  { id: 'endpoints-variable-length-ok', rule: 'wrong-endpoints', query: 'MATCH (a:NAICSCode)-[:BROADER*1..4]->(b:NAICSCode) RETURN b.name AS broader', expect: [] },
  { id: 'endpoints-variable-length-bad', rule: 'wrong-endpoints', query: 'MATCH (a:NAICSCode)-[:BROADER*1..4]->(b:Organization) RETURN b.name AS x', expect: ['wrong-endpoints'] },
  { id: 'endpoints-path-variable-ok', rule: 'wrong-endpoints', query: "MATCH p = (o:Organization {name: 'Tesla'})-[:HAS_BOARD_MEMBER]->(d:Person) RETURN d.name AS director", expect: [] },

  // ---- directed-link
  { id: 'link-competitor-directed', rule: 'directed-link', query: "MATCH (:Organization {name: 'Tesla'})-[:HAS_COMPETITOR]->(r:Organization) RETURN r.name AS rival", expect: ['directed-link'] },
  { id: 'link-partner-leftwards', rule: 'directed-link', query: "MATCH (:Organization {name: 'Apple Inc.'})<-[:HAS_PARTNER]-(p:Organization) RETURN p.name AS partner", expect: ['directed-link'] },
  { id: 'link-competitor-undirected-ok', rule: 'directed-link', query: "MATCH (:Organization {name: 'Tesla'})-[:HAS_COMPETITOR]-(r:Organization) RETURN DISTINCT r.name AS rival", expect: [] },
  { id: 'link-supplier-directed-ok', rule: 'directed-link', query: "MATCH (b:Organization {name: 'Apple Inc.'})-[:HAS_SUPPLIER]->(s:Organization) RETURN s.name AS supplier", expect: [] },
  { id: 'link-competitor-in-where', rule: 'directed-link', query: "MATCH (a:Organization {name: 'Tesla'}), (b:Organization) WHERE (a)-[:HAS_COMPETITOR]->(b) RETURN b.name AS rival", expect: ['directed-link'] },

  // ---- vocabulary-value
  { id: 'vocab-series-spelling', rule: 'vocabulary-value', query: "MATCH (r:Investment) WHERE r.series = 'post-IPO debt' RETURN count(r) AS n", expect: ['vocabulary-value'] },
  { id: 'vocab-form-type-list', rule: 'vocabulary-value', query: "MATCH (f:SECFiling) WHERE f.formType IN ['10-K', '10K'] RETURN f.id AS filing", expect: ['vocabulary-value'] },
  { id: 'vocab-patent-status-map', rule: 'vocabulary-value', query: "MATCH (p:Patent {status: 'Granted'}) RETURN p.name AS patent", expect: ['vocabulary-value'] },
  { id: 'vocab-country-india', rule: 'vocabulary-value', query: "MATCH (k:Country {name: 'India'}) RETURN k.name AS country", expect: ['vocabulary-value'] },
  { id: 'vocab-exchange-code', rule: 'vocabulary-value', query: "MATCH (o:Organization) WHERE o.stockExchange = 'NYSE' RETURN o.name AS org", expect: ['vocabulary-value'] },
  { id: 'vocab-precision-number', rule: 'vocabulary-value', query: 'MATCH (o:Organization) WHERE o.foundingDatePrecision = 4 RETURN o.name AS org', expect: ['vocabulary-value'] },
  { id: 'vocab-literal-first', rule: 'vocabulary-value', query: "MATCH (r:Investment) WHERE 'Series Z' = r.series RETURN r.id AS id", expect: ['vocabulary-value'] },
  { id: 'vocab-series-ok', rule: 'vocabulary-value', query: "MATCH (r:Investment) WHERE r.series = 'Post Ipo Debt' RETURN count(r) AS n", expect: [] },
  { id: 'vocab-form-type-list-ok', rule: 'vocabulary-value', query: "MATCH (f:SECFiling) WHERE f.formType IN ['10-K', '20-F'] RETURN f.id AS filing", expect: [] },
  { id: 'vocab-country-bharat-ok', rule: 'vocabulary-value', query: "MATCH (k:Country {name: 'Bharat'}) RETURN k.name AS country", expect: [] },
  { id: 'vocab-contains-is-not-equality-ok', rule: 'vocabulary-value', query: "MATCH (o:Organization) WHERE o.stockExchange CONTAINS '(NYSE)' RETURN o.name AS org", expect: [] },
  { id: 'vocab-free-text-ok', rule: 'vocabulary-value', query: "MATCH (o:Organization) WHERE o.name = 'Apple' RETURN o.name AS org", expect: [] },

  // ---- currency-filter
  { id: 'money-order-revenue', rule: 'currency-filter', query: 'MATCH (o:Organization) WHERE o.revenueValue IS NOT NULL RETURN o.name AS org, o.revenueValue AS revenue ORDER BY revenue DESC LIMIT 10', expect: ['currency-filter'] },
  { id: 'money-compare-round', rule: 'currency-filter', query: 'MATCH (r:Investment) WHERE r.amount > 1000000000 RETURN r.id AS id', expect: ['currency-filter'] },
  { id: 'money-order-direct', rule: 'currency-filter', query: 'MATCH (o:Organization) WHERE o.capitalizationValue IS NOT NULL RETURN o.name AS org ORDER BY o.capitalizationValue DESC LIMIT 5', expect: ['currency-filter'] },
  { id: 'money-annual-revenue', rule: 'currency-filter', query: 'MATCH (o:Organization)-[:REPORTED]->(r:AnnualRevenue {year: 2024}) RETURN o.name AS org, r.value AS revenue ORDER BY r.value DESC LIMIT 5', expect: ['currency-filter'] },
  { id: 'money-total-funding', rule: 'currency-filter', query: 'MATCH (o:Organization) WHERE o.totalInvestmentValue >= 5000000000 RETURN o.name AS org', expect: ['currency-filter'] },
  { id: 'money-filtered-ok', rule: 'currency-filter', query: "MATCH (o:Organization) WHERE o.revenueCurrency = 'USD' AND o.revenueValue IS NOT NULL RETURN o.name AS org, o.revenueValue AS revenue ORDER BY revenue DESC LIMIT 10", expect: [] },
  { id: 'money-inline-map-ok', rule: 'currency-filter', query: "MATCH (r:Investment {currency: 'EUR'}) WHERE r.amount > 100000000 RETURN r.id AS id", expect: [] },
  { id: 'money-currency-list-ok', rule: 'currency-filter', query: "MATCH (o:Organization)-[:REPORTED]->(r:AnnualRevenue) WHERE r.currency IN ['USD', 'EUR'] AND r.year = 2024 RETURN o.name AS org, r.value AS revenue ORDER BY r.value DESC", expect: [] },
  { id: 'money-shown-not-compared-ok', rule: 'currency-filter', query: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_INVESTMENT]->(r:Investment) RETURN r.amount AS amount, r.currency AS currency ORDER BY r.date DESC", expect: [] },
  { id: 'money-order-by-year-ok', rule: 'currency-filter', query: "MATCH (o:Organization {name: 'Samsung Electronics'})-[:REPORTED]->(r:AnnualRevenue) RETURN r.currency AS currency, r.year AS year, r.value AS revenue ORDER BY currency, year", expect: [] },
  { id: 'money-order-other-property-ok', rule: 'currency-filter', query: 'MATCH (o:Organization) WHERE o.importance IS NOT NULL RETURN o.name AS org ORDER BY o.importance DESC LIMIT 5', expect: [] },

  // ---- write-clause
  { id: 'write-create', rule: 'write-clause', query: "CREATE (o:Organization {name: 'X'}) RETURN o", expect: ['write-clause'] },
  { id: 'write-merge-set', rule: 'write-clause', query: "MERGE (o:Organization {name: 'Tesla'}) SET o.nbEmployees = 1 RETURN o", expect: ['write-clause', 'write-clause'] },
  { id: 'write-detach-delete', rule: 'write-clause', query: 'MATCH (o:Organization) DETACH DELETE o', expect: ['write-clause', 'write-clause'] },
  { id: 'write-call-dbms', rule: 'write-clause', query: 'CALL dbms.components() YIELD name RETURN name', expect: ['write-clause'] },
  { id: 'write-word-in-string-ok', rule: 'write-clause', query: "MATCH (o:Organization) WHERE o.summary CONTAINS 'set top boxes' // MERGE nothing\nRETURN o.name AS org", expect: [] },
  { id: 'write-word-inside-name-ok', rule: 'write-clause', query: 'MATCH (o:Organization) WHERE o.name <> $offset RETURN o.name AS reset_count', expect: [] },
  { id: 'write-backticked-alias-ok', rule: 'write-clause', query: 'MATCH (o:Organization) RETURN o.name AS `set`', expect: [] },
  { id: 'write-map-key-ok', rule: 'write-clause', query: 'RETURN {remove: 1} AS m', expect: [] },
  { id: 'write-call-procedure', rule: 'write-clause', query: "CALL db.createLabel('X')", expect: ['write-clause'] },
  { id: 'write-call-read-procedure-ok', rule: 'write-clause', query: 'CALL db.labels() YIELD label RETURN label', expect: [] },
  { id: 'write-call-subquery-ok', rule: 'write-clause', query: 'MATCH (o:Organization) CALL { WITH o MATCH (o)-[:IN_CITY]->(c:City) RETURN c.name AS city } RETURN o.name AS org, city', expect: [] },

  // ---- a query the reader should leave alone
  { id: 'reader-unsure-label-expression', rule: 'unknown-label', query: 'MATCH (o:Organization|Person)-[:HAS_CEO]->(p) RETURN o.zzz AS x', expect: [] },
  { id: 'reader-rebound-name', rule: 'unknown-property', query: 'MATCH (o:Organization) WITH o.name AS o RETURN o.length AS n', expect: [] },
  { id: 'reader-anonymous-links', rule: 'wrong-endpoints', query: 'MATCH (o:Organization)-[:HAS_CEO]->()--(x) RETURN x', expect: [] },
  { id: 'reader-search-clauses', rule: 'unknown-label', query: "MATCH (o:Organization) SEARCH o IN (FULLTEXT INDEX organization_name_fulltext FOR 'motor' LIMIT 5) SCORE AS score RETURN o.name AS org, score", expect: [] },
];

/** @type {Array<{id: string, query: string, ok: boolean}>} */
export const SYNTAX = [
  { id: 'syntax-valid', query: 'MATCH (o:Organization) RETURN o.name AS org LIMIT 1', ok: true },
  { id: 'syntax-unclosed-pattern', query: 'MATCH (o:Organization RETURN o.name AS org', ok: false },
  { id: 'syntax-missing-return', query: "MATCH (o:Organization {name: 'Tesla'})", ok: false },
  { id: 'syntax-misspelt-clause', query: 'MATCH (o:Organization) RETRUN o.name', ok: false },
  { id: 'syntax-unknown-label-still-plans', query: 'MATCH (c:Company) RETURN c.name AS name', ok: true },
];

/**
 * @typedef {{id: string, question: string, schema: string, grounded: string, expect: string[]}} CompareFixture
 */

/** @type {CompareFixture[]} */
export const COMPARE = [
  {
    id: 'competitors-direction',
    question: "Who are Tesla's competitors?",
    schema: "MATCH (:Organization {name: 'Tesla'})-[:HAS_COMPETITOR]->(r:Organization) RETURN DISTINCT r.name AS competitor",
    grounded: "MATCH (:Organization {name: 'Tesla'})-[:HAS_COMPETITOR]-(r:Organization) RETURN DISTINCT r.name AS competitor",
    expect: ['rows', 'direction'],
  },
  {
    id: 'revenue-currency',
    question: 'Which five organizations have the highest revenue?',
    schema: 'MATCH (o:Organization) WHERE o.revenueValue IS NOT NULL RETURN o.name AS organization ORDER BY o.revenueValue DESC LIMIT 5',
    grounded: "MATCH (o:Organization) WHERE o.revenueCurrency = 'USD' AND o.revenueValue IS NOT NULL RETURN o.name AS organization ORDER BY o.revenueValue DESC LIMIT 5",
    expect: ['rows', 'currency'],
  },
  {
    id: 'debt-rounds-vocabulary',
    question: 'How many post-IPO debt rounds are there?',
    schema: "MATCH (r:Investment) WHERE r.series = 'Debt' RETURN count(r) AS rounds",
    grounded: "MATCH (r:Investment) WHERE r.series = 'Post Ipo Debt' RETURN count(r) AS rounds",
    expect: ['rows', 'vocabulary'],
  },
  {
    id: 'bharat-vocabulary',
    question: 'How many organizations have an office in India?',
    schema: "MATCH (o:Organization)-[:IN_CITY]->(:City)-[:IN_COUNTRY]->(:Country {name: 'India'}) RETURN count(DISTINCT o) AS organizations",
    grounded: "MATCH (o:Organization)-[:IN_CITY]->(:City)-[:IN_COUNTRY]->(:Country {name: 'Bharat'}) RETURN count(DISTINCT o) AS organizations",
    expect: ['rows', 'vocabulary'],
  },
  {
    id: 'ceo-label',
    question: 'Who is the chief executive of Tesla?',
    schema: "MATCH (c:Company {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo",
    grounded: "MATCH (c:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo",
    expect: ['rows', 'names'],
  },
  {
    id: 'unknown-type-empty',
    question: 'Who owns Pizza Hut?',
    schema: "MATCH (o:Organization)-[:OWNS]->(c:Organization {name: 'Pizza Hut'}) RETURN o.name AS owner",
    grounded: "MATCH (o:Organization)-[:HAS_SUBSIDIARY]->(c:Organization {name: 'Pizza Hut'}) RETURN o.name AS owner",
    expect: ['rows', 'names'],
  },
  {
    id: 'syntax-failure',
    question: 'Who is the chief executive of Tesla?',
    schema: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person RETURN p.name AS ceo",
    grounded: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo",
    expect: ['outcome'],
  },
  {
    id: 'columns-reordered',
    question: 'Who is the chief executive of Tesla?',
    schema: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo, o.name AS company",
    grounded: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN o.name AS company, p.name AS ceo",
    expect: [],
  },
  {
    id: 'column-added',
    question: 'Who is the chief executive of Tesla?',
    schema: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo",
    grounded: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo, o.name AS company",
    expect: ['columns'],
  },
  {
    id: 'same-query',
    question: 'Who is the chief executive of Tesla?',
    schema: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo",
    grounded: "MATCH (o:Organization {name: 'Tesla'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo",
    expect: [],
  },
];
