import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { authMiddleware, JWT_SECRET } from './middleware/auth.js';
import { ensureLottusSchema, executeOracleSql, col } from './oracleDb.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPLOADS_DEV = path.join(__dirname, '..', 'lottus-app', 'public', 'uploads');
const UPLOADS_PROD = path.join(__dirname, 'uploads');
const UPLOADS_DIR = fs.existsSync(path.join(__dirname, '..', 'lottus-app')) ? UPLOADS_DEV : UPLOADS_PROD;
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const app = express();

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:4173',
  'https://lottus-eight.vercel.app',
  /\.vercel\.app$/,
  /lottuscroche\.com\.br$/
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const allowed = allowedOrigins.some(o => (typeof o === 'string' ? o === origin : o.test(origin)));
    callback(allowed ? null : new Error('CORS: origem não permitida'), allowed);
  },
  credentials: true
}));

app.use(express.json({ limit: '5mb' }));
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '30d', immutable: true }));

// ============================================================
// HELPERS & CACHE EM MEMÓRIA
// ============================================================

const genId = () => crypto.randomBytes(12).toString('hex');
const nowIso = () => new Date().toISOString();

const cache = {
  config: null,
  configAt: 0,
  products: null,
  productsAt: 0,
  collections: null,
  collectionsAt: 0,
};
const CACHE_TTL_MS = 5 * 60 * 1000;

function clearCache(key = 'all') {
  if (key === 'all' || key === 'config') { cache.config = null; cache.configAt = 0; }
  if (key === 'all' || key === 'products') { cache.products = null; cache.productsAt = 0; }
  if (key === 'all' || key === 'collections') { cache.collections = null; cache.collectionsAt = 0; }
}

function parseJsonSafe(raw, fallback = []) {
  if (!raw) return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function mapProduct(r) {
  return {
    id: String(col(r, 'ID')),
    name: col(r, 'NAME') ?? '',
    price: Number(col(r, 'PRICE') ?? 0),
    category: col(r, 'CATEGORY') ?? 'Geral',
    tag: col(r, 'TAG') ?? null,
    description: col(r, 'DESCRIPTION') ?? '',
    images: parseJsonSafe(col(r, 'IMAGES_JSON'), []),
    bgColor: col(r, 'BG_COLOR') ?? null,
    active: Number(col(r, 'ACTIVE') ?? 1) === 1,
    featured: Number(col(r, 'FEATURED') ?? 0) === 1,
    status: col(r, 'STATUS') ?? 'AVAILABLE',
    collectionId: col(r, 'COLLECTION_ID') ?? null,
    createdAt: col(r, 'CREATED_AT') ?? null,
    updatedAt: col(r, 'UPDATED_AT') ?? null,
  };
}

function mapCollection(r) {
  return {
    id: String(col(r, 'ID')),
    name: col(r, 'NAME') ?? '',
    createdAt: col(r, 'CREATED_AT') ?? null,
  };
}

function mapReview(r) {
  return {
    id: String(col(r, 'ID')),
    name: col(r, 'NAME') ?? '',
    email: col(r, 'EMAIL') ?? '',
    review: col(r, 'REVIEW') ?? '',
    approved: Number(col(r, 'APPROVED') ?? 0) === 1,
    productId: String(col(r, 'PRODUCT_ID')),
    createdAt: col(r, 'CREATED_AT') ?? null,
  };
}

function mapPost(r) {
  return {
    id: String(col(r, 'ID')),
    title: col(r, 'TITLE') ?? '',
    content: col(r, 'CONTENT') ?? '',
    image: col(r, 'IMAGE') ?? null,
    published: Number(col(r, 'PUBLISHED') ?? 0) === 1,
    createdAt: col(r, 'CREATED_AT') ?? null,
    updatedAt: col(r, 'UPDATED_AT') ?? null,
  };
}

function mapStock(r) {
  return {
    id: String(col(r, 'ID')),
    name: col(r, 'NAME') ?? '',
    category: col(r, 'CATEGORY') ?? 'Outro',
    quantity: Number(col(r, 'QUANTITY') ?? 0),
    unit: col(r, 'UNIT') ?? 'unidades',
    minAlert: Number(col(r, 'MIN_ALERT') ?? 5),
    createdAt: col(r, 'CREATED_AT') ?? null,
    updatedAt: col(r, 'UPDATED_AT') ?? null,
  };
}

function mapOrder(r) {
  return {
    id: String(col(r, 'ID')),
    clientName: col(r, 'CLIENT_NAME') ?? '',
    description: col(r, 'DESCRIPTION') ?? '',
    saleType: col(r, 'SALE_TYPE') ?? 'SOB_ENCOMENDA',
    value: col(r, 'ORDER_VALUE') != null ? Number(col(r, 'ORDER_VALUE')) : null,
    dueDate: col(r, 'DUE_DATE') ?? null,
    status: col(r, 'STATUS') ?? 'TODO',
    notes: col(r, 'NOTES') ?? null,
    createdAt: col(r, 'CREATED_AT') ?? null,
    updatedAt: col(r, 'UPDATED_AT') ?? null,
  };
}

async function resolveCollectionId(collectionId, collectionName) {
  if (collectionId) return collectionId;
  if (!collectionName) return null;
  const cleanName = String(collectionName).trim();
  const existing = await executeOracleSql('SELECT ID FROM LOT_COLLECTIONS WHERE NAME = :name', { name: cleanName });
  if (existing.length) return String(col(existing[0], 'ID'));
  const newId = genId();
  await executeOracleSql(
    'INSERT INTO LOT_COLLECTIONS (ID, NAME, CREATED_AT) VALUES (:id, :name, :ts)',
    { id: newId, name: cleanName, ts: nowIso() }
  );
  clearCache('collections');
  return newId;
}

// ============================================================
// HEALTH CHECK (CloudOps Hub SRE)
// ============================================================

app.get('/health', (_req, res) => {
  return res.status(200).json({
    status: 'ok',
    service: 'lottus-api',
    database: 'oracle-atp-ords',
    storage: process.env.OCI_UPLOAD_PAR_URL ? 'oci-bucket' : 'local',
    timestamp: nowIso(),
  });
});

// ============================================================
// UPLOAD DE IMAGENS → OCI OBJECT STORAGE BUCKET (lottus-fotos)
// ============================================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = /jpeg|jpg|png|gif|webp/;
    const ext = allowed.test(path.extname(file.originalname).toLowerCase());
    const mime = allowed.test(file.mimetype);
    if (ext && mime) return cb(null, true);
    cb(new Error('Apenas imagens são permitidas (jpeg, png, gif, webp).'));
  }
});

app.post('/upload', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });

    const ext = (path.extname(req.file.originalname) || '.jpg').toLowerCase();
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const fileName = `${unique}${ext}`;
    const parUrl = (process.env.OCI_UPLOAD_PAR_URL || '').trim();
    const publicBase = (process.env.OCI_PUBLIC_BASE_URL || '').trim();

    if (parUrl && publicBase) {
      const putRes = await fetch(`${parUrl}${encodeURIComponent(fileName)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': req.file.mimetype || 'image/webp',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
        body: req.file.buffer,
      });
      if (!putRes.ok) {
        throw new Error(`Falha ao gravar no OCI Bucket (HTTP ${putRes.status})`);
      }
      return res.status(201).json({ url: `${publicBase}${encodeURIComponent(fileName)}` });
    }

    // Fallback local caso OCI_UPLOAD_PAR_URL não esteja definido
    fs.writeFileSync(path.join(UPLOADS_DIR, fileName), req.file.buffer);
    return res.status(201).json({ url: `/uploads/${fileName}` });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// ROTAS PÚBLICAS — Usuários (legado)
// ============================================================

app.post('/usuarios', async (req, res) => {
  try {
    const id = genId();
    const { email, name, age } = req.body;
    await executeOracleSql(
      'INSERT INTO LOT_USERS (ID, EMAIL, NAME, AGE) VALUES (:id, :email, :name, :age)',
      { id, email, name: name ?? null, age: age ?? null }
    );
    return res.status(201).json({ id, email, name: name ?? null, age: age ?? null });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.get('/usuarios', async (req, res) => {
  const { age, name, email } = req.query;
  try {
    const clauses = [];
    const binds = {};
    if (name) { clauses.push('NAME = :name'); binds.name = name; }
    if (age) { clauses.push('AGE = :age'); binds.age = age; }
    if (email) { clauses.push('EMAIL = :email'); binds.email = email; }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await executeOracleSql(`SELECT * FROM LOT_USERS ${whereSql}`, binds);
    return res.status(200).json(rows.map(r => ({
      id: String(col(r, 'ID')),
      email: col(r, 'EMAIL'),
      name: col(r, 'NAME') ?? null,
      age: col(r, 'AGE') ?? null,
    })));
  } catch (error) {
    return res.status(500).json({ error: 'Erro ao buscar usuários' });
  }
});

app.put('/usuarios/:id', async (req, res) => {
  try {
    const { email, name, age } = req.body;
    await executeOracleSql(
      'UPDATE LOT_USERS SET EMAIL = :email, NAME = :name, AGE = :age WHERE ID = :id',
      { id: req.params.id, email, name: name ?? null, age: age ?? null }
    );
    return res.status(200).json({ id: req.params.id, email, name: name ?? null, age: age ?? null });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/usuarios/:id', async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_USERS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json({ message: 'Usuário deletado com sucesso' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// AUTENTICAÇÃO ADM
// ============================================================

app.post('/auth/register', async (req, res) => {
  const { email, name, password } = req.body;
  if (!email || !name || !password) {
    return res.status(400).json({ error: 'Email, nome e senha são obrigatórios.' });
  }
  try {
    const existing = await executeOracleSql('SELECT ID FROM LOT_ADMIN_USERS WHERE LOWER(EMAIL) = :email', { email: email.toLowerCase() });
    if (existing.length) return res.status(409).json({ error: 'Admin já existe.' });

    const id = genId();
    const passwordHash = await bcrypt.hash(password, 10);
    await executeOracleSql(
      'INSERT INTO LOT_ADMIN_USERS (ID, EMAIL, NAME, PASSWORD_HASH, CREATED_AT) VALUES (:id, :email, :name, :passwordHash, :ts)',
      { id, email: email.trim(), name: name.trim(), passwordHash, ts: nowIso() }
    );
    return res.status(201).json({ id, email: email.trim(), name: name.trim() });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email e senha são obrigatórios.' });
  }
  try {
    const rows = await executeOracleSql('SELECT * FROM LOT_ADMIN_USERS WHERE LOWER(EMAIL) = :email', { email: email.trim().toLowerCase() });
    if (!rows.length) return res.status(401).json({ error: 'Credenciais inválidas.' });

    const admin = {
      id: String(col(rows[0], 'ID')),
      email: col(rows[0], 'EMAIL'),
      name: col(rows[0], 'NAME'),
      passwordHash: col(rows[0], 'PASSWORD_HASH'),
    };
    const valid = await bcrypt.compare(password, admin.passwordHash);
    if (!valid) return res.status(401).json({ error: 'Credenciais inválidas.' });

    const token = jwt.sign({ id: admin.id, email: admin.email, name: admin.name }, JWT_SECRET, { expiresIn: '8h' });
    return res.status(200).json({ token, name: admin.name, email: admin.email });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// PRODUTOS
// ============================================================

async function getAllProductsCached() {
  if (cache.products && (Date.now() - cache.productsAt) < CACHE_TTL_MS) {
    return cache.products;
  }
  const rows = await executeOracleSql('SELECT * FROM LOT_PRODUCTS ORDER BY CREATED_AT DESC');
  const list = rows.map(mapProduct);
  cache.products = list;
  cache.productsAt = Date.now();
  return list;
}

app.get('/products', async (req, res) => {
  try {
    const all = await getAllProductsCached();
    let list = req.query.all === 'true' ? all : all.filter(p => p.active);
    if (req.query.featured === 'true') list = list.filter(p => p.featured);
    res.set('Cache-Control', 'public, max-age=30');
    return res.status(200).json(list);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.get('/products/:id', async (req, res) => {
  try {
    const rows = await executeOracleSql('SELECT * FROM LOT_PRODUCTS WHERE ID = :id', { id: req.params.id });
    if (!rows.length) return res.status(404).json({ error: 'Produto não encontrado.' });
    const product = mapProduct(rows[0]);

    const revRows = await executeOracleSql(
      'SELECT * FROM LOT_REVIEWS WHERE PRODUCT_ID = :id AND APPROVED = 1 ORDER BY CREATED_AT DESC',
      { id: product.id }
    );
    product.reviews = revRows.map(mapReview);

    if (product.collectionId) {
      const cRows = await executeOracleSql('SELECT * FROM LOT_COLLECTIONS WHERE ID = :id', { id: product.collectionId });
      product.collection = cRows.length ? mapCollection(cRows[0]) : null;
    } else {
      product.collection = null;
    }

    return res.status(200).json(product);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/products', authMiddleware, async (req, res) => {
  const { name, price, category, tag, description, images, collectionName, collectionId, status, bgColor } = req.body;
  try {
    const finalCollectionId = await resolveCollectionId(collectionId, collectionName);
    const id = genId();
    const ts = nowIso();
    await executeOracleSql(
      `INSERT INTO LOT_PRODUCTS (ID, NAME, PRICE, CATEGORY, TAG, DESCRIPTION, IMAGES_JSON, BG_COLOR, ACTIVE, FEATURED, STATUS, COLLECTION_ID, CREATED_AT, UPDATED_AT)
       VALUES (:id, :name, :price, :category, :tag, :description, :imagesJson, :bgColor, 1, 0, :status, :collectionId, :ts, :ts)`,
      {
        id,
        name,
        price: parseFloat(price) || 0,
        category: category || 'Geral',
        tag: tag ?? null,
        description: description || '',
        imagesJson: JSON.stringify(Array.isArray(images) ? images : []),
        bgColor: bgColor ?? null,
        status: status || 'AVAILABLE',
        collectionId: finalCollectionId ?? null,
        ts,
      }
    );
    clearCache('products');
    clearCache('collections');
    const created = await executeOracleSql('SELECT * FROM LOT_PRODUCTS WHERE ID = :id', { id });
    return res.status(201).json(mapProduct(created[0]));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.put('/products/:id', authMiddleware, async (req, res) => {
  const { name, price, category, tag, description, images, active, featured, collectionId, collectionName, status, bgColor } = req.body;
  try {
    const finalCollectionId = await resolveCollectionId(collectionId, collectionName);
    const sets = ['UPDATED_AT = :ts'];
    const binds = { id: req.params.id, ts: nowIso() };
    if (name !== undefined) { sets.push('NAME = :name'); binds.name = name; }
    if (price !== undefined) { sets.push('PRICE = :price'); binds.price = parseFloat(price) || 0; }
    if (category !== undefined) { sets.push('CATEGORY = :category'); binds.category = category; }
    if (tag !== undefined) { sets.push('TAG = :tag'); binds.tag = tag ?? null; }
    if (description !== undefined) { sets.push('DESCRIPTION = :description'); binds.description = description; }
    if (images !== undefined) { sets.push('IMAGES_JSON = :imagesJson'); binds.imagesJson = JSON.stringify(images); }
    if (active !== undefined) { sets.push('ACTIVE = :active'); binds.active = active ? 1 : 0; }
    if (featured !== undefined) { sets.push('FEATURED = :featured'); binds.featured = featured ? 1 : 0; }
    if (bgColor !== undefined) { sets.push('BG_COLOR = :bgColor'); binds.bgColor = bgColor ?? null; }
    if (status !== undefined) { sets.push('STATUS = :status'); binds.status = status || 'AVAILABLE'; }
    if (collectionId !== undefined || collectionName !== undefined) {
      sets.push('COLLECTION_ID = :collectionId');
      binds.collectionId = finalCollectionId ?? null;
    }

    await executeOracleSql(`UPDATE LOT_PRODUCTS SET ${sets.join(', ')} WHERE ID = :id`, binds);
    clearCache('products');
    clearCache('collections');
    const updated = await executeOracleSql('SELECT * FROM LOT_PRODUCTS WHERE ID = :id', { id: req.params.id });
    if (!updated.length) return res.status(404).json({ error: 'Produto não encontrado.' });
    return res.status(200).json(mapProduct(updated[0]));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.patch('/products/:id/featured', authMiddleware, async (req, res) => {
  const { featured } = req.body;
  if (typeof featured !== 'boolean') {
    return res.status(400).json({ error: 'O campo featured deve ser boolean.' });
  }
  try {
    await executeOracleSql(
      'UPDATE LOT_PRODUCTS SET FEATURED = :featured, UPDATED_AT = :ts WHERE ID = :id',
      { id: req.params.id, featured: featured ? 1 : 0, ts: nowIso() }
    );
    clearCache('products');
    const updated = await executeOracleSql('SELECT * FROM LOT_PRODUCTS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json(updated.length ? mapProduct(updated[0]) : { id: req.params.id, featured });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/products/:id', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_PRODUCTS WHERE ID = :id', { id: req.params.id });
    clearCache('products');
    clearCache('collections');
    return res.status(200).json({ message: 'Produto deletado com sucesso.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// COLEÇÕES
// ============================================================

app.get('/collections', async (_req, res) => {
  try {
    if (cache.collections && (Date.now() - cache.collectionsAt) < CACHE_TTL_MS) {
      res.set('Cache-Control', 'public, max-age=60');
      return res.status(200).json(cache.collections);
    }
    const rows = await executeOracleSql(
      `SELECT c.ID, c.NAME, c.CREATED_AT, COUNT(p.ID) AS PROD_CNT
       FROM LOT_COLLECTIONS c
       LEFT JOIN LOT_PRODUCTS p ON p.COLLECTION_ID = c.ID
       GROUP BY c.ID, c.NAME, c.CREATED_AT
       ORDER BY c.NAME ASC`
    );
    const list = rows.map(r => ({
      ...mapCollection(r),
      _count: { products: Number(col(r, 'PROD_CNT') ?? 0) },
    }));
    cache.collections = list;
    cache.collectionsAt = Date.now();
    res.set('Cache-Control', 'public, max-age=60');
    return res.status(200).json(list);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.get('/collections/:id', async (req, res) => {
  try {
    const rows = await executeOracleSql('SELECT * FROM LOT_COLLECTIONS WHERE ID = :id', { id: req.params.id });
    if (!rows.length) return res.status(404).json({ error: 'Coleção não encontrada.' });
    const coll = mapCollection(rows[0]);
    const allProds = await getAllProductsCached();
    coll.products = allProds.filter(p => p.active && p.collectionId === coll.id);
    return res.status(200).json(coll);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/collections', authMiddleware, async (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'Nome da coleção é obrigatório.' });
  try {
    const id = genId();
    const ts = nowIso();
    await executeOracleSql(
      'INSERT INTO LOT_COLLECTIONS (ID, NAME, CREATED_AT) VALUES (:id, :name, :ts)',
      { id, name: name.trim(), ts }
    );
    clearCache('collections');
    return res.status(201).json({ id, name: name.trim(), createdAt: ts });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/collections/:id', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_COLLECTIONS WHERE ID = :id', { id: req.params.id });
    clearCache('collections');
    clearCache('products');
    return res.status(200).json({ message: 'Coleção deletada com sucesso.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// REVIEWS
// ============================================================

app.post('/products/:id/reviews', async (req, res) => {
  const { name, email, review } = req.body;
  const productId = req.params.id;
  if (!name || !email || !review) {
    return res.status(400).json({ error: 'Nome, email e comentário são obrigatórios.' });
  }
  try {
    const exists = await executeOracleSql('SELECT ID FROM LOT_PRODUCTS WHERE ID = :id', { id: productId });
    if (!exists.length) return res.status(404).json({ error: 'Produto não encontrado.' });

    const id = genId();
    const ts = nowIso();
    await executeOracleSql(
      'INSERT INTO LOT_REVIEWS (ID, NAME, EMAIL, REVIEW, APPROVED, PRODUCT_ID, CREATED_AT) VALUES (:id, :name, :email, :review, 0, :productId, :ts)',
      { id, name, email, review, productId, ts }
    );
    return res.status(201).json({ id, name, email, review, approved: false, productId, createdAt: ts });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.get('/reviews/pending', authMiddleware, async (_req, res) => {
  try {
    const rows = await executeOracleSql(
      `SELECT r.*, p.NAME AS PROD_NAME, p.IMAGES_JSON AS PROD_IMAGES
       FROM LOT_REVIEWS r
       JOIN LOT_PRODUCTS p ON p.ID = r.PRODUCT_ID
       WHERE r.APPROVED = 0
       ORDER BY r.CREATED_AT DESC`
    );
    return res.status(200).json(rows.map(r => ({
      ...mapReview(r),
      product: {
        name: col(r, 'PROD_NAME') ?? '',
        images: parseJsonSafe(col(r, 'PROD_IMAGES'), []),
      }
    })));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.put('/reviews/:id/approve', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('UPDATE LOT_REVIEWS SET APPROVED = 1 WHERE ID = :id', { id: req.params.id });
    const rows = await executeOracleSql('SELECT * FROM LOT_REVIEWS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json(rows.length ? mapReview(rows[0]) : { id: req.params.id, approved: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/reviews/:id', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_REVIEWS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json({ message: 'Avaliação deletada com sucesso.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// POSTS
// ============================================================

app.get('/posts', async (req, res) => {
  try {
    const whereSql = req.query.published === 'true' ? 'WHERE PUBLISHED = 1' : '';
    const rows = await executeOracleSql(`SELECT * FROM LOT_POSTS ${whereSql} ORDER BY CREATED_AT DESC`);
    return res.status(200).json(rows.map(mapPost));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.get('/posts/:id', async (req, res) => {
  try {
    const rows = await executeOracleSql('SELECT * FROM LOT_POSTS WHERE ID = :id', { id: req.params.id });
    if (!rows.length) return res.status(404).json({ error: 'Post não encontrado.' });
    return res.status(200).json(mapPost(rows[0]));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/posts', authMiddleware, async (req, res) => {
  const { title, content, image, published } = req.body;
  try {
    const id = genId();
    const ts = nowIso();
    await executeOracleSql(
      'INSERT INTO LOT_POSTS (ID, TITLE, CONTENT, IMAGE, PUBLISHED, CREATED_AT, UPDATED_AT) VALUES (:id, :title, :content, :image, :published, :ts, :ts)',
      { id, title, content, image: image ?? null, published: published ? 1 : 0, ts }
    );
    return res.status(201).json({ id, title, content, image: image ?? null, published: !!published, createdAt: ts, updatedAt: ts });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.put('/posts/:id', authMiddleware, async (req, res) => {
  const { title, content, image, published } = req.body;
  try {
    const ts = nowIso();
    await executeOracleSql(
      'UPDATE LOT_POSTS SET TITLE = :title, CONTENT = :content, IMAGE = :image, PUBLISHED = :published, UPDATED_AT = :ts WHERE ID = :id',
      { id: req.params.id, title, content, image: image ?? null, published: published ? 1 : 0, ts }
    );
    const rows = await executeOracleSql('SELECT * FROM LOT_POSTS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json(rows.length ? mapPost(rows[0]) : { id: req.params.id });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/posts/:id', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_POSTS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json({ message: 'Post deletado com sucesso.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// CONFIGURAÇÕES DO SITE
// ============================================================

app.get('/config', async (_req, res) => {
  try {
    if (cache.config && (Date.now() - cache.configAt) < CACHE_TTL_MS) {
      res.set('Cache-Control', 'public, max-age=60');
      return res.status(200).json(cache.config);
    }
    const rows = await executeOracleSql('SELECT CFG_KEY, CFG_VALUE FROM LOT_SITE_CONFIG');
    const result = {};
    rows.forEach(r => { result[col(r, 'CFG_KEY')] = col(r, 'CFG_VALUE') ?? ''; });
    cache.config = result;
    cache.configAt = Date.now();
    res.set('Cache-Control', 'public, max-age=60');
    return res.status(200).json(result);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.put('/config', authMiddleware, async (req, res) => {
  const updates = req.body || {};
  try {
    for (const [key, value] of Object.entries(updates)) {
      const existing = await executeOracleSql('SELECT ID FROM LOT_SITE_CONFIG WHERE CFG_KEY = :k', { k: key });
      if (existing.length) {
        await executeOracleSql('UPDATE LOT_SITE_CONFIG SET CFG_VALUE = :v WHERE CFG_KEY = :k', { k: key, v: String(value ?? '') });
      } else {
        await executeOracleSql(
          'INSERT INTO LOT_SITE_CONFIG (ID, CFG_KEY, CFG_VALUE) VALUES (:id, :k, :v)',
          { id: genId(), k: key, v: String(value ?? '') }
        );
      }
    }
    clearCache('config');
    return res.status(200).json({ message: 'Configurações salvas com sucesso.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// ESTOQUE (CRUD admin)
// ============================================================

app.get('/stock', authMiddleware, async (_req, res) => {
  try {
    const rows = await executeOracleSql('SELECT * FROM LOT_STOCK_ITEMS ORDER BY CATEGORY ASC');
    return res.status(200).json(rows.map(mapStock));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/stock', authMiddleware, async (req, res) => {
  const { name, category, quantity, unit, minAlert } = req.body;
  try {
    const id = genId();
    const ts = nowIso();
    await executeOracleSql(
      'INSERT INTO LOT_STOCK_ITEMS (ID, NAME, CATEGORY, QUANTITY, UNIT, MIN_ALERT, CREATED_AT, UPDATED_AT) VALUES (:id, :name, :category, :quantity, :unit, :minAlert, :ts, :ts)',
      { id, name, category: category || 'Outro', quantity: parseInt(quantity, 10) || 0, unit: unit || 'unidades', minAlert: parseInt(minAlert, 10) || 5, ts }
    );
    const rows = await executeOracleSql('SELECT * FROM LOT_STOCK_ITEMS WHERE ID = :id', { id });
    return res.status(201).json(mapStock(rows[0]));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.put('/stock/:id', authMiddleware, async (req, res) => {
  const { name, category, quantity, unit, minAlert } = req.body;
  try {
    const sets = ['UPDATED_AT = :ts'];
    const binds = { id: req.params.id, ts: nowIso() };
    if (name !== undefined) { sets.push('NAME = :name'); binds.name = name; }
    if (category !== undefined) { sets.push('CATEGORY = :category'); binds.category = category; }
    if (quantity !== undefined) { sets.push('QUANTITY = :quantity'); binds.quantity = parseInt(quantity, 10) || 0; }
    if (unit !== undefined) { sets.push('UNIT = :unit'); binds.unit = unit; }
    if (minAlert !== undefined) { sets.push('MIN_ALERT = :minAlert'); binds.minAlert = parseInt(minAlert, 10) || 5; }
    await executeOracleSql(`UPDATE LOT_STOCK_ITEMS SET ${sets.join(', ')} WHERE ID = :id`, binds);
    const rows = await executeOracleSql('SELECT * FROM LOT_STOCK_ITEMS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json(rows.length ? mapStock(rows[0]) : { id: req.params.id });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/stock/:id', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_STOCK_ITEMS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json({ message: 'Item de estoque deletado.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// PEDIDOS (CRUD admin)
// ============================================================

app.get('/orders', authMiddleware, async (_req, res) => {
  try {
    const rows = await executeOracleSql('SELECT * FROM LOT_ORDERS ORDER BY CREATED_AT DESC');
    return res.status(200).json(rows.map(mapOrder));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post('/orders', authMiddleware, async (req, res) => {
  const { clientName, description, saleType, value, dueDate, status, notes } = req.body;
  try {
    const id = genId();
    const ts = nowIso();
    await executeOracleSql(
      'INSERT INTO LOT_ORDERS (ID, CLIENT_NAME, DESCRIPTION, SALE_TYPE, ORDER_VALUE, DUE_DATE, STATUS, NOTES, CREATED_AT, UPDATED_AT) VALUES (:id, :clientName, :description, :saleType, :orderValue, :dueDate, :status, :notes, :ts, :ts)',
      {
        id,
        clientName,
        description: description || '',
        saleType: saleType || 'SOB_ENCOMENDA',
        orderValue: value ? parseFloat(value) : null,
        dueDate: dueDate ? new Date(dueDate).toISOString() : null,
        status: status || 'TODO',
        notes: notes || null,
        ts,
      }
    );
    const rows = await executeOracleSql('SELECT * FROM LOT_ORDERS WHERE ID = :id', { id });
    return res.status(201).json(mapOrder(rows[0]));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.put('/orders/:id', authMiddleware, async (req, res) => {
  const { clientName, description, saleType, value, dueDate, status, notes } = req.body;
  try {
    const sets = ['UPDATED_AT = :ts'];
    const binds = { id: req.params.id, ts: nowIso() };
    if (clientName !== undefined) { sets.push('CLIENT_NAME = :clientName'); binds.clientName = clientName; }
    if (description !== undefined) { sets.push('DESCRIPTION = :description'); binds.description = description; }
    if (saleType !== undefined) { sets.push('SALE_TYPE = :saleType'); binds.saleType = saleType; }
    if (value !== undefined) { sets.push('ORDER_VALUE = :orderValue'); binds.orderValue = value ? parseFloat(value) : null; }
    if (dueDate !== undefined) { sets.push('DUE_DATE = :dueDate'); binds.dueDate = dueDate ? new Date(dueDate).toISOString() : null; }
    if (status !== undefined) { sets.push('STATUS = :status'); binds.status = status; }
    if (notes !== undefined) { sets.push('NOTES = :notes'); binds.notes = notes ?? null; }
    await executeOracleSql(`UPDATE LOT_ORDERS SET ${sets.join(', ')} WHERE ID = :id`, binds);
    const rows = await executeOracleSql('SELECT * FROM LOT_ORDERS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json(rows.length ? mapOrder(rows[0]) : { id: req.params.id });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/orders/:id', authMiddleware, async (req, res) => {
  try {
    await executeOracleSql('DELETE FROM LOT_ORDERS WHERE ID = :id', { id: req.params.id });
    return res.status(200).json({ message: 'Pedido deletado.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ============================================================
// START
// ============================================================

const PORT = process.env.PORT || 3001;
ensureLottusSchema()
  .then(() => console.log('🗄️  Oracle ATP (LOT_*) pronto'))
  .catch((err) => console.error('⚠️ Erro ao verificar schema Oracle ATP:', err.message));

app.listen(PORT, () => {
  console.log(`🌿 Lottus API (Oracle ATP + OCI Bucket) rodando na porta ${PORT}`);
});
