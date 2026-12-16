'use strict';

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const rootDir = path.resolve(__dirname, '..');

// Set up browser-like mocks so admin.js can be imported in Node environment
global.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {}
};
global.document = {
  getElementById: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {}
};
global.window = {
  location: { href: '', pathname: '' },
  addEventListener: () => {}
};

const {
  state,
  DELIVERY_STATUS_FILTERS,
  PICKUP_STATUS_FILTERS,
  renderOrdersStatusFilters,
  renderOrdersStatusDropdown,
  normalizeSelectedStatuses,
  formatStatusFilterSummary,
  getActiveOrderStatuses,
  renderOrdersTable
} = require(path.resolve(rootDir, 'admin/admin.js'));

const Order = require(path.resolve(rootDir, 'server/models/Order'));
const Customer = require(path.resolve(rootDir, 'server/models/Customer'));
const { listOrders } = require(path.resolve(rootDir, 'server/controllers/orderController'));

function mockReqRes({ query = {} } = {}) {
  const req = {
    query,
    app: {
      get: (key) => (key === 'io' ? { to: () => ({ emit: () => {} }), emit: () => {} } : null)
    }
  };
  const res = {
    statusCode: 200,
    headersSent: false,
    _json: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this._json = data;
      this.headersSent = true;
      return this;
    }
  };
  return { req, res };
}

test('Admin Orders Multi-Select Checkbox Status Filters Suite', async (t) => {
  const nonce = Date.now();
  let testCustomer = null;
  const createdOrderIds = [];

  t.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/sattwik-kitchen');
    }

    testCustomer = await Customer.create({
      firstName: 'StatusMulti',
      lastName: 'AdminTester',
      phone: '6045550399',
      email: `statusmulti_${nonce}@example.com`,
      passwordHash: 'dummy',
      area: 'Surrey'
    });

    const deliveryOrdersSpec = [
      { code: 'P', status: 'PENDING', name: 'Full Meal (Single)', amount: 240 },
      { code: 'A', status: 'ACCEPTED', name: 'Full Meal (Couple)', amount: 300 },
      { code: 'PK', status: 'PACKED', name: 'Curry-Only (Single)', amount: 120 },
      { code: 'OFD', status: 'OUT_FOR_DELIVERY', name: 'Curry-Only (Couple)', amount: 160 },
      { code: 'D', status: 'DELIVERED', name: 'Full Meal (Family)', amount: 340 }
    ];

    for (const spec of deliveryOrdersSpec) {
      const order = await Order.create({
        orderId: `DEL-${spec.code}-${nonce}`,
        customer: testCustomer._id,
        customerSnapshot: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email
        },
        fulfillment: 'delivery',
        type: 'tiffin',
        status: spec.status,
        totalAmount: spec.amount,
        items: [{
          productName: spec.name,
          category: 'Tiffin Plans',
          fulfillment: 'delivery',
          deliveryStatus: spec.status,
          priceAtPurchase: spec.amount,
          quantity: 1,
          subtotal: spec.amount
        }]
      });
      createdOrderIds.push(order._id);
    }

    const pickupOrdersSpec = [
      { code: 'P', status: 'PENDING', name: 'Moringa Leaf Powder', amount: 25 },
      { code: 'A', status: 'ACCEPTED', name: 'Mango Pickle', amount: 15 },
      { code: 'D', status: 'DELIVERED', name: 'Organic Ghee', amount: 50 }
    ];

    for (const spec of pickupOrdersSpec) {
      const order = await Order.create({
        orderId: `PCK-${spec.code}-${nonce}`,
        customer: testCustomer._id,
        customerSnapshot: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email
        },
        fulfillment: 'pickup',
        type: 'product',
        status: spec.status,
        totalAmount: spec.amount,
        items: [{
          productName: spec.name,
          category: 'General',
          fulfillment: 'pickup',
          deliveryStatus: spec.status,
          priceAtPurchase: spec.amount,
          quantity: 1,
          subtotal: spec.amount
        }]
      });
      createdOrderIds.push(order._id);
    }
  });

  t.after(async () => {
    try {
      if (createdOrderIds.length) {
        await Order.deleteMany({ _id: { $in: createdOrderIds } });
      }
      if (testCustomer) {
        await Customer.deleteOne({ _id: testCustomer._id });
      }
    } finally {
      await mongoose.disconnect();
    }
  });

  await t.test('1. Static HTML & CSS definitions for multi-select checkbox status filters', () => {
    const html = fs.readFileSync(path.resolve(rootDir, 'admin/dashboard.html'), 'utf8');
    const css = fs.readFileSync(path.resolve(rootDir, 'admin/admin.css'), 'utf8');

    // Confirm multi-select containers, toggles, popovers, Select All & Clear All buttons
    assert.ok(html.includes('id="deliveryStatusFilterLabel"'), 'dashboard.html must contain #deliveryStatusFilterLabel');
    assert.ok(html.includes('id="pickupStatusFilterLabel"'), 'dashboard.html must contain #pickupStatusFilterLabel');
    assert.ok(html.includes('id="deliveryStatusFilterToggle"'), 'dashboard.html must contain #deliveryStatusFilterToggle');
    assert.ok(html.includes('id="pickupStatusFilterToggle"'), 'dashboard.html must contain #pickupStatusFilterToggle');
    assert.ok(html.includes('id="deliveryStatusFilterMenu"'), 'dashboard.html must contain #deliveryStatusFilterMenu');
    assert.ok(html.includes('id="pickupStatusFilterMenu"'), 'dashboard.html must contain #pickupStatusFilterMenu');
    assert.ok(html.includes('id="deliveryStatusFilterOptions"'), 'dashboard.html must contain #deliveryStatusFilterOptions');
    assert.ok(html.includes('id="pickupStatusFilterOptions"'), 'dashboard.html must contain #pickupStatusFilterOptions');
    assert.ok(html.includes('data-status-action="select-all"'), 'dashboard.html must contain Select All action');
    assert.ok(html.includes('data-status-action="clear-all"'), 'dashboard.html must contain Clear All action');
    assert.ok(html.includes('All Statuses'), 'Summary defaults to All Statuses');

    // Confirm CSS definitions
    assert.ok(css.includes('.status-multiselect-toggle'), 'admin.css must style .status-multiselect-toggle');
    assert.ok(css.includes('.status-multiselect-popover'), 'admin.css must style .status-multiselect-popover');
    assert.ok(css.includes('.status-multiselect-option'), 'admin.css must style .status-multiselect-option');
    assert.ok(css.includes('.status-multiselect-action-btn'), 'admin.css must style .status-multiselect-action-btn');
  });

  await t.test('2. Supported status values match application definitions without introducing new status codes', () => {
    const deliveryValues = DELIVERY_STATUS_FILTERS.map((f) => f.value);
    assert.deepEqual(
      deliveryValues,
      ['PENDING', 'ACCEPTED', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'BREAK', 'EXPIRED', 'CANCELLED'],
      'Delivery status checkboxes must include all application delivery statuses'
    );

    const pickupValues = PICKUP_STATUS_FILTERS.map((f) => f.value);
    assert.deepEqual(
      pickupValues,
      ['PENDING', 'ACCEPTED', 'DELIVERED', 'CANCELLED'],
      'Pickup status checkboxes must only include supported pickup statuses'
    );
    assert.ok(!pickupValues.includes('OUT_FOR_DELIVERY'), 'Pickup must not include OUT_FOR_DELIVERY');
    assert.ok(!pickupValues.includes('EXPIRED'), 'Pickup must not include EXPIRED');
  });

  await t.test('3. Normalization and summary text formatting reflect selected statuses and counts', () => {
    assert.deepEqual(normalizeSelectedStatuses([], DELIVERY_STATUS_FILTERS), []);
    assert.deepEqual(normalizeSelectedStatuses('ACCEPTED,PACKED', DELIVERY_STATUS_FILTERS), ['ACCEPTED', 'PACKED']);
    assert.deepEqual(normalizeSelectedStatuses(['accepted', 'PACKED', 'accepted'], DELIVERY_STATUS_FILTERS), ['ACCEPTED', 'PACKED']);

    assert.equal(formatStatusFilterSummary([], DELIVERY_STATUS_FILTERS).text, 'All Statuses');
    assert.equal(formatStatusFilterSummary(['ACCEPTED'], DELIVERY_STATUS_FILTERS).text, 'Accepted');
    assert.equal(formatStatusFilterSummary(['ACCEPTED', 'PACKED'], DELIVERY_STATUS_FILTERS).text, 'Accepted, Packed');
    assert.equal(
      formatStatusFilterSummary(['ACCEPTED', 'PACKED', 'DELIVERED'], DELIVERY_STATUS_FILTERS).text,
      '3 selected (Accepted, Packed…)'
    );
    assert.equal(
      formatStatusFilterSummary(DELIVERY_STATUS_FILTERS.map((f) => f.value), DELIVERY_STATUS_FILTERS).text,
      `All Selected (${DELIVERY_STATUS_FILTERS.length})`
    );
  });

  await t.test('4. Delivery and Pickup multi-select filters maintain independent state', () => {
    state.ordersFulfillment = 'delivery';
    state.deliveryStatusFilter = ['ACCEPTED', 'PACKED'];
    state.pickupStatusFilter = ['PENDING', 'DELIVERED'];

    assert.deepEqual(getActiveOrderStatuses('delivery'), ['ACCEPTED', 'PACKED']);
    assert.deepEqual(getActiveOrderStatuses('pickup'), ['PENDING', 'DELIVERED']);

    // Switch to pickup and update pickup filter
    state.ordersFulfillment = 'pickup';
    state.pickupStatusFilter = ['ACCEPTED'];
    assert.deepEqual(getActiveOrderStatuses('pickup'), ['ACCEPTED']);
    assert.deepEqual(getActiveOrderStatuses('delivery'), ['ACCEPTED', 'PACKED'], 'Delivery statuses untouched');

    // Clean up
    state.deliveryStatusFilter = [];
    state.pickupStatusFilter = [];
    state.ordersFulfillment = 'delivery';
  });

  await t.test('5. renderOrdersStatusDropdown renders checkboxes, summaries, and tab visibility', () => {
    const makeClassList = () => {
      const classes = new Set();
      return {
        toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name)
      };
    };

    const mockElements = {
      deliveryStatusFilterLabel: { hidden: false },
      pickupStatusFilterLabel: { hidden: true },
      deliveryStatusFilterSummary: { textContent: '' },
      pickupStatusFilterSummary: { textContent: '' },
      deliveryStatusFilterToggle: { title: '', classList: makeClassList() },
      pickupStatusFilterToggle: { title: '', classList: makeClassList() },
      deliveryStatusFilterOptions: { innerHTML: '' },
      pickupStatusFilterOptions: { innerHTML: '' }
    };

    const origGetElementById = global.document.getElementById;
    global.document.getElementById = (id) => mockElements[id] || null;

    try {
      state.ordersFulfillment = 'delivery';
      state.deliveryStatusFilter = ['ACCEPTED', 'PACKED'];
      state.pickupStatusFilter = ['DELIVERED'];

      renderOrdersStatusDropdown();

      assert.equal(mockElements.deliveryStatusFilterLabel.hidden, false);
      assert.equal(mockElements.pickupStatusFilterLabel.hidden, true);
      assert.equal(mockElements.deliveryStatusFilterSummary.textContent, 'Accepted, Packed');
      assert.equal(mockElements.deliveryStatusFilterToggle.classList.contains('has-selection'), true);
      assert.ok(mockElements.deliveryStatusFilterOptions.innerHTML.includes('type="checkbox"'));
      assert.ok(mockElements.deliveryStatusFilterOptions.innerHTML.includes('value="PACKED"'));

      // Switch to pickup tab
      state.ordersFulfillment = 'pickup';
      renderOrdersStatusDropdown();
      assert.equal(mockElements.deliveryStatusFilterLabel.hidden, true);
      assert.equal(mockElements.pickupStatusFilterLabel.hidden, false);
      assert.equal(mockElements.pickupStatusFilterSummary.textContent, 'Delivered');

      // Clear All (empty selection)
      state.deliveryStatusFilter = [];
      state.pickupStatusFilter = [];
      renderOrdersStatusDropdown();
      assert.equal(mockElements.deliveryStatusFilterSummary.textContent, 'All Statuses');
      assert.equal(mockElements.pickupStatusFilterSummary.textContent, 'All Statuses');
      assert.equal(mockElements.pickupStatusFilterToggle.classList.contains('has-selection'), false);
    } finally {
      global.document.getElementById = origGetElementById;
      state.deliveryStatusFilter = [];
      state.pickupStatusFilter = [];
      state.ordersFulfillment = 'delivery';
    }
  });

  await t.test('6. Backend listOrders supports single, multi-status OR filtering, Select All, and empty status', async () => {
    const filterCreated = (orders) => orders.filter((o) => createdOrderIds.some((id) => String(id) === String(o._id)));

    // No status selected -> all 5 delivery orders
    const { req: reqAll, res: resAll } = mockReqRes({ query: { fulfillment: 'delivery', search: `DEL-` } });
    await listOrders(reqAll, resAll);
    assert.equal(resAll.statusCode, 200);
    assert.equal(filterCreated(resAll._json.orders).length, 5, 'All delivery orders returned when no status selected');

    // Single status: ACCEPTED
    const { req: reqSingle, res: resSingle } = mockReqRes({ query: { fulfillment: 'delivery', status: 'ACCEPTED', search: `DEL-` } });
    await listOrders(reqSingle, resSingle);
    const singleMatched = filterCreated(resSingle._json.orders);
    assert.equal(singleMatched.length, 1);
    assert.equal(singleMatched[0].status, 'ACCEPTED');

    // Multiple: ACCEPTED + PACKED
    const { req: reqAP, res: resAP } = mockReqRes({ query: { fulfillment: 'delivery', status: 'ACCEPTED,PACKED', search: `DEL-` } });
    await listOrders(reqAP, resAP);
    const apMatched = filterCreated(resAP._json.orders);
    assert.equal(apMatched.length, 2);
    assert.deepEqual(apMatched.map((o) => o.status).sort(), ['ACCEPTED', 'PACKED']);

    // Multiple: PACKED + OUT_FOR_DELIVERY
    const { req: reqPO, res: resPO } = mockReqRes({ query: { fulfillment: 'delivery', status: 'PACKED,OUT_FOR_DELIVERY', search: `DEL-` } });
    await listOrders(reqPO, resPO);
    const poMatched = filterCreated(resPO._json.orders);
    assert.equal(poMatched.length, 2);
    assert.deepEqual(poMatched.map((o) => o.status).sort(), ['OUT_FOR_DELIVERY', 'PACKED']);

    // Multiple: ACCEPTED + PACKED + DELIVERED
    const { req: reqAPD, res: resAPD } = mockReqRes({ query: { fulfillment: 'delivery', status: 'ACCEPTED,PACKED,DELIVERED', search: `DEL-` } });
    await listOrders(reqAPD, resAPD);
    const apdMatched = filterCreated(resAPD._json.orders);
    assert.equal(apdMatched.length, 3);
    assert.deepEqual(apdMatched.map((o) => o.status).sort(), ['ACCEPTED', 'DELIVERED', 'PACKED']);

    // Select All (all delivery statuses)
    const allDeliveryStatuses = DELIVERY_STATUS_FILTERS.map((f) => f.value).join(',');
    const { req: reqSelAll, res: resSelAll } = mockReqRes({ query: { fulfillment: 'delivery', status: allDeliveryStatuses, search: `DEL-` } });
    await listOrders(reqSelAll, resSelAll);
    assert.equal(filterCreated(resSelAll._json.orders).length, 5, 'Select All matches every delivery order');
  });

  await t.test('7. Backend listOrders supports multi-status OR filtering on Pickup orders and combined search', async () => {
    const filterCreated = (orders) => orders.filter((o) => createdOrderIds.some((id) => String(id) === String(o._id)));

    // Pickup: PENDING + DELIVERED
    const { req: reqPD, res: resPD } = mockReqRes({ query: { fulfillment: 'pickup', status: 'PENDING,DELIVERED', search: `PCK-` } });
    await listOrders(reqPD, resPD);
    const pdMatched = filterCreated(resPD._json.orders);
    assert.equal(pdMatched.length, 2);
    assert.deepEqual(pdMatched.map((o) => o.orderId).sort(), [`PCK-D-${nonce}`, `PCK-P-${nonce}`]);

    // Multi-status + Search intersection (ACCEPTED,DELIVERED + "Family" -> only Full Meal (Family) DELIVERED)
    const { req: reqSearch, res: resSearch } = mockReqRes({ query: { fulfillment: 'delivery', status: 'ACCEPTED,DELIVERED', search: 'Family' } });
    await listOrders(reqSearch, resSearch);
    const searchMatched = filterCreated(resSearch._json.orders);
    assert.equal(searchMatched.length, 1);
    assert.equal(searchMatched[0].orderId, `DEL-D-${nonce}`);
  });
});
