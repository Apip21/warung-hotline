'use strict';

const fs = require('fs');
const path = require('path');

const ordersPath = path.join(__dirname, '..', 'data', 'orders.json');

function readOrders() {
  try {
    const raw = fs.readFileSync(ordersPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function saveOrder(order) {
  const orders = readOrders();
  const record = {
    id: `order-${Date.now()}`,
    timestamp: new Date().toISOString(),
    ...order,
  };
  orders.push(record);
  fs.mkdirSync(path.dirname(ordersPath), { recursive: true });
  fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2) + '\n', 'utf8');
  return record;
}

module.exports = { readOrders, saveOrder, ordersPath };
