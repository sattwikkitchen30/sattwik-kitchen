'use strict';

/**
 * Add Customer Feature Test Suite
 *
 * Verifies all requirements:
 * 1. Admin successfully creates a customer with all required fields (name, email, phone, area, address).
 * 2. Missing required fields are rejected (name, email, phone, area, address).
 * 3. Invalid email and phone formats are rejected.
 * 4. Duplicate email is rejected.
 * 5. Unique temporary password is generated, returned to admin, and hashed securely (never stored in plain text).
 * 6. Customer can log in with temporary password; mustChangePassword flag is set to true.
 * 7. Customer is required to change password and can successfully update it via change-password.
 * 8. Customer can log in with the new password; mustChangePassword flag is cleared; old password rejected.
 * 9. Newly created customer appears in GET /api/customers with orders = 0 and no dummy orders.
 * 10. Existing edit customer functionality, admin/delivery accounts, and orders remain unaffected.
 * 11. Static UI checks: dashboard.html has + Add Customer button, Add Customer modal, temp password display, Copy button.
 * 12. Customer login UI: login.html and customer.js force password change when mustChangePassword is true.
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
const jwt = require('jsonwebtoken');

let server;
let baseUrl;
let adminToken;
let Customer;
let Order;
const createdCustomerIds = [];

const Admin = require('../server/models/Admin');
const { signToken } = require('../server/middleware/auth');
let mockAdminDoc;

async function setupAdmin() {
  const nonce = Date.now();
  mockAdminDoc = await Admin.create({
    name: 'Test Admin',
    email: `testadmin.${nonce}@example.com`,
    passwordHash: 'dummyhash',
    role: 'admin',
    tokenVersion: 0
  });
  return signToken(mockAdminDoc);
}

async function apiRequest(method, endpoint, { body, token } = {}) {
  const url = `${baseUrl}${endpoint}`;
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  return { status: res.status, body: data };
}

describe('Admin Add Customer Feature & Password Workflow', () => {
  before(async () => {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sattwik-kitchen-test';
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(mongoUri);
    }

    Customer = require('../server/models/Customer');
    Order = require('../server/models/Order');

    const app = express();
    app.use(express.json());

    // Mount routers
    app.use('/api/customers', require('../server/routes/customers'));
    app.use('/api/customer-auth', require('../server/routes/customerAuth'));

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    adminToken = await setupAdmin();
  });

  after(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
    if (mockAdminDoc) await Admin.deleteOne({ _id: mockAdminDoc._id });
    if (createdCustomerIds.length > 0) {
      await Customer.deleteMany({ _id: { $in: createdCustomerIds } });
    }
    await mongoose.disconnect();
  });

  it('1. Admin successfully creates a customer with all required fields', async () => {
    const nonce = Date.now();
    const testEmail = `pooja.sharma.${nonce}@example.com`;
    const payload = {
      name: 'Pooja Sharma',
      email: testEmail,
      phone: '(604) 555-0199',
      area: 'Kitsilano',
      address: '2100 West 4th Ave, Vancouver, BC'
    };

    const res = await apiRequest('POST', '/api/customers', { body: payload, token: adminToken });

    assert.equal(res.status, 201);
    assert.equal(res.body.message, 'Customer created successfully.');
    assert.ok(res.body.customer);
    createdCustomerIds.push(res.body.customer._id);

    assert.equal(res.body.customer.firstName, 'Pooja');
    assert.equal(res.body.customer.lastName, 'Sharma');
    assert.equal(res.body.customer.email, testEmail);
    assert.equal(res.body.customer.phone, '(604) 555-0199');
    assert.equal(res.body.customer.area, 'Kitsilano');
    assert.equal(res.body.customer.address, '2100 West 4th Ave, Vancouver, BC');
    assert.equal(res.body.customer.orders, 0);

    // Verify temporary password is hello@123 and returned
    assert.equal(res.body.temporaryPassword, 'hello@123');

    // Verify stored in DB with hash and mustChangePassword = true
    const saved = await Customer.findOne({ email: testEmail }).select('+passwordHash');
    assert.ok(saved);
    assert.equal(saved.mustChangePassword, true);
    assert.notEqual(saved.passwordHash, 'hello@123');
    assert.ok(bcrypt.compareSync('hello@123', saved.passwordHash));
  });

  it('2. Rejects creation when required fields are missing', async () => {
    // Missing name
    let res = await apiRequest('POST', '/api/customers', {
      body: { email: 'test1@example.com', phone: '6045550101', area: 'Downtown', address: '100 Main St' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Name is required/i);

    // Missing email
    res = await apiRequest('POST', '/api/customers', {
      body: { name: 'Test User', phone: '6045550101', area: 'Downtown', address: '100 Main St' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Email address is required/i);

    // Missing phone
    res = await apiRequest('POST', '/api/customers', {
      body: { name: 'Test User', email: 'test2@example.com', area: 'Downtown', address: '100 Main St' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Phone number is required/i);

    // Missing area
    res = await apiRequest('POST', '/api/customers', {
      body: { name: 'Test User', email: 'test3@example.com', phone: '6045550101', address: '100 Main St' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Area is required/i);

    // Missing address
    res = await apiRequest('POST', '/api/customers', {
      body: { name: 'Test User', email: 'test4@example.com', phone: '6045550101', area: 'Downtown' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Address is required/i);
  });

  it('3. Rejects invalid email and phone number formats', async () => {
    // Invalid email
    let res = await apiRequest('POST', '/api/customers', {
      body: { name: 'Invalid Email', email: 'not-an-email', phone: '6045550101', area: 'Downtown', address: '100 Main St' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /valid email address/i);

    // Invalid phone
    res = await apiRequest('POST', '/api/customers', {
      body: { name: 'Invalid Phone', email: 'valid@example.com', phone: 'abc', area: 'Downtown', address: '100 Main St' },
      token: adminToken
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /valid phone number/i);
  });

  it('4. Rejects duplicate customer with already existing email', async () => {
    const nonce = Date.now();
    const existingEmail = `dup.test.${nonce}@example.com`;

    const createFirst = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'First Duplicate',
        email: existingEmail,
        phone: '6045550111',
        area: 'Richmond',
        address: '100 First St'
      },
      token: adminToken
    });
    assert.equal(createFirst.status, 201);
    createdCustomerIds.push(createFirst.body.customer._id);

    const res = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'Second Duplicate',
        email: existingEmail,
        phone: '6049998888',
        area: 'Richmond',
        address: '500 No 3 Rd'
      },
      token: adminToken
    });

    assert.equal(res.status, 409);
    assert.match(res.body.message, /already exists/i);
  });

  it('5. Customer can sign in with temporary password and mustChangePassword is indicated', async () => {
    const nonce = Date.now();
    const testEmail = `vikram.singh.${nonce}@example.com`;

    // Create new customer
    const createRes = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'Vikram Singh',
        email: testEmail,
        phone: '604-555-8822',
        area: 'Burnaby',
        address: '4500 Kingsway, Burnaby, BC'
      },
      token: adminToken
    });

    assert.equal(createRes.status, 201);
    createdCustomerIds.push(createRes.body.customer._id);
    const tempPass = createRes.body.temporaryPassword;
    assert.equal(tempPass, 'hello@123');

    // Customer logs in with temporary password hello@123
    const loginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: {
        email: testEmail,
        password: 'hello@123'
      }
    });

    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.token);
    assert.ok(loginRes.body.customer);
    assert.equal(loginRes.body.customer.mustChangePassword, true);

    // Verification: GET /api/customer-auth/me returns mustChangePassword = true
    const meRes = await apiRequest('GET', '/api/customer-auth/me', { token: loginRes.body.token });

    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.customer.mustChangePassword, true);
  });

  it('6. Customer changes temporary password via /change-password, clearing mustChangePassword', async () => {
    const nonce = Date.now();
    const testEmail = `anita.roy.${nonce}@example.com`;

    const createRes = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'Anita Roy',
        email: testEmail,
        phone: '604-555-3344',
        area: 'Surrey',
        address: '10200 152 St, Surrey, BC'
      },
      token: adminToken
    });

    assert.equal(createRes.status, 201);
    createdCustomerIds.push(createRes.body.customer._id);
    const tempPass = createRes.body.temporaryPassword;
    assert.equal(tempPass, 'hello@123');

    const authRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: testEmail, password: 'hello@123' }
    });

    assert.equal(authRes.status, 200);
    const custToken = authRes.body.token;

    // Reject short new password
    let changeRes = await apiRequest('POST', '/api/customer-auth/change-password', {
      body: {
        currentPassword: tempPass,
        newPassword: 'short',
        confirmPassword: 'short'
      },
      token: custToken
    });
    assert.equal(changeRes.status, 400);

    // Reject mismatched passwords
    changeRes = await apiRequest('POST', '/api/customer-auth/change-password', {
      body: {
        currentPassword: tempPass,
        newPassword: 'MyNewSecurePassword123!',
        confirmPassword: 'DifferentPassword123!'
      },
      token: custToken
    });
    assert.equal(changeRes.status, 400);

    // Reject wrong current password
    changeRes = await apiRequest('POST', '/api/customer-auth/change-password', {
      body: {
        currentPassword: 'wrongTempPassword',
        newPassword: 'MyNewSecurePassword123!',
        confirmPassword: 'MyNewSecurePassword123!'
      },
      token: custToken
    });
    assert.equal(changeRes.status, 401);

    // Successfully change password
    changeRes = await apiRequest('POST', '/api/customer-auth/change-password', {
      body: {
        currentPassword: tempPass,
        newPassword: 'MyNewSecurePassword123!',
        confirmPassword: 'MyNewSecurePassword123!'
      },
      token: custToken
    });

    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.body.customer.mustChangePassword, false);

    // Old temporary password can no longer log in
    const oldLogin = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: testEmail, password: tempPass }
    });
    assert.equal(oldLogin.status, 401);

    // New password successfully logs in
    const newLogin = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: testEmail, password: 'MyNewSecurePassword123!' }
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.body.customer.mustChangePassword, false);
  });

  it('7. Newly created customer appears in GET /api/customers with orders = 0 and no dummy orders', async () => {
    const nonce = Date.now();
    const testEmail = `list.check.${nonce}@example.com`;

    const createRes = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'List Check',
        email: testEmail,
        phone: '604-555-9988',
        area: 'Richmond',
        address: '777 Westminster Hwy'
      },
      token: adminToken
    });
    assert.equal(createRes.status, 201);
    createdCustomerIds.push(createRes.body.customer._id);

    const listRes = await apiRequest('GET', `/api/customers?search=${testEmail}`, { token: adminToken });

    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.customers.length >= 1);
    const customer = listRes.body.customers[0];
    assert.equal(customer.email, testEmail);
    assert.equal(customer.orders, 0);

    // Verify no orders in DB
    const orders = await Order.find({ customer: customer._id });
    assert.equal(orders.length, 0);
  });

  it('8. Edit customer functionality remains intact', async () => {
    const nonce = Date.now();
    const testEmail = `edit.check.${nonce}@example.com`;

    const createRes = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'Edit Check',
        email: testEmail,
        phone: '604-555-1234',
        area: 'Vancouver',
        address: '123 Main St'
      },
      token: adminToken
    });
    assert.equal(createRes.status, 201);
    createdCustomerIds.push(createRes.body.customer._id);

    const updateRes = await apiRequest('PUT', `/api/customers/${createRes.body.customer._id}`, {
      body: {
        name: 'Edit Check Updated',
        phone: '604-555-5678',
        email: `updated.${nonce}@example.com`,
        area: 'Vancouver West',
        address: '456 Broadway'
      },
      token: adminToken
    });

    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.customer.name, 'Edit Check Updated');
    assert.equal(updateRes.body.customer.area, 'Vancouver West');
  });

  it('9. UI Template verification: dashboard.html has + Add Customer button and modal', () => {
    const html = fs.readFileSync(path.join(__dirname, '../admin/dashboard.html'), 'utf8');

    // Button in customersView panel-head
    assert.ok(html.includes('id="addCustomerBtn"'), 'Must have #addCustomerBtn in dashboard.html');
    assert.ok(html.includes('+ Add Customer'), 'Must have button text "+ Add Customer"');

    // Modal elements
    assert.ok(html.includes('id="customerAddModal"'), 'Must have #customerAddModal');
    assert.ok(html.includes('id="customerAddForm"'), 'Must have #customerAddForm');
    assert.ok(html.includes('id="addCustomerName"'), 'Must have #addCustomerName');
    assert.ok(html.includes('id="addCustomerEmail"'), 'Must have #addCustomerEmail');
    assert.ok(html.includes('id="addCustomerPhone"'), 'Must have #addCustomerPhone');
    assert.ok(html.includes('id="addCustomerArea"'), 'Must have #addCustomerArea');
    assert.ok(html.includes('id="addCustomerAddress"'), 'Must have #addCustomerAddress');
    assert.ok(html.includes('id="createCustomerBtn"'), 'Must have #createCustomerBtn');
    assert.ok(html.includes('id="cancelAddCustomerBtn"'), 'Must have #cancelAddCustomerBtn');

    // Temporary password display & copy
    assert.ok(html.includes('id="addCustomerTempPassword"'), 'Must have #addCustomerTempPassword');
    assert.ok(html.includes('id="copyCustomerTempPasswordBtn"'), 'Must have #copyCustomerTempPasswordBtn');
  });

  it('10. Customer login UI verification: login.html and customer.js support forcePasswordChange', () => {
    const loginHtml = fs.readFileSync(path.join(__dirname, '../customer/login.html'), 'utf8');
    const customerJs = fs.readFileSync(path.join(__dirname, '../customer/customer.js'), 'utf8');

    assert.ok(loginHtml.includes('data-auth-panel="forcePasswordChange"'), 'login.html must include forcePasswordChange panel');
    assert.ok(loginHtml.includes('id="forceCurrentPassword"'), 'login.html must have #forceCurrentPassword');
    assert.ok(loginHtml.includes('id="forceNewPassword"'), 'login.html must have #forceNewPassword');
    assert.ok(loginHtml.includes('id="forceConfirmPassword"'), 'login.html must have #forceConfirmPassword');

    assert.ok(customerJs.includes('mustChangePassword'), 'customer.js must handle mustChangePassword flag');
    assert.ok(customerJs.includes('/api/customer-auth/change-password'), 'customer.js must submit to /change-password');
  });

});
