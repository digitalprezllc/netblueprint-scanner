// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// What the scanner recognizes by name: container images that are data stores, libraries that
// authenticate people or services, libraries that talk to a data store, and the names that mark a
// value as a secret. Each table is a list of exact names or prefixes, never a guess from content.

/** Image name (without registry, tag or digest) to the data store it runs. */
const IMAGES = [
  [/^(library\/)?(postgres|postgresql)$|^postgis\/postgis$|^bitnami\/postgresql$|^timescale\/timescaledb/, 'postgresql', 'database'],
  [/^(library\/)?mysql$|^bitnami\/mysql$|^mysql\/mysql-server$/, 'mysql', 'database'],
  [/^(library\/)?mariadb$|^bitnami\/mariadb$/, 'mariadb', 'database'],
  [/^(library\/)?mongo$|^bitnami\/mongodb$|^mongodb\/mongodb-community-server$/, 'mongodb', 'database'],
  [/^mssql\/server$|^azure-sql-edge$/, 'sqlserver', 'database'],
  [/^(library\/)?(cassandra)$|^bitnami\/cassandra$/, 'cassandra', 'database'],
  [/^(library\/)?couchdb$/, 'couchdb', 'database'],
  [/^(library\/)?neo4j$/, 'neo4j', 'database'],
  [/^(library\/)?influxdb$/, 'influxdb', 'database'],
  [/^clickhouse\/clickhouse-server$|^yandex\/clickhouse-server$/, 'clickhouse', 'database'],
  [/^cockroachdb\/cockroach$/, 'cockroachdb', 'database'],
  [/^(library\/)?redis$|^bitnami\/redis$|^redis\/redis-stack|^valkey\/valkey$/, 'redis', 'cache'],
  [/^(library\/)?memcached$|^bitnami\/memcached$/, 'memcached', 'cache'],
  [/^(library\/)?elasticsearch$|^elasticsearch\/elasticsearch$|^bitnami\/elasticsearch$/, 'elasticsearch', 'search'],
  [/^opensearchproject\/opensearch$/, 'opensearch', 'search'],
  [/^(library\/)?rabbitmq$|^bitnami\/rabbitmq$/, 'rabbitmq', 'queue'],
  [/^confluentinc\/cp-kafka$|^bitnami\/kafka$|^apache\/kafka$|^wurstmeister\/kafka$/, 'kafka', 'queue'],
  [/^(library\/)?nats$/, 'nats', 'queue'],
  [/^minio\/minio$|^bitnami\/minio$/, 'minio', 'object-storage'],
  [/^localstack\/localstack$/, 'localstack', 'object-storage'],
];

/** The image's own name: no registry host, no tag, no digest, in lower case. */
export function imageName(image) {
  let name = String(image ?? '').trim().toLowerCase();
  if (!name || name.includes('${') || name.includes('{{')) return '';
  name = name.replace(/@sha256:[0-9a-f]+$/, '');
  const parts = name.split('/');
  // A first part with a dot, a colon or "localhost" is a registry host.
  if (parts.length > 1 && (/[.:]/.test(parts[0]) || parts[0] === 'localhost')) parts.shift();
  const last = parts.pop().replace(/:[^:/]*$/, '');
  // Docker Hub's official images live under "library/", which nobody writes.
  if (parts.length === 1 && parts[0] === 'library') parts.shift();
  return [...parts, last].join('/');
}

/** @returns {{ engine: string, category: string } | null} */
export function dataStoreOfImage(image) {
  const name = imageName(image);
  if (!name) return null;
  // mcr.microsoft.com/mssql/server becomes mssql/server once the host is gone.
  for (const [pattern, engine, category] of IMAGES) if (pattern.test(name)) return { engine, category };
  return null;
}

/** The port a data store listens on unless it says otherwise. */
export const DEFAULT_PORTS = Object.freeze({
  postgresql: 5432,
  mysql: 3306,
  mariadb: 3306,
  mongodb: 27017,
  sqlserver: 1433,
  cassandra: 9042,
  couchdb: 5984,
  neo4j: 7687,
  influxdb: 8086,
  clickhouse: 8123,
  cockroachdb: 26257,
  redis: 6379,
  memcached: 11211,
  elasticsearch: 9200,
  opensearch: 9200,
  rabbitmq: 5672,
  kafka: 9092,
  nats: 4222,
  minio: 9000,
});

// ---- libraries -------------------------------------------------------------------------------
// Each entry: [name or prefix ending in "*", category]. Categories for authentication: jwt, oidc,
// oauth2, saml, session, password-hash, identity-provider-sdk, authorization.

const AUTH = {
  npm: [
    ['passport', 'session'], ['passport-jwt', 'jwt'], ['passport-local', 'password-hash'], ['passport-saml', 'saml'], ['passport-azure-ad', 'oidc'], ['passport-openidconnect', 'oidc'], ['passport-oauth2', 'oauth2'], ['passport-*', 'oauth2'],
    ['jsonwebtoken', 'jwt'], ['jose', 'jwt'], ['jwks-rsa', 'jwt'], ['express-jwt', 'jwt'], ['@fastify/jwt', 'jwt'], ['@nestjs/jwt', 'jwt'],
    ['openid-client', 'oidc'], ['oidc-provider', 'oidc'], ['express-openid-connect', 'oidc'], ['next-auth', 'oidc'], ['@auth/core', 'oidc'], ['@auth/*', 'oidc'], ['better-auth', 'session'], ['lucia', 'session'],
    ['@node-saml/*', 'saml'], ['samlify', 'saml'],
    ['express-session', 'session'], ['cookie-session', 'session'], ['@fastify/session', 'session'], ['iron-session', 'session'],
    ['bcrypt', 'password-hash'], ['bcryptjs', 'password-hash'], ['argon2', 'password-hash'], ['@node-rs/argon2', 'password-hash'], ['@node-rs/bcrypt', 'password-hash'],
    ['@azure/msal-node', 'identity-provider-sdk'], ['@azure/msal-browser', 'identity-provider-sdk'], ['@okta/*', 'identity-provider-sdk'], ['auth0', 'identity-provider-sdk'], ['@auth0/*', 'identity-provider-sdk'], ['keycloak-connect', 'identity-provider-sdk'], ['keycloak-js', 'identity-provider-sdk'], ['firebase-admin', 'identity-provider-sdk'], ['@aws-amplify/auth', 'identity-provider-sdk'], ['@clerk/*', 'identity-provider-sdk'], ['@supabase/auth-js', 'identity-provider-sdk'],
    ['casbin', 'authorization'], ['@casl/ability', 'authorization'], ['accesscontrol', 'authorization'],
  ],
  pypi: [
    ['pyjwt', 'jwt'], ['python-jose', 'jwt'], ['jwcrypto', 'jwt'], ['djangorestframework-simplejwt', 'jwt'], ['flask-jwt-extended', 'jwt'],
    ['authlib', 'oauth2'], ['oauthlib', 'oauth2'], ['requests-oauthlib', 'oauth2'], ['django-oauth-toolkit', 'oauth2'], ['mozilla-django-oidc', 'oidc'], ['django-allauth', 'oidc'], ['social-auth-core', 'oauth2'], ['social-auth-app-django', 'oauth2'],
    ['python3-saml', 'saml'], ['pysaml2', 'saml'], ['djangosaml2', 'saml'],
    ['flask-login', 'session'], ['fastapi-users', 'session'], ['flask-security-too', 'session'],
    ['bcrypt', 'password-hash'], ['passlib', 'password-hash'], ['argon2-cffi', 'password-hash'],
    ['msal', 'identity-provider-sdk'], ['python-keycloak', 'identity-provider-sdk'], ['okta', 'identity-provider-sdk'], ['auth0-python', 'identity-provider-sdk'], ['firebase-admin', 'identity-provider-sdk'],
    ['casbin', 'authorization'], ['django-guardian', 'authorization'],
  ],
  go: [
    ['github.com/golang-jwt/jwt*', 'jwt'], ['github.com/dgrijalva/jwt-go', 'jwt'], ['github.com/lestrrat-go/jwx*', 'jwt'], ['github.com/go-jose/go-jose*', 'jwt'], ['gopkg.in/square/go-jose*', 'jwt'],
    ['github.com/coreos/go-oidc*', 'oidc'], ['github.com/zitadel/oidc*', 'oidc'],
    ['golang.org/x/oauth2', 'oauth2'], ['github.com/markbates/goth', 'oauth2'], ['github.com/go-oauth2/oauth2*', 'oauth2'],
    ['github.com/crewjam/saml', 'saml'], ['github.com/russellhaering/gosaml2', 'saml'],
    ['github.com/gorilla/sessions', 'session'], ['github.com/alexedwards/scs*', 'session'],
    ['github.com/AzureAD/microsoft-authentication-library-for-go', 'identity-provider-sdk'], ['github.com/okta/*', 'identity-provider-sdk'], ['github.com/Nerzal/gocloak*', 'identity-provider-sdk'],
    ['github.com/casbin/casbin*', 'authorization'], ['github.com/open-policy-agent/opa', 'authorization'],
  ],
};

const DATA = {
  npm: [
    ['pg', 'postgresql'], ['postgres', 'postgresql'], ['pg-promise', 'postgresql'], ['@neondatabase/serverless', 'postgresql'],
    ['mysql', 'mysql'], ['mysql2', 'mysql'], ['mariadb', 'mariadb'],
    ['mongodb', 'mongodb'], ['mongoose', 'mongodb'],
    ['mssql', 'sqlserver'], ['tedious', 'sqlserver'],
    ['redis', 'redis'], ['ioredis', 'redis'], ['@redis/client', 'redis'],
    ['memcached', 'memcached'], ['@elastic/elasticsearch', 'elasticsearch'], ['@opensearch-project/opensearch', 'opensearch'],
    ['amqplib', 'rabbitmq'], ['kafkajs', 'kafka'], ['nats', 'nats'],
    ['@aws-sdk/client-s3', 's3'], ['@aws-sdk/client-dynamodb', 'dynamodb'], ['@aws-sdk/lib-dynamodb', 'dynamodb'], ['@aws-sdk/client-sqs', 'sqs'],
    ['@azure/storage-blob', 'azure-blob'], ['@azure/cosmos', 'cosmosdb'], ['@azure/service-bus', 'azure-service-bus'],
    ['@google-cloud/storage', 'gcs'], ['@google-cloud/firestore', 'firestore'], ['@google-cloud/pubsub', 'pubsub'],
    ['better-sqlite3', 'sqlite'], ['sqlite3', 'sqlite'], ['cassandra-driver', 'cassandra'], ['neo4j-driver', 'neo4j'],
  ],
  pypi: [
    ['psycopg2', 'postgresql'], ['psycopg2-binary', 'postgresql'], ['psycopg', 'postgresql'], ['asyncpg', 'postgresql'],
    ['pymysql', 'mysql'], ['mysqlclient', 'mysql'], ['mysql-connector-python', 'mysql'], ['aiomysql', 'mysql'],
    ['pymongo', 'mongodb'], ['motor', 'mongodb'], ['pyodbc', 'sqlserver'], ['pymssql', 'sqlserver'],
    ['redis', 'redis'], ['aioredis', 'redis'], ['pymemcache', 'memcached'], ['elasticsearch', 'elasticsearch'], ['opensearch-py', 'opensearch'],
    ['pika', 'rabbitmq'], ['aio-pika', 'rabbitmq'], ['kafka-python', 'kafka'], ['confluent-kafka', 'kafka'], ['aiokafka', 'kafka'], ['nats-py', 'nats'],
    ['azure-storage-blob', 'azure-blob'], ['azure-cosmos', 'cosmosdb'], ['google-cloud-storage', 'gcs'], ['google-cloud-firestore', 'firestore'],
    ['cassandra-driver', 'cassandra'], ['neo4j', 'neo4j'],
  ],
  go: [
    ['github.com/lib/pq', 'postgresql'], ['github.com/jackc/pgx*', 'postgresql'],
    ['github.com/go-sql-driver/mysql', 'mysql'], ['go.mongodb.org/mongo-driver*', 'mongodb'], ['github.com/microsoft/go-mssqldb', 'sqlserver'], ['github.com/denisenkom/go-mssqldb', 'sqlserver'],
    ['github.com/redis/go-redis*', 'redis'], ['github.com/go-redis/redis*', 'redis'], ['github.com/gomodule/redigo', 'redis'], ['github.com/bradfitz/gomemcache', 'memcached'],
    ['github.com/elastic/go-elasticsearch*', 'elasticsearch'], ['github.com/rabbitmq/amqp091-go', 'rabbitmq'], ['github.com/streadway/amqp', 'rabbitmq'],
    ['github.com/segmentio/kafka-go', 'kafka'], ['github.com/IBM/sarama', 'kafka'], ['github.com/Shopify/sarama', 'kafka'], ['github.com/confluentinc/confluent-kafka-go*', 'kafka'], ['github.com/nats-io/nats.go', 'nats'],
    ['github.com/aws/aws-sdk-go-v2/service/s3', 's3'], ['github.com/aws/aws-sdk-go-v2/service/dynamodb', 'dynamodb'], ['github.com/aws/aws-sdk-go-v2/service/sqs', 'sqs'],
    ['cloud.google.com/go/storage', 'gcs'], ['github.com/gocql/gocql', 'cassandra'], ['github.com/mattn/go-sqlite3', 'sqlite'], ['modernc.org/sqlite', 'sqlite'],
  ],
};

/** The category of a data store engine a library talks to. */
export const ENGINE_CATEGORY = Object.freeze({
  postgresql: 'database', mysql: 'database', mariadb: 'database', mongodb: 'database', sqlserver: 'database', sqlite: 'database', cassandra: 'database', neo4j: 'database',
  dynamodb: 'database', cosmosdb: 'database', firestore: 'database', couchdb: 'database', influxdb: 'database', clickhouse: 'database', cockroachdb: 'database',
  redis: 'cache', memcached: 'cache',
  elasticsearch: 'search', opensearch: 'search',
  rabbitmq: 'queue', kafka: 'queue', nats: 'queue', sqs: 'queue', 'azure-service-bus': 'queue', pubsub: 'queue',
  s3: 'object-storage', 'azure-blob': 'object-storage', gcs: 'object-storage', minio: 'object-storage',
});

/** Python's package names compare without case and with `-`, `_` and `.` alike (PEP 503). */
const normalize = (ecosystem, name) => (ecosystem === 'pypi' ? String(name).toLowerCase().replace(/[-_.]+/g, '-') : String(name));

function lookup(table, ecosystem, name) {
  const wanted = normalize(ecosystem, name);
  for (const [entry, value] of table[ecosystem] ?? []) {
    if (entry.endsWith('*') ? wanted.startsWith(entry.slice(0, -1)) : wanted === entry) return value;
  }
  return null;
}

/** @returns {string | null} the authentication category of a library, or null when it is not one */
export const authCategory = (ecosystem, name) => lookup(AUTH, ecosystem, name);

/** @returns {string | null} the data store engine a library talks to, or null */
export const dataEngine = (ecosystem, name) => lookup(DATA, ecosystem, name);

// ---- secrets ---------------------------------------------------------------------------------

/** A variable or key whose name says it holds a secret. Only the name is ever looked at. */
export const SECRET_NAME = /secret|password|passwd|passphrase|token|api[_.-]?key|access[_.-]?key|private[_.-]?key|credential|conn(ection)?[_.-]?str(ing)?|signing[_.-]?key|encryption[_.-]?key|auth[_.-]?key|(^|[_.-])pwd($|[_.-])/i;

/** A variable whose name says it holds where something else is: an outbound call. */
export const ADDRESS_NAME = /(^|_)(url|uri|host|hostname|endpoint|addr|address|server|servers|brokers?|dsn|base_url|baseurl)$/i;

/** A value that hands the secret to something else to fetch at run time: a reference, not a secret. */
export const SECRET_STORE_REFERENCE = /^(vault:|\$\{vault:|arn:aws:secretsmanager:|arn:aws:ssm:|\{\{resolve:(secretsmanager|ssm-secure):|@microsoft\.keyvault\(|https:\/\/[a-z0-9-]+\.vault\.azure\.net\/secrets\/|projects\/[^/]+\/secrets\/|sm:\/\/|ssm:\/\/|op:\/\/)/i;
