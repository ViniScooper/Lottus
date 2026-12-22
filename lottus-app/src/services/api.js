const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export const getToken = () => localStorage.getItem('lottus_adm_token');
export const setToken = (token) => localStorage.setItem('lottus_adm_token', token);
export const removeToken = () => localStorage.removeItem('lottus_adm_token');
export const isAuthenticated = () => !!getToken();

const authHeader = () => ({ Authorization: `Bearer ${getToken()}` });

// Comprime imagem no navegador para WebP (max 1400px, 82% qualidade) antes de subir pro OCI Bucket
async function compressImageToWebp(file) {
  if (!file || !file.type?.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const imgUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = imgUrl;
    });
    URL.revokeObjectURL(imgUrl);

    const maxDim = 1400;
    let { width, height } = img;
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
    if (!blob) return file;
    const baseName = (file.name || 'foto').replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}.webp`, { type: 'image/webp' });
  } catch {
    return file;
  }
}

// UPLOAD DE IMAGEM
export const uploadImage = async (file) => {
  const optimizedFile = await compressImageToWebp(file);
  const formData = new FormData();
  formData.append('image', optimizedFile);
  const res = await fetch(`${BASE_URL}/upload`, {
    method: 'POST',
    headers: authHeader(), // SEM Content-Type — o browser define boundary do multipart
    body: formData
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erro no upload');
  return data.url; // URL direta do OCI Object Storage Bucket (lottus-fotos)
};

// AUTH
export const login = async (email, password) => {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erro ao fazer login');
  return data;
};

export const register = async (email, name, password) => {
  const res = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erro ao registrar');
  return data;
};

// PRODUCTS
export const getProducts = async (all = false) => {
  const url = all ? `${BASE_URL}/products?all=true&t=${Date.now()}` : `${BASE_URL}/products?t=${Date.now()}`;
  const res = await fetch(url);
  return res.json();
};

export const createProduct = async (product) => {
  const res = await fetch(`${BASE_URL}/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(product)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

export const updateProduct = async (id, product) => {
  const res = await fetch(`${BASE_URL}/products/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(product)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

export const deleteProduct = async (id) => {
  const res = await fetch(`${BASE_URL}/products/${id}`, {
    method: 'DELETE',
    headers: authHeader()
  });
  if (!res.ok) throw new Error('Erro ao deletar produto');
};

// Alterna destaque na Home (Vitrine) — usa o PATCH dedicado
export const setProductFeatured = async (id, featured) => {
  const res = await fetch(`${BASE_URL}/products/${id}/featured`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify({ featured })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erro ao atualizar destaque');
  return data;
};

// POSTS
export const getPosts = async (publishedOnly = false) => {
  const url = publishedOnly ? `${BASE_URL}/posts?published=true&t=${Date.now()}` : `${BASE_URL}/posts?t=${Date.now()}`;
  const res = await fetch(url);
  return res.json();
};

export const createPost = async (post) => {
  const res = await fetch(`${BASE_URL}/posts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(post)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

export const updatePost = async (id, post) => {
  const res = await fetch(`${BASE_URL}/posts/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(post)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

export const deletePost = async (id) => {
  const res = await fetch(`${BASE_URL}/posts/${id}`, {
    method: 'DELETE',
    headers: authHeader()
  });
  if (!res.ok) throw new Error('Erro ao deletar post');
};

// SITE CONFIG
export const getConfig = async () => {
  const res = await fetch(`${BASE_URL}/config?t=${Date.now()}`);
  return res.json();
};

export const updateConfig = async (configObject) => {
  const res = await fetch(`${BASE_URL}/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(configObject)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

// COLLECTIONS
export const getCollections = async () => {
  const res = await fetch(`${BASE_URL}/collections?t=${Date.now()}`);
  return res.json();
};

export const getCollectionById = async (id) => {
  const res = await fetch(`${BASE_URL}/collections/${id}?t=${Date.now()}`);
  return res.json();
};

export const createCollection = async (collection) => {
  const res = await fetch(`${BASE_URL}/collections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(collection)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

export const deleteCollection = async (id) => {
  const res = await fetch(`${BASE_URL}/collections/${id}`, {
    method: 'DELETE',
    headers: authHeader()
  });
  if (!res.ok) throw new Error('Erro ao deletar coleção');
};

// REVIEWS (ADMIN)
export const getPendingReviews = async () => {
  const res = await fetch(`${BASE_URL}/reviews/pending?t=${Date.now()}`, { headers: authHeader() });
  return res.json();
};

export const approveReview = async (id) => {
  const res = await fetch(`${BASE_URL}/reviews/${id}/approve`, {
    method: 'PUT',
    headers: authHeader()
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

export const deleteReview = async (id) => {
  const res = await fetch(`${BASE_URL}/reviews/${id}`, {
    method: 'DELETE',
    headers: authHeader()
  });
  if (!res.ok) throw new Error('Erro ao deletar avaliação');
};

// ESTOQUE (ADMIN)
export const getStock = async () => {
  const res = await fetch(`${BASE_URL}/stock?t=${Date.now()}`, { headers: authHeader() });
  return res.json();
};

export const createStockItem = async (data) => {
  const res = await fetch(`${BASE_URL}/stock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(data)
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
};

export const updateStockItem = async (id, data) => {
  const res = await fetch(`${BASE_URL}/stock/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(data)
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
};

export const deleteStockItem = async (id) => {
  const res = await fetch(`${BASE_URL}/stock/${id}`, {
    method: 'DELETE',
    headers: authHeader()
  });
  if (!res.ok) throw new Error('Erro ao deletar item');
};

// PEDIDOS (ADMIN)
export const getOrders = async () => {
  const res = await fetch(`${BASE_URL}/orders?t=${Date.now()}`, { headers: authHeader() });
  return res.json();
};

export const createOrder = async (data) => {
  const res = await fetch(`${BASE_URL}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(data)
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
};

export const updateOrder = async (id, data) => {
  const res = await fetch(`${BASE_URL}/orders/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(data)
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
};

export const deleteOrder = async (id) => {
  const res = await fetch(`${BASE_URL}/orders/${id}`, {
    method: 'DELETE',
    headers: authHeader()
  });
  if (!res.ok) throw new Error('Erro ao deletar pedido');
};
