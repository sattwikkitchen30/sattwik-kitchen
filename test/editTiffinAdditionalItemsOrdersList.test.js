const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Browser mocks for admin.js and customer-orders.js
class MockElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.innerHTMLValue = '';
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.listeners = {};
    this._classes = new Set();
  }
  get classList() {
    return {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      toggle: (c) => (this._classes.has(c) ? this._classes.delete(c) : this._classes.add(c)),
      contains: (c) => this._classes.has(c)
    };
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] || null; }
  appendChild(el) { this.children.push(el); return el; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  addEventListener(type, cb) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(cb);
  }
  set innerHTML(val) {
    this.innerHTMLValue = val;
    this.textContent = val.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  get innerHTML() { return this.innerHTMLValue; }
}

global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.window = { location: { href: '', pathname: '', search: '' }, addEventListener: () => {} };
const domElements = new Map();
global.document = {
  getElementById: (id) => {
    if (!domElements.has(id)) domElements.set(id, new MockElement('div'));
    return domElements.get(id);
  },
  createElement: (tag) => new MockElement(tag),
  querySelectorAll: () => [],
  querySelector: () => new MockElement('div'),
  addEventListener: () => {}
};

const admin = require('../admin/admin');
const customerOrders = require('../customer/customer-orders');
const { buildPreparationTotals } = require('../server/utils/tiffinPreparation');

test('Order 26103100009: correctly extracts and renders additional Medium Curry × 1', () => {
  const order = {
    orderId: '26103100009',
    fulfillment: 'delivery',
    status: 'ACCEPTED',
    tiffinPlan: {
      packageType: 'full',
      size: 'couple',
      price: 300,
      displayName: 'Full Meal (Couple)'
    },
    items: [
      {
        productId: null,
        productName: 'Full Meal (Couple)',
        category: 'Full Meal',
        fulfillment: 'delivery',
        deliveryStatus: 'ACCEPTED',
        priceAtPurchase: 300,
        quantity: 1,
        subtotal: 300
      }
    ],
    tiffinItems: [
      {
        productName: 'Medium Dal',
        preparationType: 'mediumDal',
        quantity: 1,
        isAdditional: false,
        originalQuantity: 1,
        additionalQuantity: 0
      },
      {
        productName: 'Medium Curry',
        preparationType: 'mediumCurry',
        quantity: 2,
        isAdditional: true,
        originalQuantity: 1,
        additionalQuantity: 1
      },
      {
        productName: 'Chapathi',
        preparationType: 'chapathi',
        quantity: 4,
        isAdditional: false,
        originalQuantity: 4,
        additionalQuantity: 0
      },
      {
        productName: 'Rice Box',
        preparationType: 'riceBox',
        quantity: 1,
        isAdditional: false,
        originalQuantity: 1,
        additionalQuantity: 0
      },
      {
        productName: 'Small Curd',
        preparationType: 'smallCurd',
        quantity: 1,
        isAdditional: false,
        originalQuantity: 1,
        additionalQuantity: 0
      }
    ]
  };

  const additionalItems = admin.extractAdditionalTiffinItems(order);
  assert.equal(additionalItems.length, 1, 'Should have exactly 1 additional item');
  assert.equal(additionalItems[0].productName, 'Medium Curry');
  assert.equal(additionalItems[0].quantity, 1, 'Additional quantity should be 1');

  const html = admin.renderAdditionalTiffinItems(order);
  assert.ok(html.includes('Additional Items:'), 'Should render Additional Items heading');
  assert.ok(html.includes('- Medium Curry × 1'), 'Should render - Medium Curry × 1');

  // Verify original package items are NOT duplicated
  assert.ok(!html.includes('Medium Dal'), 'Medium Dal should not be duplicated in additional items');
  assert.ok(!html.includes('Chapathi'), 'Chapathi should not be duplicated in additional items');
  assert.ok(!html.includes('Rice Box'), 'Rice Box should not be duplicated in additional items');
  assert.ok(!html.includes('Small Curd'), 'Small Curd should not be duplicated in additional items');
});

test('Order 26103100009 with DB representation (originalQuantity: 0): calculates correct additional quantity', () => {
  // In existing DB document, originalQuantity was 0 and additionalQuantity was 2
  const dbOrder = {
    orderId: '26103100009',
    fulfillment: 'delivery',
    status: 'ACCEPTED',
    tiffinPlan: { packageType: 'full', size: 'couple' },
    items: [
      {
        productName: 'Full Meal (Couple)',
        category: 'Full Meal',
        fulfillment: 'delivery',
        quantity: 1
      }
    ],
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1, isAdditional: false, originalQuantity: 0, additionalQuantity: 0 },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 2, isAdditional: true, originalQuantity: 0, additionalQuantity: 2 },
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 4, isAdditional: false, originalQuantity: 0, additionalQuantity: 0 },
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1, isAdditional: false, originalQuantity: 0, additionalQuantity: 0 },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1, isAdditional: false, originalQuantity: 0, additionalQuantity: 0 }
    ]
  };

  const additional = admin.extractAdditionalTiffinItems(dbOrder);
  assert.equal(additional.length, 1);
  assert.equal(additional[0].productName, 'Medium Curry');
  assert.equal(additional[0].quantity, 1, 'Must recognize 1 extra Medium Curry above the 1 in Couple package');

  const html = admin.renderAdditionalTiffinItems(dbOrder);
  assert.ok(html.includes('Additional Items:'));
  assert.ok(html.includes('- Medium Curry × 1'));
});

test('Multiple additional items: displays all extra items with correct sizes and quantities', () => {
  const order = {
    orderId: '26103100010',
    fulfillment: 'delivery',
    tiffinPlan: { packageType: 'full', size: 'couple' },
    items: [{ productName: 'Full Meal (Couple)', category: 'Full Meal', fulfillment: 'delivery', quantity: 1 }],
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1 },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 3, isAdditional: true }, // 2 extra
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 6, isAdditional: true },        // 2 extra
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1 },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1 },
      { productName: 'Large Dal', preparationType: 'largeDal', quantity: 1, isAdditional: true }         // 1 extra (not in couple package)
    ]
  };

  const additional = admin.extractAdditionalTiffinItems(order);
  assert.equal(additional.length, 3);
  const byName = new Map(additional.map((item) => [item.productName, item.quantity]));
  assert.equal(byName.get('Medium Curry'), 2);
  assert.equal(byName.get('Chapathi'), 2);
  assert.equal(byName.get('Large Dal'), 1);

  const html = admin.renderAdditionalTiffinItems(order);
  assert.ok(html.includes('Additional Items:'));
  assert.ok(html.includes('- Medium Curry × 2'));
  assert.ok(html.includes('- Chapathi × 2'));
  assert.ok(html.includes('- Large Dal × 1'));
});

test('Removing or reducing additional items: updates orders list display accordingly', () => {
  // When quantity is reduced back to the package default (1 Medium Curry)
  const orderAfterRemoval = {
    orderId: '26103100009',
    fulfillment: 'delivery',
    tiffinPlan: { packageType: 'full', size: 'couple' },
    items: [{ productName: 'Full Meal (Couple)', category: 'Full Meal', fulfillment: 'delivery', quantity: 1 }],
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1 },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 1 },
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 4 },
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1 },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1 }
    ]
  };

  const additional = admin.extractAdditionalTiffinItems(orderAfterRemoval);
  assert.equal(additional.length, 0, 'No additional items when all match package defaults');
  const html = admin.renderAdditionalTiffinItems(orderAfterRemoval);
  assert.equal(html, '', 'Empty string rendered when no additional items');
});

test('Customer My Orders: renders additional items in summary and details', () => {
  const order = {
    _id: '672000000000000000000001',
    orderId: '26103100009',
    fulfillment: 'delivery',
    status: 'ACCEPTED',
    subscriptionStartDate: '2026-11-01',
    subscriptionEndDate: '2026-11-30',
    totalAmount: 300,
    tiffinPlan: { packageType: 'full', size: 'couple', displayName: 'Full Meal (Couple)' },
    items: [
      {
        productName: 'Full Meal (Couple)',
        category: 'Full Meal',
        fulfillment: 'delivery',
        deliveryStatus: 'ACCEPTED',
        priceAtPurchase: 300,
        quantity: 1,
        subtotal: 300
      }
    ],
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1 },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 2, isAdditional: true },
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 4 },
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1 },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1 }
    ]
  };

  const customerAdditional = customerOrders.extractAdditionalTiffinItems(order);
  assert.equal(customerAdditional.length, 1);
  assert.equal(customerAdditional[0].productName, 'Medium Curry');
  assert.equal(customerAdditional[0].quantity, 1);

  const component = {
    type: 'delivery',
    order,
    items: order.items,
    status: 'ACCEPTED',
    amount: 300
  };

  const cardHtml = customerOrders.renderComponent(component);
  assert.ok(cardHtml.includes('Full Meal (Couple) × 1, Medium Curry × 1'), 'Summary includes package and additional items');
  assert.ok(cardHtml.includes('Medium Curry <small class="badge-additional"'), 'Expanded items include Medium Curry with Additional badge');
  assert.ok(cardHtml.includes('× 1'), 'Expanded item shows quantity × 1');
});

test('Tiffin Preparation views: reflects total quantities including additional items', () => {
  const order = {
    _id: '672000000000000000000001',
    orderId: '26103100009',
    tiffinItemsCustomized: true,
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1 },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 2 },
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 4 },
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1 },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1 }
    ]
  };

  const totals = buildPreparationTotals([{ orderId: order }]);
  assert.equal(totals.mediumCurries, 2, 'Tiffin preparation view must count both package and extra curries (total 2)');
  assert.equal(totals.mediumDal, 1);
  assert.equal(totals.chapathiCount, 4);
  assert.equal(totals.riceBoxes, 1);
  assert.equal(totals.smallCurd, 1);
});

// --------------------------------------------------------------------------
// Trial Pack (Couple) Full Lifecycle Tests (Order 26103100029)
// --------------------------------------------------------------------------
const { resolvePackageMeta: resolvePackageMetaBackend, getLegacyOrderTiffinItems, buildOrderTiffinItems } = require('../server/utils/tiffinItems');

test('resolvePackageMeta: correctly resolves Trial Pack plans to packageType and standard size', () => {
  assert.deepEqual(resolvePackageMetaBackend({ displayName: 'Trial Pack (Couple)', size: 'Couple Trial Pack', category: 'Full Meal' }), { packageType: 'full', size: 'couple' });
  assert.deepEqual(resolvePackageMetaBackend({ displayName: 'Trial Pack (Single)', size: 'Single Trial Pack', category: 'Full Meal' }), { packageType: 'full', size: 'single' });
  assert.deepEqual(resolvePackageMetaBackend({ displayName: 'Trial Pack (Family)', size: 'Family Trial Pack', category: 'Full Meal' }), { packageType: 'full', size: 'family' });
  assert.deepEqual(resolvePackageMetaBackend({ displayName: 'Trial Curry-Only (Couple)', size: 'Trial Curry-Only (Couple)', category: 'Curry-Only' }), { packageType: 'curry-only', size: 'couple' });
  assert.deepEqual(resolvePackageMetaBackend({ productName: 'Trial Pack (Couple)', category: 'Full Meal' }), { packageType: 'full', size: 'couple' });
});

test('Order 26103100029 (Trial Pack Couple): expands to 5 preparation items and shows no extra items initially', () => {
  const trialOrder = {
    orderId: '26103100029',
    fulfillment: 'mixed',
    type: 'tiffin',
    tiffinPlan: {
      packageType: null,
      size: 'Couple Trial Pack',
      price: 85,
      displayName: 'Trial Pack (Couple)'
    },
    items: [
      {
        productName: 'Peanut Powder',
        category: 'Powders',
        fulfillment: 'pickup',
        priceAtPurchase: 6.99,
        quantity: 1
      },
      {
        productName: 'Trial Pack (Couple)',
        category: 'Full Meal',
        fulfillment: 'delivery',
        priceAtPurchase: 85,
        quantity: 1
      }
    ],
    tiffinItems: [],
    tiffinItemsCustomized: false
  };

  // 1. Backend legacy expansion
  const legacyItems = getLegacyOrderTiffinItems(trialOrder);
  assert.equal(legacyItems.length, 5, 'Trial Pack Couple must expand to 5 preparation items');
  const dal = legacyItems.find(i => i.preparationType === 'mediumDal');
  const curry = legacyItems.find(i => i.preparationType === 'mediumCurry');
  const chapati = legacyItems.find(i => i.preparationType === 'chapathi');
  const rice = legacyItems.find(i => i.preparationType === 'riceBox');
  const curd = legacyItems.find(i => i.preparationType === 'smallCurd');
  assert.ok(dal && dal.quantity === 1, 'Medium Dal x 1');
  assert.ok(curry && curry.quantity === 1, 'Medium Curry x 1');
  assert.ok(chapati && chapati.quantity === 4, 'Chapathi x 4');
  assert.ok(rice && rice.quantity === 1, 'Rice Box x 1');
  assert.ok(curd && curd.quantity === 1, 'Small Curd x 1');

  // 2. Package defaults in admin frontend
  const pkgDefaults = admin.getOrderPackageDefaults(trialOrder);
  assert.equal(pkgDefaults.hasPackage, true, 'Must identify Trial Pack Couple as subscription package');
  assert.equal(pkgDefaults.baseQuantities.get('mediumCurry'), 1);
  assert.equal(pkgDefaults.baseQuantities.get('mediumDal'), 1);
  assert.equal(pkgDefaults.baseQuantities.get('chapathi'), 4);

  // 3. Admin list shows no additional items before editing
  const additional = admin.extractAdditionalTiffinItems(trialOrder);
  assert.equal(additional.length, 0, 'No additional items initially');
  const html = admin.renderAdditionalTiffinItems(trialOrder);
  assert.equal(html, '', 'Empty html for additional items');
});

test('Order 26103100029: Adding Medium Curry and Large Dal displays correctly across Admin, Customer, and Preparation', () => {
  const trialOrder = {
    _id: '6ae633a0b9275e80a5fa38e5',
    orderId: '26103100029',
    fulfillment: 'mixed',
    type: 'tiffin',
    status: 'ACCEPTED',
    tiffinPlan: {
      packageType: 'full',
      size: 'couple',
      price: 85,
      displayName: 'Trial Pack (Couple)'
    },
    items: [
      {
        productName: 'Peanut Powder',
        category: 'Powders',
        fulfillment: 'pickup',
        priceAtPurchase: 6.99,
        quantity: 1,
        subtotal: 6.99
      },
      {
        productName: 'Trial Pack (Couple)',
        category: 'Full Meal',
        fulfillment: 'delivery',
        deliveryStatus: 'ACCEPTED',
        priceAtPurchase: 85,
        quantity: 1,
        subtotal: 85
      }
    ],
    // Admin added 1 extra Medium Curry (total 2) and 1 Large Dal (total 1)
    tiffinItemsCustomized: true,
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1, originalQuantity: 1, additionalQuantity: 0, isAdditional: false },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 2, originalQuantity: 1, additionalQuantity: 1, isAdditional: true },
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 4, originalQuantity: 4, additionalQuantity: 0, isAdditional: false },
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1, originalQuantity: 1, additionalQuantity: 0, isAdditional: false },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1, originalQuantity: 1, additionalQuantity: 0, isAdditional: false },
      { productName: 'Large Dal', preparationType: 'largeDal', quantity: 1, originalQuantity: 0, additionalQuantity: 1, isAdditional: true }
    ]
  };

  // 1. Admin extract and render
  const additional = admin.extractAdditionalTiffinItems(trialOrder);
  assert.equal(additional.length, 2, 'Must extract 2 additional items');
  const byName = new Map(additional.map(i => [i.productName, i.quantity]));
  assert.equal(byName.get('Medium Curry'), 1, 'Medium Curry x 1 additional');
  assert.equal(byName.get('Large Dal'), 1, 'Large Dal x 1 additional');

  const adminHtml = admin.renderAdditionalTiffinItems(trialOrder);
  assert.ok(adminHtml.includes('Additional Items:'), 'Includes Additional Items heading');
  assert.ok(adminHtml.includes('- Medium Curry × 1'), 'Includes - Medium Curry × 1');
  assert.ok(adminHtml.includes('- Large Dal × 1'), 'Includes - Large Dal × 1');
  assert.ok(!adminHtml.includes('Medium Dal'), 'Medium Dal is package default and must not appear in additional items');

  // 2. Tiffin Preparation totals
  const totals = buildPreparationTotals([{ orderId: trialOrder }]);
  assert.equal(totals.mediumCurries, 2, 'Tiffin preparation must count 2 medium curries');
  assert.equal(totals.mediumDal, 1, 'Tiffin preparation must count 1 medium dal');
  assert.equal(totals.largeDal, 1, 'Tiffin preparation must count 1 large dal');
  assert.equal(totals.chapathiCount, 4, 'Tiffin preparation must count 4 chapathi');
  assert.equal(totals.riceBoxes, 1, 'Tiffin preparation must count 1 rice box');
  assert.equal(totals.smallCurd, 1, 'Tiffin preparation must count 1 small curd');

  // 3. Customer view
  const customerAdd = customerOrders.extractAdditionalTiffinItems(trialOrder);
  assert.equal(customerAdd.length, 2);
  const comp = {
    type: 'delivery',
    order: trialOrder,
    items: trialOrder.items.filter(i => i.fulfillment === 'delivery'),
    status: 'ACCEPTED',
    amount: 85
  };
  const customerCard = customerOrders.renderComponent(comp);
  assert.ok(customerCard.includes('Trial Pack (Couple) × 1, Medium Curry × 1, Large Dal × 1'), 'Customer summary lists package and additional items');
  assert.ok(customerCard.includes('Medium Curry <small class="badge-additional"'), 'Customer item details shows Medium Curry as Additional');
  assert.ok(customerCard.includes('Large Dal <small class="badge-additional"'), 'Customer item details shows Large Dal as Additional');
});

test('Order 26103100029: Editing quantity and removing item updates Admin, Customer, and Preparation seamlessly', () => {
  const trialOrder = {
    _id: '6ae633a0b9275e80a5fa38e5',
    orderId: '26103100029',
    fulfillment: 'mixed',
    type: 'tiffin',
    status: 'ACCEPTED',
    tiffinPlan: {
      packageType: 'full',
      size: 'couple',
      price: 85,
      displayName: 'Trial Pack (Couple)'
    },
    items: [
      {
        productName: 'Trial Pack (Couple)',
        category: 'Full Meal',
        fulfillment: 'delivery',
        quantity: 1
      }
    ],
    // Admin edited: Medium Curry increased to 3 (additional 2), Large Dal removed
    tiffinItemsCustomized: true,
    tiffinItems: [
      { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1 },
      { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 3, isAdditional: true },
      { productName: 'Chapathi', preparationType: 'chapathi', quantity: 4 },
      { productName: 'Rice Box', preparationType: 'riceBox', quantity: 1 },
      { productName: 'Small Curd', preparationType: 'smallCurd', quantity: 1 }
    ]
  };

  // 1. Admin additional items updated
  const additional = admin.extractAdditionalTiffinItems(trialOrder);
  assert.equal(additional.length, 1, 'Only Medium Curry is additional now');
  assert.equal(additional[0].productName, 'Medium Curry');
  assert.equal(additional[0].quantity, 2, 'Additional quantity updated to 2 (3 - 1)');

  const adminHtml = admin.renderAdditionalTiffinItems(trialOrder);
  assert.ok(adminHtml.includes('- Medium Curry × 2'));
  assert.ok(!adminHtml.includes('Large Dal'), 'Removed item Large Dal does not appear');

  // 2. Preparation totals updated
  const totals = buildPreparationTotals([{ orderId: trialOrder }]);
  assert.equal(totals.mediumCurries, 3, 'Preparation reflects 3 medium curries');
  assert.equal(totals.largeDal, 0, 'Large Dal count is 0 after removal');

  // 3. Admin resets Medium Curry back to 1 (package default)
  trialOrder.tiffinItems[1].quantity = 1;
  trialOrder.tiffinItems[1].isAdditional = false;

  const resetAdditional = admin.extractAdditionalTiffinItems(trialOrder);
  assert.equal(resetAdditional.length, 0, 'No additional items after resetting to package defaults');
  const resetHtml = admin.renderAdditionalTiffinItems(trialOrder);
  assert.equal(resetHtml, '', 'Empty html when all items match package defaults');

  const resetTotals = buildPreparationTotals([{ orderId: trialOrder }]);
  assert.equal(resetTotals.mediumCurries, 1, 'Preparation reflects exactly 1 medium curry (no duplication)');
});

