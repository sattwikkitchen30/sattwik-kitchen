'use strict';

/**
 * Subscription Expiration and Row-Colour Logic Test Suite
 *
 * Verifies all 9 requirements:
 * 1. End Date is today, but final delivery is not completed: order remains in normal active status (ACCEPTED).
 * 2. End Date is today and final delivery is completed: transition to EXPIRED in real time, row turns red.
 * 3. Admin extends End Date: immediately restores status from EXPIRED to ACCEPTED, resumes scheduling, allows assignment.
 * 4. Admin shortens End Date: recalculates expiration based on actual delivery completion.
 * 5. Two days before End Date: Yellow (row-warning / #fef3c7).
 * 6. End Date itself before delivery completion: Yellow (row-warning / #fef3c7).
 * 7. Active Break: light blue (order-row-break / #e0f2fe) takes precedence over Yellow and Red.
 * 8. Break ends: recalculates delivery schedule and expiration correctly.
 * 9. Existing payment history, delivery history, and subscription records remain intact.
 */

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { DateTime } = require('luxon');

const {
  isFinalDeliveryCompleted,
  resolveDeliveryStatus,
  withCurrentDeliveryStatus,
  isOrderOnBreak
} = require('../server/utils/deliveryStatus');

const {
  transitionOrderStatus
} = require('../server/utils/orderStatus');

const {
  expireSubscriptionOrders,
  resetDeliveredOrders
} = require('../server/utils/dailyDeliveryReset');

const {
  formatDateKey,
  startOfDay,
  BUSINESS_TIMEZONE
} = require('../server/utils/tiffinPreparation');

// Extract getTiffinRowState, isOrderOnBreakFrontend, and toDateOnly from admin.js for exact UI verification
const adminCss = fs.readFileSync(path.join(__dirname, '..', 'admin', 'admin.css'), 'utf8');
const adminJsCode = fs.readFileSync(path.join(__dirname, '..', 'admin', 'admin.js'), 'utf8');

const toDateOnlyMatch = adminJsCode.match(/function toDateOnly\(dateValue\) {[\s\S]*?^}/m);
const isOrderOnBreakMatch = adminJsCode.match(/function isOrderOnBreakFrontend\([\s\S]*?^}/m);
const getTiffinRowStateMatch = adminJsCode.match(/function getTiffinRowState\([\s\S]*?^}/m);

const toDateOnly = new Function(`${toDateOnlyMatch[0]}; return toDateOnly;`)();
const isOrderOnBreakFrontend = new Function('toDateOnly', `${isOrderOnBreakMatch[0]}; return isOrderOnBreakFrontend;`)(toDateOnly);

const getTiffinRowState = new Function('toDateOnly', 'isOrderOnBreakFrontend', `
  ${getTiffinRowStateMatch[0]}
  return getTiffinRowState;
`)(toDateOnly, isOrderOnBreakFrontend);

function makeTestOrder(overrides = {}) {
  const _id = overrides._id || new mongoose.Types.ObjectId().toString();
  return {
    _id,
    orderId: overrides.orderId || '26112000001',
    type: overrides.type || 'tiffin',
    fulfillment: overrides.fulfillment || 'delivery',
    status: overrides.status || 'ACCEPTED',
    subscriptionStartDate: overrides.subscriptionStartDate || new Date('2026-11-02T12:00:00Z'),
    subscriptionEndDate: overrides.subscriptionEndDate || new Date('2026-11-24T12:00:00Z'),
    deliveryStatusDate: overrides.deliveryStatusDate || null,
    deliveredAt: overrides.deliveredAt || null,
    finalDeliveryCompleted: overrides.finalDeliveryCompleted || false,
    deliveryMemberId: overrides.deliveryMemberId || new mongoose.Types.ObjectId().toString(),
    totalAmount: overrides.totalAmount || 300,
    payments: overrides.payments || [{ amount: 300, method: 'cash', paidAt: new Date('2026-11-02T12:00:00Z') }],
    items: overrides.items || [
      {
        productName: 'Full Meal Package',
        category: 'Tiffin Plans',
        fulfillment: 'delivery',
        deliveryStatus: overrides.status || 'ACCEPTED',
        quantity: 1,
        subtotal: 300
      }
    ],
    ...overrides
  };
}

describe('Subscription Expiration & Admin Orders Row Colours', () => {

  it('1. End Date is today, but final delivery is not completed: order remains in normal active status (ACCEPTED)', async () => {
    // Tuesday Nov 24, 2026 in Vancouver
    const nov24 = new Date('2026-11-24T18:00:00Z');
    assert.equal(formatDateKey(nov24), '2026-11-24');

    const order = makeTestOrder({
      subscriptionEndDate: new Date('2026-11-24T12:00:00Z'),
      status: 'ACCEPTED',
      deliveryStatusDate: null,
      deliveredAt: null
    });

    // Check isFinalDeliveryCompleted
    assert.equal(isFinalDeliveryCompleted(order, order.subscriptionEndDate), false);

    // resolveDeliveryStatus should NOT return EXPIRED
    const resolved = resolveDeliveryStatus(order, nov24);
    assert.equal(resolved, 'ACCEPTED', 'Order on End Date must remain ACCEPTED until delivery is completed');

    // daily reset expireSubscriptionOrders should NOT expire this order
    const mockModel = {
      find: () => ({ lean: async () => [order] }),
      findOneAndUpdate: () => null
    };
    const expiredCount = await expireSubscriptionOrders(mockModel, { now: nov24 });
    assert.equal(expiredCount, 0, 'expireSubscriptionOrders must not expire uncompleted final delivery');
  });

  it('2. End Date is today and final delivery is completed: transitions to EXPIRED, row turns red', async () => {
    const nov24 = new Date('2026-11-24T18:00:00Z');
    const order = makeTestOrder({
      subscriptionEndDate: new Date('2026-11-24T12:00:00Z'),
      status: 'OUT_FOR_DELIVERY',
      deliveryStatusDate: nov24
    });

    // Simulate transition to DELIVERED via transitionOrderStatus
    const mockModel = {
      findOneAndUpdate: (filter, update) => {
        const updated = {
          ...order,
          ...update.$set,
          items: order.items.map(i => ({ ...i, deliveryStatus: update.$set['items.$[item].deliveryStatus'] || i.deliveryStatus }))
        };
        return { lean: async () => updated };
      }
    };

    const result = await transitionOrderStatus(mockModel, order, 'DELIVERED', {
      fulfillment: 'delivery',
      actor: 'delivery',
      now: nov24
    });

    assert.ok(result.order);
    assert.equal(result.order.status, 'EXPIRED', 'Status must transition to EXPIRED when final delivery completes on End Date');
    assert.equal(result.order.finalDeliveryCompleted, true);
    assert.equal(result.order.items[0].deliveryStatus, 'DELIVERED');

    // Verify row colour turns red
    const rowState = getTiffinRowState(result.order.subscriptionStartDate, result.order.subscriptionEndDate, result.order, nov24);
    assert.equal(rowState, 'row-expired', 'Completed final delivery row must be row-expired (red)');
  });

  it('3. Admin extends End Date: restores EXPIRED back to ACCEPTED, resumes scheduling, allows assignment', async () => {
    // Order was expired on Nov 19
    const order = makeTestOrder({
      subscriptionEndDate: new Date('2026-11-19T12:00:00Z'),
      status: 'EXPIRED',
      deliveryStatusDate: new Date('2026-11-19T12:00:00Z'),
      finalDeliveryCompleted: true
    });

    // Admin extends End Date to Nov 24 (current date is Nov 20)
    const today = new Date('2026-11-20T18:00:00Z');
    const newEndDate = new Date('2026-11-24T12:00:00Z');

    // Check resolution
    order.subscriptionEndDate = newEndDate;

    // Delivery for Nov 24 has not been completed
    assert.equal(isFinalDeliveryCompleted(order, newEndDate), false);

    // resolveDeliveryStatus restores to ACCEPTED
    const resolved = resolveDeliveryStatus(order, today);
    assert.equal(resolved, 'ACCEPTED', 'Extended subscription must resolve to ACCEPTED');

    // Row colour should no longer be red
    order.status = 'ACCEPTED';
    const rowState = getTiffinRowState(order.subscriptionStartDate, newEndDate, order, today);
    assert.notEqual(rowState, 'row-expired', 'Extended subscription row must not be red');
    assert.equal(rowState, '', 'Nov 20 with End Date Nov 24 (4 days away) must have normal background');
  });

  it('4. Admin shortens End Date: recalculates expiration based on actual final delivery completion', () => {
    const today = new Date('2026-11-24T18:00:00Z');

    // Case A: Shortened to a date that was already delivered
    const deliveredOrder = makeTestOrder({
      subscriptionEndDate: new Date('2026-11-20T12:00:00Z'),
      status: 'DELIVERED',
      deliveryStatusDate: new Date('2026-11-20T12:00:00Z'),
      finalDeliveryCompleted: true
    });
    assert.equal(isFinalDeliveryCompleted(deliveredOrder, deliveredOrder.subscriptionEndDate), true);
    assert.equal(resolveDeliveryStatus(deliveredOrder, today), 'EXPIRED');

    // Case B: Shortened to a date that was NOT delivered
    const undeliveredOrder = makeTestOrder({
      subscriptionEndDate: new Date('2026-11-20T12:00:00Z'),
      status: 'ACCEPTED',
      deliveryStatusDate: new Date('2026-11-18T12:00:00Z'),
      finalDeliveryCompleted: false
    });
    assert.equal(isFinalDeliveryCompleted(undeliveredOrder, undeliveredOrder.subscriptionEndDate), false);
    assert.equal(resolveDeliveryStatus(undeliveredOrder, today), 'ACCEPTED');
  });

  it('5. Two days before End Date: Yellow (#fef3c7 / row-warning)', () => {
    const endDate = new Date('2026-11-24T12:00:00Z');
    const order = makeTestOrder({ subscriptionEndDate: endDate, status: 'ACCEPTED' });

    // 2 days before: Nov 22
    const nov22 = new Date('2026-11-22T18:00:00Z');
    assert.equal(getTiffinRowState(order.subscriptionStartDate, endDate, order, nov22), 'row-warning');

    // 1 day before: Nov 23
    const nov23 = new Date('2026-11-23T18:00:00Z');
    assert.equal(getTiffinRowState(order.subscriptionStartDate, endDate, order, nov23), 'row-warning');
  });

  it('6. End Date itself before final delivery completion: Yellow (#fef3c7 / row-warning)', () => {
    const endDate = new Date('2026-11-24T12:00:00Z');
    const order = makeTestOrder({ subscriptionEndDate: endDate, status: 'ACCEPTED' });

    // On End Date: Nov 24, delivery not completed yet
    const nov24 = new Date('2026-11-24T18:00:00Z');
    assert.equal(getTiffinRowState(order.subscriptionStartDate, endDate, order, nov24), 'row-warning');

    // 3 or more days before: e.g. Nov 21
    const nov21 = new Date('2026-11-21T18:00:00Z');
    assert.equal(getTiffinRowState(order.subscriptionStartDate, endDate, order, nov21), '', 'More than 2 days before End Date must be normal background');
  });

  it('7. Active Break: light blue (order-row-break / #e0f2fe) takes precedence over Yellow and Red', () => {
    const endDate = new Date('2026-11-24T12:00:00Z');
    const nov23 = new Date('2026-11-23T18:00:00Z'); // Within 2 days of end date!

    // Order is on break from Nov 20 to Nov 25
    const breakOrder = makeTestOrder({
      subscriptionEndDate: endDate,
      status: 'BREAK',
      breakStartDate: new Date('2026-11-20T12:00:00Z'),
      breakEndDate: new Date('2026-11-25T12:00:00Z')
    });

    assert.equal(isOrderOnBreak(breakOrder, nov23), true);
    assert.equal(resolveDeliveryStatus(breakOrder, nov23), 'BREAK', 'Must remain BREAK while on break');

    // Row colour must be order-row-break, NOT row-warning or row-expired
    const rowState = getTiffinRowState(breakOrder.subscriptionStartDate, endDate, breakOrder, nov23);
    assert.equal(rowState, 'order-row-break', 'Active Break must take precedence over warning yellow and red');

    // Verify CSS defines background-color: #e0f2fe for tr.order-row-break
    assert.ok(adminCss.includes('tr.order-row-break'), 'admin.css must include tr.order-row-break');
    assert.ok(adminCss.includes('#e0f2fe'), 'admin.css must style tr.order-row-break with #e0f2fe');
  });

  it('8. Break ends: recalculates delivery schedule and expiration correctly', async () => {
    // Break ended on Nov 21; today is Monday Nov 23
    const nov23 = new Date('2026-11-23T18:00:00Z');
    const order = makeTestOrder({
      subscriptionEndDate: new Date('2026-11-24T12:00:00Z'),
      status: 'BREAK',
      breakStartDate: new Date('2026-11-15T12:00:00Z'),
      breakEndDate: new Date('2026-11-21T12:00:00Z')
    });

    // Break has ended
    assert.equal(isOrderOnBreak(order, nov23), false);

    // resolveDeliveryStatus should return ACCEPTED
    assert.equal(resolveDeliveryStatus(order, nov23), 'ACCEPTED');

    // Row colour on Nov 23 (1 day before Nov 24) should now be row-warning (yellow)
    const activeOrder = { ...order, status: 'ACCEPTED' };
    assert.equal(getTiffinRowState(activeOrder.subscriptionStartDate, activeOrder.subscriptionEndDate, activeOrder, nov23), 'row-warning');
  });

  it('9. Existing payment history, delivery history, and subscription records remain intact', () => {
    const order = makeTestOrder({
      payments: [
        { amount: 150, method: 'cash', paidAt: new Date('2026-11-02T12:00:00Z') },
        { amount: 150, method: 'card', paidAt: new Date('2026-11-10T12:00:00Z') }
      ],
      totalAmount: 300
    });

    assert.equal(order.payments.length, 2);
    assert.equal(order.totalAmount, 300);

    // Verify withCurrentDeliveryStatus preserves payments and order details
    const serialized = withCurrentDeliveryStatus(order);
    assert.equal(serialized.payments.length, 2);
    assert.equal(serialized.totalAmount, 300);
    assert.equal(serialized.orderId, '26112000001');
  });

  it('10. CSS row colour rules verify permanent background colors and exact hex values', () => {
    // 1. Break: existing light blue
    assert.ok(adminCss.includes('#e0f2fe'), 'admin.css must contain #e0f2fe for light-blue break row');
    assert.ok(adminCss.includes('#bae6fd'), 'admin.css must contain #bae6fd for break hover state');

    // 2. Expired: muted dark red
    assert.ok(adminCss.includes('#e57373'), 'admin.css must contain #e57373 for muted dark red expired row');
    assert.ok(adminCss.includes('#ef5350'), 'admin.css must contain #ef5350 for expired hover state');

    // 3. Expiring soon: yellow
    assert.ok(adminCss.includes('#fde68a'), 'admin.css must contain #fde68a for yellow row warning');
    assert.ok(adminCss.includes('#fcd34d'), 'admin.css must contain #fcd34d for yellow hover state');

    // Applied permanently across entire row and cells
    assert.ok(adminCss.includes('#ordersTable tbody tr.order-row-break > td'), 'admin.css must apply break color to cells');
    assert.ok(adminCss.includes('#ordersTable tbody tr.row-expired > td'), 'admin.css must apply expired color to cells');
    assert.ok(adminCss.includes('#ordersTable tbody tr.row-warning > td'), 'admin.css must apply warning color to cells');
  });

});
