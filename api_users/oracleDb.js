import https from 'https';
import { URL } from 'url';

export function getOrdsConfig() {
  return {
    host: (process.env.ORDS_HOST || '').trim(),
    path: (process.env.ORDS_PATH || '/ords/admin/_/sql').trim(),
    auth: (process.env.ORDS_AUTH || '').trim(),
  };
}

export function isOrdsConfigured() {
  const cfg = getOrdsConfig();
  return Boolean(cfg.host && cfg.auth);
}

export function bindOracleSql(sqlText, binds = {}) {
  let bound = sqlText;
  const keys = Object.keys(binds).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const val = binds[key];
    let replacement = 'NULL';
    if (val === null || val === undefined) {
      replacement = 'NULL';
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) throw new Error(`Bind numérico inválido para :${key}`);
      replacement = String(val);
    } else if (typeof val === 'boolean') {
      replacement = val ? '1' : '0';
    } else if (val instanceof Date) {
      replacement = `'${val.toISOString().replace(/'/g, "''")}'`;
    } else {
      const escapeSqlStr = (s) => s.replace(/'/g, "''").replace(/&/g, "' || CHR(38) || '");
      const str = String(val);
      // Suporta strings maiores que 3500 chars concatenando TO_CLOB em fatias (limite VARCHAR2 literal Oracle)
      if (str.length > 3200) {
        const chunks = [];
        for (let i = 0; i < str.length; i += 3000) {
          chunks.push(`TO_CLOB('${escapeSqlStr(str.slice(i, i + 3000))}')`);
        }
        replacement = chunks.join(' || ');
      } else {
        replacement = `'${escapeSqlStr(str)}'`;
      }
    }
    const regex = new RegExp(`:${key}\\b`, 'g');
    bound = bound.replace(regex, () => replacement);
  }
  return bound;
}

export function executeOracleSql(sqlText, binds = {}, timeoutMs = 15000) {
  const ords = getOrdsConfig();
  if (!ords.host || !ords.auth) {
    return Promise.reject(new Error('ORDS_HOST ou ORDS_AUTH não configurados no .env'));
  }

  const boundSql = bindOracleSql(sqlText, binds);
  const bodyBuf = Buffer.from(boundSql, 'utf8');
  const targetUrl = new URL(ords.path, ords.host);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || 443,
        path: targetUrl.pathname + targetUrl.search,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/sql',
          'Content-Length': bodyBuf.length,
          Authorization: `Basic ${ords.auth}`,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`ORDS HTTP ${res.statusCode}: ${raw.slice(0, 300)}`));
          }
          try {
            const parsed = JSON.parse(raw);
            const firstItem = parsed?.items?.[0];
            if (firstItem?.errorCode || firstItem?.errorDetails) {
              const err = new Error(firstItem.errorDetails || `ORA-${firstItem.errorCode}`);
              err.oracleErrorCode = firstItem.errorCode;
              return reject(err);
            }
            if (firstItem?.resultSet) {
              return resolve(firstItem.resultSet.items || []);
            }
            return resolve(parsed?.items || []);
          } catch (e) {
            return reject(new Error(`Falha ao parsear resposta ORDS: ${e.message}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout ORDS após ${timeoutMs}ms`));
    });
    req.on('error', (err) => reject(err));
    req.write(bodyBuf);
    req.end();
  });
}

export function col(row, name) {
  if (!row) return undefined;
  const lower = name.toLowerCase();
  if (lower in row) return row[lower];
  const upper = name.toUpperCase();
  if (upper in row) return row[upper];
  return undefined;
}

const DDL_STATEMENTS = [
  `CREATE TABLE LOT_USERS (
    ID VARCHAR2(64) PRIMARY KEY,
    EMAIL VARCHAR2(255) NOT NULL UNIQUE,
    NAME VARCHAR2(180),
    AGE VARCHAR2(40)
  )`,
  `CREATE TABLE LOT_ADMIN_USERS (
    ID VARCHAR2(64) PRIMARY KEY,
    EMAIL VARCHAR2(255) NOT NULL UNIQUE,
    NAME VARCHAR2(180) NOT NULL,
    PASSWORD_HASH VARCHAR2(255) NOT NULL,
    CREATED_AT VARCHAR2(40) NOT NULL
  )`,
  `CREATE TABLE LOT_COLLECTIONS (
    ID VARCHAR2(64) PRIMARY KEY,
    NAME VARCHAR2(180) NOT NULL UNIQUE,
    CREATED_AT VARCHAR2(40) NOT NULL
  )`,
  `CREATE TABLE LOT_PRODUCTS (
    ID VARCHAR2(64) PRIMARY KEY,
    NAME VARCHAR2(255) NOT NULL,
    PRICE NUMBER(12, 2) NOT NULL,
    CATEGORY VARCHAR2(120) NOT NULL,
    TAG VARCHAR2(120),
    DESCRIPTION CLOB,
    IMAGES_JSON CLOB NOT NULL,
    BG_COLOR VARCHAR2(60),
    ACTIVE NUMBER(1) DEFAULT 1 NOT NULL,
    FEATURED NUMBER(1) DEFAULT 0 NOT NULL,
    STATUS VARCHAR2(40) DEFAULT 'AVAILABLE' NOT NULL,
    COLLECTION_ID VARCHAR2(64) REFERENCES LOT_COLLECTIONS(ID) ON DELETE SET NULL,
    CREATED_AT VARCHAR2(40) NOT NULL,
    UPDATED_AT VARCHAR2(40) NOT NULL
  )`,
  `CREATE TABLE LOT_REVIEWS (
    ID VARCHAR2(64) PRIMARY KEY,
    NAME VARCHAR2(180) NOT NULL,
    EMAIL VARCHAR2(255) NOT NULL,
    REVIEW CLOB NOT NULL,
    APPROVED NUMBER(1) DEFAULT 0 NOT NULL,
    PRODUCT_ID VARCHAR2(64) NOT NULL REFERENCES LOT_PRODUCTS(ID) ON DELETE CASCADE,
    CREATED_AT VARCHAR2(40) NOT NULL
  )`,
  `CREATE TABLE LOT_POSTS (
    ID VARCHAR2(64) PRIMARY KEY,
    TITLE VARCHAR2(255) NOT NULL,
    CONTENT CLOB NOT NULL,
    IMAGE VARCHAR2(600),
    PUBLISHED NUMBER(1) DEFAULT 0 NOT NULL,
    CREATED_AT VARCHAR2(40) NOT NULL,
    UPDATED_AT VARCHAR2(40) NOT NULL
  )`,
  `CREATE TABLE LOT_SITE_CONFIG (
    ID VARCHAR2(64) PRIMARY KEY,
    CFG_KEY VARCHAR2(180) NOT NULL UNIQUE,
    CFG_VALUE CLOB
  )`,
  `CREATE TABLE LOT_STOCK_ITEMS (
    ID VARCHAR2(64) PRIMARY KEY,
    NAME VARCHAR2(255) NOT NULL,
    CATEGORY VARCHAR2(120) DEFAULT 'Outro' NOT NULL,
    QUANTITY NUMBER DEFAULT 0 NOT NULL,
    UNIT VARCHAR2(60) DEFAULT 'unidades' NOT NULL,
    MIN_ALERT NUMBER DEFAULT 5 NOT NULL,
    CREATED_AT VARCHAR2(40) NOT NULL,
    UPDATED_AT VARCHAR2(40) NOT NULL
  )`,
  `CREATE TABLE LOT_ORDERS (
    ID VARCHAR2(64) PRIMARY KEY,
    CLIENT_NAME VARCHAR2(255) NOT NULL,
    DESCRIPTION CLOB,
    SALE_TYPE VARCHAR2(60) DEFAULT 'SOB_ENCOMENDA' NOT NULL,
    ORDER_VALUE NUMBER(12, 2),
    DUE_DATE VARCHAR2(40),
    STATUS VARCHAR2(40) DEFAULT 'TODO' NOT NULL,
    NOTES CLOB,
    CREATED_AT VARCHAR2(40) NOT NULL,
    UPDATED_AT VARCHAR2(40) NOT NULL
  )`
];

export async function ensureLottusSchema() {
  if (!isOrdsConfigured()) {
    console.warn('[Lottus OracleATP] ORDS_HOST/ORDS_AUTH não definidos.');
    return false;
  }
  for (const ddl of DDL_STATEMENTS) {
    try {
      await executeOracleSql(ddl);
    } catch (err) {
      if (err.oracleErrorCode === 955 || /ORA-00955/i.test(err.message)) continue;
      throw err;
    }
  }
  return true;
}
