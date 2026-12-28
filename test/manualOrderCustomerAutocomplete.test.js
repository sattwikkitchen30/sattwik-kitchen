'use strict';

/**
 * Admin Order Customer Autocomplete & Default Password Test Suite
 *
 * Covers:
 * 1. Search for existing customers by first name (GET /api/customers/search), prefix ordering, empty click list, and secret field exclusion.
 * 2. Multiple matching customers rendered in autocomplete dropdown with full name, phone, email; plus empty/loading/error states.
 * 3. Selecting a customer populates all 6 fields (firstName, lastName, phone, email, area, address) and preserves customerId; Change/Clear clears all fields.
 * 4. Creating Delivery and Pickup orders for an existing selected customer links the order to existing customer._id, creates no duplicate, and allows editable profile updates.
 * 5. Selecting or reordering for an existing customer never changes passwordHash or mustChangePassword.
 * 6. Searching for a non-existing customer shows empty state and allows manual entry to create a new customer via Create Order.
 * 7. Newly created customer via Create Order gets hashed `hello@123` and `mustChangePassword: true` and must change password on first login.
 * 8. Admin -> Customers -> Add Customer continues assigning `hello@123` and `mustChangePassword: true`.
 * 9. Delivery plans and Pickup product orders both work cleanly with autocomplete & existing customer protection.
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const assert = require('node:assert/strict');
const { describe, it, before, after } = require('node:test');
const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const Admin = require('../server/models/Admin');
const Customer = require('../server/models/Customer');
const Order = require('../server/models/Order');
const Product = require('../server/models/Product');
const DeliveryPlan = require('../server/models/DeliveryPlan');
const TiffinSubscription = require('../server/models/TiffinSubscription');
const { signToken } = require('../server/middleware/auth');
const { wrapRouter } = require('../server/utils/asyncRoutes');
const { notFound, errorHandler } = require('../server/middleware/errorHandler');

let server;
let baseUrl;
let adminToken;
let mockAdminDoc;
const createdCustomerIds = [];
const createdOrderIds = [];
const createdProductIds = [];
const createdPlanIds = [];

async function apiRequest(method, endpoint, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, body: data };
}

function futureVancouverDate(daysAhead = 2) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(
    new Date(Date.now() + daysAhead * 86400000)
  );
}

function createDomHarness() {
  const elements = new Map();

  function makeEl(id, extra = {}) {
    const listeners = {};
    const attrs = {};
    const classSet = new Set(extra.classes || []);
    const el = {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: Boolean(extra.hidden),
      required: false,
      disabled: false,
      dataset: {},
      style: {},
      focused: false,
      ...extra,
      classList: {
        add: (...cls) => cls.forEach((c) => classSet.add(c)),
        remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
        toggle: (c, force) => {
          const shouldAdd = force !== undefined ? Boolean(force) : !classSet.has(c);
          if (shouldAdd) classSet.add(c);
          else classSet.delete(c);
          return shouldAdd;
        },
        contains: (c) => classSet.has(c)
      },
      setAttribute: (k, v) => {
        attrs[k] = String(v);
        if (k === 'hidden') el.hidden = true;
      },
      getAttribute: (k) => attrs[k],
      removeAttribute: (k) => { delete attrs[k]; },
      addEventListener: (type, fn) => {
        listeners[type] = listeners[type] || [];
        listeners[type].push(fn);
      },
      dispatchEvent: (event) => {
        const list = listeners[event.type] || [];
        list.forEach((fn) => fn(event));
      },
      focus: () => { el.focused = true; },
      reportValidity: () => true,
      checkValidity: () => true,
      contains: (target) => target === el || (extra.containsFn ? extra.containsFn(target) : false),
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      reset: () => {
        for (const candidate of elements.values()) {
          if (typeof candidate.value === 'string') candidate.value = '';
        }
      }
    };
    elements.set(id, el);
    return el;
  }

  const wrapper = makeEl('manualFirstNameAutocomplete');
  const firstNameInput = makeEl('manualFirstName');
  const dropdown = makeEl('manualCustomerDropdown', { hidden: true });
  wrapper.contains = (target) => target === wrapper || target === firstNameInput || target === dropdown;

  makeEl('manualOrderModal', { hidden: false });
  makeEl('manualOrderForm');
  makeEl('manualCustomerId');
  makeEl('manualSelectedCustomerBanner', { hidden: true });
  makeEl('manualSelectedCustomerSummary');
  makeEl('manualClearCustomerBtn');
  makeEl('manualLastName');
  makeEl('manualPhone');
  makeEl('manualEmail');
  makeEl('manualArea');
  makeEl('manualAddress');
  makeEl('manualAddressLabel');
  makeEl('manualCustomerLocationRow');
  makeEl('manualAmount');
  makeEl('manualPickupDateField');
  makeEl('manualPickupDate');
  makeEl('manualOrderTitle');
  makeEl('manualOrderFulfillment');
  makeEl('manualOrderMessage');

  const docListeners = {};
  global.document = {
    documentElement: { removeAttribute: () => {} },
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      docListeners[type] = docListeners[type] || [];
      docListeners[type].push(fn);
    }
  };
  global.window = {
    location: { pathname: '/admin/test.html', href: '', replace: () => {} }
  };
  global.localStorage = {
    getItem: () => 'fake-admin-token',
    setItem: () => {},
    removeItem: () => {}
  };

  return { elements, docListeners };
}

describe('Admin Orders Customer Autocomplete & Standardized Default Password', () => {
  before(async () => {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sattwik-kitchen-test';
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(mongoUri);
    }

    const app = express();
    app.use(express.json());
    app.use('/api/customers', wrapRouter(require('../server/routes/customers')));
    app.use('/api/customer-auth', wrapRouter(require('../server/routes/customerAuth')));
    app.use('/api/orders', wrapRouter(require('../server/routes/orders')));
    app.use('/api', notFound);
    app.use('/api', errorHandler);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    mockAdminDoc = await Admin.create({
      name: 'Autocomplete Test Admin',
      email: `autocomplete.admin.${Date.now()}@example.com`,
      passwordHash: 'dummyhash',
      role: 'admin',
      tokenVersion: 0
    });
    adminToken = signToken(mockAdminDoc);
  });

  after(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
    if (mockAdminDoc) await Admin.deleteOne({ _id: mockAdminDoc._id });
    if (createdOrderIds.length) {
      await TiffinSubscription.deleteMany({ order: { $in: createdOrderIds } });
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
    }
    if (createdCustomerIds.length) await Customer.deleteMany({ _id: { $in: createdCustomerIds } });
    if (createdProductIds.length) await Product.deleteMany({ _id: { $in: createdProductIds } });
    if (createdPlanIds.length) await DeliveryPlan.deleteMany({ _id: { $in: createdPlanIds } });
    await mongoose.disconnect();
  });

  it('1. GET /api/customers/search filters by first name, handles identical names, excludes auth secrets, and works with empty query', async () => {
    const nonce = Date.now();
    const cust1 = await Customer.create({
      firstName: `Abhinaya${nonce}`,
      lastName: 'Bandaru',
      phone: '9876543210',
      email: `abhi1.${nonce}@example.com`,
      area: 'Surrey',
      address: '101 King George Blvd',
      passwordHash: bcrypt.hashSync('CustomSecret#1', 10),
      mustChangePassword: false,
      tokenVersion: 2
    });
    const cust2 = await Customer.create({
      firstName: `Abhi${nonce}`,
      lastName: 'Kumar',
      phone: '9876543211',
      email: `abhi2.${nonce}@example.com`,
      area: 'Burnaby',
      address: '202 Lougheed Hwy',
      passwordHash: bcrypt.hashSync('CustomSecret#2', 10),
      mustChangePassword: true,
      tokenVersion: 1
    });
    const cust3 = await Customer.create({
      firstName: `Abhi${nonce}`,
      lastName: 'Verma',
      phone: '9876543212',
      email: `abhi3.${nonce}@example.com`,
      area: 'Vancouver',
      address: '303 Broadway',
      passwordHash: bcrypt.hashSync('CustomSecret#3', 10),
      mustChangePassword: false,
      tokenVersion: 0
    });
    createdCustomerIds.push(cust1._id, cust2._id, cust3._id);

    // Search by first name prefix matching multiple customers
    const searchRes = await apiRequest('GET', `/api/customers/search?q=Abhi${nonce}`, { token: adminToken });
    assert.equal(searchRes.status, 200);
    assert.ok(Array.isArray(searchRes.body.customers));
    assert.equal(searchRes.body.customers.length, 3);

    for (const entry of searchRes.body.customers) {
      assert.equal(entry.passwordHash, undefined, 'passwordHash must never be returned');
      assert.equal(entry.mustChangePassword, undefined, 'mustChangePassword must not be returned');
      assert.equal(entry.tokenVersion, undefined, 'tokenVersion must not be returned');
      assert.equal(entry.passwordChangedAt, undefined, 'passwordChangedAt must not be returned');
      assert.ok(entry._id && entry.phone && entry.email && entry.area !== undefined && entry.address !== undefined);
    }

    // Search by single letter query q=m (matching Meera/etc. or returning 200 cleanly)
    const singleLetterCust = await Customer.create({
      firstName: `Mina${nonce}`,
      lastName: 'Rao',
      phone: '9876543219',
      email: `mina.${nonce}@example.com`,
      area: 'Richmond',
      address: '404 No 3 Rd',
      passwordHash: bcrypt.hashSync('CustomSecret#4', 10),
      mustChangePassword: false
    });
    createdCustomerIds.push(singleLetterCust._id);

    const mQueryRes = await apiRequest('GET', '/api/customers/search?q=m&limit=30', { token: adminToken });
    assert.equal(mQueryRes.status, 200);
    assert.ok(Array.isArray(mQueryRes.body.customers));
    assert.ok(mQueryRes.body.customers.some((c) => c.email === `mina.${nonce}@example.com`));

    const abhiQueryRes = await apiRequest('GET', '/api/customers/search?q=abhi&limit=30', { token: adminToken });
    assert.equal(abhiQueryRes.status, 200);
    assert.ok(Array.isArray(abhiQueryRes.body.customers));
    assert.ok(abhiQueryRes.body.customers.some((c) => c.email === `abhi1.${nonce}@example.com`));

    // Unauthenticated requests are rejected by authRequired
    const unauthRes = await apiRequest('GET', '/api/customers/search?q=abhi&limit=30');
    assert.equal(unauthRes.status, 401);

    // Search with regex metacharacters should not fail (handles cleanly)
    const regexSafeRes = await apiRequest('GET', `/api/customers/search?q=${encodeURIComponent('Abhi+(test).*')}`, { token: adminToken });
    assert.equal(regexSafeRes.status, 200);
    assert.equal(regexSafeRes.body.customers.length, 0);

    // Empty query on field click returns existing customers
    const emptyQueryRes = await apiRequest('GET', '/api/customers/search?q=', { token: adminToken });
    assert.equal(emptyQueryRes.status, 200);
    assert.ok(emptyQueryRes.body.customers.length >= 3);
  });

  it('2. Frontend admin.js autocomplete renders multiple matches, populates all 6 fields, supports Change/Clear, and handles empty/loading/error states', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../admin/dashboard.html'), 'utf8');
    assert.ok(html.includes('id="manualCustomerId"'));
    assert.ok(html.includes('id="manualFirstNameAutocomplete"'));
    assert.ok(html.includes('id="manualCustomerDropdown"'));
    assert.ok(html.includes('id="manualSelectedCustomerBanner"'));
    assert.ok(html.includes('id="manualClearCustomerBtn"'));
    assert.ok(html.includes('id="manualArea"'));
    assert.ok(html.includes('id="manualAddress"'));

    // Verify native browser/Chrome address autofill is disabled on manualOrderForm customer inputs
    const manualFormStart = html.indexOf('id="manualOrderForm"');
    const manualFormEnd = html.indexOf('</form>', manualFormStart);
    const manualFormMarkup = html.slice(manualFormStart, manualFormEnd);
    assert.ok(manualFormMarkup.includes('autocomplete="off"'), 'manualOrderForm should declare autocomplete="off"');
    for (const fieldId of ['manualFirstName', 'manualLastName', 'manualPhone', 'manualEmail', 'manualArea', 'manualAddress']) {
      const idx = manualFormMarkup.indexOf(`id="${fieldId}"`);
      assert.ok(idx >= 0, `Expected ${fieldId} inside manualOrderForm`);
      const tagSlice = manualFormMarkup.slice(idx, manualFormMarkup.indexOf('>', idx) + 1);
      assert.ok(tagSlice.includes('autocomplete="new-password"'), `${fieldId} must use autocomplete="new-password" to suppress Chrome address autofill`);
    }
    for (const forbiddenToken of ['autocomplete="family-name"', 'autocomplete="tel"', 'autocomplete="email"', 'autocomplete="address-level2"', 'autocomplete="street-address"']) {
      assert.ok(!manualFormMarkup.includes(forbiddenToken), `manualOrderForm must not include ${forbiddenToken}`);
    }

    const originalFetch = global.fetch;
    const originalDocument = global.document;
    const originalWindow = global.window;
    const originalLocalStorage = global.localStorage;

    const { elements } = createDomHarness();
    global.fetch = async (url) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        customers: [
          {
            _id: '507f1f77bcf86cd799439011',
            firstName: 'Abhinaya',
            lastName: 'Bandaru',
            phone: '9876543210',
            email: 'abhi@example.com',
            area: 'Surrey',
            address: '101 King George Blvd'
          },
          {
            _id: '507f1f77bcf86cd799439012',
            firstName: 'Abhi',
            lastName: 'Kumar',
            phone: '9876543211',
            email: 'abhi2@example.com',
            area: 'Burnaby',
            address: '202 Lougheed Hwy'
          }
        ]
      })
    });

    const adminModulePath = require.resolve('../admin/admin.js');
    delete require.cache[adminModulePath];
    const adminJs = require('../admin/admin.js');

    try {
      await adminJs.searchManualCustomers('Abhi', { immediate: true });
      const dropdown = elements.get('manualCustomerDropdown');
      assert.equal(dropdown.hidden, false);
      assert.ok(dropdown.innerHTML.includes('Abhinaya Bandaru'));
      assert.ok(dropdown.innerHTML.includes('Phone: 9876543210'));
      assert.ok(dropdown.innerHTML.includes('Email: abhi@example.com'));
      assert.ok(dropdown.innerHTML.includes('Abhi Kumar'));
      assert.ok(dropdown.innerHTML.includes('Phone: 9876543211'));
      assert.ok(dropdown.innerHTML.includes('Email: abhi2@example.com'));

      // Select second customer and confirm all 6 fields populate
      adminJs.selectManualCustomer(adminJs.manualCustomerSearchResults[1]);
      assert.equal(adminJs.manualSelectedCustomerId, '507f1f77bcf86cd799439012');
      assert.equal(elements.get('manualCustomerId').value, '507f1f77bcf86cd799439012');
      assert.equal(elements.get('manualFirstName').value, 'Abhi');
      assert.equal(elements.get('manualLastName').value, 'Kumar');
      assert.equal(elements.get('manualPhone').value, '9876543211');
      assert.equal(elements.get('manualEmail').value, 'abhi2@example.com');
      assert.equal(elements.get('manualArea').value, 'Burnaby');
      assert.equal(elements.get('manualAddress').value, '202 Lougheed Hwy');
      assert.equal(elements.get('manualSelectedCustomerBanner').hidden, false);
      assert.equal(dropdown.hidden, true);

      // Clear selection resets customerId and all 6 fields
      adminJs.clearSelectedManualCustomer({ clearFields: true, focusFirstName: true, openDropdown: false });
      assert.equal(adminJs.manualSelectedCustomerId, '');
      assert.equal(elements.get('manualCustomerId').value, '');
      assert.equal(elements.get('manualFirstName').value, '');
      assert.equal(elements.get('manualLastName').value, '');
      assert.equal(elements.get('manualPhone').value, '');
      assert.equal(elements.get('manualEmail').value, '');
      assert.equal(elements.get('manualArea').value, '');
      assert.equal(elements.get('manualAddress').value, '');
      assert.equal(elements.get('manualSelectedCustomerBanner').hidden, true);

      // Fallback to /api/customers?search=... if /api/customers/search returns 404
      global.fetch = async (url) => {
        if (String(url).includes('/customers/search')) {
          return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ message: 'Customer not found' })
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            customers: [
              {
                _id: '507f1f77bcf86cd799439021',
                firstName: 'Mohan',
                lastName: 'Das',
                phone: '6045551122',
                email: 'mohan@example.com',
                area: 'Surrey',
                address: '99 Fraser Hwy'
              },
              {
                _id: '507f1f77bcf86cd799439022',
                firstName: 'Ravi',
                lastName: 'Malhotra',
                phone: '6045551133',
                email: 'ravi@example.com',
                area: 'Delta',
                address: '10 Scott Rd'
              }
            ]
          })
        };
      };
      await adminJs.searchManualCustomers('M', { immediate: true });
      assert.equal(dropdown.hidden, false);
      assert.ok(dropdown.innerHTML.includes('Mohan Das'));
      assert.ok(!dropdown.innerHTML.includes('Ravi Malhotra'), 'Fallback must still filter by firstName');

      // Empty, loading, and error dropdown states
      adminJs.renderManualCustomerDropdown({ status: 'loading', query: 'Zzz' });
      assert.ok(dropdown.innerHTML.includes('Searching customers...'));
      adminJs.renderManualCustomerDropdown({ status: 'results', customers: [], query: 'NonExistingXYZ' });
      assert.ok(dropdown.innerHTML.includes('No matching customers found'));
      adminJs.renderManualCustomerDropdown({ status: 'error', errorMessage: 'Network error' });
      assert.ok(dropdown.innerHTML.includes('Network error'));
    } finally {
      delete require.cache[adminModulePath];
      global.fetch = originalFetch;
      global.document = originalDocument;
      global.window = originalWindow;
      global.localStorage = originalLocalStorage;
    }
  });

  it('3. Order creation with selected existing customerId associates existing ID, updates edited details without duplicate or password reset', async () => {
    const nonce = Date.now();
    const origEmail = `protected.cust.${nonce}@example.com`;
    const secretPw = 'OriginalCustomerPw#99';

    const signupRes = await apiRequest('POST', '/api/customer-auth/signup', {
      body: {
        name: 'Deepa Nair',
        email: origEmail,
        phone: '604-555-3100',
        password: secretPw,
        address: '100 Old St'
      }
    });
    assert.equal(signupRes.status, 201);

    const existingBefore = await Customer.findOne({ email: origEmail }).select('+passwordHash');
    assert.ok(existingBefore);
    createdCustomerIds.push(existingBefore._id);
    const originalHash = existingBefore.passwordHash;
    assert.equal(existingBefore.mustChangePassword, false);

    // Create a DeliveryPlan so Subscription plan order works
    const plan = await DeliveryPlan.create({
      category: 'Full Meal',
      packageType: 'full',
      size: 'single',
      displayName: `Full Meal Single ${nonce}`,
      price: 180,
      active: true,
      items: { dal: 'small', curry: 'small', chapati: 4, rice: 1, curd: 'small' }
    });
    createdPlanIds.push(plan._id);

    // Admin selects existing customer and edits Area & Address before creating Delivery order
    const orderRes = await apiRequest('POST', '/api/orders/manual', {
      body: {
        customerId: String(existingBefore._id),
        firstName: 'Deepa',
        lastName: 'Nair',
        phone: '604-555-3100',
        email: origEmail,
        area: 'New Westminster',
        address: '555 Columbia St',
        fulfillment: 'delivery',
        amount: 180,
        pickupDate: futureVancouverDate(2),
        plans: [{ planId: String(plan._id), quantity: 1 }],
        items: []
      },
      token: adminToken
    });
    assert.equal(orderRes.status, 201);
    assert.ok(orderRes.body.order);
    createdOrderIds.push(orderRes.body.order._id);
    assert.equal(String(orderRes.body.order.customer._id), String(existingBefore._id));

    const matchingDocs = await Customer.find({ email: origEmail }).select('+passwordHash');
    assert.equal(matchingDocs.length, 1, 'No duplicate customer should exist');
    assert.equal(matchingDocs[0].area, 'New Westminster');
    assert.equal(matchingDocs[0].address, '555 Columbia St');
    assert.equal(matchingDocs[0].passwordHash, originalHash, 'Password hash must remain unchanged');
    assert.equal(matchingDocs[0].mustChangePassword, false, 'mustChangePassword must remain false');

    // Original password still works; hello@123 is rejected
    const origLogin = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: origEmail, password: secretPw }
    });
    assert.equal(origLogin.status, 200);
    assert.equal(origLogin.body.customer.mustChangePassword, false);

    const defaultLogin = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: origEmail, password: 'hello@123' }
    });
    assert.equal(defaultLogin.status, 401);
  });

  it('4. Pickup order with selected existing customerId and new customer manual entry both work cleanly', async () => {
    const nonce = Date.now();
    const product = await Product.create({
      name: `Mango Pickle ${nonce}`,
      category: 'Pickles',
      price: 12.5,
      stock: 10,
      description: 'Homemade pickle',
      active: true
    });
    createdProductIds.push(product._id);

    // A) New customer via Pickup Create Order -> hashed hello@123 + mustChangePassword: true
    const newPickupEmail = `pickup.new.${nonce}@example.com`;
    const pickupNewRes = await apiRequest('POST', '/api/orders/manual', {
      body: {
        firstName: 'Suresh',
        lastName: 'Rao',
        phone: '604-555-4411',
        email: newPickupEmail,
        area: 'Coquitlam',
        address: '88 Austin Ave',
        fulfillment: 'pickup',
        amount: 25,
        pickupDate: futureVancouverDate(1),
        plans: [],
        items: [{ productId: String(product._id), productName: product.name, fulfillment: 'pickup', priceAtPurchase: 12.5, quantity: 2 }]
      },
      token: adminToken
    });
    assert.equal(pickupNewRes.status, 201);
    createdOrderIds.push(pickupNewRes.body.order._id);

    const savedPickupCust = await Customer.findOne({ email: newPickupEmail }).select('+passwordHash');
    assert.ok(savedPickupCust);
    createdCustomerIds.push(savedPickupCust._id);
    assert.equal(savedPickupCust.area, 'Coquitlam');
    assert.equal(savedPickupCust.mustChangePassword, true);
    assert.notEqual(savedPickupCust.passwordHash, 'hello@123');
    assert.ok(bcrypt.compareSync('hello@123', savedPickupCust.passwordHash));

    // Log in with hello@123 -> prompted to change password
    const loginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: newPickupEmail, password: 'hello@123' }
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.customer.mustChangePassword, true);

    const changeRes = await apiRequest('POST', '/api/customer-auth/change-password', {
      body: {
        currentPassword: 'hello@123',
        newPassword: 'SureshNewPassword#1',
        confirmPassword: 'SureshNewPassword#1'
      },
      token: loginRes.body.token
    });
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.body.customer.mustChangePassword, false);

    // B) Reorder for that same existing customer using customerId (Pickup mode with empty address doesn't wipe stored address & doesn't reset password)
    const pickupExistingRes = await apiRequest('POST', '/api/orders/manual', {
      body: {
        customerId: String(savedPickupCust._id),
        firstName: 'Suresh',
        lastName: 'Rao',
        phone: '604-555-4411',
        email: newPickupEmail,
        area: 'Coquitlam',
        address: '',
        fulfillment: 'pickup',
        amount: 12.5,
        pickupDate: futureVancouverDate(1),
        plans: [],
        items: [{ productId: String(product._id), productName: product.name, fulfillment: 'pickup', priceAtPurchase: 12.5, quantity: 1 }]
      },
      token: adminToken
    });
    assert.equal(pickupExistingRes.status, 201);
    createdOrderIds.push(pickupExistingRes.body.order._id);

    const reloadedCust = await Customer.findById(savedPickupCust._id).select('+passwordHash');
    assert.equal(reloadedCust.address, '88 Austin Ave', 'Hidden pickup address must not clear saved customer address');
    assert.equal(reloadedCust.mustChangePassword, false, 'mustChangePassword must remain false');
    assert.ok(bcrypt.compareSync('SureshNewPassword#1', reloadedCust.passwordHash), 'Existing updated password must stay intact');

    // C) Admin -> Customers -> Add Customer also assigns hello@123
    const addCustEmail = `addcust.consistent.${nonce}@example.com`;
    const addCustRes = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'Meena Devi',
        email: addCustEmail,
        phone: '604-555-7722',
        area: 'Delta',
        address: '72 Scott Rd'
      },
      token: adminToken
    });
    assert.equal(addCustRes.status, 201);
    createdCustomerIds.push(addCustRes.body.customer._id);
    assert.equal(addCustRes.body.temporaryPassword, 'hello@123');
    const addedDoc = await Customer.findOne({ email: addCustEmail }).select('+passwordHash');
    assert.equal(addedDoc.mustChangePassword, true);
    assert.ok(bcrypt.compareSync('hello@123', addedDoc.passwordHash));
  });
});
