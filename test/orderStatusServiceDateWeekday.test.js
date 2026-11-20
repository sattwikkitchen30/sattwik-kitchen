'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { DateTime } = require('luxon');

const { transitionOrderStatus } = require('../server/utils/orderStatus');
const {
  getOrderServiceDates,
  getCurrentServiceDate,
  resolveDeliveryStatus,
  withCurrentDeliveryStatus,
  isTiffinPreparationEligible
} = require('../server/utils/deliveryStatus');
const {
  formatDateKey,
  getSubscriptionServiceDates,
  isServiceDay,
  startOfDay,
  BUSINESS_TIMEZONE
} = require('../server/utils/tiffinPreparation');
const { resetDeliveredOrders } = require('../server/utils/dailyDeliveryReset');

function makeDeliveryOrder(overrides = {}) {
  const startDate = overrides.subscriptionStartDate || new Date('2026-11-03T00:00:00.000Z');
  const serviceInfo = getSubscriptionServiceDates(startDate);
  return {
    _id: overrides._id || new mongoose.Types.ObjectId().toString(),
    orderId: overrides.orderId || '26110300001',
    type: overrides.type || 'tiffin',
    fulfillment: overrides.fulfillment || 'delivery',
    status: overrides.status || 'ACCEPTED',
    placedAt: overrides.placedAt || new Date('2026-11-01T15:00:00.000Z'),
    subscriptionStartDate: startDate,
    subscriptionEndDate: overrides.subscriptionEndDate || serviceInfo.endDate,
    deliveryStatusDate: overrides.deliveryStatusDate || serviceInfo.serviceDates[0],
    totalAmount: overrides.totalAmount || 300.00,
    deliveryMemberId: Object.prototype.hasOwnProperty.call(overrides, 'deliveryMemberId')
      ? overrides.deliveryMemberId
      : 'delivery-member-123',
    items: overrides.items || [
      {
        productName: 'Full Meal — Couple',
        category: 'Tiffin Plans',
        fulfillment: 'delivery',
        deliveryStatus: overrides.status || 'ACCEPTED',
        priceAtPurchase: 300.00,
        quantity: 1,
        subtotal: 300.00
      }
    ]
  };
}

function mockModel(order) {
  const calls = [];
  return {
    calls,
    findOneAndUpdate(filter, update, options) {
      calls.push({ filter, update, options });
      if (filter.status !== order.status) return { lean: async () => null };
      if (filter.deliveryMemberId && String(filter.deliveryMemberId) !== String(order.deliveryMemberId)) {
        return { lean: async () => null };
      }
      for (const [key, value] of Object.entries(update.$set || {})) {
        const itemField = /^items\.\$\[item\]\.deliveryStatus$/.test(key);
        if (itemField) {
          order.items.forEach((item) => {
            if (item.fulfillment === 'delivery') item.deliveryStatus = value;
          });
        } else {
          order[key] = value;
        }
      }
      return { lean: async () => ({ ...order, items: order.items.map((item) => ({ ...item })) }) };
    }
  };
}

test('Tuesday, November 3, 2026 Business Service Day & Status Transitions', async (t) => {

  await t.test('1. November 3, 2026 is recognized as Tuesday and an active service day in America/Vancouver', () => {
    // 10:00 AM Ottawa time (EST = UTC-5) is 15:00 UTC = 7:00 AM Vancouver (PST = UTC-8)
    const ottawaMorningUtc = new Date('2026-11-03T15:00:00.000Z');
    assert.equal(formatDateKey(ottawaMorningUtc), '2026-11-03');
    assert.equal(isServiceDay(ottawaMorningUtc), true);

    // Midday Vancouver (12:00 PM PST = 20:00 UTC = 3:00 PM EST)
    const vancouverNoonUtc = new Date('2026-11-03T20:00:00.000Z');
    assert.equal(formatDateKey(vancouverNoonUtc), '2026-11-03');
    assert.equal(isServiceDay(vancouverNoonUtc), true);

    // End of business day Vancouver (18:00 PST = 2026-11-04T02:00:00.000Z)
    const vancouverEveningUtc = new Date('2026-11-04T02:00:00.000Z');
    assert.equal(formatDateKey(vancouverEveningUtc), '2026-11-03');
    assert.equal(isServiceDay(vancouverEveningUtc), true);
  });

  await t.test('2. Order scheduled for Tuesday, Nov 3 can transition from ACCEPTED to OUT_FOR_DELIVERY and DELIVERED on Nov 3', async () => {
    const ottawaTimeNov3 = new Date('2026-11-03T16:00:00.000Z'); // 11:00 AM Ottawa EST / 8:00 AM Vancouver PST
    const order = makeDeliveryOrder({
      status: 'ACCEPTED',
      subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z')
    });
    const model = mockModel(order);

    // 1. Transition ACCEPTED -> OUT_FOR_DELIVERY
    const outResult = await transitionOrderStatus(model, order, 'OUT_FOR_DELIVERY', {
      actor: 'delivery',
      fulfillment: 'delivery',
      now: ottawaTimeNov3
    });

    assert.equal(outResult.error, undefined, 'Transition to OUT_FOR_DELIVERY should succeed on Tuesday Nov 3');
    assert.equal(outResult.order.status, 'OUT_FOR_DELIVERY');
    assert.equal(outResult.order.items[0].deliveryStatus, 'OUT_FOR_DELIVERY');
    assert.ok(outResult.order.outForDeliveryAt);

    // 2. Transition OUT_FOR_DELIVERY -> DELIVERED
    const delResult = await transitionOrderStatus(model, order, 'DELIVERED', {
      actor: 'delivery',
      fulfillment: 'delivery',
      now: ottawaTimeNov3
    });

    assert.equal(delResult.error, undefined, 'Transition to DELIVERED should succeed on Tuesday Nov 3');
    assert.equal(delResult.order.status, 'DELIVERED');
    assert.equal(delResult.order.items[0].deliveryStatus, 'DELIVERED');
    assert.ok(delResult.order.deliveredAt);
  });

  await t.test('3. OUT_FOR_DELIVERY is rejected if no delivery member is assigned', async () => {
    const ottawaTimeNov3 = new Date('2026-11-03T16:00:00.000Z');
    const unassignedOrder = makeDeliveryOrder({
      status: 'ACCEPTED',
      deliveryMemberId: null,
      subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z')
    });
    const model = mockModel(unassignedOrder);

    const result = await transitionOrderStatus(model, unassignedOrder, 'OUT_FOR_DELIVERY', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: ottawaTimeNov3
    });

    assert.ok(result.error);
    assert.equal(result.error.status, 400);
    assert.equal(result.error.message, 'Choose a delivery member.');
  });

  await t.test('4. Weekend attempts (Saturday Nov 7, Sunday Nov 8) are strictly rejected with "No delivery service is scheduled for today."', async () => {
    const saturday = new Date('2026-11-07T18:00:00.000Z'); // Saturday Nov 7
    const sunday = new Date('2026-11-08T18:00:00.000Z'); // Sunday Nov 8

    assert.equal(isServiceDay(saturday), false);
    assert.equal(isServiceDay(sunday), false);

    const orderSat = makeDeliveryOrder({ status: 'ACCEPTED', subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z') });
    const satResult = await transitionOrderStatus(mockModel(orderSat), orderSat, 'OUT_FOR_DELIVERY', {
      actor: 'delivery',
      now: saturday
    });
    assert.ok(satResult.error);
    assert.equal(satResult.error.status, 400);
    assert.equal(satResult.error.message, 'No delivery service is scheduled for today.');

    const orderSun = makeDeliveryOrder({ status: 'ACCEPTED', subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z') });
    const sunResult = await transitionOrderStatus(mockModel(orderSun), orderSun, 'OUT_FOR_DELIVERY', {
      actor: 'delivery',
      now: sunday
    });
    assert.ok(sunResult.error);
    assert.equal(sunResult.error.status, 400);
    assert.equal(sunResult.error.message, 'No delivery service is scheduled for today.');
  });

  await t.test('5. Attempt before scheduled start date (Monday Nov 2) is rejected with "No delivery service is scheduled for today."', async () => {
    const mondayNov2 = new Date('2026-11-02T18:00:00.000Z'); // Monday Nov 2
    assert.equal(formatDateKey(mondayNov2), '2026-11-02');

    const order = makeDeliveryOrder({
      status: 'ACCEPTED',
      subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z')
    });

    const result = await transitionOrderStatus(mockModel(order), order, 'OUT_FOR_DELIVERY', {
      actor: 'delivery',
      now: mondayNov2
    });

    assert.ok(result.error);
    assert.equal(result.error.status, 400);
    assert.equal(result.error.message, 'No delivery service is scheduled for today.');
  });

  await t.test('6. Delivery product order with pickupDate instead of subscriptionStartDate works seamlessly', async () => {
    const ottawaTimeNov3 = new Date('2026-11-03T16:00:00.000Z');
    const orderWithPickupDate = {
      _id: new mongoose.Types.ObjectId().toString(),
      orderId: '26110300099',
      type: 'product',
      fulfillment: 'delivery',
      status: 'ACCEPTED',
      pickupDate: new Date('2026-11-03T00:00:00.000Z'),
      subscriptionStartDate: null,
      subscriptionEndDate: null,
      deliveryMemberId: 'delivery-member-123',
      items: [
        {
          productName: 'Trial Pack (Couple)',
          fulfillment: 'delivery',
          deliveryStatus: 'ACCEPTED',
          quantity: 1
        }
      ]
    };

    const serviceDates = getOrderServiceDates(orderWithPickupDate);
    assert.ok(serviceDates.length > 0, 'Service dates should be derived from pickupDate when subscriptionStartDate is absent');
    assert.equal(formatDateKey(serviceDates[0]), '2026-11-03');

    const currentService = getCurrentServiceDate(orderWithPickupDate, ottawaTimeNov3);
    assert.ok(currentService, 'Current service date should be active for today');
    assert.equal(formatDateKey(currentService), '2026-11-03');

    const result = await transitionOrderStatus(mockModel(orderWithPickupDate), orderWithPickupDate, 'OUT_FOR_DELIVERY', {
      actor: 'delivery',
      now: ottawaTimeNov3
    });
    assert.equal(result.error, undefined);
    assert.equal(result.order.status, 'OUT_FOR_DELIVERY');
  });

  await t.test('7. Tiffin Preparation eligibility includes scheduled orders on Tuesday, November 3, 2026', () => {
    const nov3 = new Date('2026-11-03T18:00:00.000Z');
    const order = makeDeliveryOrder({
      status: 'ACCEPTED',
      subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z')
    });

    const eligible = isTiffinPreparationEligible(order, nov3);
    assert.equal(eligible, true, 'Order scheduled for Nov 3 must be eligible in Tiffin Preparation on Nov 3');

    // On Saturday Nov 7, order must NOT be eligible
    const sat = new Date('2026-11-07T18:00:00.000Z');
    assert.equal(isTiffinPreparationEligible(order, sat), false, 'Order must NOT be eligible in Tiffin Preparation on weekend');
  });

  await t.test('8. Next-service-day reset operates accurately on Wednesday, November 4, 2026 for orders delivered on Tuesday', async () => {
    const deliveredOrder = makeDeliveryOrder({
      status: 'DELIVERED',
      subscriptionStartDate: new Date('2026-11-03T00:00:00.000Z'),
      subscriptionEndDate: new Date('2026-11-30T00:00:00.000Z'),
      deliveryStatusDate: new Date('2026-11-03T18:00:00.000Z')
    });

    const wednesdayNov4 = new Date('2026-11-04T16:00:00.000Z'); // Wednesday Nov 4
    const ordersArray = [deliveredOrder];

    const mockOrderModel = {
      find(query) {
        return {
          lean: async () => ordersArray.filter((o) => {
            if (query.status?.$in && !query.status.$in.includes(o.status)) return false;
            return true;
          })
        };
      },
      findOneAndUpdate(filter, update) {
        const target = ordersArray.find((o) => String(o._id) === String(filter._id));
        if (!target) return null;
        for (const [key, value] of Object.entries(update.$set || {})) {
          if (key.includes('items.')) {
            target.items.forEach((item) => {
              if (item.fulfillment === 'delivery') item.deliveryStatus = value;
            });
          } else {
            target[key] = value;
          }
        }
        return { lean: async () => ({ ...target }) };
      }
    };

    const resetCount = await resetDeliveredOrders(mockOrderModel, { now: wednesdayNov4 });
    assert.equal(resetCount, 1, 'Delivered order on Nov 3 should be reset to ACCEPTED on Wednesday Nov 4');
    assert.equal(deliveredOrder.status, 'ACCEPTED');
    assert.equal(deliveredOrder.items[0].deliveryStatus, 'ACCEPTED');
    assert.equal(formatDateKey(deliveredOrder.deliveryStatusDate), '2026-11-04');
  });
});
