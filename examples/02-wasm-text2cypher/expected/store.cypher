// The companies store: the statements web/load.js loadPlan derives from data/companies.ontology.yaml, in the order the load runs them.
// 1. The graph type (web/ddl.js storeSchema).
ALTER CURRENT GRAPH TYPE SET {
  (:`AnnualRevenue` => {`currency` :: STRING NOT NULL, `id` :: STRING NOT NULL, `value` :: FLOAT NOT NULL, `year` :: INTEGER NOT NULL}),
  (:`Article` => {`date` :: ZONED DATETIME NOT NULL, `pageUrl` :: STRING, `sentiment` :: FLOAT NOT NULL, `siteName` :: STRING NOT NULL, `title` :: STRING NOT NULL, `uri` :: STRING NOT NULL}),
  (:`CPCClass` => {`code` :: STRING NOT NULL, `name` :: STRING NOT NULL}),
  (:`Chunk` => {`embedding` :: VECTOR<FLOAT32 NOT NULL>(384) NOT NULL, `id` :: STRING NOT NULL, `index` :: INTEGER NOT NULL, `sentiment` :: FLOAT NOT NULL, `text` :: STRING NOT NULL}),
  (:`City` => {`id` :: STRING NOT NULL, `location` :: POINT NOT NULL, `name` :: STRING NOT NULL}),
  (:`Country` => {`name` :: STRING NOT NULL, `uri` :: STRING NOT NULL}),
  (:`IndustryCategory` => {`level` :: INTEGER NOT NULL, `name` :: STRING NOT NULL, `uri` :: STRING NOT NULL}),
  (:`Investment` => {`amount` :: FLOAT, `currency` :: STRING, `date` :: DATE, `id` :: STRING NOT NULL, `series` :: STRING NOT NULL}),
  (:`Investor` => {`uri` :: STRING NOT NULL}),
  (:`NAICSCode` => {`code` :: STRING NOT NULL, `level` :: INTEGER NOT NULL, `name` :: STRING NOT NULL}),
  (:`Organization` => {`capitalizationCurrency` :: STRING, `capitalizationValue` :: FLOAT, `description` :: STRING, `foundingDatePrecision` :: INTEGER, `foundingDate` :: DATE, `fullName` :: STRING, `homepageUri` :: STRING, `importance` :: FLOAT, `ipoDate` :: DATE, `isAcquired` :: BOOLEAN, `isDissolved` :: BOOLEAN, `isNonProfit` :: BOOLEAN, `isPublic` :: BOOLEAN, `name` :: STRING NOT NULL, `nbEmployees` :: INTEGER, `revenueCurrency` :: STRING, `revenueValue` :: FLOAT, `stockExchange` :: STRING, `stockSymbol` :: STRING, `summary` :: STRING NOT NULL, `totalInvestmentCurrency` :: STRING, `totalInvestmentValue` :: FLOAT, `uri` :: STRING NOT NULL}),
  (:`Patent` => {`abstract` :: STRING, `applicationDate` :: DATE NOT NULL, `applicationNumber` :: STRING NOT NULL, `grantedDate` :: DATE, `importance` :: FLOAT NOT NULL, `name` :: STRING NOT NULL, `patentNumber` :: STRING NOT NULL, `status` :: STRING NOT NULL, `uri` :: STRING NOT NULL}),
  (:`Person` => {`name` :: STRING NOT NULL, `summary` :: STRING, `uri` :: STRING NOT NULL}),
  (:`Place` => {`id` :: STRING NOT NULL}),
  (:`Region` => {`id` :: STRING NOT NULL, `name` :: STRING NOT NULL}),
  (:`SECFiling` => {`documentUrl` :: STRING NOT NULL, `filingDate` :: DATE NOT NULL, `formType` :: STRING NOT NULL, `id` :: STRING NOT NULL, `periodOfReport` :: DATE}),
  (:`Technology` => {`categories` :: LIST<STRING NOT NULL> NOT NULL, `name` :: STRING NOT NULL}),
  (:`Organization` =>)-[:`APPLIED_FOR` =>]->(:`Patent` =>),
  (:`Organization` =>)-[:`ASSIGNED` =>]->(:`Patent` =>),
  (:`NAICSCode` =>)-[:`BROADER` =>]->(:`NAICSCode` =>),
  (:`Patent` =>)-[:`CITES` =>]->(:`Patent` =>),
  (:`Organization` =>)-[:`CLASSIFIED_AS` =>]->(:`NAICSCode` =>),
  (:`Organization` =>)-[:`FILED` =>]->(:`SECFiling` =>),
  (:`Organization` =>)-[:`FOUNDED_BY` =>]->(:`Person` =>),
  (:`Organization` =>)-[:`HAS_BOARD_MEMBER` =>]->(:`Person` =>),
  (:`Organization` =>)-[:`HAS_CATEGORY` =>]->(:`IndustryCategory` =>),
  (:`Organization` =>)-[:`HAS_CEO` =>]->(:`Person` =>),
  (:`Article` =>)-[:`HAS_CHUNK` =>]->(:`Chunk` =>),
  (:`Organization` =>)-[:`HAS_COMPETITOR` =>]->(:`Organization` =>),
  (:`Patent` =>)-[:`HAS_CPC_CLASS` =>]->(:`CPCClass` =>),
  (:`Organization` =>)-[:`HAS_CUSTOMER` =>]->(:`Organization` =>),
  (:`Organization` =>)-[:`HAS_INVESTMENT` =>]->(:`Investment` =>),
  (:`Organization` =>)-[:`HAS_PARTNER` =>]->(:`Organization` =>),
  (:`Organization` =>)-[:`HAS_SUBSIDIARY` =>]->(:`Organization` =>),
  (:`Organization` =>)-[:`HAS_SUPPLIER` =>]->(:`Organization` =>),
  (:`Investor` =>)-[:`INVESTED_IN` =>]->(:`Investment` =>),
  (:`Organization` =>)-[:`IN_CITY` => {`address` :: STRING NOT NULL, `isCurrent` :: BOOLEAN NOT NULL, `isHeadOffice` :: BOOLEAN, `isPrimary` :: BOOLEAN NOT NULL}]->(:`City` =>),
  (:`Place` =>)-[:`IN_COUNTRY` =>]->(:`Country` =>),
  (:`City` =>)-[:`IN_REGION` =>]->(:`Region` =>),
  (:`Article` =>)-[:`MENTIONS` =>]->(:`Organization` =>),
  (:`Organization` =>)-[:`PREDECESSOR` =>]->(:`Organization` =>),
  (:`Organization` =>)-[:`REPORTED` =>]->(:`AnnualRevenue` =>),
  (:`Organization` =>)-[:`USES_TECHNOLOGY` =>]->(:`Technology` =>)
};
// 2. Constraints: KEY ones create a constraint; EXISTS and PROPERTY_TYPE ones are accepted as no-ops, because the graph type carries them.
CREATE CONSTRAINT `organization_uri_key` FOR (n:`Organization`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `organization_name_unique` FOR (n:`Organization`) REQUIRE n.`name` IS UNIQUE;
CREATE CONSTRAINT `organization_name_exists` IF NOT EXISTS FOR (n:`Organization`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `organization_summary_exists` IF NOT EXISTS FOR (n:`Organization`) REQUIRE n.`summary` IS NOT NULL;
CREATE CONSTRAINT `person_uri_key` FOR (n:`Person`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `person_name_exists` IF NOT EXISTS FOR (n:`Person`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `investor_uri_key` FOR (n:`Investor`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `investment_id_key` FOR (n:`Investment`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `investment_series_exists` IF NOT EXISTS FOR (n:`Investment`) REQUIRE n.`series` IS NOT NULL;
CREATE CONSTRAINT `annual_revenue_id_key` FOR (n:`AnnualRevenue`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `annual_revenue_year_exists` IF NOT EXISTS FOR (n:`AnnualRevenue`) REQUIRE n.`year` IS NOT NULL;
CREATE CONSTRAINT `annual_revenue_value_exists` IF NOT EXISTS FOR (n:`AnnualRevenue`) REQUIRE n.`value` IS NOT NULL;
CREATE CONSTRAINT `annual_revenue_currency_exists` IF NOT EXISTS FOR (n:`AnnualRevenue`) REQUIRE n.`currency` IS NOT NULL;
CREATE CONSTRAINT `sec_filing_id_key` FOR (n:`SECFiling`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `sec_filing_form_type_exists` IF NOT EXISTS FOR (n:`SECFiling`) REQUIRE n.`formType` IS NOT NULL;
CREATE CONSTRAINT `sec_filing_filing_date_exists` IF NOT EXISTS FOR (n:`SECFiling`) REQUIRE n.`filingDate` IS NOT NULL;
CREATE CONSTRAINT `sec_filing_document_url_exists` IF NOT EXISTS FOR (n:`SECFiling`) REQUIRE n.`documentUrl` IS NOT NULL;
CREATE CONSTRAINT `place_id_key` FOR (n:`Place`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `city_id_key` FOR (n:`City`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `city_name_exists` IF NOT EXISTS FOR (n:`City`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `city_location_exists` IF NOT EXISTS FOR (n:`City`) REQUIRE n.`location` IS NOT NULL;
CREATE CONSTRAINT `city_location_type` IF NOT EXISTS FOR (n:`City`) REQUIRE n.`location` IS :: POINT;
CREATE CONSTRAINT `region_id_key` FOR (n:`Region`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `region_name_exists` IF NOT EXISTS FOR (n:`Region`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `country_uri_key` FOR (n:`Country`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `country_name_exists` IF NOT EXISTS FOR (n:`Country`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `industry_category_uri_key` FOR (n:`IndustryCategory`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `industry_category_name_exists` IF NOT EXISTS FOR (n:`IndustryCategory`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `industry_category_level_exists` IF NOT EXISTS FOR (n:`IndustryCategory`) REQUIRE n.`level` IS NOT NULL;
CREATE CONSTRAINT `naics_code_code_key` FOR (n:`NAICSCode`) REQUIRE n.`code` IS NODE KEY;
CREATE CONSTRAINT `naics_code_name_exists` IF NOT EXISTS FOR (n:`NAICSCode`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `naics_code_level_exists` IF NOT EXISTS FOR (n:`NAICSCode`) REQUIRE n.`level` IS NOT NULL;
CREATE CONSTRAINT `patent_uri_key` FOR (n:`Patent`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `patent_patent_number_exists` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`patentNumber` IS NOT NULL;
CREATE CONSTRAINT `patent_name_exists` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `patent_status_exists` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`status` IS NOT NULL;
CREATE CONSTRAINT `patent_application_number_exists` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`applicationNumber` IS NOT NULL;
CREATE CONSTRAINT `patent_application_date_exists` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`applicationDate` IS NOT NULL;
CREATE CONSTRAINT `patent_importance_exists` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`importance` IS NOT NULL;
CREATE CONSTRAINT `patent_application_date_type` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`applicationDate` IS :: DATE;
CREATE CONSTRAINT `patent_granted_date_type` IF NOT EXISTS FOR (n:`Patent`) REQUIRE n.`grantedDate` IS :: DATE;
CREATE CONSTRAINT `cpc_class_code_key` FOR (n:`CPCClass`) REQUIRE n.`code` IS NODE KEY;
CREATE CONSTRAINT `cpc_class_name_exists` IF NOT EXISTS FOR (n:`CPCClass`) REQUIRE n.`name` IS NOT NULL;
CREATE CONSTRAINT `technology_name_key` FOR (n:`Technology`) REQUIRE n.`name` IS NODE KEY;
CREATE CONSTRAINT `technology_categories_exists` IF NOT EXISTS FOR (n:`Technology`) REQUIRE n.`categories` IS NOT NULL;
CREATE CONSTRAINT `article_uri_key` FOR (n:`Article`) REQUIRE n.`uri` IS NODE KEY;
CREATE CONSTRAINT `article_title_exists` IF NOT EXISTS FOR (n:`Article`) REQUIRE n.`title` IS NOT NULL;
CREATE CONSTRAINT `article_date_exists` IF NOT EXISTS FOR (n:`Article`) REQUIRE n.`date` IS NOT NULL;
CREATE CONSTRAINT `article_site_name_exists` IF NOT EXISTS FOR (n:`Article`) REQUIRE n.`siteName` IS NOT NULL;
CREATE CONSTRAINT `article_sentiment_exists` IF NOT EXISTS FOR (n:`Article`) REQUIRE n.`sentiment` IS NOT NULL;
CREATE CONSTRAINT `chunk_id_key` FOR (n:`Chunk`) REQUIRE n.`id` IS NODE KEY;
CREATE CONSTRAINT `chunk_index_exists` IF NOT EXISTS FOR (n:`Chunk`) REQUIRE n.`index` IS NOT NULL;
CREATE CONSTRAINT `chunk_text_exists` IF NOT EXISTS FOR (n:`Chunk`) REQUIRE n.`text` IS NOT NULL;
CREATE CONSTRAINT `chunk_sentiment_exists` IF NOT EXISTS FOR (n:`Chunk`) REQUIRE n.`sentiment` IS NOT NULL;
CREATE CONSTRAINT `chunk_embedding_exists` IF NOT EXISTS FOR (n:`Chunk`) REQUIRE n.`embedding` IS NOT NULL;
CREATE CONSTRAINT `chunk_embedding_type` IF NOT EXISTS FOR (n:`Chunk`) REQUIRE n.`embedding` IS :: VECTOR<FLOAT32 NOT NULL>(384);
CREATE CONSTRAINT `in_city_is_primary_exists` IF NOT EXISTS FOR ()-[r:`IN_CITY`]-() REQUIRE r.`isPrimary` IS NOT NULL;
CREATE CONSTRAINT `in_city_is_current_exists` IF NOT EXISTS FOR ()-[r:`IN_CITY`]-() REQUIRE r.`isCurrent` IS NOT NULL;
CREATE CONSTRAINT `in_city_address_exists` IF NOT EXISTS FOR ()-[r:`IN_CITY`]-() REQUIRE r.`address` IS NOT NULL;
// 3. Indexes, before the data (LOOKUP ones are built in).
CREATE FULLTEXT INDEX `organization_name_fulltext` FOR (n:`Organization`) ON EACH [n.`name`];
CREATE RANGE INDEX `organization_importance_range` FOR (n:`Organization`) ON (n.`importance`);
CREATE RANGE INDEX `organization_nb_employees_range` FOR (n:`Organization`) ON (n.`nbEmployees`);
CREATE RANGE INDEX `organization_founding_date_range` FOR (n:`Organization`) ON (n.`foundingDate`);
CREATE RANGE INDEX `organization_ipo_date_range` FOR (n:`Organization`) ON (n.`ipoDate`);
CREATE RANGE INDEX `organization_revenue_value_range` FOR (n:`Organization`) ON (n.`revenueValue`);
CREATE RANGE INDEX `organization_capitalization_value_range` FOR (n:`Organization`) ON (n.`capitalizationValue`);
CREATE FULLTEXT INDEX `person_name_fulltext` FOR (n:`Person`) ON EACH [n.`name`];
CREATE RANGE INDEX `investment_date_range` FOR (n:`Investment`) ON (n.`date`);
CREATE RANGE INDEX `investment_amount_range` FOR (n:`Investment`) ON (n.`amount`);
CREATE RANGE INDEX `annual_revenue_year_range` FOR (n:`AnnualRevenue`) ON (n.`year`);
CREATE RANGE INDEX `annual_revenue_value_range` FOR (n:`AnnualRevenue`) ON (n.`value`);
CREATE RANGE INDEX `sec_filing_filing_date_range` FOR (n:`SECFiling`) ON (n.`filingDate`);
CREATE POINT INDEX `city_location_point` FOR (n:`City`) ON (n.`location`) OPTIONS {indexConfig: {`spatial.wgs-84.min`: [-180.0, -90.0], `spatial.wgs-84.max`: [180.0, 90.0]}};
CREATE RANGE INDEX `patent_application_date_range` FOR (n:`Patent`) ON (n.`applicationDate`);
CREATE RANGE INDEX `patent_granted_date_range` FOR (n:`Patent`) ON (n.`grantedDate`);
CREATE RANGE INDEX `article_date_range` FOR (n:`Article`) ON (n.`date`);
CREATE VECTOR INDEX `chunk_embedding_vector` FOR (n:`Chunk`) ON n.`embedding` OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
// 4. The mappings (extensions.data_source_mappings.load), each in batches of 500 rows as $rows; deferred ones last.
// organization (load): organization.csv
UNWIND $rows AS r MERGE (n:`Organization` {`uri`: r.p.`uri`}) SET n.`name` = r.p.`name`, n.`fullName` = r.p.`fullName`, n.`summary` = r.p.`summary`, n.`description` = r.p.`description`, n.`homepageUri` = r.p.`homepageUri`, n.`importance` = toFloat(r.p.`importance`), n.`nbEmployees` = r.p.`nbEmployees`, n.`foundingDate` = date(r.p.`foundingDate`), n.`foundingDatePrecision` = r.p.`foundingDatePrecision`, n.`isPublic` = r.p.`isPublic`, n.`isAcquired` = r.p.`isAcquired`, n.`isDissolved` = r.p.`isDissolved`, n.`isNonProfit` = r.p.`isNonProfit`, n.`stockExchange` = r.p.`stockExchange`, n.`stockSymbol` = r.p.`stockSymbol`, n.`ipoDate` = date(r.p.`ipoDate`), n.`revenueValue` = toFloat(r.p.`revenueValue`), n.`revenueCurrency` = r.p.`revenueCurrency`, n.`capitalizationValue` = toFloat(r.p.`capitalizationValue`), n.`capitalizationCurrency` = r.p.`capitalizationCurrency`, n.`totalInvestmentValue` = toFloat(r.p.`totalInvestmentValue`), n.`totalInvestmentCurrency` = r.p.`totalInvestmentCurrency`;
// person (load): person.csv
UNWIND $rows AS r MERGE (n:`Person` {`uri`: r.p.`uri`}) SET n.`name` = r.p.`name`, n.`summary` = r.p.`summary`;
// investment (load): investment.csv
UNWIND $rows AS r MERGE (n:`Investment` {`id`: r.p.`id`}) SET n.`series` = r.p.`series`, n.`amount` = toFloat(r.p.`amount`), n.`currency` = r.p.`currency`, n.`date` = date(r.p.`date`);
// annual-revenue (load): annual-revenue.csv
UNWIND $rows AS r MERGE (n:`AnnualRevenue` {`id`: r.p.`id`}) SET n.`year` = r.p.`year`, n.`value` = toFloat(r.p.`value`), n.`currency` = r.p.`currency`;
// sec-filing (load): sec-filing.csv
UNWIND $rows AS r MERGE (n:`SECFiling` {`id`: r.p.`id`}) SET n.`formType` = r.p.`formType`, n.`filingDate` = date(r.p.`filingDate`), n.`periodOfReport` = date(r.p.`periodOfReport`), n.`documentUrl` = r.p.`documentUrl`;
// city (load): city.csv
UNWIND $rows AS r MERGE (n:`City` {`id`: r.p.`id`}) SET n.`name` = r.p.`name`, n.`location` = point(r.p.`location`);
// region (load): region.csv
UNWIND $rows AS r MERGE (n:`Region` {`id`: r.p.`id`}) SET n.`name` = r.p.`name`;
// country (load): country.csv
UNWIND $rows AS r MERGE (n:`Country` {`uri`: r.p.`uri`}) SET n.`name` = r.p.`name`;
// industry-category (load): industry-category.csv
UNWIND $rows AS r MERGE (n:`IndustryCategory` {`uri`: r.p.`uri`}) SET n.`name` = r.p.`name`, n.`level` = r.p.`level`;
// naics-code (load): naics-code.csv
UNWIND $rows AS r MERGE (n:`NAICSCode` {`code`: r.p.`code`}) SET n.`name` = r.p.`name`, n.`level` = r.p.`level`;
// patent (load): patent.csv
UNWIND $rows AS r MERGE (n:`Patent` {`uri`: r.p.`uri`}) SET n.`patentNumber` = r.p.`patentNumber`, n.`name` = r.p.`name`, n.`status` = r.p.`status`, n.`applicationNumber` = r.p.`applicationNumber`, n.`applicationDate` = date(r.p.`applicationDate`), n.`grantedDate` = date(r.p.`grantedDate`), n.`importance` = toFloat(r.p.`importance`), n.`abstract` = r.p.`abstract`;
// cpc-class (load): cpc-class.csv
UNWIND $rows AS r MERGE (n:`CPCClass` {`code`: r.p.`code`}) SET n.`name` = r.p.`name`;
// technology (load): technology.csv
UNWIND $rows AS r MERGE (n:`Technology` {`name`: r.p.`name`}) SET n.`categories` = r.p.`categories`;
// article (load): article.csv
UNWIND $rows AS r MERGE (n:`Article` {`uri`: r.p.`uri`}) SET n.`title` = r.p.`title`, n.`date` = datetime(r.p.`date`), n.`siteName` = r.p.`siteName`, n.`sentiment` = toFloat(r.p.`sentiment`), n.`pageUrl` = r.p.`pageUrl`;
// investor-organization (load): investor-organization.csv
UNWIND $rows AS r MATCH (n:`Organization` {`uri`: r.p.`uri`}) SET n:`Investor`;
// investor-person (load): investor-person.csv
UNWIND $rows AS r MATCH (n:`Person` {`uri`: r.p.`uri`}) SET n:`Investor`;
// place-city (load): place-city.csv
UNWIND $rows AS r MATCH (n:`City` {`id`: r.p.`id`}) SET n:`Place`;
// place-region (load): place-region.csv
UNWIND $rows AS r MATCH (n:`Region` {`id`: r.p.`id`}) SET n:`Place`;
// organization-has-subsidiary-organization (load): organization-has-subsidiary-organization.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`HAS_SUBSIDIARY`]->(b);
// organization-predecessor-organization (load): organization-predecessor-organization.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`PREDECESSOR`]->(b);
// organization-has-competitor-organization (load): organization-has-competitor-organization.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`HAS_COMPETITOR`]->(b);
// organization-has-partner-organization (load): organization-has-partner-organization.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`HAS_PARTNER`]->(b);
// organization-has-supplier-organization (load): organization-has-supplier-organization.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`HAS_SUPPLIER`]->(b);
// organization-has-customer-organization (load): organization-has-customer-organization.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`HAS_CUSTOMER`]->(b);
// organization-has-ceo-person (load): organization-has-ceo-person.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Person` {`uri`: r.t}) CREATE (a)-[e:`HAS_CEO`]->(b);
// organization-has-board-member-person (load): organization-has-board-member-person.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Person` {`uri`: r.t}) CREATE (a)-[e:`HAS_BOARD_MEMBER`]->(b);
// organization-founded-by-person (load): organization-founded-by-person.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Person` {`uri`: r.t}) CREATE (a)-[e:`FOUNDED_BY`]->(b);
// organization-has-investment-investment (load): organization-has-investment-investment.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Investment` {`id`: r.t}) CREATE (a)-[e:`HAS_INVESTMENT`]->(b);
// organization-invested-in-investment (load): organization-invested-in-investment.csv
UNWIND $rows AS r MATCH (a:`Investor` {`uri`: r.f}) MATCH (b:`Investment` {`id`: r.t}) CREATE (a)-[e:`INVESTED_IN`]->(b);
// person-invested-in-investment (load): person-invested-in-investment.csv
UNWIND $rows AS r MATCH (a:`Investor` {`uri`: r.f}) MATCH (b:`Investment` {`id`: r.t}) CREATE (a)-[e:`INVESTED_IN`]->(b);
// organization-reported-annual-revenue (load): organization-reported-annual-revenue.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`AnnualRevenue` {`id`: r.t}) CREATE (a)-[e:`REPORTED`]->(b);
// organization-filed-sec-filing (load): organization-filed-sec-filing.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`SECFiling` {`id`: r.t}) CREATE (a)-[e:`FILED`]->(b);
// organization-in-city-city (load): organization-in-city-city.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`City` {`id`: r.t}) CREATE (a)-[e:`IN_CITY`]->(b) SET e.`isPrimary` = r.p.`isPrimary`, e.`isCurrent` = r.p.`isCurrent`, e.`isHeadOffice` = r.p.`isHeadOffice`, e.`address` = r.p.`address`;
// city-in-region-region (load): city-in-region-region.csv
UNWIND $rows AS r MATCH (a:`City` {`id`: r.f}) MATCH (b:`Region` {`id`: r.t}) CREATE (a)-[e:`IN_REGION`]->(b);
// city-in-country-country (load): city-in-country-country.csv
UNWIND $rows AS r MATCH (a:`Place` {`id`: r.f}) MATCH (b:`Country` {`uri`: r.t}) CREATE (a)-[e:`IN_COUNTRY`]->(b);
// region-in-country-country (load): region-in-country-country.csv
UNWIND $rows AS r MATCH (a:`Place` {`id`: r.f}) MATCH (b:`Country` {`uri`: r.t}) CREATE (a)-[e:`IN_COUNTRY`]->(b);
// organization-has-category-industry-category (load): organization-has-category-industry-category.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`IndustryCategory` {`uri`: r.t}) CREATE (a)-[e:`HAS_CATEGORY`]->(b);
// organization-classified-as-naics-code (load): organization-classified-as-naics-code.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`NAICSCode` {`code`: r.t}) CREATE (a)-[e:`CLASSIFIED_AS`]->(b);
// naics-code-broader-naics-code (load): naics-code-broader-naics-code.csv
UNWIND $rows AS r MATCH (a:`NAICSCode` {`code`: r.f}) MATCH (b:`NAICSCode` {`code`: r.t}) CREATE (a)-[e:`BROADER`]->(b);
// organization-applied-for-patent (load): organization-applied-for-patent.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Patent` {`uri`: r.t}) CREATE (a)-[e:`APPLIED_FOR`]->(b);
// organization-assigned-patent (load): organization-assigned-patent.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Patent` {`uri`: r.t}) CREATE (a)-[e:`ASSIGNED`]->(b);
// patent-cites-patent (load): patent-cites-patent.csv
UNWIND $rows AS r MATCH (a:`Patent` {`uri`: r.f}) MATCH (b:`Patent` {`uri`: r.t}) CREATE (a)-[e:`CITES`]->(b);
// patent-has-cpc-class-cpc-class (load): patent-has-cpc-class-cpc-class.csv
UNWIND $rows AS r MATCH (a:`Patent` {`uri`: r.f}) MATCH (b:`CPCClass` {`code`: r.t}) CREATE (a)-[e:`HAS_CPC_CLASS`]->(b);
// organization-uses-technology-technology (load): organization-uses-technology-technology.csv
UNWIND $rows AS r MATCH (a:`Organization` {`uri`: r.f}) MATCH (b:`Technology` {`name`: r.t}) CREATE (a)-[e:`USES_TECHNOLOGY`]->(b);
// article-mentions-organization (load): article-mentions-organization.csv
UNWIND $rows AS r MATCH (a:`Article` {`uri`: r.f}) MATCH (b:`Organization` {`uri`: r.t}) CREATE (a)-[e:`MENTIONS`]->(b);
// chunk (deferred): chunk.csv and chunk-embeddings.f32
UNWIND $rows AS r MERGE (n:`Chunk` {`id`: r.p.`id`}) SET n.`index` = r.p.`index`, n.`text` = r.p.`text`, n.`sentiment` = toFloat(r.p.`sentiment`), n.`embedding` = vector(r.p.`embedding`, 384, FLOAT32);
// article-has-chunk-chunk (deferred): article-has-chunk-chunk.csv
UNWIND $rows AS r MATCH (a:`Article` {`uri`: r.f}) MATCH (b:`Chunk` {`id`: r.t}) CREATE (a)-[e:`HAS_CHUNK`]->(b);
