'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

class SimpleElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this._classes = new Set();
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.textContent = '';
    this.innerHTMLValue = '';
    this.value = '';
    this.disabled = false;
  }

  get classList() {
    return {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      toggle: (c, force) => {
        if (force === true) this._classes.add(c);
        else if (force === false) this._classes.delete(c);
        else if (this._classes.has(c)) this._classes.delete(c);
        else this._classes.add(c);
        return this._classes.has(c);
      },
      contains: (c) => this._classes.has(c)
    };
  }

  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] || null; }
  removeAttribute(k) { delete this.attributes[k]; }

  addEventListener(type, cb) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(cb);
  }

  closest(sel) {
    if (sel === '[data-delta]' && this.dataset.delta) return this;
    if (sel === '[data-remove]' && this.dataset.remove) return this;
    return null;
  }

  dispatch(type, eventObj = {}) {
    eventObj.target = eventObj.target || this;
    eventObj.closest = eventObj.closest || ((sel) => {
      if (sel === '[data-delta]' && this.dataset.delta) return this;
      if (sel === '[data-remove]' && this.dataset.remove) return this;
      return null;
    });
    eventObj.preventDefault = eventObj.preventDefault || (() => {});
    (this.listeners[type] || []).forEach(cb => cb(eventObj));
  }

  appendChild(el) {
    this.children.push(el);
    return el;
  }

  checkValidity() { return true; }

  set innerHTML(html) {
    this.innerHTMLValue = html;
  }
  get innerHTML() {
    return this.innerHTMLValue;
  }

  querySelector(selector) {
    const all = this.querySelectorAll(selector);
    return all.length ? all[0] : null;
  }

  querySelectorAll(selector) {
    return [];
  }
}

const domStore = new Map();
function getOrCreateElement(id, tag = 'div') {
  if (!domStore.has(id)) {
    const el = new SimpleElement(tag);
    el.setAttribute('id', id);
    domStore.set(id, el);
  }
  return domStore.get(id);
}

global.localStorage = {
  store: {},
  getItem(k) { return this.store[k] || null; },
  setItem(k, v) { this.store[k] = String(v); },
  removeItem(k) { delete this.store[k]; },
  clear() { this.store = {}; }
};

global.document = {
  getElementById: (id) => getOrCreateElement(id),
  querySelector: (sel) => {
    for (const el of domStore.values()) {
      if (sel === '[data-tiffin-qty]' && el.dataset.tiffinQty !== undefined) return el;
    }
    return null;
  },
  querySelectorAll: () => [],
  createElement: (tag) => new SimpleElement(tag),
  addEventListener: () => {},
  body: new SimpleElement('body'),
  readyState: 'complete'
};

global.window = {
  location: { href: 'http://localhost/', pathname: '/', search: '' },
  addEventListener: () => {},
  open: () => {}
};

global.IntersectionObserver = class {
  observe() {}
  unobserve() {}
};

const script = require('../public/script');

test('Frontend Checkout and Cart Partitioning Suite', async (t) => {
  t.beforeEach(() => {
    script.cart.clear();
    global.localStorage.clear();
  });

  await t.test('1. updateQty stores productId and isDeliveryPlan correctly for catalog pickup products', () => {
    const mockProductId = '672000000000000000000001';
    script.updateQty(
      'Trial Pack (Single)',
      14.5,
      2,
      20,
      'product',
      null,
      null,
      null,
      null,
      mockProductId,
      false
    );

    const item = script.cart.get('Trial Pack (Single)');
    assert.ok(item, 'Item must exist in cart');
    assert.equal(item.qty, 2);
    assert.equal(item.productId, mockProductId);
    assert.equal(item.isDeliveryPlan, false);
  });

  await t.test('2. updateQty preserves isDeliveryPlan = true for delivery subscription plans', () => {
    const planRecordId = '672000000000000000000002';
    script.updateQty(
      'Full Meal Package (Couple)',
      85,
      1,
      null,
      'tiffin',
      'full',
      'couple',
      planRecordId,
      'Full Meal Package (Couple)'
    );

    const item = script.cart.get('Full Meal Package (Couple)');
    assert.ok(item, 'Delivery plan must exist in cart');
    assert.equal(item.qty, 1);
    assert.equal(item.planRecordId, planRecordId);
    assert.equal(item.isDeliveryPlan, true);
  });

  await t.test('3. Cart stepper quantity update retains item.productId and item.isDeliveryPlan', () => {
    const mockProductId = '672000000000000000000003';
    script.updateQty('Mango Pickle', 9.99, 1, 50, 'product', null, null, null, null, mockProductId, false);

    const itemBefore = script.cart.get('Mango Pickle');
    assert.equal(itemBefore.productId, mockProductId);

    // Simulate increasing quantity
    script.updateQty(
      itemBefore.name,
      itemBefore.price,
      itemBefore.qty + 1,
      50,
      itemBefore.category,
      itemBefore.packageType,
      itemBefore.size,
      itemBefore.planRecordId,
      itemBefore.displayName,
      itemBefore.productId,
      itemBefore.isDeliveryPlan
    );

    const itemAfter = script.cart.get('Mango Pickle');
    assert.equal(itemAfter.qty, 2);
    assert.equal(itemAfter.productId, mockProductId);
    assert.equal(itemAfter.isDeliveryPlan, false);
  });
});
