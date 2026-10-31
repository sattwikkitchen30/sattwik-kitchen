'use strict';

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const Product = require('../server/models/Product');
const DeliveryPlan = require('../server/models/DeliveryPlan');
const Order = require('../server/models/Order');
const Customer = require('../server/models/Customer');
const { createOrder } = require('../server/controllers/orderController');

function mockReqRes({ method = 'POST', body = {}, customer = null } = {}) {
  const req = {
    method,
    body,
    customer,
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

test('Pickup Products Checkout and Validation Suite', async (t) => {
  const nonce = Date.now();
  let testCustomer = null;
  const createdProductIds = [];
  const createdPlanIds = [];
  const createdOrderIds = [];

  let originalProduct = null;
  let newPickupProduct1 = null;
  let newPickupProduct2 = null;
  let newPickupProductTiffinCat = null;
  let testDeliveryPlan = null;

  t.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/sattwik-kitchen');
    }

    testCustomer = await Customer.create({
      firstName: 'Checkout',
      lastName: 'Tester',
      phone: `604555${Math.floor(1000 + Math.random() * 9000)}`,
      email: `checkout_tester_${nonce}@example.com`,
      passwordHash: 'dummy',
      area: 'Surrey',
      address: '123 Test St, Surrey'
    });

    // 1. Original pickup product (e.g., Mango Pickle / Pickles)
    originalProduct = await Product.create({
      name: `Test Mango Pickle ${nonce}`,
      category: 'Pickles',
      description: 'Traditional spiced mango pickle.',
      price: 9.99,
      stock: 50,
      active: true
    });
    createdProductIds.push(originalProduct._id);

    // 2. Newly added pickup product from Admin Products (e.g. Trial Pack (Single) with category Breakfast)
    newPickupProduct1 = await Product.create({
      name: `Trial Pack (Single) ${nonce}`,
      category: 'Breakfast',
      description: 'Single portion hot breakfast box with idli and vada.',
      price: 14.50,
      stock: 20,
      active: true
    });
    createdProductIds.push(newPickupProduct1._id);

    // 3. Second newly added pickup product (e.g. Trial Pack (Family) with category Breakfast)
    newPickupProduct2 = await Product.create({
      name: `Trial Pack (Family) ${nonce}`,
      category: 'Breakfast',
      description: 'Family portion hot breakfast platter.',
      price: 36.00,
      stock: 15,
      active: true
    });
    createdProductIds.push(newPickupProduct2._id);

    // 4. Third newly added pickup product with category 'Tiffin'
    newPickupProductTiffinCat = await Product.create({
      name: `Tiffin Combo Box ${nonce}`,
      category: 'Tiffin',
      description: 'Daily fresh tiffin combo box for pickup.',
      price: 18.00,
      stock: 10,
      active: true
    });
    createdProductIds.push(newPickupProductTiffinCat._id);

    // 5. Genuine Delivery subscription plan (custom size)
    testDeliveryPlan = await DeliveryPlan.create({
      category: `Full Meal ${nonce}`,
      displayName: `Trial Pack (Single) Plan ${nonce}`,
      packageType: 'full',
      size: `custom-trial-${nonce}`,
      price: 85.00,
      active: true,
      items: {
        dynamicItems: [{ name: 'Mixed Dal', quantity: '16 oz' }]
      }
    });
    createdPlanIds.push(testDeliveryPlan._id);
  });

  t.after(async () => {
    if (createdOrderIds.length) {
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
    }
    if (createdProductIds.length) {
      await Product.deleteMany({ _id: { $in: createdProductIds } });
    }
    if (createdPlanIds.length) {
      await DeliveryPlan.deleteMany({ _id: { $in: createdPlanIds } });
    }
    if (testCustomer) {
      await Customer.deleteOne({ _id: testCustomer._id });
    }
  });

  await t.test('1. Order with an original pickup product succeeds with pickup fulfillment', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [{
          productId: String(originalProduct._id),
          quantity: 2
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Failed to create order: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.fulfillment, 'pickup');
    assert.equal(savedOrder.items.length, 1);
    assert.equal(savedOrder.items[0].productName, originalProduct.name);
    assert.equal(savedOrder.items[0].priceAtPurchase, 9.99);
    assert.equal(savedOrder.items[0].quantity, 2);
    assert.equal(savedOrder.items[0].subtotal, 19.98);
    assert.equal(savedOrder.items[0].fulfillment, 'pickup');
    assert.equal(savedOrder.totalAmount, 19.98);
  });

  await t.test('2. Order with a newly added pickup product (e.g. Trial Pack Single) succeeds and does NOT trigger Invalid tiffin plan selection', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [{
          productId: String(newPickupProduct1._id),
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Failed to create order: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.fulfillment, 'pickup');
    assert.equal(savedOrder.type, 'product');
    assert.equal(savedOrder.items.length, 1);
    assert.equal(savedOrder.items[0].productName, newPickupProduct1.name);
    assert.equal(savedOrder.items[0].priceAtPurchase, 14.50);
    assert.equal(savedOrder.items[0].fulfillment, 'pickup');
    assert.equal(savedOrder.totalAmount, 14.50);
  });

  await t.test('3. Order with multiple newly added pickup products succeeds', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [
          { productId: String(newPickupProduct1._id), quantity: 1 },
          { productId: String(newPickupProduct2._id), quantity: 2 }
        ]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Failed to create order: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.fulfillment, 'pickup');
    assert.equal(savedOrder.items.length, 2);
    // 14.50 * 1 + 36.00 * 2 = 14.50 + 72.00 = 86.50
    assert.equal(savedOrder.totalAmount, 86.50);
  });

  await t.test('4. Order with a combination of original and newly added pickup products succeeds', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [
          { productId: String(originalProduct._id), quantity: 1 },
          { productId: String(newPickupProduct1._id), quantity: 1 }
        ]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Failed to create order: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.fulfillment, 'pickup');
    assert.equal(savedOrder.items.length, 2);
    // 9.99 + 14.50 = 24.49
    assert.equal(savedOrder.totalAmount, 24.49);
  });

  await t.test('5. Newly added pickup product with category "Tiffin" is treated as pickup product, not DeliveryPlan', async () => {
    // Even if an errant payload or client sends it in tiffinPlans or items
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        tiffinPlans: [{
          planId: String(newPickupProductTiffinCat._id),
          displayName: newPickupProductTiffinCat.name,
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Should handle catalog product gracefully without Invalid tiffin plan selection: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.items[0].productName, newPickupProductTiffinCat.name);
    assert.equal(savedOrder.items[0].fulfillment, 'pickup');
    assert.equal(savedOrder.items[0].priceAtPurchase, 18.00);
    assert.equal(savedOrder.fulfillment, 'pickup');
  });

  await t.test('6. Delivery subscription plan checkout succeeds without regression', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        tiffinPlans: [{
          planId: String(testDeliveryPlan._id),
          displayName: testDeliveryPlan.displayName,
          packageType: testDeliveryPlan.packageType,
          size: testDeliveryPlan.size,
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Delivery plan checkout failed: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.fulfillment, 'delivery');
    assert.equal(savedOrder.type, 'tiffin');
    assert.equal(savedOrder.items[0].productName, testDeliveryPlan.displayName);
    assert.equal(savedOrder.items[0].fulfillment, 'delivery');
    assert.equal(savedOrder.totalAmount, 85.00);
  });

  await t.test('7. Mixed cart containing both pickup product and delivery subscription plan succeeds', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-06',
        items: [{
          productId: String(newPickupProduct1._id),
          quantity: 1
        }],
        tiffinPlans: [{
          planId: String(testDeliveryPlan._id),
          displayName: testDeliveryPlan.displayName,
          packageType: testDeliveryPlan.packageType,
          size: testDeliveryPlan.size,
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201, `Mixed cart checkout failed: ${JSON.stringify(res._json)}`);
    assert.ok(res._json?.order?._id);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.fulfillment, 'mixed');
    assert.equal(savedOrder.items.length, 2);
    // 14.50 (pickup) + 85.00 (delivery) = 99.50
    assert.equal(savedOrder.totalAmount, 99.50);

    const pickupItem = savedOrder.items.find((i) => i.fulfillment === 'pickup');
    const deliveryItem = savedOrder.items.find((i) => i.fulfillment === 'delivery');
    assert.ok(pickupItem, 'Must have pickup item');
    assert.ok(deliveryItem, 'Must have delivery item');
    assert.equal(pickupItem.productName, newPickupProduct1.name);
    assert.equal(deliveryItem.productName, testDeliveryPlan.displayName);
  });

  await t.test('8. Price and stock are retrieved directly from database (frontend price tampering ignored)', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [{
          productId: String(newPickupProduct1._id),
          price: 0.01, // Client tries to pay 1 cent
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    // Must use real DB price (14.50), not tampered price (0.01)
    assert.equal(savedOrder.items[0].priceAtPurchase, 14.50);
    assert.equal(savedOrder.totalAmount, 14.50);
  });

  await t.test('9. Stock validation: Insufficient stock returns HTTP 400 with clear message', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [{
          productId: String(newPickupProductTiffinCat._id),
          quantity: 99 // Stock is 10
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 400);
    assert.ok(res._json?.message?.includes('Insufficient stock'));
  });

  await t.test('10. Stock validation: Out of stock product returns HTTP 400 with clear message', async () => {
    const zeroStockProduct = await Product.create({
      name: `Out of Stock Item ${nonce}`,
      category: 'Breakfast',
      description: 'Sold out item.',
      price: 12.00,
      stock: 0,
      active: true
    });
    createdProductIds.push(zeroStockProduct._id);

    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [{
          productId: String(zeroStockProduct._id),
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 400);
    assert.ok(res._json?.message?.includes('out of stock'));
  });

  await t.test('11. Fallback lookup by product name if raw.productId is missing', async () => {
    const { req, res } = mockReqRes({
      customer: testCustomer,
      body: {
        customer: {
          firstName: testCustomer.firstName,
          lastName: testCustomer.lastName,
          phone: testCustomer.phone,
          email: testCustomer.email,
          area: testCustomer.area
        },
        pickupDate: '2026-11-05',
        items: [{
          productName: newPickupProduct2.name,
          quantity: 1
        }]
      }
    });

    await createOrder(req, res);
    assert.equal(res.statusCode, 201);
    createdOrderIds.push(res._json.order._id);

    const savedOrder = await Order.findById(res._json.order._id).lean();
    assert.equal(savedOrder.items[0].productName, newPickupProduct2.name);
    assert.equal(savedOrder.items[0].priceAtPurchase, 36.00);
  });
});
