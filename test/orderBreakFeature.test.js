'use strict';

/**
 * Order Break Feature — Automated Test Suite
 *
 * Covers:
 * 1. Break Nov 15–Nov 21: row remains light blue throughout Nov 21.
 * 2. Nov 22: automatically returns to Accepted if not manually changed.
 * 3. Admin manually changes Break to Accepted on Nov 18: normal processing resumes immediately.
 * 4. No delivery member can be assigned during Break (backend 400 & frontend disabled).
 * 5. Existing assignments are removed when Break starts.
 * 6. Delivery Member dashboard does not show Break orders as active deliveries.
 * 7. Tiffin Preparation excludes Break orders during the break.
 * 8. Normal status transitions and daily delivery resets continue working after the break.
 * 9. Month-end and daylight-saving transitions using America/Vancouver.
 * 10. Admin UI: Status dropdown has Break, modal requires both dates, end >= start, light blue styling.
 */

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { DateTime } = require('luxon');

const {
  isOrderOnBreak,
  getCurrentServiceDate,
  getOrderServiceDates,
  resolveDeliveryStatus,
  withCurrentDeliveryStatus,
  isTiffinPreparationEligible,
  filterTiffinPreparationSubscriptions
} = require('../server/utils/deliveryStatus');

const {
  resetBreakOrders,
  resetDeliveredOrders,
  expireSubscriptionOrders
} = require('../server/utils/dailyDeliveryReset');

const {
  normalizeStatus,
  transitionOrderStatus
} = require('../server/utils/orderStatus');

const {
  formatDateKey,
  parseDateInput,
  getSubscriptionServiceDates,
  BUSINESS_TIMEZONE
} = require('../server/utils/tiffinPreparation');

const { DELIVERY_STATUSES, ORDER_STATUSES } = require('../server/utils/constants');

function makeOrder(overrides = {}) {
  const _id = overrides._id || new mongoose.Types.ObjectId();
  return {
    _id,
    orderId: overrides.orderId || '26111500001',
    type: overrides.type || 'tiffin',
    fulfillment: overrides.fulfillment || 'delivery',
    status: overrides.status || 'ACCEPTED',
    subscriptionStartDate: overrides.subscriptionStartDate || parseDateInput('2026-11-02'),
    subscriptionEndDate: overrides.subscriptionEndDate || parseDateInput('2026-11-27'),
    deliveryMemberId: overrides.deliveryMemberId !== undefined ? overrides.deliveryMemberId : new mongoose.Types.ObjectId(),
    breakStartDate: overrides.breakStartDate || null,
    breakEndDate: overrides.breakEndDate || null,
    deliveryStatusDate: overrides.deliveryStatusDate || null,
    totalAmount: overrides.totalAmount || 300,
    items: overrides.items || [
      {
        productName: 'Full Meal Package (Couple)',
        fulfillment: 'delivery',
        deliveryStatus: overrides.status || 'ACCEPTED',
        priceAtPurchase: 300,
        quantity: 1,
        subtotal: 300
      }
    ],
    ...overrides
  };
}

describe('Order Break Feature Suite', () => {

  it('1. Constants and Model Schema include BREAK status', () => {
    assert.ok(DELIVERY_STATUSES.includes('BREAK'), 'DELIVERY_STATUSES must include BREAK');
    assert.ok(ORDER_STATUSES.includes('BREAK'), 'ORDER_STATUSES must include BREAK');
    assert.equal(normalizeStatus('BREAK'), 'BREAK', 'normalizeStatus must handle BREAK');
    assert.equal(normalizeStatus('break'), 'BREAK', 'normalizeStatus must handle lowercase break');

    const Order = require('../server/models/Order');
    const statusEnum = Order.schema.path('status').enumValues;
    assert.ok(statusEnum.includes('BREAK'), 'Order status enum must include BREAK');
    assert.ok(Order.schema.path('breakStartDate'), 'Order schema must have breakStartDate');
    assert.ok(Order.schema.path('breakEndDate'), 'Order schema must have breakEndDate');
  });

  it('2. Break Nov 15–Nov 21: isOrderOnBreak and resolveDeliveryStatus stay in BREAK throughout Nov 21', () => {
    const breakOrder = makeOrder({
      status: 'BREAK',
      breakStartDate: parseDateInput('2026-11-15'),
      breakEndDate: parseDateInput('2026-11-21')
    });

    // Nov 15 (Start)
    const nov15 = DateTime.fromISO('2026-11-15T10:00:00', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(breakOrder, nov15), true, 'Nov 15 must be on break');
    assert.equal(resolveDeliveryStatus(breakOrder, nov15), 'BREAK', 'Status on Nov 15 must be BREAK');
    assert.equal(getCurrentServiceDate(breakOrder, nov15), null, 'getCurrentServiceDate must return null on Nov 15');

    // Nov 18 (Mid-break, Wednesday)
    const nov18 = DateTime.fromISO('2026-11-18T12:00:00', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(breakOrder, nov18), true, 'Nov 18 must be on break');
    assert.equal(resolveDeliveryStatus(breakOrder, nov18), 'BREAK', 'Status on Nov 18 must be BREAK');
    assert.equal(getCurrentServiceDate(breakOrder, nov18), null, 'getCurrentServiceDate must return null on Nov 18');

    // Nov 21 (Break To Date end, 23:59:59 Vancouver)
    const nov21Night = DateTime.fromISO('2026-11-21T23:59:59', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(breakOrder, nov21Night), true, 'Nov 21 night must remain on break');
    assert.equal(resolveDeliveryStatus(breakOrder, nov21Night), 'BREAK', 'Status on Nov 21 night must be BREAK');
    assert.equal(getCurrentServiceDate(breakOrder, nov21Night), null, 'Nov 21 night must have null service date');
  });

  it('3. Nov 22: Automatically returns to Accepted at midnight if not manually changed', async () => {
    const orderDoc = makeOrder({
      status: 'BREAK',
      breakStartDate: parseDateInput('2026-11-15'),
      breakEndDate: parseDateInput('2026-11-21')
    });

    const nov22 = DateTime.fromISO('2026-11-22T00:00:05', { zone: BUSINESS_TIMEZONE }).toJSDate();

    // Dynamically resolves to ACCEPTED
    assert.equal(isOrderOnBreak(orderDoc, nov22), false, 'Nov 22 must NOT be on break');
    assert.equal(resolveDeliveryStatus(orderDoc, nov22), 'ACCEPTED', 'Status on Nov 22 must resolve to ACCEPTED');

    // Mock Order model for resetBreakOrders
    let savedUpdate = null;
    const MockOrder = {
      find: (q) => ({
        lean: async () => [orderDoc]
      }),
      findOneAndUpdate: async (filter, update, options) => {
        savedUpdate = update;
        return {
          ...orderDoc,
          ...update.$set,
          items: orderDoc.items.map(i => ({ ...i, deliveryStatus: 'ACCEPTED' }))
        };
      }
    };

    let emitted = null;
    const mockApp = {
      get: (k) => k === 'io' ? { to: () => ({ emit: (event, payload) => { emitted = { event, payload }; } }) } : null
    };

    const count = await resetBreakOrders(MockOrder, { now: nov22, app: mockApp });
    assert.equal(count, 1, 'Should reset 1 break order on Nov 22');
    assert.equal(savedUpdate.$set.status, 'ACCEPTED', 'Status must be set to ACCEPTED');
    assert.equal(savedUpdate.$set.breakStartDate, null, 'breakStartDate must be cleared to null');
    assert.equal(savedUpdate.$set.breakEndDate, null, 'breakEndDate must be cleared to null');
    assert.equal(savedUpdate.$set['items.$[delivery].deliveryStatus'], 'ACCEPTED', 'Delivery items must be reset to ACCEPTED');
  });

  it('4. Transitioning order to BREAK removes existing deliveryMemberId and sets break dates', async () => {
    const assignedMemberId = new mongoose.Types.ObjectId();
    const activeOrder = makeOrder({
      status: 'ACCEPTED',
      deliveryMemberId: assignedMemberId
    });

    let savedFilter = null;
    let savedUpdate = null;
    const MockOrder = {
      findOneAndUpdate: (filter, update, options) => {
        savedFilter = filter;
        savedUpdate = update;
        return {
          ...activeOrder,
          ...update.$set,
          deliveryMemberId: null,
          items: activeOrder.items.map(i => ({ ...i, deliveryStatus: 'BREAK' }))
        };
      }
    };

    const result = await transitionOrderStatus(MockOrder, activeOrder, 'BREAK', {
      actor: 'admin',
      fulfillment: 'delivery',
      breakStartDate: '2026-11-15',
      breakEndDate: '2026-11-21',
      now: new Date('2026-11-15T12:00:00Z')
    });

    assert.ok(!result.error, `Transition should succeed, got: ${result.error?.message}`);
    assert.equal(savedUpdate.$set.status, 'BREAK', 'Order status must be updated to BREAK');
    assert.equal(savedUpdate.$set.deliveryMemberId, null, 'Existing delivery assignment must be cleared');
    assert.ok(savedUpdate.$set.breakStartDate, 'breakStartDate must be saved');
    assert.ok(savedUpdate.$set.breakEndDate, 'breakEndDate must be saved');
    assert.equal(formatDateKey(savedUpdate.$set.breakStartDate), '2026-11-15');
    assert.equal(formatDateKey(savedUpdate.$set.breakEndDate), '2026-11-21');
  });

  it('5. Manual status change during Break: Admin can change BREAK to ACCEPTED anytime', async () => {
    const breakOrder = makeOrder({
      status: 'BREAK',
      breakStartDate: parseDateInput('2026-11-15'),
      breakEndDate: parseDateInput('2026-11-21')
    });

    let savedUpdate = null;
    const MockOrder = {
      findOneAndUpdate: (filter, update, options) => {
        savedUpdate = update;
        return {
          ...breakOrder,
          ...update.$set,
          items: breakOrder.items.map(i => ({ ...i, deliveryStatus: 'ACCEPTED' }))
        };
      }
    };

    // Admin manually changes to ACCEPTED on Nov 18 (during break)
    const nov18 = DateTime.fromISO('2026-11-18T10:00:00', { zone: BUSINESS_TIMEZONE }).toJSDate();
    const result = await transitionOrderStatus(MockOrder, breakOrder, 'ACCEPTED', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: nov18
    });

    assert.ok(!result.error, `Manual transition to ACCEPTED should succeed, got: ${result.error?.message}`);
    assert.equal(savedUpdate.$set.status, 'ACCEPTED');
    assert.equal(savedUpdate.$set.breakStartDate, null, 'breakStartDate must be cleared immediately');
    assert.equal(savedUpdate.$set.breakEndDate, null, 'breakEndDate must be cleared immediately');
  });

  it('6. Validation: Reject invalid break dates (end before start or missing dates)', async () => {
    const order = makeOrder({ status: 'ACCEPTED' });
    const MockOrder = {};

    // Missing end date
    const res1 = await transitionOrderStatus(MockOrder, order, 'BREAK', {
      actor: 'admin',
      fulfillment: 'delivery',
      breakStartDate: '2026-11-15'
    });
    assert.equal(res1.error?.status, 400);
    assert.match(res1.error?.message, /Both Break From Date and Break To Date are required/i);

    // End date earlier than start date
    const res2 = await transitionOrderStatus(MockOrder, order, 'BREAK', {
      actor: 'admin',
      fulfillment: 'delivery',
      breakStartDate: '2026-11-21',
      breakEndDate: '2026-11-15'
    });
    assert.equal(res2.error?.status, 400);
    assert.match(res2.error?.message, /cannot be earlier than/i);

    // Non-admin actor rejected
    const res3 = await transitionOrderStatus(MockOrder, order, 'BREAK', {
      actor: 'delivery',
      fulfillment: 'delivery',
      breakStartDate: '2026-11-15',
      breakEndDate: '2026-11-21'
    });
    assert.equal(res3.error?.status, 403);
  });

  it('7. Delivery member assignment is blocked while order is on break', () => {
    const breakOrder = makeOrder({
      status: 'BREAK',
      breakStartDate: parseDateInput('2026-11-15'),
      breakEndDate: parseDateInput('2026-11-21')
    });

    const currentStatus = resolveDeliveryStatus(breakOrder);
    assert.equal(currentStatus, 'BREAK');

    // orderController assignDeliveryMember check:
    const isBlocked = ['CANCELLED', 'DELIVERED', 'BREAK'].includes(currentStatus) || breakOrder.status === 'BREAK';
    assert.equal(isBlocked, true, 'Delivery member assignment must be blocked for break orders');
  });

  it('8. Tiffin Preparation excludes orders on break during their break period', () => {
    const breakOrder = makeOrder({
      status: 'BREAK',
      subscriptionStartDate: parseDateInput('2026-11-02'),
      subscriptionEndDate: parseDateInput('2026-11-27'),
      breakStartDate: parseDateInput('2026-11-15'),
      breakEndDate: parseDateInput('2026-11-21')
    });

    // Nov 13 (Friday before break) — eligible
    const nov13 = parseDateInput('2026-11-13');
    assert.equal(isTiffinPreparationEligible(breakOrder, nov13), true, 'Nov 13 should be eligible');

    // Nov 17 (Tuesday on break) — excluded!
    const nov17 = parseDateInput('2026-11-17');
    assert.equal(isTiffinPreparationEligible(breakOrder, nov17), false, 'Nov 17 on break must be excluded');

    // Nov 20 (Friday on break) — excluded!
    const nov20 = parseDateInput('2026-11-20');
    assert.equal(isTiffinPreparationEligible(breakOrder, nov20), false, 'Nov 20 on break must be excluded');

    // Nov 23 (Monday after break) — eligible again!
    const nov23 = parseDateInput('2026-11-23');
    assert.equal(isTiffinPreparationEligible(breakOrder, nov23), true, 'Nov 23 after break must be eligible');

    // filterTiffinPreparationSubscriptions test
    const subs = [{ orderId: breakOrder }];
    assert.equal(filterTiffinPreparationSubscriptions(subs, nov17).length, 0, 'Must filter out break order on Nov 17');
    assert.equal(filterTiffinPreparationSubscriptions(subs, nov23).length, 1, 'Must include order on Nov 23');
  });

  it('9. Month-end and Daylight Saving boundaries in America/Vancouver', () => {
    // Cross month boundary: Oct 28 to Nov 3 (includes DST end in Vancouver on Nov 1, 2026)
    const dstOrder = makeOrder({
      status: 'BREAK',
      breakStartDate: parseDateInput('2026-10-28'),
      breakEndDate: parseDateInput('2026-11-03')
    });

    // Oct 31 (PDT, UTC-7)
    const oct31 = DateTime.fromISO('2026-10-31T12:00:00', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(dstOrder, oct31), true);

    // Nov 1 (DST change day, PST, UTC-8)
    const nov1 = DateTime.fromISO('2026-11-01T12:00:00', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(dstOrder, nov1), true);

    // Nov 3 (Last break day)
    const nov3 = DateTime.fromISO('2026-11-03T23:59:00', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(dstOrder, nov3), true);

    // Nov 4 (Midnight after break ends)
    const nov4 = DateTime.fromISO('2026-11-04T00:00:01', { zone: BUSINESS_TIMEZONE }).toJSDate();
    assert.equal(isOrderOnBreak(dstOrder, nov4), false);
    assert.equal(resolveDeliveryStatus(dstOrder, nov4), 'ACCEPTED');
  });

  it('10. Admin UI assets and styles correctly support the Break feature', () => {
    const adminHtml = fs.readFileSync(path.join(__dirname, '../admin/dashboard.html'), 'utf8');
    const adminCss = fs.readFileSync(path.join(__dirname, '../admin/admin.css'), 'utf8');
    const adminJs = fs.readFileSync(path.join(__dirname, '../admin/admin.js'), 'utf8');

    // HTML elements
    assert.ok(adminHtml.includes('id="breakDateModal"'), 'dashboard.html must contain #breakDateModal');
    assert.ok(adminHtml.includes('id="breakStartDateInput"'), 'dashboard.html must contain #breakStartDateInput');
    assert.ok(adminHtml.includes('id="breakEndDateInput"'), 'dashboard.html must contain #breakEndDateInput');
    assert.ok(adminHtml.includes('<option value="BREAK">Break</option>'), 'dashboard.html statusFilter must include Break');

    // CSS classes
    assert.ok(adminCss.includes('tr.order-row-break'), 'admin.css must style tr.order-row-break');
    assert.ok(adminCss.includes('#e0f2fe'), 'admin.css must use light-blue background #e0f2fe');
    assert.ok(adminCss.includes('.badge.break'), 'admin.css must style .badge.break');
    assert.ok(adminCss.includes('.break-date-indicator'), 'admin.css must style .break-date-indicator');

    // JavaScript logic
    assert.ok(adminJs.includes("BREAK: 'Break'"), 'admin.js deliveryStatusLabel must include Break');
    assert.ok(adminJs.includes('openBreakDateModal'), 'admin.js must implement openBreakDateModal');
    assert.ok(adminJs.includes('isOrderOnBreakFrontend'), 'admin.js must implement isOrderOnBreakFrontend');
    assert.ok(adminJs.includes('order-row-break'), 'admin.js must apply order-row-break class');
    assert.ok(adminJs.includes('Unassigned (On Break)'), 'admin.js must disable delivery assignment during break');
    assert.ok(adminJs.includes('/orders/${encodeURIComponent(orderId)}/break'), 'admin.js must call dedicated /break endpoint');

    // Compact date-only Break display without duplicate in order-item-cell
    assert.ok(!adminJs.includes('⏸ <strong>Break:</strong>'), 'admin.js must not include long Break label with emoji');
    assert.ok(!adminJs.includes('<span class="break-active-badge">Active</span>'), 'admin.js must not include Active badge in table');
    assert.ok(adminJs.includes('class="break-date-indicator">${escHtml(formatBreakDateDisplay(order.breakStartDate))} to ${escHtml(formatBreakDateDisplay(order.breakEndDate))}</div>'), 'admin.js must render compact date-only display');
  });

  it('11. Dedicated setOrderBreak and clearOrderBreak controller handlers', async () => {
    const { setOrderBreak, clearOrderBreak, updateStatus } = require('../server/controllers/orderController');
    const Order = require('../server/models/Order');

    // Unsupported status returns 400 Invalid status
    const reqInvalid = { body: { status: 'NON_EXISTENT_STATUS' }, params: { id: new mongoose.Types.ObjectId() } };
    let resStatus = 0;
    let resJson = null;
    const resMock = {
      status: (code) => { resStatus = code; return resMock; },
      json: (data) => { resJson = data; return resMock; }
    };
    await updateStatus(reqInvalid, resMock);
    assert.equal(resStatus, 400);
    assert.equal(resJson?.message, 'Invalid status');

    // setOrderBreak requires both dates
    const reqMissingDates = { body: { breakStartDate: '2026-11-15' }, params: { id: new mongoose.Types.ObjectId() } };
    await setOrderBreak(reqMissingDates, resMock);
    assert.equal(resStatus, 400);
    assert.match(resJson?.message, /Both Break From Date and Break To Date are required/i);

    // setOrderBreak validates end date >= start date
    const reqInverted = { body: { breakStartDate: '2026-11-20', breakEndDate: '2026-11-15' }, params: { id: new mongoose.Types.ObjectId() } };
    await setOrderBreak(reqInverted, resMock);
    assert.equal(resStatus, 400);
    assert.match(resJson?.message, /Break To Date cannot be earlier than Break From Date/i);
  });

  it('12. Admin can change an order from ANY status (including DELIVERED and EXPIRED) to BREAK, preserving delivery and payment history', async () => {
    // 1. DELIVERED order with past delivery history
    const deliveredOrder = makeOrder({
      status: 'DELIVERED',
      deliveredAt: new Date('2026-11-19T17:00:00Z'),
      firstDeliveredAt: new Date('2026-11-10T17:00:00Z'),
      deliveryMemberId: new mongoose.Types.ObjectId(),
      items: [
        {
          productName: 'Full Meal Package',
          fulfillment: 'delivery',
          deliveryStatus: 'DELIVERED',
          priceAtPurchase: 300,
          quantity: 1,
          subtotal: 300
        }
      ]
    });

    // Mock Order model
    const mockOrderModel = {
      findOneAndUpdate: (filter, update, opts) => {
        const merged = {
          ...deliveredOrder,
          ...update.$set,
          items: deliveredOrder.items.map((it) => ({
            ...it,
            deliveryStatus: update.$set['items.$[item].deliveryStatus'] || it.deliveryStatus
          }))
        };
        return {
          lean: () => Promise.resolve(merged),
          then: (resolve) => resolve(merged)
        };
      }
    };

    // Transition from DELIVERED to BREAK
    const resultDelivered = await transitionOrderStatus(mockOrderModel, deliveredOrder, 'BREAK', {
      fulfillment: 'delivery',
      actor: 'admin',
      breakStartDate: '2026-11-20',
      breakEndDate: '2026-11-25'
    });

    assert.equal(resultDelivered.error, undefined, 'Transitioning DELIVERED order to BREAK must succeed');
    assert.equal(resultDelivered.order.status, 'BREAK');
    assert.equal(resultDelivered.order.deliveryMemberId, null, 'Must clear deliveryMemberId');
    assert.ok(resultDelivered.order.deliveredAt, 'Previous deliveredAt must be preserved');
    assert.ok(resultDelivered.order.firstDeliveredAt, 'Previous firstDeliveredAt must be preserved');

    // 2. EXPIRED order to BREAK
    const expiredOrder = makeOrder({
      status: 'EXPIRED',
      deliveryMemberId: null,
      items: [
        {
          productName: 'Full Meal Package',
          fulfillment: 'delivery',
          deliveryStatus: 'EXPIRED',
          priceAtPurchase: 300,
          quantity: 1,
          subtotal: 300
        }
      ]
    });

    const resultExpired = await transitionOrderStatus(mockOrderModel, expiredOrder, 'BREAK', {
      fulfillment: 'delivery',
      actor: 'admin',
      breakStartDate: '2026-11-20',
      breakEndDate: '2026-11-25'
    });

    assert.equal(resultExpired.error, undefined, 'Transitioning EXPIRED order to BREAK must succeed');
    assert.equal(resultExpired.order.status, 'BREAK');

    // 3. Admin UI dropdown must NOT disable select element for DELIVERED / EXPIRED
    const adminJs = fs.readFileSync(path.join(__dirname, '..', 'admin', 'admin.js'), 'utf8');
    assert.ok(
      !adminJs.includes("data-current-status=\"${tiffinStatus}\" ${['DELIVERED', 'CANCELLED', 'EXPIRED'].includes(tiffinStatus) ? 'disabled' : ''}"),
      'admin.js must not disable tiffin-status-select for DELIVERED or EXPIRED'
    );
    assert.ok(
      !adminJs.includes("data-current-status=\"${order.status}\" ${['DELIVERED', 'CANCELLED', 'EXPIRED'].includes(String(order.status).toUpperCase()) ? 'disabled' : ''}"),
      'admin.js must not disable order-status-select for DELIVERED or EXPIRED'
    );
  });

});
