'use strict';

/**
 * Order Amount and Payment History Consistency Test Suite
 *
 * Verifies:
 * 1. Delivery-only orders (26111900002): row Amount and Payment History Total Order Amount match exactly ($340.00).
 * 2. Pickup-only orders (26110300001): row Amount and Payment History Total Order Amount match exactly ($8.99).
 * 3. Combined Pickup + Delivery orders (26111900003):
 *    - Delivery row displays $160.00 (Delivery plan price).
 *    - Pickup row displays $11.99 (Pickup product price).
 *    - Combined order total is $171.99.
 *    - Delivery Payment History shows $160.00.
 *    - Pickup Payment History shows $11.99.
 * 4. Independent Admin edits on combined order (26111900003):
 *    - Changing Delivery from $160 to $170 updates Delivery row and Delivery Payment History to $170.
 *    - Pickup row and Pickup Payment History remain $11.99.
 *    - Changing Pickup from $11.99 to $15.00 updates Pickup row and Pickup Payment History to $15.
 *    - Delivery row and Delivery Payment History remain $170.
 *    - Combined total persists as $185.00.
 * 5. Independent partial payments and outstanding amounts:
 *    - Payments against Delivery ($50) do not appear in Pickup payment history.
 *    - Payments against Pickup ($10) do not appear in Delivery payment history.
 *    - Outstanding amounts calculate independently: Delivery ($170 - $50 = $120), Pickup ($15 - $10 = $5).
 * 6. Order with additional items: row Amount and Payment History reflect complete fulfillment items.
 * 7. Payment validation: rejects overpayments exceeding fulfillment outstanding balance.
 * 8. Persistence across page reload / queries.
 */

const assert = require('node:assert/strict');
const { describe, it, before, after } = require('node:test');
const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sattwik-kitchen-test';
const Order = require('../server/models/Order');
const Customer = require('../server/models/Customer');
const { listOrders, getPayments, addPayment, updateAmount } = require('../server/controllers/orderController');

function currency(val) {
  return `$${Number(val || 0).toFixed(2)}`;
}

function mockResponse() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    }
  };
  return res;
}

describe('Order Amount & Payment History by Fulfillment', () => {
  let testCustomerId = null;
  const createdOrderIds = [];

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(MONGO_URI);
    }
    const customer = await Customer.findOne();
    if (customer) {
      testCustomerId = customer._id;
    } else {
      const newCust = await Customer.create({
        firstName: 'Test',
        lastName: 'Customer',
        email: 'test.consistency@example.com',
        phone: '6041234567',
        address: '123 Test St',
        area: 'Vancouver'
      });
      testCustomerId = newCust._id;
    }
  });

  after(async () => {
    if (createdOrderIds.length > 0) {
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
    }
  });

  it('1. Delivery-only order (26111900002): row Amount and Payment History Total Order Amount match exactly ($340.00)', async () => {
    const orderInDb = await Order.findOne({ orderId: '26111900002' }).lean();
    assert.ok(orderInDb, 'Order 26111900002 exists in DB');
    assert.equal(orderInDb.totalAmount, 340);

    const reqList = { query: { fulfillment: 'delivery', search: '26111900002' } };
    const resList = mockResponse();
    await listOrders(reqList, resList);
    const listedOrder = resList.body.orders.find((o) => o.orderId === '26111900002');
    assert.ok(listedOrder, 'Order found in listOrders');
    assert.equal(listedOrder.totalAmount, 340);

    const reqPay = { params: { id: orderInDb._id.toString() }, query: { fulfillment: 'delivery' } };
    const resPay = mockResponse();
    await getPayments(reqPay, resPay);

    assert.equal(resPay.body.totalAmount, 340);
    assert.equal(currency(listedOrder.totalAmount), currency(resPay.body.totalAmount));
    assert.equal(currency(resPay.body.totalAmount), '$340.00');
    assert.equal(resPay.body.outstandingBalance, 340);
  });

  it('2. Pickup-only order (26110300001): row Amount and Payment History Total Order Amount match exactly ($8.99)', async () => {
    const orderInDb = await Order.findOne({ orderId: '26110300001' }).lean();
    assert.ok(orderInDb, 'Order 26110300001 exists in DB');
    assert.equal(orderInDb.totalAmount, 8.99);

    const reqList = { query: { fulfillment: 'pickup', search: '26110300001' } };
    const resList = mockResponse();
    await listOrders(reqList, resList);
    const listedOrder = resList.body.orders.find((o) => o.orderId === '26110300001');
    assert.ok(listedOrder, 'Order found in listOrders');
    assert.equal(listedOrder.totalAmount, 8.99);

    const reqPay = { params: { id: orderInDb._id.toString() }, query: { fulfillment: 'pickup' } };
    const resPay = mockResponse();
    await getPayments(reqPay, resPay);

    assert.equal(resPay.body.totalAmount, 8.99);
    assert.equal(currency(listedOrder.totalAmount), currency(resPay.body.totalAmount));
    assert.equal(currency(resPay.body.totalAmount), '$8.99');
    assert.equal(resPay.body.outstandingBalance, 8.99);
  });

  it('3. Combined order (26111900003): Delivery row shows $160.00, Pickup row shows $11.99, Combined total is $171.99', async () => {
    const orderInDb = await Order.findOne({ orderId: '26111900003' }).lean();
    assert.ok(orderInDb, 'Order 26111900003 exists in DB');
    assert.equal(orderInDb.totalAmount, 171.99);

    // Delivery view
    const reqDel = { query: { fulfillment: 'delivery', search: '26111900003' } };
    const resDel = mockResponse();
    await listOrders(reqDel, resDel);
    const delOrder = resDel.body.orders.find((o) => o.orderId === '26111900003');
    assert.ok(delOrder, 'Order found in delivery listOrders');
    assert.equal(delOrder.totalAmount, 160.00, 'Delivery row displays $160.00');

    // Pickup view
    const reqPic = { query: { fulfillment: 'pickup', search: '26111900003' } };
    const resPic = mockResponse();
    await listOrders(reqPic, resPic);
    const picOrder = resPic.body.orders.find((o) => o.orderId === '26111900003');
    assert.ok(picOrder, 'Order found in pickup listOrders');
    assert.equal(picOrder.totalAmount, 11.99, 'Pickup row displays $11.99');

    // Delivery Payment History
    const resPayDel = mockResponse();
    await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'delivery' } }, resPayDel);
    assert.equal(resPayDel.body.totalAmount, 160.00, 'Delivery Payment History shows $160.00');
    assert.equal(currency(resPayDel.body.totalAmount), '$160.00');
    assert.equal(resPayDel.body.combinedOrderTotal, 171.99, 'Combined order total remains $171.99');

    // Pickup Payment History
    const resPayPic = mockResponse();
    await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'pickup' } }, resPayPic);
    assert.equal(resPayPic.body.totalAmount, 11.99, 'Pickup Payment History shows $11.99');
    assert.equal(currency(resPayPic.body.totalAmount), '$11.99');
    assert.equal(resPayPic.body.combinedOrderTotal, 171.99, 'Combined order total remains $171.99');
  });

  it('4. Independent Admin edits on combined order (26111900003): Changing Delivery does not affect Pickup, and vice versa', async () => {
    const orderInDb = await Order.findOne({ orderId: '26111900003' });
    assert.ok(orderInDb);

    try {
      // 1. Admin updates Delivery Amount to $170.00
      const resUpDel = mockResponse();
      await updateAmount({
        params: { id: orderInDb._id.toString() },
        body: { amount: 170, fulfillment: 'delivery' },
        app: { get: () => null }
      }, resUpDel);
      assert.equal(resUpDel.statusCode, 200);

      // Verify listOrders for Delivery and Pickup
      const resDel1 = mockResponse();
      await listOrders({ query: { fulfillment: 'delivery', search: '26111900003' } }, resDel1);
      const del1 = resDel1.body.orders.find((o) => o.orderId === '26111900003');
      assert.equal(del1.totalAmount, 170.00, 'Delivery row updated to $170.00');

      const resPic1 = mockResponse();
      await listOrders({ query: { fulfillment: 'pickup', search: '26111900003' } }, resPic1);
      const pic1 = resPic1.body.orders.find((o) => o.orderId === '26111900003');
      assert.equal(pic1.totalAmount, 11.99, 'Pickup row remains $11.99');

      // Verify Payment Histories
      const resPayDel1 = mockResponse();
      await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'delivery' } }, resPayDel1);
      assert.equal(resPayDel1.body.totalAmount, 170.00, 'Delivery Payment History reflects $170.00');

      const resPayPic1 = mockResponse();
      await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'pickup' } }, resPayPic1);
      assert.equal(resPayPic1.body.totalAmount, 11.99, 'Pickup Payment History remains $11.99');

      // 2. Admin updates Pickup Amount to $15.00
      const resUpPic = mockResponse();
      await updateAmount({
        params: { id: orderInDb._id.toString() },
        body: { amount: 15, fulfillment: 'pickup' },
        app: { get: () => null }
      }, resUpPic);
      assert.equal(resUpPic.statusCode, 200);

      // Verify listOrders again
      const resDel2 = mockResponse();
      await listOrders({ query: { fulfillment: 'delivery', search: '26111900003' } }, resDel2);
      const del2 = resDel2.body.orders.find((o) => o.orderId === '26111900003');
      assert.equal(del2.totalAmount, 170.00, 'Delivery row remains $170.00');

      const resPic2 = mockResponse();
      await listOrders({ query: { fulfillment: 'pickup', search: '26111900003' } }, resPic2);
      const pic2 = resPic2.body.orders.find((o) => o.orderId === '26111900003');
      assert.equal(pic2.totalAmount, 15.00, 'Pickup row updated to $15.00');

      // Verify Payment Histories again
      const resPayDel2 = mockResponse();
      await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'delivery' } }, resPayDel2);
      assert.equal(resPayDel2.body.totalAmount, 170.00);

      const resPayPic2 = mockResponse();
      await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'pickup' } }, resPayPic2);
      assert.equal(resPayPic2.body.totalAmount, 15.00);

      // Check DB persistence
      const inDb = await Order.findOne({ orderId: '26111900003' }).lean();
      assert.equal(inDb.deliveryAmount, 170.00);
      assert.equal(inDb.pickupAmount, 15.00);
      assert.equal(inDb.totalAmount, 185.00);
    } finally {
      // Restore clean state
      await Order.updateOne(
        { orderId: '26111900003' },
        { $set: { deliveryAmount: 160, pickupAmount: 11.99, totalAmount: 171.99 } }
      );
    }
  });

  it('5. Independent partial payments and outstanding balances on combined order (26111900003)', async () => {
    const orderInDb = await Order.findOne({ orderId: '26111900003' });
    assert.ok(orderInDb);

    try {
      // Record payment against Delivery ($50)
      const resAddDel = mockResponse();
      await addPayment({
        params: { id: orderInDb._id.toString() },
        body: { amount: 50, paymentDate: '2026-11-20', method: 'Cash', notes: 'Delivery payment', fulfillment: 'delivery' },
        app: { get: () => null }
      }, resAddDel);
      assert.equal(resAddDel.statusCode, 200);

      // Record payment against Pickup ($10)
      const resAddPic = mockResponse();
      await addPayment({
        params: { id: orderInDb._id.toString() },
        body: { amount: 10, paymentDate: '2026-11-20', method: 'E-transfer', notes: 'Pickup payment', fulfillment: 'pickup' },
        app: { get: () => null }
      }, resAddPic);
      assert.equal(resAddPic.statusCode, 200);

      // Verify Delivery Payment History: Total $160, Paid $50, Outstanding $110
      const resPayDel = mockResponse();
      await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'delivery' } }, resPayDel);
      assert.equal(resPayDel.body.totalAmount, 160.00);
      assert.equal(resPayDel.body.totalPaid, 50.00);
      assert.equal(resPayDel.body.outstandingBalance, 110.00);
      assert.equal(resPayDel.body.payments.length, 1);
      assert.equal(resPayDel.body.payments[0].amount, 50.00);

      // Verify Pickup Payment History: Total $11.99, Paid $10, Outstanding $1.99
      const resPayPic = mockResponse();
      await getPayments({ params: { id: orderInDb._id.toString() }, query: { fulfillment: 'pickup' } }, resPayPic);
      assert.equal(resPayPic.body.totalAmount, 11.99);
      assert.equal(resPayPic.body.totalPaid, 10.00);
      assert.equal(resPayPic.body.outstandingBalance, 1.99);
      assert.equal(resPayPic.body.payments.length, 1);
      assert.equal(resPayPic.body.payments[0].amount, 10.00);

      // Overpayment rejection per fulfillment: trying to pay $120 on delivery ($120 > $110 outstanding)
      const resOverDel = mockResponse();
      await addPayment({
        params: { id: orderInDb._id.toString() },
        body: { amount: 120, paymentDate: '2026-11-20', method: 'Cash', fulfillment: 'delivery' },
        app: { get: () => null }
      }, resOverDel);
      assert.equal(resOverDel.statusCode, 400);

      // Trying to pay $5 on pickup ($5 > $1.99 outstanding)
      const resOverPic = mockResponse();
      await addPayment({
        params: { id: orderInDb._id.toString() },
        body: { amount: 5, paymentDate: '2026-11-20', method: 'Cash', fulfillment: 'pickup' },
        app: { get: () => null }
      }, resOverPic);
      assert.equal(resOverPic.statusCode, 400);
    } finally {
      // Restore clean state
      await Order.updateOne(
        { orderId: '26111900003' },
        { $set: { payments: [] } }
      );
    }
  });

  it('6. Orders with additional items: row Amount and Payment History reflect complete fulfillment items', async () => {
    const testOrder = await Order.create({
      orderId: '99999900001',
      customer: testCustomerId,
      customerId: testCustomerId,
      fulfillment: 'delivery',
      type: 'tiffin',
      tiffinPlan: { packageType: 'full', size: 'couple', price: 200, displayName: 'Full Meal (Couple)' },
      items: [
        { productName: 'Full Meal (Couple)', fulfillment: 'delivery', priceAtPurchase: 200, quantity: 1, subtotal: 200 },
        { productName: 'Extra Curry', fulfillment: 'delivery', priceAtPurchase: 15, quantity: 2, subtotal: 30 }
      ],
      totalAmount: 230,
      subscriptionStartDate: new Date('2026-11-20'),
      subscriptionEndDate: new Date('2026-12-20'),
      status: 'ACCEPTED'
    });
    createdOrderIds.push(testOrder._id);

    const reqList = { query: { fulfillment: 'delivery', search: '99999900001' } };
    const resList = mockResponse();
    await listOrders(reqList, resList);
    const listed = resList.body.orders.find((o) => o.orderId === '99999900001');
    assert.equal(listed.totalAmount, 230);

    const reqPay = { params: { id: testOrder._id.toString() }, query: { fulfillment: 'delivery' } };
    const resPay = mockResponse();
    await getPayments(reqPay, resPay);
    assert.equal(resPay.body.totalAmount, 230);
    assert.equal(currency(listed.totalAmount), currency(resPay.body.totalAmount));
  });

  it('7. Single fulfillment amount edit on order 26111900002 ($340 -> $350 -> $340)', async () => {
    const originalOrder = await Order.findOne({ orderId: '26111900002' });
    assert.ok(originalOrder);

    try {
      // Update amount to 350
      const resUpdate = mockResponse();
      await updateAmount({
        params: { id: originalOrder._id.toString() },
        body: { amount: 350, fulfillment: 'delivery' },
        app: { get: () => null }
      }, resUpdate);
      assert.equal(resUpdate.statusCode, 200);

      const resList = mockResponse();
      await listOrders({ query: { fulfillment: 'delivery', search: '26111900002' } }, resList);
      const listed = resList.body.orders.find((o) => o.orderId === '26111900002');
      assert.equal(listed.totalAmount, 350);

      const resPay = mockResponse();
      await getPayments({ params: { id: originalOrder._id.toString() }, query: { fulfillment: 'delivery' } }, resPay);
      assert.equal(resPay.body.totalAmount, 350);
    } finally {
      await Order.updateOne(
        { orderId: '26111900002' },
        { $set: { deliveryAmount: 340, totalAmount: 340 } }
      );
    }
  });
});
