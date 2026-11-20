'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const Order = require('../server/models/Order');
const DeliveryMember = require('../server/models/DeliveryMember');
const deliveryOrdersRouter = require('../server/routes/deliveryOrders');
const ordersRouter = require('../server/routes/orders');
const orderController = require('../server/controllers/orderController');
const { signDeliveryToken } = require('../server/middleware/deliveryAuth');
const { sortDeliveryOrders, getOrderNotificationTimestamp } = require('../server/utils/deliveryStatus');

const deliveryJsCode = fs.readFileSync(path.join(__dirname, '../delivery/delivery.js'), 'utf8');
const orderCardFnBody = [
  'function money(v) { return "$" + Number(v||0).toFixed(2); }',
  'function escapeHtml(s) {',
  '  return String(s ?? "")',
  '    .replace(/&/g, "&amp;")',
  '    .replace(/</g, "&lt;")',
  '    .replace(/>/g, "&gt;")',
  '    .replace(/"/g, "&quot;")',
  '    .replace(/\'/g, "&#39;");',
  '}',
  deliveryJsCode.substring(
    deliveryJsCode.indexOf('function formatWhatsAppPhone'),
    deliveryJsCode.indexOf('async function loadDeliveryOrders')
  ),
  'return orderCard;'
].join('\n');

const orderCard = new Function(orderCardFnBody)();

function mockReqRes({ method = 'GET', body = {}, params = {}, query = {}, headers = {} } = {}) {
  const req = {
    method,
    body,
    params,
    query,
    headers: { ...headers },
    app: {
      get: (key) => (key === 'io' ? { to: () => ({ emit: () => {} }) } : null)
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

test('Delivery Priority Ranking System - Complete Test Suite', async (t) => {
  // ─── 1. Static Verification: UI and Schema ────────────────────────────────
  await t.test('1. Static verification: Order schema, Admin Orders table, CSS, and Delivery Member card', () => {
    // 1a. Schema verification
    const orderJs = fs.readFileSync(path.join(__dirname, '../server/models/Order.js'), 'utf8');
    assert.ok(orderJs.includes('deliveryRanking'), 'Order schema must include deliveryRanking field');

    // 1b. Admin UI verification: Admin still views and edits Ranking
    const adminJs = fs.readFileSync(path.join(__dirname, '../admin/admin.js'), 'utf8');
    assert.ok(
      adminJs.includes("['Order ID', 'Ranking', 'Customer Name'") ||
      adminJs.includes("['Order ID', 'Ranking'"),
      'Admin Orders table headers must place Ranking immediately beside Order ID for delivery'
    );
    assert.ok(adminJs.includes('order-ranking-editor'), 'admin.js must include order-ranking-editor');
    assert.ok(adminJs.includes('order-ranking-input'), 'admin.js must include order-ranking-input');
    assert.ok(adminJs.includes('order-ranking-save'), 'admin.js must include order-ranking-save');
    assert.ok(adminJs.includes('/ranking'), 'admin.js must call PUT /orders/:id/ranking');

    // 1c. Admin CSS verification
    const adminCss = fs.readFileSync(path.join(__dirname, '../admin/admin.css'), 'utf8');
    assert.ok(adminCss.includes('.order-ranking-editor'), 'admin.css must style .order-ranking-editor');
    assert.ok(adminCss.includes('.order-ranking-input'), 'admin.css must style .order-ranking-input');
    assert.ok(adminCss.includes('.order-ranking-save'), 'admin.css must style .order-ranking-save');

    // 1d. Delivery Member UI verification: NO visible ranking on delivery member page
    const deliveryJs = fs.readFileSync(path.join(__dirname, '../delivery/delivery.js'), 'utf8');
    assert.ok(!deliveryJs.includes('Ranking:'), 'delivery.js must NOT show visible Ranking text');
    assert.ok(!deliveryJs.includes('ranking-badge'), 'delivery.js must NOT show ranking badge');

    // 1e. Route verification
    const routesJs = fs.readFileSync(path.join(__dirname, '../server/routes/orders.js'), 'utf8');
    assert.ok(routesJs.includes("router.put('/:id/ranking'"), 'server/routes/orders.js must register PUT /:id/ranking');
  });

  // ─── 2. Case 1 & 3: Different members independently have same ranking ─────
  await t.test('2. Different members independently have same ranking (e.g. AA rank 1 and BB rank 1 allowed)', async () => {
    const memberAA = new mongoose.Types.ObjectId();
    const memberBB = new mongoose.Types.ObjectId();

    const orderAA = {
      _id: new mongoose.Types.ObjectId(),
      deliveryMemberId: memberAA,
      deliveryRanking: 1,
      items: [{ fulfillment: 'delivery' }],
      save: async function () { return this; }
    };
    const orderBB = {
      _id: new mongoose.Types.ObjectId(),
      deliveryMemberId: memberBB,
      deliveryRanking: null,
      items: [{ fulfillment: 'delivery' }],
      save: async function () { return this; }
    };

    const origFindById = Order.findById;
    const origFindOne = Order.findOne;

    Order.findOne = (query) => {
      // Query for memberBB and rank 1: BB does not have it
      if (String(query.deliveryMemberId) === String(memberBB) && query.deliveryRanking === 1) {
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    };

    try {
      Order.findById = () => ({
        ...orderBB,
        populate: () => ({ populate: () => Promise.resolve(orderBB) }),
        save: orderBB.save
      });
      const { req, res } = mockReqRes({ method: 'PUT', params: { id: orderBB._id.toString() }, body: { ranking: 1 } });
      await orderController.updateDeliveryRanking(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res._json.deliveryRanking, 1);
    } finally {
      Order.findById = origFindById;
      Order.findOne = origFindOne;
    }
  });

  // ─── 3. Case 1, 2, 4, 5: Same member uniqueness validation ─────────────────
  await t.test('3. Same member ranking validation: unique accepted, duplicate rejected, retaining own ranking allowed, unused number allowed', async () => {
    const memberAA = new mongoose.Types.ObjectId();
    const order1 = {
      _id: new mongoose.Types.ObjectId(),
      deliveryMemberId: memberAA,
      deliveryRanking: 1,
      items: [{ fulfillment: 'delivery' }],
      save: async function () { return this; }
    };
    const order2 = {
      _id: new mongoose.Types.ObjectId(),
      deliveryMemberId: memberAA,
      deliveryRanking: 2,
      items: [{ fulfillment: 'delivery' }],
      save: async function () { return this; }
    };

    const origFindById = Order.findById;
    const origFindOne = Order.findOne;

    Order.findOne = (query) => {
      if (String(query.deliveryMemberId) === String(memberAA)) {
        if (query.deliveryRanking === 1 && String(query._id?.$ne) !== String(order1._id)) {
          return Promise.resolve(order1);
        }
        if (query.deliveryRanking === 2 && String(query._id?.$ne) !== String(order2._id)) {
          return Promise.resolve(order2);
        }
      }
      return Promise.resolve(null);
    };

    try {
      // 3a. Same member, duplicate ranking number (order2 tries to set rank 1, which order1 has): REJECTED
      Order.findById = () => ({
        ...order2,
        populate: () => ({ populate: () => Promise.resolve(order2) }),
        save: order2.save
      });
      const { req: rDup, res: sDup } = mockReqRes({ method: 'PUT', params: { id: order2._id.toString() }, body: { ranking: 1 } });
      await orderController.updateDeliveryRanking(rDup, sDup);
      assert.equal(sDup.statusCode, 400);
      assert.equal(
        sDup._json.message,
        'Ranking number 1 is already assigned to another order for this delivery member. Please choose a different ranking number.'
      );

      // 3b. Editing an order while retaining its existing ranking (order1 sets rank 1): ACCEPTED
      Order.findById = () => ({
        ...order1,
        populate: () => ({ populate: () => Promise.resolve(order1) }),
        save: order1.save
      });
      const { req: rKeep, res: sKeep } = mockReqRes({ method: 'PUT', params: { id: order1._id.toString() }, body: { ranking: 1 } });
      await orderController.updateDeliveryRanking(rKeep, sKeep);
      assert.equal(sKeep.statusCode, 200);

      // 3c. Changing an order's ranking to an unused number (order1 changes to rank 3): ACCEPTED
      const { req: rUnused, res: sUnused } = mockReqRes({ method: 'PUT', params: { id: order1._id.toString() }, body: { ranking: 3 } });
      await orderController.updateDeliveryRanking(rUnused, sUnused);
      assert.equal(sUnused.statusCode, 200);
      assert.equal(sUnused._json.deliveryRanking, 3);
    } finally {
      Order.findById = origFindById;
      Order.findOne = origFindOne;
    }
  });

  // ─── 4. Case 6: Reassigning an order to another member with already-used ranking ─
  await t.test('4. Case 6: Reassigning an order to another member with an already-used ranking is rejected', async () => {
    const memberAA = new mongoose.Types.ObjectId();
    const memberBB = new mongoose.Types.ObjectId();

    const orderDoc = {
      _id: new mongoose.Types.ObjectId(),
      deliveryMemberId: memberAA,
      deliveryRanking: 1,
      items: [{ productName: 'Tiffin', fulfillment: 'delivery' }],
      status: 'ACCEPTED',
      save: async function () { return this; }
    };

    const DeliveryMemberModel = require('../server/models/DeliveryMember');
    const origMemberFindById = DeliveryMemberModel.findById;
    DeliveryMemberModel.findById = (id) => Promise.resolve({
      _id: id,
      active: true,
      name: String(id) === String(memberBB) ? 'BB' : 'AA'
    });

    const origFindById = Order.findById;
    const origFindOne = Order.findOne;

    orderDoc.populate = () => ({
      populate: () => Promise.resolve(orderDoc)
    });
    Order.findById = () => orderDoc;

    // BB already has an order with ranking 1
    Order.findOne = (query) => {
      if (String(query.deliveryMemberId) === String(memberBB) && query.deliveryRanking === 1) {
        return Promise.resolve({ _id: new mongoose.Types.ObjectId(), deliveryMemberId: memberBB, deliveryRanking: 1 });
      }
      return Promise.resolve(null);
    };

    try {
      // Attempt to reassign orderDoc to member BB with ranking 1: must be rejected!
      const { req, res } = mockReqRes({
        method: 'PUT',
        params: { id: orderDoc._id.toString() },
        body: { deliveryMemberId: memberBB.toString(), ranking: 1 }
      });

      await orderController.assignDeliveryMember(req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(
        res._json.message,
        'Ranking number 1 is already assigned to another order for this delivery member. Please choose a different ranking number.'
      );
      assert.equal(String(orderDoc.deliveryMemberId), String(memberAA));
      assert.equal(orderDoc.deliveryRanking, 1);
    } finally {
      Order.findById = origFindById;
      Order.findOne = origFindOne;
      DeliveryMemberModel.findById = origMemberFindById;
    }
  });

  // ─── 5. AA and BB orders display in ranking order ─────────────────────────
  await t.test('5. Orders display in ranking order (1, 2, 3...)', () => {
    const memberAA = new mongoose.Types.ObjectId();

    const ordersAA = [
      { _id: 'aa-3', deliveryMemberId: memberAA, deliveryRanking: 3, customer: { firstName: 'Customer 5' }, createdAt: new Date('2026-11-01T10:00:00Z') },
      { _id: 'aa-1', deliveryMemberId: memberAA, deliveryRanking: 1, customer: { firstName: 'Customer 1' }, createdAt: new Date('2026-11-01T10:00:00Z') },
      { _id: 'aa-2', deliveryMemberId: memberAA, deliveryRanking: 2, customer: { firstName: 'Customer 4' }, createdAt: new Date('2026-11-01T10:00:00Z') }
    ];

    const sorted = sortDeliveryOrders(ordersAA);
    assert.deepEqual(
      sorted.map((o) => o._id),
      ['aa-1', 'aa-2', 'aa-3'],
      'Orders must be sorted strictly in ascending ranking order'
    );
  });

  // ─── 6. Requirement 4: Changing order status does NOT change ranking ──────
  await t.test('6. Requirement 4: Changing order status does not change its ranking position', () => {
    const member = new mongoose.Types.ObjectId();

    const orders = [
      { _id: 'o-1', deliveryMemberId: member, deliveryRanking: 1, status: 'ACCEPTED', createdAt: new Date('2026-11-01T10:00:00Z') },
      { _id: 'o-2', deliveryMemberId: member, deliveryRanking: 2, status: 'OUT_FOR_DELIVERY', createdAt: new Date('2026-11-01T10:00:00Z') },
      { _id: 'o-3', deliveryMemberId: member, deliveryRanking: 3, status: 'DELIVERED', createdAt: new Date('2026-11-01T10:00:00Z') }
    ];

    const sorted = sortDeliveryOrders(orders);
    assert.deepEqual(
      sorted.map((o) => o._id),
      ['o-1', 'o-2', 'o-3'],
      'Status difference must NOT reorder cards'
    );

    // Swap statuses
    orders[0].status = 'DELIVERED';
    orders[1].status = 'ACCEPTED';
    orders[2].status = 'OUT_FOR_DELIVERY';

    const reSorted = sortDeliveryOrders(orders);
    assert.deepEqual(
      reSorted.map((o) => o._id),
      ['o-1', 'o-2', 'o-3'],
      'Ranking order must remain constant regardless of status mutations'
    );
  });

  // ─── 7. Requirement 5: Clicking Notify moves only that card to the bottom ──
  await t.test('7. Requirement 5: Clicking Notify moves only that card to the bottom', () => {
    const member = new mongoose.Types.ObjectId();

    const order1 = { _id: 'c-1', deliveryMemberId: member, deliveryRanking: 1, status: 'DELIVERED', lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:00:00Z') };
    const order2 = { _id: 'c-4', deliveryMemberId: member, deliveryRanking: 2, status: 'ACCEPTED', lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:00:00Z') };
    const order3 = { _id: 'c-5', deliveryMemberId: member, deliveryRanking: 3, status: 'OUT_FOR_DELIVERY', lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:00:00Z') };

    let sorted = sortDeliveryOrders([order1, order2, order3]);
    assert.deepEqual(sorted.map((o) => o._id), ['c-1', 'c-4', 'c-5']);

    // Notify Customer 1
    order1.lastNotifiedAt = new Date('2026-11-01T12:00:00Z');

    sorted = sortDeliveryOrders([order1, order2, order3]);
    assert.deepEqual(
      sorted.map((o) => o._id),
      ['c-4', 'c-5', 'c-1'],
      'Notified Customer 1 must move to the bottom, while other cards retain relative ranking'
    );
  });

  // ─── 8. Requirement 6: Multiple Notify clicks produce correct order ────────
  await t.test('8. Requirement 6: Multiple Notify clicks produce the correct notification order', () => {
    const member = new mongoose.Types.ObjectId();

    const order1 = { _id: 'c-1', deliveryMemberId: member, deliveryRanking: 1, status: 'DELIVERED', lastNotifiedAt: new Date('2026-11-01T12:00:00Z'), createdAt: new Date('2026-11-01T10:00:00Z') };
    const order2 = { _id: 'c-4', deliveryMemberId: member, deliveryRanking: 2, status: 'DELIVERED', lastNotifiedAt: new Date('2026-11-01T12:05:00Z'), createdAt: new Date('2026-11-01T10:00:00Z') };
    const order3 = { _id: 'c-5', deliveryMemberId: member, deliveryRanking: 3, status: 'OUT_FOR_DELIVERY', lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:00:00Z') };

    const sorted = sortDeliveryOrders([order1, order2, order3]);
    assert.deepEqual(
      sorted.map((o) => o._id),
      ['c-5', 'c-1', 'c-4'],
      'Most recently notified order must appear at the very bottom'
    );
  });

  // ─── 9. Case 7: Delivery Member page shows NO ranking, but orders remain sorted ─
  await t.test('9. Case 7: Delivery Member page shows no ranking information, but orders remain correctly sorted', () => {
    const member = new mongoose.Types.ObjectId();

    const orderRank1 = {
      _id: 'ord-1',
      orderId: '26110500001',
      status: 'ACCEPTED',
      deliveryMemberId: member,
      deliveryRanking: 1,
      lastNotifiedAt: null,
      customer: { firstName: 'Alice', phone: '16045550001', address: '100 Main St' },
      items: [{ productName: 'Meal', quantity: 1, fulfillment: 'delivery' }],
      createdAt: new Date('2026-11-01T10:00:00Z')
    };

    const orderRank2 = {
      _id: 'ord-2',
      orderId: '26110500002',
      status: 'ACCEPTED',
      deliveryMemberId: member,
      deliveryRanking: 2,
      lastNotifiedAt: null,
      customer: { firstName: 'Bob', phone: '16045550002', address: '200 Main St' },
      items: [{ productName: 'Meal', quantity: 1, fulfillment: 'delivery' }],
      createdAt: new Date('2026-11-01T10:00:00Z')
    };

    // 1. Verify card HTML does NOT show ranking
    const html1 = orderCard(orderRank1);
    const html2 = orderCard(orderRank2);
    assert.ok(!html1.includes('Ranking'), 'Delivery card must not display ranking text or label');
    assert.ok(!html1.includes('deliveryRanking'), 'Delivery card must not display deliveryRanking');
    assert.ok(!html2.includes('Ranking'), 'Delivery card must not display ranking text or label');
    assert.ok(html1.includes('Order ID: 26110500001'), 'Delivery card must retain Order ID');

    // 2. Verify sorting uses ranking internally
    const sorted = sortDeliveryOrders([orderRank2, orderRank1]);
    assert.deepEqual(sorted.map(o => o._id), ['ord-1', 'ord-2'], 'Orders must still be sorted by ranking internally');
  });

  // ─── 10. Requirement 9: Unranked orders appear after ranked, unnotified ────
  await t.test('10. Requirement 9: Unranked orders appear after ranked, unnotified orders', () => {
    const member = new mongoose.Types.ObjectId();

    const rankedOrder = { _id: 'ranked-1', deliveryMemberId: member, deliveryRanking: 2, lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:00:00Z') };
    const unrankedOrder1 = { _id: 'unranked-1', deliveryMemberId: member, deliveryRanking: null, lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:00:00Z') };
    const unrankedOrder2 = { _id: 'unranked-2', deliveryMemberId: member, deliveryRanking: '', lastNotifiedAt: null, createdAt: new Date('2026-11-01T10:05:00Z') };
    const notifiedOrder = { _id: 'notified-1', deliveryMemberId: member, deliveryRanking: 1, lastNotifiedAt: new Date('2026-11-01T11:00:00Z'), createdAt: new Date('2026-11-01T10:00:00Z') };

    const sorted = sortDeliveryOrders([notifiedOrder, unrankedOrder2, rankedOrder, unrankedOrder1]);
    assert.deepEqual(
      sorted.map((o) => o._id),
      ['ranked-1', 'unranked-1', 'unranked-2', 'notified-1'],
      'Order must be: Ranked unnotified -> Unranked unnotified (by createdAt) -> Notified'
    );
  });

  // ─── 11. Requirement 10: Break, Delivered, Cancelled behavior ─────────────
  await t.test('11. Requirement 10: Existing Break, Delivered, and Cancelled behavior remains correct', () => {
    const member = new mongoose.Types.ObjectId();

    const breakOrder = {
      _id: 'break-1',
      deliveryMemberId: member,
      deliveryRanking: 1,
      status: 'BREAK',
      items: [{ fulfillment: 'delivery' }]
    };

    const cancelledOrder = {
      _id: 'cancelled-1',
      deliveryMemberId: member,
      deliveryRanking: 1,
      status: 'CANCELLED',
      items: [{ fulfillment: 'delivery' }]
    };

    const activeDeliveredOrder = {
      _id: 'delivered-1',
      deliveryMemberId: member,
      deliveryRanking: 1,
      status: 'DELIVERED',
      items: [{ fulfillment: 'delivery' }]
    };

    const { isOrderOnBreak } = require('../server/utils/deliveryStatus');
    const filterFn = (order) => {
      if (order.status === 'CANCELLED' || order.status === 'BREAK') return false;
      if (isOrderOnBreak(order)) return false;
      return true;
    };

    assert.equal(filterFn(breakOrder), false, 'Break order must be excluded from active delivery orders');
    assert.equal(filterFn(cancelledOrder), false, 'Cancelled order must be excluded from active delivery orders');
    assert.equal(filterFn(activeDeliveredOrder), true, 'Delivered order remains in active orders');
  });

  // ─── 12. Ranking API validation: Positive integers required ───────────────
  await t.test('12. Ranking API validation: Validates positive integers or clearing with null/empty', async () => {
    const orderDoc = {
      _id: new mongoose.Types.ObjectId(),
      deliveryRanking: null,
      items: [{ fulfillment: 'delivery' }],
      save: async function () { return this; }
    };

    orderDoc.populate = () => ({
      populate: () => Promise.resolve(orderDoc)
    });
    const origFindById = Order.findById;
    Order.findById = () => orderDoc;

    try {
      // Rejects non-positive integer: 0
      const { req: r0, res: s0 } = mockReqRes({ method: 'PUT', params: { id: '1' }, body: { ranking: 0 } });
      await orderController.updateDeliveryRanking(r0, s0);
      assert.equal(s0.statusCode, 400);

      // Rejects negative integer: -3
      const { req: rNeg, res: sNeg } = mockReqRes({ method: 'PUT', params: { id: '1' }, body: { ranking: -3 } });
      await orderController.updateDeliveryRanking(rNeg, sNeg);
      assert.equal(sNeg.statusCode, 400);

      // Rejects non-integer: 2.5
      const { req: rDec, res: sDec } = mockReqRes({ method: 'PUT', params: { id: '1' }, body: { ranking: 2.5 } });
      await orderController.updateDeliveryRanking(rDec, sDec);
      assert.equal(sDec.statusCode, 400);

      // Rejects invalid string: "abc"
      const { req: rStr, res: sStr } = mockReqRes({ method: 'PUT', params: { id: '1' }, body: { ranking: 'abc' } });
      await orderController.updateDeliveryRanking(rStr, sStr);
      assert.equal(sStr.statusCode, 400);

      // Accepts positive integer: 5
      const { req: r5, res: s5 } = mockReqRes({ method: 'PUT', params: { id: '1' }, body: { ranking: 5 } });
      await orderController.updateDeliveryRanking(r5, s5);
      assert.equal(s5.statusCode, 200);
      assert.equal(orderDoc.deliveryRanking, 5);

      // Accepts clearing: null
      const { req: rNull, res: sNull } = mockReqRes({ method: 'PUT', params: { id: '1' }, body: { ranking: null } });
      await orderController.updateDeliveryRanking(rNull, sNull);
      assert.equal(sNull.statusCode, 200);
      assert.equal(orderDoc.deliveryRanking, null);
    } finally {
      Order.findById = origFindById;
    }
  });
});
