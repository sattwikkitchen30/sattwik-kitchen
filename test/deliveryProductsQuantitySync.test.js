'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Minimal DOM implementation for script.js tests in Node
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
    (this.listeners[type] || []).forEach(cb => cb(eventObj));
  }

  appendChild(el) {
    this.children.push(el);
    return el;
  }

  set innerHTML(html) {
    this.innerHTMLValue = html;
    this.children = parseHtmlToElements(html);
  }

  get innerHTML() {
    return this.innerHTMLValue;
  }

  querySelector(selector) {
    const all = this.querySelectorAll(selector);
    return all.length ? all[0] : null;
  }

  querySelectorAll(selector) {
    return querySelectorAllElement(this, selector);
  }
}

function querySelectorAllElement(root, selector) {
  const results = [];
  const selectors = selector.split(',').map(s => s.trim());

  function matches(el, sel) {
    if (!el) return false;
    if (sel.startsWith('.')) {
      const cls = sel.slice(1);
      return el._classes && el._classes.has(cls);
    }
    const multiAttrMatch = [...sel.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)];
    if (multiAttrMatch.length > 0) {
      return multiAttrMatch.every(([, attr, val]) => {
        if (attr.startsWith('data-')) {
          const camel = attr.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase());
          if (val === undefined) return el.dataset[camel] !== undefined;
          return el.dataset[camel] === val;
        }
        if (val === undefined) return el.attributes[attr] !== undefined;
        return el.attributes[attr] === val;
      });
    }
    if (sel.toLowerCase() === 'button') return el.tagName === 'BUTTON';
    if (sel.toLowerCase() === 'span') return el.tagName === 'SPAN';
    if (sel.toLowerCase() === 'article') return el.tagName === 'ARTICLE';
    return false;
  }

  function walk(node) {
    for (const child of node.children) {
      for (const sel of selectors) {
        if (sel.includes(' ')) {
          const parts = sel.split(/\s+/);
          if (matches(child, parts[parts.length - 1])) {
            if (matches(node, parts[0])) {
              results.push(child);
              break;
            }
          }
        } else if (matches(child, sel)) {
          results.push(child);
          break;
        }
      }
      walk(child);
    }
  }

  walk(root);
  return results;
}

function parseHtmlToElements(html) {
  const root = new SimpleElement('root');
  const stack = [root];
  const tagTokenRegex = /<!--.*?-->|<(\/)?([a-zA-Z0-9-]+)((?:\s+[^>="']+(?:=(?:"[^"]*"|'[^']*'|[^>\s]+))?)*)\s*(\/)?>|([^<]+)/gs;
  let match;
  while ((match = tagTokenRegex.exec(html)) !== null) {
    const [full, isClose, tagName, rawAttrs, isSelfClosing, textContent] = match;
    if (full.startsWith('<!--')) continue;
    if (textContent) {
      const text = textContent.trim();
      if (text && stack.length > 0) {
        stack[stack.length - 1].textContent += (stack[stack.length - 1].textContent ? ' ' : '') + text;
      }
      continue;
    }
    if (isClose) {
      if (stack.length > 1 && stack[stack.length - 1].tagName === tagName.toUpperCase()) {
        stack.pop();
      }
      continue;
    }
    // Opening tag
    const el = new SimpleElement(tagName);
    if (rawAttrs) {
      const attrRegex = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^>\s]+)))?/g;
      let am;
      while ((am = attrRegex.exec(rawAttrs)) !== null) {
        const name = am[1];
        const val = am[2] !== undefined ? am[2] : (am[3] !== undefined ? am[3] : (am[4] !== undefined ? am[4] : ''));
        if (name === 'class') {
          val.split(/\s+/).filter(Boolean).forEach(c => el._classes.add(c));
        } else if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase());
          el.dataset[camel] = val;
        } else {
          el.setAttribute(name, val);
        }
      }
    }
    stack[stack.length - 1].appendChild(el);
    if (!isSelfClosing && !['IMG', 'INPUT', 'BR', 'HR'].includes(el.tagName)) {
      stack.push(el);
    }
  }
  return root.children;
}

const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

global.fetch = async () => ({
  ok: true,
  json: async () => ({ plans: [], products: [] })
});

const domStore = new Map();
function getOrCreateElement(id, tag = 'div') {
  if (!domStore.has(id)) {
    const el = new SimpleElement(tag);
    el.setAttribute('id', id);
    domStore.set(id, el);
  }
  return domStore.get(id);
}

global.document = {
  getElementById: (id) => getOrCreateElement(id),
  querySelector: (sel) => {
    for (const el of domStore.values()) {
      if (sel === '[data-tiffin-qty]' && el.dataset.tiffinQty !== undefined) return el;
      const found = el.querySelector(sel);
      if (found) return found;
    }
    return null;
  },
  querySelectorAll: (sel) => {
    const res = [];
    for (const el of domStore.values()) {
      res.push(...el.querySelectorAll(sel));
    }
    return res;
  },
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

const {
  cart,
  getPlanCardCartQuantity,
  updateQty,
  initializeTiffinPlanQuantities,
  renderDeliveryPlans
} = require('../public/script');

test('Delivery Products (Trial Packs) Quantity Synchronization Suite', async (t) => {
  const sampleDeliveryProducts = [
    {
      _id: 'plan_trial_single',
      category: 'Trial Packs',
      packageType: null,
      size: 'ord-trial-single',
      displayName: 'Trial Pack (Single)',
      price: 35,
      description: '3-day single trial meal'
    },
    {
      _id: 'plan_trial_family',
      category: 'Trial Packs',
      packageType: null,
      size: 'ord-trial-family',
      displayName: 'Trial Pack (Family)',
      price: 90,
      description: '3-day family trial meal'
    },
    {
      _id: 'plan_full_couple',
      category: 'Full Meal',
      packageType: 'full',
      size: 'couple',
      displayName: 'Couple',
      price: 240,
      description: '20-day couple plan'
    }
  ];

  await t.test('1. Clicking + immediately increments quantity on both product card and cart', () => {
    cart.clear();
    store.clear();

    const plansContainer = getOrCreateElement('plansContainer');
    const planToggle = getOrCreateElement('planToggle');

    renderDeliveryPlans(sampleDeliveryProducts);

    const trialCard = plansContainer.querySelector('[data-tiffin-plan="custom-ord-trial-single"]');
    assert.ok(trialCard, 'Trial Pack card is rendered in plansContainer');

    const qtySpan = trialCard.querySelector('.qty-value');
    const plusBtn = trialCard.querySelector('.qty-plus');
    const minusBtn = trialCard.querySelector('.qty-minus');

    // Initial state: qty is 0, not selected
    assert.equal(qtySpan.textContent, '0', 'Initial card counter is 0');
    assert.equal(trialCard.classList.contains('selected'), false, 'Initial card is not selected');
    assert.equal(cart.has('Trial Pack (Single)'), false, 'Cart does not have item');

    // Click + once: 0 -> 1
    plusBtn.dispatch('click');
    assert.equal(qtySpan.textContent, '1', 'Card counter updates immediately to 1');
    assert.equal(trialCard.classList.contains('selected'), true, 'Card gains selected state');
    assert.equal(cart.get('Trial Pack (Single)')?.qty, 1, 'Cart has qty 1');

    // Click + again: 1 -> 2
    plusBtn.dispatch('click');
    assert.equal(qtySpan.textContent, '2', 'Card counter updates immediately to 2');
    assert.equal(cart.get('Trial Pack (Single)')?.qty, 2, 'Cart has qty 2');
  });

  await t.test('2. Clicking − immediately decreases quantity and returns to original state at zero', () => {
    const plansContainer = getOrCreateElement('plansContainer');
    const trialCard = plansContainer.querySelector('[data-tiffin-plan="custom-ord-trial-single"]');
    const qtySpan = trialCard.querySelector('.qty-value');
    const minusBtn = trialCard.querySelector('.qty-minus');

    // Currently at 2. Click - : 2 -> 1
    minusBtn.dispatch('click');
    assert.equal(qtySpan.textContent, '1', 'Card counter updates immediately to 1');
    assert.equal(cart.get('Trial Pack (Single)')?.qty, 1, 'Cart has qty 1');
    assert.equal(trialCard.classList.contains('selected'), true, 'Card stays selected at qty 1');

    // Click - again : 1 -> 0
    minusBtn.dispatch('click');
    assert.equal(qtySpan.textContent, '0', 'Card counter updates immediately to 0');
    assert.equal(cart.has('Trial Pack (Single)'), false, 'Item removed from cart');
    assert.equal(trialCard.classList.contains('selected'), false, 'Card returns to unselected state at qty 0');

    // Click - again at 0 : does not go negative
    minusBtn.dispatch('click');
    assert.equal(qtySpan.textContent, '0', 'Card counter stays at 0');
    assert.equal(cart.has('Trial Pack (Single)'), false, 'Cart remains empty of item');
  });

  await t.test('3. Changing quantity from cart updates product card immediately', () => {
    cart.clear();
    store.clear();

    const plansContainer = getOrCreateElement('plansContainer');
    renderDeliveryPlans(sampleDeliveryProducts);

    const trialCard = plansContainer.querySelector('[data-tiffin-plan="custom-ord-trial-single"]');
    const qtySpan = trialCard.querySelector('.qty-value');

    // Add item to cart via updateQty (simulating cart add)
    updateQty('Trial Pack (Single)', 35, 1, null, 'tiffin', null, 'ord-trial-single', 'plan_trial_single', 'Trial Pack (Single)');
    assert.equal(qtySpan.textContent, '1', 'Card counter reflects cart addition');
    assert.equal(trialCard.classList.contains('selected'), true, 'Card reflects selected state');

    // Increase from cart stepper: 1 -> 3
    const cartItems = getOrCreateElement('cartItems');
    const stepperPlus = new SimpleElement('button');
    stepperPlus.dataset.product = 'Trial Pack (Single)';
    stepperPlus.dataset.delta = '2';

    cartItems.dispatch('click', {
      target: stepperPlus,
      closest: (sel) => sel === '[data-delta]' ? stepperPlus : null
    });

    assert.equal(cart.get('Trial Pack (Single)')?.qty, 3, 'Cart updated to 3');
    assert.equal(qtySpan.textContent, '3', 'Card counter updated immediately to 3 from cart stepper');

    // Decrease from cart stepper: 3 -> 1
    const stepperMinus = new SimpleElement('button');
    stepperMinus.dataset.product = 'Trial Pack (Single)';
    stepperMinus.dataset.delta = '-2';

    cartItems.dispatch('click', {
      target: stepperMinus,
      closest: (sel) => sel === '[data-delta]' ? stepperMinus : null
    });

    assert.equal(cart.get('Trial Pack (Single)')?.qty, 1, 'Cart updated to 1');
    assert.equal(qtySpan.textContent, '1', 'Card counter updated immediately to 1 from cart stepper');

    // Remove from cart via remove button
    const removeBtn = new SimpleElement('button');
    removeBtn.dataset.remove = 'Trial Pack (Single)';

    cartItems.dispatch('click', {
      target: removeBtn,
      closest: (sel) => sel === '[data-remove]' ? removeBtn : null
    });

    assert.equal(cart.has('Trial Pack (Single)'), false, 'Item removed from cart');
    assert.equal(qtySpan.textContent, '0', 'Card counter reset to 0 upon removal from cart');
    assert.equal(trialCard.classList.contains('selected'), false, 'Card returns to unselected state');
  });

  await t.test('4. Multiple delivery products maintain independent quantities and survive tab switches', () => {
    cart.clear();
    store.clear();

    const plansContainer = getOrCreateElement('plansContainer');
    const planToggle = getOrCreateElement('planToggle');

    renderDeliveryPlans(sampleDeliveryProducts);

    const singleTrial = plansContainer.querySelector('[data-tiffin-plan="custom-ord-trial-single"]');
    const familyTrial = plansContainer.querySelector('[data-tiffin-plan="custom-ord-trial-family"]');
    const fullCouple = plansContainer.querySelector('[data-tiffin-plan="full-couple"]');

    // Increment single trial to 2
    singleTrial.querySelector('.qty-plus').dispatch('click');
    singleTrial.querySelector('.qty-plus').dispatch('click');

    // Increment family trial to 1
    familyTrial.querySelector('.qty-plus').dispatch('click');

    // Increment full couple to 4
    fullCouple.querySelector('.qty-plus').dispatch('click');
    fullCouple.querySelector('.qty-plus').dispatch('click');
    fullCouple.querySelector('.qty-plus').dispatch('click');
    fullCouple.querySelector('.qty-plus').dispatch('click');

    assert.equal(singleTrial.querySelector('.qty-value').textContent, '2');
    assert.equal(familyTrial.querySelector('.qty-value').textContent, '1');
    assert.equal(fullCouple.querySelector('.qty-value').textContent, '4');

    // Switch tabs: Trial Packs -> Full Meal -> Trial Packs
    const trialTab = planToggle.querySelector('[data-plan-category="Trial Packs"]');
    const fullMealTab = planToggle.querySelector('[data-plan-category="Full Meal"]');

    if (fullMealTab) fullMealTab.dispatch('click');
    if (trialTab) trialTab.dispatch('click');

    // Verify all counters remain accurately synchronized from cart
    assert.equal(singleTrial.querySelector('.qty-value').textContent, '2', 'Single trial counter survives tab switch');
    assert.equal(familyTrial.querySelector('.qty-value').textContent, '1', 'Family trial counter survives tab switch');
    assert.equal(fullCouple.querySelector('.qty-value').textContent, '4', 'Full couple counter survives tab switch');
  });
});
