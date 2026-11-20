const { DateTime } = require('luxon');
const { formatDateKey, getSubscriptionServiceDates, isServiceDay, startOfDay } = require('./tiffinPreparation');

function getOrderServiceDates(order) {
  const startDate = order?.subscriptionStartDate || order?.pickupDate;
  if (!startDate) return [];
  const calculatedDates = getSubscriptionServiceDates(startDate);
  const endDateKey = formatDateKey(order.subscriptionEndDate || calculatedDates.endDate);
  return calculatedDates.serviceDates
    .filter((date) => formatDateKey(date) <= endDateKey);
}

function isOrderOnBreak(order, now = new Date()) {
  if (!order) return false;
  const status = String(order.status || '').toUpperCase();
  const dateKey = formatDateKey(now);
  const startKey = order.breakStartDate ? formatDateKey(order.breakStartDate) : null;
  const endKey = order.breakEndDate ? formatDateKey(order.breakEndDate) : null;

  if (startKey && endKey) {
    return dateKey >= startKey && dateKey <= endKey;
  }
  return status === 'BREAK';
}

function isFinalDeliveryCompleted(order, endDate = null) {
  if (!order) return false;
  const targetEndDate = endDate || order.subscriptionEndDate;
  const endDateKey = targetEndDate ? formatDateKey(targetEndDate) : null;
  if (!endDateKey) return false;

  const orderStatus = String(order.status || '').toUpperCase();
  const recordedDate = order.deliveryStatusDate
    || (['DELIVERED', 'EXPIRED'].includes(orderStatus) ? order.deliveredAt : null);
  const recordedDateKey = recordedDate ? formatDateKey(recordedDate) : null;

  if (recordedDateKey && recordedDateKey === endDateKey) {
    const hasDeliveredItem = (order.items || []).some(
      (item) => item.fulfillment === 'delivery' && ['DELIVERED', 'EXPIRED'].includes(String(item.deliveryStatus || '').toUpperCase())
    );
    if (['DELIVERED', 'EXPIRED'].includes(orderStatus) || hasDeliveredItem || order.finalDeliveryCompleted) {
      return true;
    }
  }

  if (order.deliveredAt && formatDateKey(order.deliveredAt) === endDateKey) {
    if (['DELIVERED', 'EXPIRED'].includes(orderStatus) || order.finalDeliveryCompleted) return true;
  }

  if (orderStatus === 'EXPIRED') {
    if (recordedDateKey && recordedDateKey >= endDateKey) return true;
    if (order.deliveredAt && formatDateKey(order.deliveredAt) >= endDateKey) return true;
  }

  return false;
}

function getCurrentServiceDate(order, now = new Date()) {
  if (isOrderOnBreak(order, now)) return null;
  const startDate = order?.subscriptionStartDate || order?.pickupDate;
  if (!startDate || !isServiceDay(now)) return null;
  const todayKey = formatDateKey(now);
  const startKey = formatDateKey(startDate);
  if (!todayKey || !startKey || todayKey < startKey) return null;
  const endDate = order.subscriptionEndDate || getSubscriptionServiceDates(startDate).endDate;
  const endKey = formatDateKey(endDate);
  if (endKey && todayKey > endKey) return null;
  return startOfDay(now);
}

function resolveDeliveryStatus(order, now = new Date()) {
  const deliveryItem = (order?.items || []).find((item) => item.fulfillment === 'delivery');
  let status = String(order?.status || deliveryItem?.deliveryStatus || 'PENDING').toUpperCase();
  if (status === 'CANCELLED') return status;

  const todayKey = formatDateKey(now);
  const endKey = order?.breakEndDate ? formatDateKey(order.breakEndDate) : null;

  if (status === 'BREAK') {
    if (endKey && todayKey > endKey) {
      status = 'ACCEPTED';
    } else {
      return 'BREAK';
    }
  }

  const serviceDates = getOrderServiceDates(order);
  const isSubscription = order?.type === 'tiffin' || Boolean(order?.tiffinPlan?.packageType) || (order?.items || []).some((i) => i.fulfillment === 'delivery');
  const endDate = order?.subscriptionEndDate || (serviceDates.length ? serviceDates[serviceDates.length - 1] : null);
  const endDateKey = endDate ? formatDateKey(endDate) : null;

  if (isSubscription && endDateKey) {
    if (todayKey < endDateKey) {
      if (status === 'EXPIRED') {
        status = 'ACCEPTED';
      }
    } else {
      if (isFinalDeliveryCompleted(order, endDate)) {
        return 'EXPIRED';
      }
      if (status === 'EXPIRED') {
        status = 'ACCEPTED';
      }
    }
  }

  if (status === 'EXPIRED') return 'EXPIRED';
  if (status === 'PENDING') return status;

  if (order?.type !== 'tiffin') return status;
  const currentIndex = serviceDates.findIndex((date) => formatDateKey(date) === todayKey);
  if (currentIndex < 0 || !isServiceDay(now)) return status;

  const recordedDate = order.deliveryStatusDate
    || (status === 'DELIVERED' ? order.deliveredAt : null)
    || (status === 'OUT_FOR_DELIVERY' ? order.outForDeliveryAt : null)
    || (status === 'ACCEPTED' ? order.acceptedAt : null);
  const recordedDateKey = formatDateKey(recordedDate);
  return !recordedDateKey || recordedDateKey < todayKey ? 'ACCEPTED' : status;
}

function applyDeliveryStatus(order, status, now = new Date()) {
  order.status = status;
  (order.items || []).forEach((item) => {
    if (item.fulfillment === 'delivery') item.deliveryStatus = status;
  });
  const serviceDate = getCurrentServiceDate(order, now);
  if (serviceDate) order.deliveryStatusDate = serviceDate;
}

function withCurrentDeliveryStatus(order, now = new Date()) {
  if (!(order?.items || []).some((item) => item.fulfillment === 'delivery')) return order;
  const status = resolveDeliveryStatus(order, now);
  return {
    ...order,
    status,
    items: (order.items || []).map((item) => (
      item.fulfillment === 'delivery' ? { ...item, deliveryStatus: status } : item
    ))
  };
}

function isTiffinPreparationEligible(order, serviceDate) {
  if (!order || String(order.status || '').toUpperCase() === 'CANCELLED') return false;
  if (isOrderOnBreak(order, serviceDate)) return false;
  if (!isServiceDay(serviceDate)) return false;

  const items = Array.isArray(order.items) ? order.items : [];
  const hasDelivery = (order.fulfillment === 'delivery' || order.fulfillment === 'mixed' || order.type === 'tiffin' || Boolean(order.packageType))
    && (items.length === 0 || items.some((item) => (item.fulfillment || order.fulfillment) === 'delivery'));
  if (!hasDelivery) return false;

  const serviceDates = getOrderServiceDates(order);
  if (serviceDates.length > 0) {
    const serviceKey = formatDateKey(serviceDate);
    if (!serviceDates.some((date) => formatDateKey(date) === serviceKey)) return false;
  }
  const statusOnDate = (String(order.status || '').toUpperCase() === 'BREAK' && !isOrderOnBreak(order, serviceDate))
    ? 'ACCEPTED'
    : resolveDeliveryStatus(order, serviceDate);
  return ['ACCEPTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXPIRED'].includes(statusOnDate);
}

function filterTiffinPreparationSubscriptions(subscriptions, serviceDate) {
  return (subscriptions || []).filter((entry) => {
    const order = (entry?.orderId && typeof entry.orderId === 'object') ? entry.orderId : entry;
    return isTiffinPreparationEligible(order, serviceDate);
  });
}

function getOrderNotificationTimestamp(order) {
  if (order?.lastNotifiedAt) {
    const t = new Date(order.lastNotifiedAt).getTime();
    if (!isNaN(t)) return t;
  }
  if (Array.isArray(order?.manualDeliveryNotifications) && order.manualDeliveryNotifications.length > 0) {
    const last = order.manualDeliveryNotifications[order.manualDeliveryNotifications.length - 1];
    if (last && last.notifiedAt) {
      const t = new Date(last.notifiedAt).getTime();
      if (!isNaN(t)) return t;
    }
  }
  return null;
}

function sortDeliveryOrders(orders) {
  return (orders || []).slice().sort((a, b) => {
    const aNotifiedAt = getOrderNotificationTimestamp(a);
    const bNotifiedAt = getOrderNotificationTimestamp(b);
    const aIsNotified = aNotifiedAt !== null;
    const bIsNotified = bNotifiedAt !== null;

    // 1. Unnotified orders appear first, notified orders appear afterward
    if (!aIsNotified && bIsNotified) return -1;
    if (aIsNotified && !bIsNotified) return 1;

    // 2. Both are notified: sort by notification timestamp, most recently notified at the bottom
    if (aIsNotified && bIsNotified) {
      if (aNotifiedAt !== bNotifiedAt) {
        return aNotifiedAt - bNotifiedAt;
      }
      const aRank = (a.deliveryRanking !== null && a.deliveryRanking !== undefined && a.deliveryRanking !== '') ? Number(a.deliveryRanking) : null;
      const bRank = (b.deliveryRanking !== null && b.deliveryRanking !== undefined && b.deliveryRanking !== '') ? Number(b.deliveryRanking) : null;
      const aHasRank = aRank !== null && !isNaN(aRank);
      const bHasRank = bRank !== null && !isNaN(bRank);
      if (aHasRank && !bHasRank) return -1;
      if (!aHasRank && bHasRank) return 1;
      if (aHasRank && bHasRank && aRank !== bRank) return aRank - bRank;
      return new Date(a.createdAt || a.placedAt || 0).getTime() - new Date(b.createdAt || b.placedAt || 0).getTime();
    }

    // 3. Both are unnotified:
    // Ranked orders appear first, sorted by ranking in ascending order (1, 2, 3...)
    // Orders without a ranking appear after ranked, unnotified orders
    const aRank = (a.deliveryRanking !== null && a.deliveryRanking !== undefined && a.deliveryRanking !== '') ? Number(a.deliveryRanking) : null;
    const bRank = (b.deliveryRanking !== null && b.deliveryRanking !== undefined && b.deliveryRanking !== '') ? Number(b.deliveryRanking) : null;
    const aHasRank = aRank !== null && !isNaN(aRank);
    const bHasRank = bRank !== null && !isNaN(bRank);

    if (aHasRank && !bHasRank) return -1;
    if (!aHasRank && bHasRank) return 1;

    if (aHasRank && bHasRank) {
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return new Date(a.createdAt || a.placedAt || 0).getTime() - new Date(b.createdAt || b.placedAt || 0).getTime();
    }

    // Neither has ranking
    return new Date(a.createdAt || a.placedAt || 0).getTime() - new Date(b.createdAt || b.placedAt || 0).getTime();
  });
}

module.exports = {
  isOrderOnBreak,
  isFinalDeliveryCompleted,
  getOrderServiceDates,
  getCurrentServiceDate,
  resolveDeliveryStatus,
  applyDeliveryStatus,
  withCurrentDeliveryStatus,
  isTiffinPreparationEligible,
  filterTiffinPreparationSubscriptions,
  getOrderNotificationTimestamp,
  sortDeliveryOrders
};
