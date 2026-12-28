'use strict';

/**
 * Existing Customer Default Password Migration & Mandatory First-Login Enforcement Test Suite
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const assert = require('node:assert/strict');
const { describe, it, before, after, afterEach } = require('node:test');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const Admin = require('../server/models/Admin');
const DeliveryMember = require('../server/models/DeliveryMember');
const Customer = require('../server/models/Customer');
const Order = require('../server/models/Order');
const TiffinSubscription = require('../server/models/TiffinSubscription');
const MigrationState = require('../server/models/MigrationState');
const { signToken } = require('../server/middleware/auth');
const { signCustomerToken } = require('../server/middleware/customerAuth');
const { wrapRouter } = require('../server/utils/asyncRoutes');
const {
  MIGRATION_KEY,
  MIGRATION_DEFAULT_PASSWORD,
  sanitizeMongoUri,
  isLocalMongoUri,
  runDryRun,
  executeOneTimePasswordReset,
  restoreCustomerBackup,
  verifyMigrationCompletion
} = require('../server/utils/resetCustomerPasswordsMigration');
const { resolveMigrationConnection } = require('../server/scripts/resetExistingCustomerPasswords');

let server;
let baseUrl;
let adminToken;
let tempBackupDir;
let isolatedTestUri;
const createdAdminIds = [];
const createdDeliveryMemberIds = [];
const createdCustomerIds = [];
const createdOrderIds = [];
const createdSubIds = [];

function getIsolatedTestMongoUri() {
  const baseUri = process.env.TEST_MONGO_URI || process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sattwik-kitchen-test';
  const parsed = new URL(baseUri);
  parsed.pathname = '/sattwik-kitchen-migration-spec-test';
  return parsed.toString();
}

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

describe('One-Time Customer Password Migration & First-Login Enforcement', () => {
  before(async () => {
    isolatedTestUri = getIsolatedTestMongoUri();
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
    await mongoose.connect(isolatedTestUri);
    // Start with a clean ephemeral test database so local customer records are never touched
    await mongoose.connection.dropDatabase();

    tempBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sattwik-migration-test-'));

    const app = express();
    app.use(express.json());
    app.use('/api/auth', wrapRouter(require('../server/routes/auth')));
    app.use('/api/delivery-auth', wrapRouter(require('../server/routes/deliveryAuth')));
    app.use('/api/customer-auth', wrapRouter(require('../server/routes/customerAuth')));
    app.use('/api/customer-orders', wrapRouter(require('../server/routes/customerOrders')));
    app.use('/api/customers', wrapRouter(require('../server/routes/customers')));
    app.use('/api/orders', wrapRouter(require('../server/routes/orders')));

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const nonce = Date.now();
    const adminDoc = await Admin.create({
      name: 'Migration Test Admin',
      email: `mig.admin.${nonce}@example.com`,
      passwordHash: bcrypt.hashSync('AdminSecret#123', 10),
      role: 'admin',
      tokenVersion: 0
    });
    createdAdminIds.push(adminDoc._id);
    adminToken = signToken(adminDoc);
  });

  afterEach(async () => {
    await MigrationState.deleteMany({ key: MIGRATION_KEY });
  });

  after(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
    await MigrationState.deleteMany({ key: MIGRATION_KEY });
    if (createdSubIds.length) await TiffinSubscription.deleteMany({ _id: { $in: createdSubIds } });
    if (createdOrderIds.length) await Order.deleteMany({ _id: { $in: createdOrderIds } });
    if (createdCustomerIds.length) await Customer.deleteMany({ _id: { $in: createdCustomerIds } });
    if (createdDeliveryMemberIds.length) await DeliveryMember.deleteMany({ _id: { $in: createdDeliveryMemberIds } });
    if (createdAdminIds.length) await Admin.deleteMany({ _id: { $in: createdAdminIds } });
    if (tempBackupDir && fs.existsSync(tempBackupDir)) {
      fs.rmSync(tempBackupDir, { recursive: true, force: true });
    }
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === 'sattwik-kitchen-migration-spec-test') {
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  });

  it('1. sanitizeMongoUri hides credentials, --production rejects local URIs, and server startup does not auto-reset passwords', () => {
    assert.equal(MIGRATION_DEFAULT_PASSWORD, 'Hello@123');
    assert.equal(
      sanitizeMongoUri('mongodb+srv://dbuser:SuperSecret99@cluster0.example.mongodb.net/sattwik?retryWrites=true'),
      'mongodb+srv://***:***@cluster0.example.mongodb.net/sattwik'
    );
    assert.equal(isLocalMongoUri('mongodb://127.0.0.1:27017/sattwik-kitchen-test'), true);
    assert.equal(isLocalMongoUri('mongodb+srv://dbuser:SuperSecret99@cluster0.example.mongodb.net/sattwik-kitchen'), false);

    const prevProdUri = process.env.PRODUCTION_MONGO_URI;
    const prevMongoUri = process.env.MONGO_URI;
    try {
      delete process.env.PRODUCTION_MONGO_URI;
      process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/sattwik-kitchen-test';
      assert.throws(() => resolveMigrationConnection({ production: true }), /Refusing --production/);

      process.env.PRODUCTION_MONGO_URI = 'mongodb+srv://dbuser:SuperSecret99@cluster0.example.mongodb.net/sattwik-kitchen';
      assert.equal(
        resolveMigrationConnection({ production: true }),
        'mongodb+srv://dbuser:SuperSecret99@cluster0.example.mongodb.net/sattwik-kitchen'
      );
    } finally {
      if (prevProdUri === undefined) delete process.env.PRODUCTION_MONGO_URI;
      else process.env.PRODUCTION_MONGO_URI = prevProdUri;
      if (prevMongoUri === undefined) delete process.env.MONGO_URI;
      else process.env.MONGO_URI = prevMongoUri;
    }

    const serverJs = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');
    const dbJs = fs.readFileSync(path.join(__dirname, '../server/config/db.js'), 'utf8');
    assert.ok(!serverJs.includes('resetCustomerPasswordsMigration'));
    assert.ok(!dbJs.includes('resetCustomerPasswordsMigration'));
  });

  it('2. Dry-run reads counts cleanly without modifying any accounts', async () => {
    const nonce = Date.now();
    const oldHash = bcrypt.hashSync('LegacyPass#123', 10);
    const cust = await Customer.create({
      firstName: 'Dry',
      lastName: 'Run',
      phone: '6045550101',
      email: `dryrun.${nonce}@example.com`,
      area: 'Burnaby',
      address: '100 Burnaby Way',
      passwordHash: oldHash,
      mustChangePassword: false,
      tokenVersion: 0
    });
    createdCustomerIds.push(cust._id);

    const alreadyDefaultCust = await Customer.create({
      firstName: 'Already',
      lastName: 'Forced',
      phone: '6045550102',
      email: `already.forced.${nonce}@example.com`,
      area: 'Surrey',
      address: '200 Surrey St',
      passwordHash: bcrypt.hashSync('Hello@123', 4),
      mustChangePassword: true,
      tokenVersion: 0
    });
    const lowercaseHelloCust = await Customer.create({
      firstName: 'Lowercase',
      lastName: 'Hello',
      phone: '6045550104',
      email: `lowercase.hello.${nonce}@example.com`,
      area: 'Richmond',
      address: '400 No 3 Rd',
      passwordHash: bcrypt.hashSync('hello@123', 4),
      mustChangePassword: true,
      tokenVersion: 0
    });
    const missingPwCust = await Customer.create({
      firstName: 'Missing',
      lastName: 'Hash',
      phone: '6045550103',
      email: `missing.hash.${nonce}@example.com`,
      area: 'Delta',
      address: '300 Delta St',
      passwordHash: '',
      mustChangePassword: false,
      tokenVersion: 0
    });
    createdCustomerIds.push(alreadyDefaultCust._id, lowercaseHelloCust._id, missingPwCust._id);

    const summary = await runDryRun({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      AdminModel: Admin,
      DeliveryMemberModel: DeliveryMember,
      targetDatabase: 'mongodb://127.0.0.1:27017/sattwik-kitchen-test'
    });

    assert.equal(summary.dryRun, true);
    assert.equal(summary.migrationStatus, 'not_started');
    assert.ok(summary.totalCustomers >= 3);
    assert.equal(summary.protectedAccounts.willBeModified, 0);

    // Mutually exclusive breakdown must sum strictly to totalCustomers
    const b = summary.breakdown;
    const sum = b.missingPasswordHash + b.legacyPasswordReset + b.needsFlagOnly + b.alreadyDefaultAndForced + b.alreadyChangedPostMigration;
    assert.equal(sum, summary.totalCustomers, 'Mutually exclusive breakdown sum must equal totalCustomers');
    assert.equal(summary.verification.categoriesMutuallyExclusive, true);
    assert.equal(summary.verification.breakdownMatchesTotal, true);
    assert.equal(summary.verification.accountsToResetMatchesUniqueIds, true);
    assert.equal(summary.customers.length, summary.totalCustomers);

    // Per-customer entries include email, customerId, classification, willBeModified, and NO secrets
    const legacyEntry = summary.customers.find((c) => c.customerId === String(cust._id));
    assert.equal(legacyEntry.classification, 'legacy_password_reset');
    assert.equal(legacyEntry.willBeModified, true);
    assert.equal(legacyEntry.passwordHash, undefined);

    const missingEntry = summary.customers.find((c) => c.customerId === String(missingPwCust._id));
    assert.equal(missingEntry.classification, 'missing_password_hash');
    assert.equal(missingEntry.willBeModified, true);

    const forcedEntry = summary.customers.find((c) => c.customerId === String(alreadyDefaultCust._id));
    assert.equal(forcedEntry.classification, 'already_default_and_forced');
    assert.equal(forcedEntry.willBeModified, false);

    // Lowercase hello@123 must still be flagged for reset to uppercase Hello@123
    const lowercaseEntry = summary.customers.find((c) => c.customerId === String(lowercaseHelloCust._id));
    assert.equal(lowercaseEntry.classification, 'legacy_password_reset');
    assert.equal(lowercaseEntry.willBeModified, true);

    const afterDryRun = await Customer.findById(cust._id).select('+passwordHash').lean();
    assert.equal(afterDryRun.passwordHash, oldHash);
    assert.equal(afterDryRun.mustChangePassword, false);
  });

  it('3. Migration resets all existing customers to hello@123, enforces password change, protects orders/admins/delivery, and stays idempotent', async () => {
    const nonce = Date.now();
    const oldCustomerPw = 'CustomerOriginal#2026';
    const existingCustomer = await Customer.create({
      firstName: 'Sita',
      lastName: 'Ram',
      phone: '6045552211',
      email: `sita.${nonce}@example.com`,
      area: 'Surrey',
      address: '456 King George Blvd',
      passwordHash: bcrypt.hashSync(oldCustomerPw, 10),
      mustChangePassword: false,
      tokenVersion: 2
    });
    const legacyNoPwCustomer = await Customer.create({
      firstName: 'Legacy',
      lastName: 'NoPw',
      phone: '6045552212',
      email: `legacy.nopw.${nonce}@example.com`,
      area: 'Delta',
      address: '789 Scott Rd',
      passwordHash: '',
      mustChangePassword: false,
      tokenVersion: 0
    });
    createdCustomerIds.push(existingCustomer._id, legacyNoPwCustomer._id);

    const superAdmin = await Admin.create({
      name: 'Super Admin Check',
      email: `mig.superadmin.${nonce}@example.com`,
      passwordHash: bcrypt.hashSync('SuperAdminPw#99', 10),
      role: 'superadmin',
      tokenVersion: 0
    });
    createdAdminIds.push(superAdmin._id);

    const deliveryMember = await DeliveryMember.create({
      name: 'Delivery Member Check',
      email: `mig.delivery.${nonce}@example.com`,
      phone: '6045553300',
      passwordHash: bcrypt.hashSync('DeliveryPw#99', 10),
      active: true,
      tokenVersion: 0
    });
    createdDeliveryMemberIds.push(deliveryMember._id);

    const order = await Order.create({
      orderId: `MIG-${nonce}`,
      customer: existingCustomer._id,
      customerId: existingCustomer._id,
      customerSnapshot: {
        firstName: existingCustomer.firstName,
        lastName: existingCustomer.lastName,
        phone: existingCustomer.phone,
        email: existingCustomer.email,
        area: existingCustomer.area,
        address: existingCustomer.address
      },
      items: [{ productName: 'Mango Pickle', fulfillment: 'pickup', priceAtPurchase: 12, quantity: 1, subtotal: 12 }],
      payments: [{ amount: 5, paymentDate: new Date(), method: 'Cash', fulfillment: 'pickup' }],
      totalAmount: 12,
      fulfillment: 'pickup',
      type: 'product',
      status: 'ACCEPTED'
    });
    createdOrderIds.push(order._id);

    const sub = await TiffinSubscription.create({
      customerId: existingCustomer._id,
      orderId: order._id,
      packageType: 'full',
      size: 'single',
      quantity: 1,
      startDate: new Date(),
      endDate: new Date(Date.now() + 28 * 86400000),
      status: 'ACTIVE'
    });
    createdSubIds.push(sub._id);

    // Pre-migration session token
    const preResetToken = signCustomerToken(existingCustomer);

    // Execute one-time migration
    const result = await executeOneTimePasswordReset({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupDir: tempBackupDir,
      dbName: mongoose.connection.name,
      targetDatabase: 'mongodb://127.0.0.1:27017/sattwik-kitchen-test'
    });

    assert.equal(result.alreadyCompleted, false);
    assert.ok(result.totalResetCount >= 2);
    assert.ok(fs.existsSync(result.backupFile));

    // Post-apply verification confirms every customer matches Hello@123 + mustChangePassword: true
    const verification = await verifyMigrationCompletion({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      AdminModel: Admin,
      DeliveryMemberModel: DeliveryMember,
      dbName: mongoose.connection.name,
      targetDatabase: isolatedTestUri
    });
    assert.equal(verification.verified, true);
    assert.equal(verification.failedCount, 0);

    // Pre-reset token invalidated because tokenVersion bumped
    const staleOrdersRes = await apiRequest('GET', '/api/customer-orders', { token: preResetToken });
    assert.equal(staleOrdersRes.status, 401);

    // Old password and wrong-case lowercase 'hello@123' rejected
    const oldLoginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: existingCustomer.email, password: oldCustomerPw }
    });
    assert.equal(oldLoginRes.status, 401);

    const wrongCaseLoginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: existingCustomer.email, password: 'hello@123' }
    });
    assert.equal(wrongCaseLoginRes.status, 401);

    // Case-sensitive default password Hello@123 logs in both previously-registered & legacy no-pw customer
    const loginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: existingCustomer.email, password: 'Hello@123' }
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.customer.mustChangePassword, true);

    const legacyLoginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: legacyNoPwCustomer.email, password: 'Hello@123' }
    });
    assert.equal(legacyLoginRes.status, 200);
    assert.equal(legacyLoginRes.body.customer.mustChangePassword, true);

    // Bypass check: cannot access customer dashboard orders, checkout, or profile edit before changing password
    const blockedOrders = await apiRequest('GET', '/api/customer-orders', { token: loginRes.body.token });
    assert.equal(blockedOrders.status, 403);
    assert.equal(blockedOrders.body.code, 'PASSWORD_CHANGE_REQUIRED');

    const blockedProfile = await apiRequest('PUT', '/api/customer-auth/profile', {
      body: { firstName: 'Hack', lastName: 'Bypass', email: existingCustomer.email, phone: '6045552211' },
      token: loginRes.body.token
    });
    assert.equal(blockedProfile.status, 403);
    assert.equal(blockedProfile.body.code, 'PASSWORD_CHANGE_REQUIRED');

    const blockedCreateOrder = await apiRequest('POST', '/api/orders', {
      body: { totalAmount: 10, items: [] },
      token: loginRes.body.token
    });
    assert.equal(blockedCreateOrder.status, 403);
    assert.equal(blockedCreateOrder.body.code, 'PASSWORD_CHANGE_REQUIRED');

    // Static check on frontend redirect guards
    const customerOrdersJs = fs.readFileSync(path.join(__dirname, '../customer/customer-orders.js'), 'utf8');
    const customerJs = fs.readFileSync(path.join(__dirname, '../customer/customer.js'), 'utf8');
    const publicScriptJs = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');
    assert.ok(customerOrdersJs.includes('PASSWORD_CHANGE_REQUIRED'));
    assert.ok(customerOrdersJs.includes('forcePasswordChange=1'));
    assert.ok(customerJs.includes('restorePendingForcePasswordChange'));
    assert.ok(publicScriptJs.includes('PASSWORD_CHANGE_REQUIRED'));

    // Customer completes forced password change
    const newPersonalPw = 'SitaPersonalNew#2026';
    const changeRes = await apiRequest('POST', '/api/customer-auth/change-password', {
      body: {
        currentPassword: 'Hello@123',
        newPassword: newPersonalPw,
        confirmPassword: newPersonalPw
      },
      token: loginRes.body.token
    });
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.body.customer.mustChangePassword, false);

    // Can now log in with new password and access orders dashboard with historical data intact
    const newLoginRes = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: existingCustomer.email, password: newPersonalPw }
    });
    assert.equal(newLoginRes.status, 200);
    assert.equal(newLoginRes.body.customer.mustChangePassword, false);

    const unlockedOrdersRes = await apiRequest('GET', '/api/customer-orders', { token: newLoginRes.body.token });
    assert.equal(unlockedOrdersRes.status, 200);
    assert.equal(unlockedOrdersRes.body.orders.length, 1);
    assert.equal(unlockedOrdersRes.body.orders[0].totalAmount, 12);
    assert.equal(unlockedOrdersRes.body.orders[0].payments.length, 1);

    // Re-running migration after completion is a safe no-op and does NOT overwrite Sita's new password!
    const secondRun = await executeOneTimePasswordReset({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupDir: tempBackupDir,
      dbName: mongoose.connection.name,
      targetDatabase: 'mongodb://127.0.0.1:27017/sattwik-kitchen-test'
    });
    assert.equal(secondRun.alreadyCompleted, true);
    assert.equal(secondRun.skipped, true);
    assert.equal(secondRun.resetCount, 0);

    const postRestartLogin = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: existingCustomer.email, password: newPersonalPw }
    });
    assert.equal(postRestartLogin.status, 200);

    // Customer profile fields & Admin/Superadmin/DeliveryMember credentials remained untouched
    const reloadedCustomer = await Customer.findById(existingCustomer._id).lean();
    assert.equal(reloadedCustomer.firstName, 'Sita');
    assert.equal(reloadedCustomer.area, 'Surrey');
    assert.equal(reloadedCustomer.address, '456 King George Blvd');

    const superLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: superAdmin.email, password: 'SuperAdminPw#99' }
    });
    assert.equal(superLogin.status, 200);

    const delivLogin = await apiRequest('POST', '/api/delivery-auth/login', {
      body: { email: deliveryMember.email, password: 'DeliveryPw#99' }
    });
    assert.equal(delivLogin.status, 200);
  });

  it('4. Interrupted migration resumes cleanly from checkpoint and restoreCustomerBackup recovers pre-migration state', async () => {
    const nonce = Date.now();
    const origPw1 = 'ResumeOne#2026';
    const origPw2 = 'ResumeTwo#2026';
    const c1 = await Customer.create({
      firstName: 'ResumeOne',
      lastName: 'Cust',
      phone: '6045558801',
      email: `resume1.${nonce}@example.com`,
      passwordHash: bcrypt.hashSync(origPw1, 10),
      mustChangePassword: false
    });
    const c2 = await Customer.create({
      firstName: 'ResumeTwo',
      lastName: 'Cust',
      phone: '6045558802',
      email: `resume2.${nonce}@example.com`,
      passwordHash: bcrypt.hashSync(origPw2, 10),
      mustChangePassword: false
    });
    createdCustomerIds.push(c1._id, c2._id);

    const dryBefore = await runDryRun({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      targetDatabase: isolatedTestUri
    });
    const pendingBefore = dryBefore.accountsToReset;
    assert.ok(pendingBefore >= 2, 'Expected at least 2 accounts needing password reset');
    const failAfter = Math.max(1, pendingBefore - 1);

    await assert.rejects(async () => {
      await executeOneTimePasswordReset({
        CustomerModel: Customer,
        MigrationStateModel: MigrationState,
        backupDir: tempBackupDir,
        dbName: mongoose.connection.name,
        targetDatabase: isolatedTestUri,
        hashFn: () => bcrypt.hashSync('Hello@123', 4),
        simulateFailureAfterCount: failAfter
      });
    }, /Simulated migration interruption/);

    const interruptedState = await MigrationState.findOne({ key: MIGRATION_KEY }).lean();
    assert.equal(interruptedState.status, 'in_progress');
    assert.equal(interruptedState.resetCount, failAfter);
    assert.ok(interruptedState.lastProcessedCustomerId);
    assert.ok(fs.existsSync(interruptedState.backupFile));

    // Confirm c1 (before interruption) was reset while c2 (after interruption) still has origPw2
    const midC1 = await Customer.findById(c1._id).select('+passwordHash').lean();
    const midC2 = await Customer.findById(c2._id).select('+passwordHash').lean();
    assert.ok(bcrypt.compareSync('Hello@123', midC1.passwordHash));
    assert.ok(bcrypt.compareSync(origPw2, midC2.passwordHash));
    const c1HashBeforeResume = midC1.passwordHash;
    const c1TokenVersionBeforeResume = midC1.tokenVersion;

    // Resume from checkpoint without overwriting already-processed records
    const resumed = await executeOneTimePasswordReset({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupDir: tempBackupDir,
      dbName: mongoose.connection.name,
      targetDatabase: isolatedTestUri,
      hashFn: () => bcrypt.hashSync('Hello@123', 4)
    });
    assert.equal(resumed.alreadyCompleted, false);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.resetInThisRun, pendingBefore - failAfter);
    assert.equal(resumed.totalResetCount, pendingBefore);

    const postC1 = await Customer.findById(c1._id).select('+passwordHash').lean();
    const postC2 = await Customer.findById(c2._id).select('+passwordHash').lean();
    assert.equal(postC1.passwordHash, c1HashBeforeResume, 'Already-processed c1 must not be re-reset on resume');
    assert.equal(postC1.tokenVersion, c1TokenVersionBeforeResume, 'Already-processed c1 tokenVersion must remain unchanged');
    assert.ok(bcrypt.compareSync('Hello@123', postC2.passwordHash));
    assert.equal(postC1.mustChangePassword, true);
    assert.equal(postC2.mustChangePassword, true);

    // Roll back using the backup file and confirm original hashes & flags return
    const restoreRes = await restoreCustomerBackup({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupFile: interruptedState.backupFile
    });
    assert.ok(restoreRes.restoredCount >= 2);

    const restoredC1 = await Customer.findById(c1._id).select('+passwordHash').lean();
    const restoredC2 = await Customer.findById(c2._id).select('+passwordHash').lean();
    assert.ok(bcrypt.compareSync(origPw1, restoredC1.passwordHash));
    assert.ok(bcrypt.compareSync(origPw2, restoredC2.passwordHash));
    assert.equal(restoredC1.mustChangePassword, false);
    assert.equal(restoredC2.mustChangePassword, false);
    assert.equal(await MigrationState.findOne({ key: MIGRATION_KEY }), null);
  });

  it('5. New customers created via Admin -> Customers and Admin -> Orders continue using hello@123', async () => {
    const nonce = Date.now();
    const addRes = await apiRequest('POST', '/api/customers', {
      body: {
        name: 'PostMig AddCustomer',
        email: `postmig.add.${nonce}@example.com`,
        phone: '6045559901',
        area: 'Vancouver',
        address: '10 Georgia St'
      },
      token: adminToken
    });
    assert.equal(addRes.status, 201);
    createdCustomerIds.push(addRes.body.customer._id);
    assert.equal(addRes.body.temporaryPassword, 'hello@123');

    const orderEmail = `postmig.order.${nonce}@example.com`;
    const futureDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(
      new Date(Date.now() + 2 * 86400000)
    );
    const orderRes = await apiRequest('POST', '/api/orders/manual', {
      body: {
        firstName: 'PostMig',
        lastName: 'OrderCustomer',
        phone: '6045559902',
        email: orderEmail,
        area: 'Surrey',
        address: '20 Fraser Hwy',
        fulfillment: 'delivery',
        amount: 35,
        pickupDate: futureDate,
        plans: [],
        items: [{ productName: 'Small Dal', category: 'Tiffin Preparation', fulfillment: 'delivery', priceAtPurchase: 0, quantity: 1 }]
      },
      token: adminToken
    });
    assert.equal(orderRes.status, 201);
    createdOrderIds.push(orderRes.body.order._id);
    const orderCust = await Customer.findOne({ email: orderEmail }).select('+passwordHash').lean();
    createdCustomerIds.push(orderCust._id);
    assert.equal(orderCust.mustChangePassword, true);
    assert.ok(bcrypt.compareSync('hello@123', orderCust.passwordHash));
  });

  it('6. Detects and repairs missed accounts even if MigrationState is marked completed without touching post-migration self-signups', async () => {
    const nonce = Date.now();
    const missedCust = await Customer.create({
      firstName: 'Missed',
      lastName: 'Customer',
      phone: '6045556601',
      email: `pqr.test.${nonce}@example.com`,
      passwordHash: '',
      mustChangePassword: false
    });
    createdCustomerIds.push(missedCust._id);

    // Record a stale/premature completed marker from before missedCust was handled
    await MigrationState.create({
      key: MIGRATION_KEY,
      status: 'completed',
      startedAt: new Date(Date.now() - 10000),
      completedAt: new Date(Date.now() - 5000),
      totalCustomers: 1,
      resetCount: 0,
      backupFile: path.join(tempBackupDir, 'missing-stale.json')
    });

    const dry = await runDryRun({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      AdminModel: Admin,
      DeliveryMemberModel: DeliveryMember,
      targetDatabase: 'mongodb://127.0.0.1:27017/sattwik-kitchen-test'
    });
    assert.ok(dry.accountsToReset >= 1, 'Dry-run must still detect missed customer despite completion marker');

    const repaired = await executeOneTimePasswordReset({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupDir: tempBackupDir,
      dbName: mongoose.connection.name,
      targetDatabase: isolatedTestUri,
      hashFn: () => bcrypt.hashSync('Hello@123', 4)
    });
    assert.ok(repaired.totalResetCount >= 1);

    const pqrLogin = await apiRequest('POST', '/api/customer-auth/login', {
      body: { email: missedCust.email, password: 'Hello@123' }
    });
    assert.equal(pqrLogin.status, 200);
    assert.equal(pqrLogin.body.customer.mustChangePassword, true);
  });
});
