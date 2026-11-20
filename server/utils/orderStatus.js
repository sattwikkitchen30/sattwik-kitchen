const { STATUS_TRANSITIONS } = require('./constants');
const { getOrderServiceDates, getCurrentServiceDate, resolveDeliveryStatus } = require('./deliveryStatus');
const { getSubscriptionServiceDates } = require('./tiffinPreparation');
const { recordDeliveryHistory } = require('./deliveryHistory');

const LEGACY_STATUS = {
  PENDING: 'PENDING',
  pending: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  confirmed: 'ACCEPTED',
  preparing: 'ACCEPTED',
  ready: 'ACCEPTED',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  delivered: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  cancelled: 'CANCELLED',
  EXPIRED: 'EXPIRED',
  expired: 'EXPIRED',
  BREAK: 'BREAK',
  break: 'BREAK'
};

function normalizeStatus(status) {
  return LEGACY_STATUS[status] || LEGACY_STATUS[String(status || '').toUpperCase()] || String(status || '').toUpperCase();
}

function getPickupStatus(order) {
  const items = order.items || [];
  const pickupItems = items.filter((entry) => entry.fulfillment === 'pickup');
  const defaultStatus = items.some((entry) => entry.fulfillment === 'delivery')
    ? 'PENDING'
    : normalizeStatus(order.status || 'PENDING');
  const itemStatuses = pickupItems.map((entry) => normalizeStatus(entry.deliveryStatus || defaultStatus));
  const itemStatus = itemStatuses[0] || 'PENDING';
  if (pickupItems.length && !items.some((entry) => entry.fulfillment === 'delivery')) {
    const orderStatus = normalizeStatus(order.status);
    if (itemStatuses.includes('DELIVERED') || orderStatus === 'DELIVERED') return 'DELIVERED';
    if (itemStatuses.includes('CANCELLED') || orderStatus === 'CANCELLED') return 'CANCELLED';
  }
  if (itemStatuses.includes('DELIVERED')) return 'DELIVERED';
  if (itemStatuses.includes('CANCELLED')) return 'CANCELLED';
  return itemStatus;
}

function getTransition(order, requested, fulfillment, now, actor) {
  const pickupItems = (order.items || []).filter((item) => item.fulfillment === 'pickup');
  const deliveryItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
  const isPickupOnly = (pickupItems.length > 0 && deliveryItems.length === 0)
    || (order.fulfillment === 'pickup' && deliveryItems.length === 0);
  const scope = fulfillment || (isPickupOnly ? 'pickup' : 'delivery');
  const current = scope === 'pickup' ? getPickupStatus(order) : resolveDeliveryStatus(order, now);
  const orderCancelled = normalizeStatus(order.status) === 'CANCELLED';
  const anyFulfillmentDelivered = (
    (pickupItems.length > 0 && getPickupStatus(order) === 'DELIVERED')
    || (deliveryItems.length > 0 && resolveDeliveryStatus(order, now) === 'DELIVERED')
  );

  if (!['pickup', 'delivery'].includes(scope)) {
    return { error: { status: 400, message: 'Fulfillment must be pickup or delivery.' } };
  }
  if (scope === 'pickup' && !pickupItems.length && (order.items && order.items.length > 0)) {
    return { error: { status: 400, message: 'Order has no pickup items.' } };
  }
  if (scope === 'delivery' && !deliveryItems.length && (order.items && order.items.length > 0)) {
    return { error: { status: 400, message: 'Order has no delivery items.' } };
  }
  if (requested === 'BREAK') {
    if (actor !== 'admin') {
      return { error: { status: 403, message: 'Only an admin can put an order on break.' } };
    }
    if (scope !== 'delivery') {
      return { error: { status: 400, message: 'Break is only available for delivery orders.' } };
    }
    return { current, scope, pickupItems, deliveryItems, isPickupOnly, isBreak: true };
  }

  if (orderCancelled || current === 'CANCELLED') {
    return { error: { status: 409, message: 'Cancelled orders cannot be changed.' } };
  }
  if (current === 'EXPIRED') {
    return { error: { status: 409, message: 'Expired orders cannot be changed.' } };
  }
  if (requested === 'CANCELLED' && (order.firstDeliveredAt || order.deliveredAt)) {
    return { error: { status: 409, message: 'An order that has been delivered cannot be cancelled.' } };
  }
  if (current === 'DELIVERED' || (requested === 'CANCELLED' && anyFulfillmentDelivered)) {
    return { error: { status: 409, message: 'Delivered orders cannot be changed or cancelled.' } };
  }
  if (requested === 'CANCELLED') {
    return { current, scope, pickupItems, deliveryItems, isPickupOnly, cancellation: true };
  }

  if (scope === 'pickup') {
    if (actor !== 'admin') {
      return { error: { status: 403, message: 'Only an admin can change pickup status.' } };
    }
    if (!['PENDING', 'ACCEPTED', 'DELIVERED'].includes(requested)) {
      return { error: { status: 400, message: 'Pickup status must be Pending, Accepted, or Delivered.' } };
    }
    return { current, scope, pickupItems, deliveryItems, isPickupOnly, flexiblePickup: true };
  }

  if (current === 'BREAK') {
    if (requested === 'ACCEPTED') {
      if (actor !== 'admin') {
        return { error: { status: 403, message: 'Only an admin can accept an order.' } };
      }
      return { current, scope, pickupItems, deliveryItems, isPickupOnly, fromBreak: true };
    }
    if (requested === 'CANCELLED' && !order.firstDeliveredAt && !order.deliveredAt) {
      return { current, scope, pickupItems, deliveryItems, isPickupOnly, cancellation: true };
    }
    return { error: { status: 400, message: `Invalid transition from ${current} to ${requested}.` } };
  }

  const next = STATUS_TRANSITIONS[current];
  if (next !== requested) {
    return { error: { status: 400, message: `Invalid transition from ${current} to ${requested}.` } };
  }
  if (scope === 'delivery' && requested === 'OUT_FOR_DELIVERY' && !order.deliveryMemberId) {
    return { error: { status: 400, message: 'Choose a delivery member.' } };
  }

  const serviceDates = getOrderServiceDates(order);
  const currentServiceDate = getCurrentServiceDate(order, now);
  if (scope === 'delivery' && requested !== 'ACCEPTED' && serviceDates.length && !currentServiceDate) {
    return { error: { status: 400, message: 'No delivery service is scheduled for today.' } };
  }
  return { current, scope, pickupItems, deliveryItems, isPickupOnly, currentServiceDate };
}

async function transitionOrderStatus(Order, order, requestedStatus, options = {}) {
  const requested = normalizeStatus(requestedStatus);
  const now = options.now || new Date();
  const transition = getTransition(order, requested, options.fulfillment, now, options.actor);
  if (transition.error) return transition;
  if (options.actor === 'delivery' && !['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'].includes(requested)) {
    return { error: { status: 400, message: 'Delivery members cannot set this status.' } };
  }
  if (requested === 'ACCEPTED' && options.actor !== 'admin') {
    return { error: { status: 403, message: 'Only an admin can accept an order.' } };
  }

  const filter = {
    _id: order._id,
    status: order.status,
    deliveryStatusDate: order.deliveryStatusDate ?? null,
    ...(options.accessFilter || {})
  };
  if (transition.scope === 'pickup' && transition.pickupItems.length) {
    filter.items = {
      $elemMatch: {
        fulfillment: 'pickup',
        deliveryStatus: transition.pickupItems[0].deliveryStatus ?? null
      }
    };
  }
  const update = { $set: {} };
  if (transition.cancellation) {
    update.$set.status = 'CANCELLED';
    update.$set.cancelledAt = now;
    update.$set['items.$[item].deliveryStatus'] = 'CANCELLED';
  } else if (requested === 'BREAK') {
    const { parseDateInput, formatDateKey } = require('./tiffinPreparation');
    if (!options.breakStartDate || !options.breakEndDate) {
      return { error: { status: 400, message: 'Both Break From Date and Break To Date are required.' } };
    }
    const startDate = parseDateInput(options.breakStartDate);
    const endDate = parseDateInput(options.breakEndDate);
    if (!startDate || !endDate) {
      return { error: { status: 400, message: 'Invalid break date format.' } };
    }
    const startKey = formatDateKey(startDate);
    const endKey = formatDateKey(endDate);
    if (endKey < startKey) {
      return { error: { status: 400, message: 'Break To Date cannot be earlier than Break From Date.' } };
    }
    update.$set.status = 'BREAK';
    update.$set.breakStartDate = startDate;
    update.$set.breakEndDate = endDate;
    update.$set.deliveryMemberId = null;
    update.$set['items.$[item].deliveryStatus'] = 'BREAK';
  } else {
    if (transition.scope === 'delivery' || transition.isPickupOnly) update.$set.status = requested;
    if (transition.scope === 'pickup') update.$set['items.$[item].deliveryStatus'] = requested;
    else update.$set['items.$[item].deliveryStatus'] = requested;
    if (transition.currentServiceDate) update.$set.deliveryStatusDate = transition.currentServiceDate;
    if (requested === 'ACCEPTED') {
      update.$set.acceptedAt = now;
      update.$set.breakStartDate = null;
      update.$set.breakEndDate = null;
      if (transition.scope === 'delivery' && order.type === 'tiffin' && !order.subscriptionStartDate) {
        const dates = getSubscriptionServiceDates(now);
        update.$set.subscriptionStartDate = dates.startDate;
        update.$set.subscriptionEndDate = dates.endDate;
      }
    }
    if (requested === 'OUT_FOR_DELIVERY') update.$set.outForDeliveryAt = now;
    if (requested === 'DELIVERED') {
      if (transition.scope === 'delivery' || transition.isPickupOnly) {
        update.$set.deliveredAt = now;
        update.$set.firstDeliveredAt = order.firstDeliveredAt || order.deliveredAt || now;
      }
      if (transition.scope === 'delivery') {
        const { formatDateKey } = require('./tiffinPreparation');
        const isSubscription = order.type === 'tiffin' || Boolean(order?.tiffinPlan?.packageType) || (order.items || []).some((i) => i.fulfillment === 'delivery');
        const serviceDates = getOrderServiceDates(order);
        const endDate = order.subscriptionEndDate || (serviceDates.length ? serviceDates[serviceDates.length - 1] : null);
        const endDateKey = endDate ? formatDateKey(endDate) : null;
        const todayKey = formatDateKey(now);
        if (isSubscription && endDateKey && todayKey >= endDateKey) {
          update.$set.status = 'EXPIRED';
          update.$set.finalDeliveryCompleted = true;
        }
      }
    }
  }

  const itemFulfillment = transition.cancellation ? null : transition.scope;
  const optionsForUpdate = {
    new: true,
    runValidators: true,
    arrayFilters: itemFulfillment
      ? [{ 'item.fulfillment': itemFulfillment }]
      : [{ 'item.fulfillment': { $in: ['pickup', 'delivery'] } }]
  };
  const operation = Order.findOneAndUpdate(filter, update, optionsForUpdate);
  const updatedOrder = typeof operation.lean === 'function' ? await operation.lean() : await operation;
  if (!updatedOrder) return { error: { status: 409, message: 'Order status or assignment has changed. Refresh and try again.' } };
  
  // Record delivery history when a delivery is completed
  if (requested === 'DELIVERED' && !transition.cancellation && transition.scope === 'delivery') {
    const historyResult = await recordDeliveryHistory(updatedOrder, now);
    if (historyResult.error) {
      console.error('[orderStatus] Failed to record delivery history:', historyResult.error);
      // Don't fail the status transition if history recording fails, but log it
    }
    if (update.$set.status === 'EXPIRED') {
      try {
        const mongoose = require('mongoose');
        if (mongoose.connection && mongoose.connection.readyState === 1) {
          const TiffinSubscription = mongoose.models.TiffinSubscription || require('../models/TiffinSubscription');
          await TiffinSubscription.updateMany(
            { orderId: order._id, status: { $ne: 'CANCELLED' } },
            { $set: { status: 'EXPIRED' } }
          );
        }
      } catch (subErr) {
        // ignore
      }
    }
  }
  
  return { order: updatedOrder, current: transition.current, scope: transition.scope, cancellation: transition.cancellation };
}

module.exports = { normalizeStatus, getPickupStatus, transitionOrderStatus };
