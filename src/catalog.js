'use strict';

const fs = require('fs');
const path = require('path');

const catalogPath = path.join(__dirname, '..', 'data', 'catalog.json');

function loadCatalog() {
  const raw = fs.readFileSync(catalogPath, 'utf8');
  return JSON.parse(raw);
}

function findProductByName(name) {
  if (!name) return null;
  const catalog = loadCatalog();
  const products = Array.isArray(catalog) ? catalog : catalog.products || [];
  const needle = name.toLowerCase();
  return products.find((p) => p.name && p.name.toLowerCase() === needle) || null;
}

function catalogSummary() {
  const catalog = loadCatalog();
  const products = Array.isArray(catalog) ? catalog : catalog.products || [];
  return products
    .map((p) => `- ${p.name}: Rp${Number(p.price_launching).toLocaleString('id-ID')} (harga launching, normal Rp${Number(p.price_normal).toLocaleString('id-ID')})`)
    .join('\n');
}

module.exports = { loadCatalog, findProductByName, catalogSummary };
