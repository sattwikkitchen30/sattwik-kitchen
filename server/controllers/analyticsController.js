const mongoose = require('mongoose');
const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Product = require('../models/Product');
const TiffinSubscription = require('../models/TiffinSubscription');
const TiffinMenuSelection = require('../models/TiffinMenuSelection');
const { dateMatch, TIFFIN_MENU_BY_WEEKDAY } = require('../utils/constants');
const { parseDateInput, formatDateKey, getWeekdayName, isServiceDay, getMenuForDate, dateLabel, startOfDay, endOfDay, buildPreparationTotals, buildActivePlanCounts, syncExpiredTiffinSubscriptions } = require('../utils/tiffinPreparation');
const { filterTiffinPreparationSubscriptions, isOrderOnBreak, getOrderServiceDates, resolveDeliveryStatus } = require('../utils/deliveryStatus');
const { getLegacyOrderTiffinItems, resolvePackageMeta } = require('../utils/tiffinItems');
const { dateMatch: timezoneAwareDateMatch } = require('../utils/dateFilter');

const money = (n) => Math.round((n || 0) * 100) / 100;

function basePipeline(query = {}) {
  const match = { ...timezoneAwareDateMatch(query) };
  if (query.status) match.status = query.status;
  if (query.type) match.type = query.type;

  const pipe = [
    { $lookup: { from: 'customers', localField: 'customer', foreignField: '_id', as: 'customerDoc' } },
    { $unwind: '$customerDoc' }
  ];

  if (Object.keys(match).length) {
    pipe.push({ $match: match });
  }
  return pipe;
}

function hasEverBeenDeliveredExpression() {
  return {
    $or: [
      { $ne: [{ $ifNull: ['$firstDeliveredAt', null] }, null] },
      { $ne: [{ $ifNull: ['$deliveredAt', null] }, null] },
      { $in: ['$status', ['DELIVERED', 'delivered']] }
    ]
  };
}

function approvedPickupItemExpression(itemRef = '$$item') {
  const items = { $ifNull: ['$items', []] };
  const hasDeliveryItems = {
    $in: ['delivery', { $map: { input: items, as: 'item', in: { $ifNull: ['$$item.fulfillment', 'pickup'] } } }]
  };
  return {
    $and: [
      { $eq: [{ $ifNull: [`${itemRef}.fulfillment`, 'pickup'] }, 'pickup'] },
      {
        $or: [
          { $eq: [`${itemRef}.deliveryStatus`, 'DELIVERED'] },
          {
            $and: [
              { $eq: [{ $ifNull: [`${itemRef}.deliveryStatus`, null] }, null] },
              { $eq: [hasDeliveryItems, false] },
              hasEverBeenDeliveredExpression()
            ]
          }
        ]
      }
    ]
  };
}

function approvedPickupItemsExpression() {
  return {
    $filter: {
      input: { $ifNull: ['$items', []] },
      as: 'item',
      cond: approvedPickupItemExpression()
    }
  };
}

function revenueExpression() {
  const payments = { $ifNull: ['$payments', []] };
  const totalPaid = { $sum: { $map: { input: payments, as: 'payment', in: { $ifNull: ['$$payment.amount', 0] } } } };
  return { $max: [0, totalPaid] };
}

function revenueEligibleItemsExpression() {
  const items = { $ifNull: ['$items', []] };
  const payments = { $ifNull: ['$payments', []] };
  const totalPaid = { $sum: { $map: { input: payments, as: 'payment', in: { $ifNull: ['$payment.amount', 0] } } } };
  const allItemTotal = { $sum: { $map: { input: items, as: 'item', in: { $ifNull: ['$item.subtotal', 0] } } } };
  return {
    $let: {
      vars: {
        totalPaid
      },
      in: {
        $map: {
          input: items,
          as: 'item',
          in: {
            $mergeObjects: [
              '$item',
              {
                revenueAmount: {
                  $cond: [
                    { $gt: [allItemTotal, 0] },
                    {
                      $multiply: [
                        '$totalPaid',
                        { $divide: [{ $ifNull: ['$item.subtotal', 0] }, allItemTotal] }
                      ]
                    },
                    0
                  ]
                }
              }
            ]
          }
        }
      }
    }
  };
}

async function overview(req, res) {
  const pipe = basePipeline(req.query);
  const [agg] = await Order.aggregate([
    ...pipe,
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        totalRevenue: { $sum: revenueExpression() },
        pending: { $sum: { $cond: [{ $in: ['$status', ['PENDING', 'pending']] }, 1, 0] } },
        confirmed: { $sum: { $cond: [{ $in: ['$status', ['ACCEPTED', 'confirmed']] }, 1, 0] } },
        delivered: { $sum: { $cond: [{ $in: ['$status', ['DELIVERED', 'delivered']] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $in: ['$status', ['CANCELLED', 'cancelled']] }, 1, 0] } },
        itemsQty: { $sum: { $sum: '$items.quantity' } }
      }
    }
  ]);

  const productCount = await Product.countDocuments();
  const activeProducts = await Product.countDocuments({ active: true });
  const lowStock = await Product.countDocuments({ $expr: { $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', '$lowStockThreshold'] }] } });
  const outOfStock = await Product.countDocuments({ stock: 0 });

  const customerAgg = await Customer.aggregate([
    { $lookup: { from: 'orders', localField: '_id', foreignField: 'customer', as: 'orders' } },
    {
      $project: {
        totalOrders: { $size: '$orders' },
        firstOrder: { $min: '$orders.createdAt' }
      }
    },
    {
      $group: {
        _id: null,
        totalCustomers: { $sum: 1 },
        newCustomers: {
          $sum: {
            $cond: [{ $gte: ['$firstOrder', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)] }, 1, 0]
          }
        },
        returningCustomers: {
          $sum: { $cond: [{ $gt: ['$totalOrders', 1] }, 1, 0] }
        }
      }
    }
  ]);

  const a = agg || {};
  const c = customerAgg[0] || {};

  const totalOrders = a.totalOrders || 0;
  const revenue = a.totalRevenue || 0;
  const averageOrderValue = totalOrders ? revenue / totalOrders : 0;

  res.json({
    totalOrders,
    pendingOrders: a.pending || 0,
    confirmedOrders: a.confirmed || 0,
    completedOrders: a.delivered || 0,
    cancelledOrders: a.cancelled || 0,
    totalProducts: productCount,
    activeProducts,
    lowStock,
    outOfStock,
    totalQuantitySold: a.itemsQty || 0,
    totalRevenue: money(revenue),
    averageOrderValue: money(averageOrderValue),
    totalCustomers: c.totalCustomers || 0,
    newCustomers: c.newCustomers || 0,
    returningCustomers: c.returningCustomers || 0
  });
}

async function revenue(req, res) {
  const group = ['day', 'week', 'month'].includes(req.query.group) ? req.query.group : 'day';
  const format = group === 'day' ? '%Y-%m-%d' : group === 'month' ? '%Y-%m' : '%Y-W%V';
  const timezone = 'America/Vancouver';

  const rows = await Order.aggregate([
    ...basePipeline(req.query),
    { $unwind: { path: '$payments', preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: { $dateToString: { format, date: '$payments.paymentDate', timezone } },
        revenue: { $sum: { $ifNull: ['$payments.amount', 0] } },
        orders: { $sum: 1 }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  res.json({
    labels: rows.map((r) => r._id),
    revenue: rows.map((r) => money(r.revenue)),
    orders: rows.map((r) => r.orders)
  });
}

async function products(req, res) {
  const rows = await Order.aggregate([
    ...basePipeline(req.query),
    { $set: { items: revenueEligibleItemsExpression() } },
    { $unwind: '$items' },
    {
      $group: {
        _id: {
          id: '$items.productId',
          name: '$items.productName',
          category: '$items.category'
        },
        quantity: { $sum: '$items.quantity' },
        revenue: { $sum: '$items.revenueAmount' },
        orders: { $sum: 1 }
      }
    },
    { $sort: { revenue: -1 } }
  ]);

  const result = rows.map((r) => ({
    productId: r._id.id,
    name: r._id.name,
    category: r._id.category,
    quantity: r.quantity,
    revenue: money(r.revenue),
    orders: r.orders
  }));

  const valid = result.filter((r) => r.revenue > 0 || r.quantity > 0);

  res.json({
    products: result,
    highestQuantity: valid.length ? valid.reduce((a, b) => (b.quantity > a.quantity ? b : a)) : null,
    highestRevenue: valid.length ? valid.reduce((a, b) => (b.revenue > a.revenue ? b : a)) : null,
    lowestSelling: valid.length ? valid.reduce((a, b) => (b.quantity < a.quantity ? b : a)) : null
  });
}

async function categories(req, res) {
  const rows = await Order.aggregate([
    ...basePipeline(req.query),
    { $set: { items: revenueEligibleItemsExpression() } },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.category',
        quantity: { $sum: '$items.quantity' },
        revenue: { $sum: '$items.revenueAmount' }
      }
    },
    { $sort: { revenue: -1 } }
  ]);

  const totalRev = rows.reduce((sum, r) => sum + r.revenue, 0) || 1;
  const totalQty = rows.reduce((sum, r) => sum + r.quantity, 0) || 1;

  res.json({
    categories: rows.map((r) => ({
      category: r._id,
      quantity: r.quantity,
      revenue: money(r.revenue),
      revenuePct: Number(((r.revenue / totalRev) * 100).toFixed(1)),
      qtyPct: Number(((r.quantity / totalQty) * 100).toFixed(1))
    }))
  });
}

async function customers(req, res) {
  const byArea = await Order.aggregate([
    ...basePipeline(req.query),
    {
      $group: {
        _id: { $ifNull: ['$customerDoc.area', 'Unknown'] },
        orders: { $sum: 1 },
        revenue: { $sum: revenueExpression() }
      }
    },
    { $sort: { orders: -1 } }
  ]);

  const perCustomer = await Order.aggregate([
    ...basePipeline(req.query),
    {
      $group: {
        _id: '$customer',
        orders: { $sum: 1 },
        revenue: { $sum: revenueExpression() },
        firstName: { $last: '$customerDoc.firstName' },
        lastName: { $last: '$customerDoc.lastName' },
        area: { $last: '$customerDoc.area' }
      }
    },
    { $sort: { revenue: -1 } },
    { $limit: 10 }
  ]);

  const counts = await Order.aggregate([
    ...basePipeline(req.query),
    { $group: { _id: '$customer', count: { $sum: 1 } } },
    {
      $group: {
        _id: null,
        avg: { $avg: '$count' },
        oneTime: { $sum: { $cond: [{ $eq: ['$count', 1] }, 1, 0] } },
        repeat: { $sum: { $cond: [{ $gt: ['$count', 1] }, 1, 0] } }
      }
    }
  ]);

  const c = counts[0] || {};

  res.json({
    byArea: byArea.map((r) => ({ area: r._id || 'Unknown', orders: r.orders, revenue: money(r.revenue) })),
    topCustomers: perCustomer.map((r) => ({
      name: `${r.firstName || ''} ${r.lastName || ''}`.trim(),
      area: r.area || 'Unknown',
      orders: r.orders,
      revenue: money(r.revenue)
    })),
    avgOrdersPerCustomer: c.avg ? Number(c.avg.toFixed(2)) : 0,
    oneTimeCustomers: c.oneTime || 0,
    repeatCustomers: c.repeat || 0
  });
}

async function orderStatus(req, res) {
  const rows = await Order.aggregate([
    ...basePipeline(req.query),
    { $group: { _id: '$status', count: { $sum: 1 } } }
  ]);

  res.json({ statuses: rows.map((r) => ({ status: r._id, count: r.count })) });
}

async function tiffins(req, res) {
  const rows = await Order.aggregate([
    ...basePipeline({ ...req.query, type: 'tiffin' }),
    { $match: { $or: [
      { firstDeliveredAt: { $ne: null } },
      { deliveredAt: { $ne: null } },
      { status: { $in: ['DELIVERED', 'delivered'] } }
    ] } },
    {
      $set: {
        planItems: {
          $filter: {
            input: { $ifNull: ['$items', []] },
            as: 'item',
            cond: { $eq: ['$$item.category', 'Tiffin Plans'] }
          }
        },
        _allItemTotal: { $sum: { $map: { input: { $ifNull: ['$items', []] }, as: 'item', in: { $ifNull: ['$$item.subtotal', 0] } } } }
      }
    },
    { $unwind: '$planItems' },
    {
      $group: {
        _id: {
          packageType: '$tiffinPlan.packageType',
          size: '$tiffinPlan.size',
          name: '$planItems.productName'
        },
        sold: { $sum: '$planItems.quantity' },
        revenue: {
          $sum: {
            $cond: [
              { $gt: ['$_allItemTotal', 0] },
              { $multiply: [{ $ifNull: ['$totalAmount', 0] }, { $divide: [{ $ifNull: ['$planItems.subtotal', 0] }, '$_allItemTotal'] }] },
              0
            ]
          }
        },
        orders: { $sum: 1 }
      }
    },
    { $sort: { sold: -1 } }
  ]);

  const plans = rows.map((r) => ({
    packageType: r._id.packageType,
    size: r._id.size,
    name: r._id.name,
    sold: r.sold,
    revenue: money(r.revenue),
    orders: r.orders
  }));

  const fullMeal = plans.filter((p) => p.packageType === 'full').reduce((sum, p) => sum + p.revenue, 0);
  const curryOnly = plans.filter((p) => p.packageType === 'curry-only').reduce((sum, p) => sum + p.revenue, 0);

  res.json({
    plans,
    fullMealRevenue: money(fullMeal),
    curryOnlyRevenue: money(curryOnly),
    mostPurchased: plans.length ? plans.reduce((a, b) => (b.sold > a.sold ? b : a)) : null,
    totalPlansSold: plans.reduce((sum, p) => sum + p.sold, 0),
    totalRevenue: money(plans.reduce((sum, p) => sum + p.revenue, 0))
  });
}

async function customOrders(req, res) {
  const rows = await Order.aggregate([
    ...basePipeline(req.query),
    { $match: { type: { $in: ['custom', 'catering'] } } },
    {
      $group: {
        _id: '$type',
        total: { $sum: 1 },
        pending: { $sum: { $cond: [{ $in: ['$status', ['PENDING', 'pending']] }, 1, 0] } },
        confirmed: { $sum: { $cond: [{ $in: ['$status', ['ACCEPTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'confirmed', 'preparing', 'ready', 'delivered']] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $in: ['$status', ['CANCELLED', 'cancelled']] }, 1, 0] } },
        totalAmount: { $sum: '$totalAmount' },
        revenue: { $sum: revenueExpression() }
      }
    }
  ]);

  const map = Object.fromEntries(rows.map((r) => [r._id, r]));
  const recent = await Order.find({ type: { $in: ['custom', 'catering'] } })
    .sort('-createdAt')
    .limit(50)
    .populate('customer', 'firstName lastName phone email area address')
    .lean();

  const allCustomTotal = recent.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0);

  res.json({
    custom: map.custom || { total: 0, pending: 0, confirmed: 0, cancelled: 0, totalAmount: 0, revenue: 0 },
    catering: map.catering || { total: 0, pending: 0, confirmed: 0, cancelled: 0, totalAmount: 0, revenue: 0 },
    totalAmount: money(allCustomTotal),
    recent
  });
}

async function tiffinPreparation(req, res) {
  res.set('Cache-Control', 'no-store');
  const requestedDate = parseDateInput(req.query.date || new Date());
  const dateKey = formatDateKey(requestedDate);
  const selectedDate = dateKey;
  const weekday = getWeekdayName(selectedDate);
  const serviceDay = isServiceDay(selectedDate);
  const menu = getMenuForDate(selectedDate);
  const selection = await TiffinMenuSelection.findOne({ date: dateKey }).lean();

  if (!serviceDay) {
    return res.json({
      selectedDate: dateKey,
      weekday,
      serviceExists: false,
      dateLabel: dateLabel(selectedDate),
      menu: null,
      selectedMenu: selection || { date: dateKey, dalOption: 'Not selected', curryOption: 'Not selected' },
      activePlanCounts: { full: { single: 0, couple: 0, family: 0 }, 'curry-only': { single: 0, couple: 0, family: 0 } },
      totals: {
        smallCurries: 0,
        mediumCurries: 0,
        largeCurries: 0,
        smallDal: 0,
        mediumDal: 0,
        largeDal: 0,
        riceBoxes: 0,
        chapathiCount: 0,
        smallCurd: 0,
        bigCurd: 0,
        otherItems: []
      },
      message: 'No tiffin service on this day.'
    });
  }

  await syncExpiredTiffinSubscriptions(new Date());

  const startLimit = endOfDay(selectedDate);
  const endLimit = startOfDay(selectedDate);

  const subscriptions = await TiffinSubscription.find({
    status: { $ne: 'CANCELLED' },
    startDate: { $lte: startLimit },
    endDate: { $gte: endLimit }
  }).populate(
    'orderId',
    'fulfillment type tiffinItems tiffinItemsCustomized tiffinPlan items status subscriptionStartDate subscriptionEndDate deliveryStatusDate acceptedAt outForDeliveryAt deliveredAt breakStartDate breakEndDate'
  ).lean();

  const directOrders = (mongoose.connection?.readyState === 1 || Order.find !== mongoose.Model.find)
    ? await Order.find({
        status: { $in: ['PENDING', 'ACCEPTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'confirmed', 'preparing', 'ready', 'delivered', 'pending', 'accepted'] },
        $and: [
          {
            $or: [
              { type: 'tiffin' },
              { fulfillment: { $in: ['delivery', 'mixed'] } },
              { 'items.fulfillment': 'delivery' }
            ]
          },
          {
            $or: [
              {
                subscriptionStartDate: { $lte: startLimit },
                subscriptionEndDate: { $gte: endLimit }
              },
              {
                subscriptionStartDate: { $lte: startLimit },
                subscriptionEndDate: null
              }
            ]
          }
        ]
      }).lean()
    : [];

  const knownOrderIds = new Set();
  const combinedEntries = [];

  for (const sub of subscriptions) {
    const subOrderId = sub.orderId?._id || sub.orderId?.id || sub.orderId;
    if (subOrderId) {
      knownOrderIds.add(String(subOrderId));
    }
    if (sub.orderId?.orderId) {
      knownOrderIds.add(String(sub.orderId.orderId));
    }
    combinedEntries.push(sub);
  }

  for (const order of directOrders) {
    const idKey = String(order._id || order.id || order.orderId);
    const orderNum = order.orderId ? String(order.orderId) : null;
    if (knownOrderIds.has(idKey) || (orderNum && knownOrderIds.has(orderNum))) {
      continue;
    }
    combinedEntries.push({ ...order, orderId: order });
  }

  const eligibleSubscriptions = filterTiffinPreparationSubscriptions(combinedEntries, selectedDate);

  const totals = buildPreparationTotals(eligibleSubscriptions);
  const activePlanCounts = buildActivePlanCounts(eligibleSubscriptions);

  res.json({
    selectedDate: dateKey,
    weekday,
    serviceExists: true,
    dateLabel: dateLabel(selectedDate),
    menu,
    selectedMenu: selection || { date: dateKey, dalOption: 'Not selected', curryOption: 'Not selected' },
    activePlanCounts,
    totals,
    message: menu ? '' : 'Menu is unavailable for this service day.'
  });
}

async function saveTiffinMenuSelection(req, res) {
  const { date: dateValue, dalOption, curryOption } = req.body || {};
  const selectedDate = parseDateInput(dateValue || new Date());
  const dateKey = formatDateKey(selectedDate);
  const menu = getMenuForDate(selectedDate);

  if (!menu) {
    return res.status(400).json({ message: 'No tiffin service on this day.' });
  }

  const nextDal = String(dalOption || 'Not selected');
  const nextCurry = String(curryOption || 'Not selected');

  const validDal = !nextDal || nextDal === 'Not selected' || menu.dalOptions.includes(nextDal);
  const validCurry = !nextCurry || nextCurry === 'Not selected' || menu.curryOptions.includes(nextCurry);

  if (!validDal || !validCurry) {
    return res.status(400).json({ message: 'Invalid menu option selected.' });
  }

  const selection = await TiffinMenuSelection.findOneAndUpdate(
    { date: dateKey },
    { $set: { date: dateKey, dalOption: nextDal, curryOption: nextCurry, createdBy: req.admin?.id || null } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

  res.json({ message: 'Tiffin menu selection saved.', selection });
}

async function customerPreparation(req, res) {
  res.set('Cache-Control', 'no-store');
  const requestedDate = parseDateInput(req.query.date || new Date());
  const dateKey = formatDateKey(requestedDate);
  const weekday = getWeekdayName(dateKey);
  const serviceDay = isServiceDay(dateKey);
  const menu = getMenuForDate(dateKey);
  const selection = await TiffinMenuSelection.findOne({ date: dateKey }).lean();
  const dateStr = dateLabel(dateKey);

  if (!serviceDay) {
    return res.json({
      selectedDate: dateKey,
      weekday,
      serviceDay: false,
      dateLabel: dateStr,
      menu: null,
      selectedMenu: selection || { date: dateKey, dalOption: 'Not selected', curryOption: 'Not selected' },
      customers: [],
      totalCount: 0,
      packedCount: 0,
      acceptedCount: 0,
      message: 'No delivery service on this day.'
    });
  }

  await syncExpiredTiffinSubscriptions(new Date());

  const startLimit = endOfDay(dateKey);
  const endLimit = startOfDay(dateKey);

  // 1. Fetch active subscriptions covering today
  const subscriptions = await TiffinSubscription.find({
    status: { $ne: 'CANCELLED' },
    startDate: { $lte: startLimit },
    endDate: { $gte: endLimit }
  }).populate(
    'orderId',
    'orderId customer customerId customerSnapshot fulfillment type tiffinItems tiffinItemsCustomized tiffinPlan items status subscriptionStartDate subscriptionEndDate deliveryStatusDate acceptedAt packedAt outForDeliveryAt deliveredAt breakStartDate breakEndDate deliveryAddress customRequest'
  ).populate('customerId', 'firstName lastName phone email address area').lean();

  // 2. Fetch direct orders active today
  const directOrders = (mongoose.connection?.readyState === 1 || Order.find !== mongoose.Model.find)
    ? await Order.find({
        status: { $in: ['PENDING', 'ACCEPTED', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'confirmed', 'preparing', 'ready', 'delivered', 'pending', 'accepted', 'BREAK'] },
        $and: [
          {
            $or: [
              { type: 'tiffin' },
              { fulfillment: { $in: ['delivery', 'mixed'] } },
              { 'items.fulfillment': 'delivery' }
            ]
          },
          {
            $or: [
              {
                subscriptionStartDate: { $lte: startLimit },
                subscriptionEndDate: { $gte: endLimit }
              },
              {
                subscriptionStartDate: { $lte: startLimit },
                subscriptionEndDate: null
              }
            ]
          }
        ]
      }).populate('customer', 'firstName lastName phone email address area').lean()
    : [];

  const knownOrderIds = new Set();
  const rawOrders = [];

  for (const sub of subscriptions) {
    const orderDoc = sub.orderId;
    if (!orderDoc) continue;
    const subOrderId = orderDoc._id || orderDoc.id;
    if (subOrderId) knownOrderIds.add(String(subOrderId));
    if (orderDoc.orderId) knownOrderIds.add(String(orderDoc.orderId));
    
    if (!orderDoc.customer && sub.customerId) {
      orderDoc.customer = sub.customerId;
    }
    rawOrders.push(orderDoc);
  }

  for (const order of directOrders) {
    const idKey = String(order._id || order.id);
    const orderNum = order.orderId ? String(order.orderId) : null;
    if (knownOrderIds.has(idKey) || (orderNum && knownOrderIds.has(orderNum))) {
      continue;
    }
    rawOrders.push(order);
  }

  // Populate any missing customer docs
  const customerIdsToFetch = rawOrders
    .map((o) => (o.customer && typeof o.customer === 'object' && o.customer.firstName) ? null : (o.customer || o.customerId))
    .filter((id) => id && mongoose.Types.ObjectId.isValid(id));

  if (customerIdsToFetch.length > 0) {
    const fetchedCustomers = await Customer.find({ _id: { $in: customerIdsToFetch } }).lean();
    const customerMap = new Map(fetchedCustomers.map((c) => [String(c._id), c]));
    for (const order of rawOrders) {
      if (!order.customer || !order.customer.firstName) {
        const cId = String(order.customer?._id || order.customer || order.customerId || '');
        if (customerMap.has(cId)) {
          order.customer = customerMap.get(cId);
        }
      }
    }
  }

  // 3. Filter eligible orders for today's delivery:
  // - Exclude Pickup-only orders
  // - Exclude orders on Break
  // - Exclude Expired orders
  // - Exclude Cancelled orders
  // - Exclude orders not scheduled today
  // - Exclude orders ALREADY completed today (status Delivered)
  const eligibleCustomerEntries = [];

  for (const order of rawOrders) {
    const statusUpper = String(order.status || '').toUpperCase();
    if (statusUpper === 'CANCELLED') continue;
    if (isOrderOnBreak(order, requestedDate)) continue;

    // Must have delivery fulfillment
    const items = Array.isArray(order.items) ? order.items : [];
    const hasDelivery = (order.fulfillment === 'delivery' || order.fulfillment === 'mixed' || order.type === 'tiffin' || Boolean(order.tiffinPlan?.packageType))
      && (items.length === 0 || items.some((item) => (item.fulfillment || order.fulfillment) === 'delivery'));
    if (!hasDelivery) continue;

    // Check service dates
    const serviceDates = getOrderServiceDates(order);
    if (serviceDates.length > 0) {
      const isScheduledToday = serviceDates.some((date) => formatDateKey(date) === dateKey);
      if (!isScheduledToday) continue;
    }

    // Resolve delivery status for today
    const statusOnDate = (statusUpper === 'BREAK' && !isOrderOnBreak(order, requestedDate))
      ? 'ACCEPTED'
      : resolveDeliveryStatus(order, requestedDate);

    // Exclude if already completed today (DELIVERED), or expired, break, cancelled
    if (['DELIVERED', 'EXPIRED', 'BREAK', 'CANCELLED'].includes(statusOnDate)) {
      continue;
    }

    if (!['ACCEPTED', 'PACKED', 'OUT_FOR_DELIVERY'].includes(statusOnDate)) {
      continue;
    }

    // Resolve customer info
    const custDoc = (order.customer && typeof order.customer === 'object') ? order.customer : null;
    const snap = order.customerSnapshot || {};
    const firstName = custDoc?.firstName || snap.firstName || '';
    const lastName = custDoc?.lastName || snap.lastName || '';
    const fullName = [firstName, lastName].filter(Boolean).join(' ').trim() || custDoc?.name || snap.name || 'Valued Customer';
    const phone = custDoc?.phone || snap.phone || '';
    const email = custDoc?.email || snap.email || '';
    const address = custDoc?.address || snap.address || order.deliveryAddress || '';
    const area = custDoc?.area || snap.area || '';

    // Resolve tiffin items breakdown
    const tiffinItems = getLegacyOrderTiffinItems(order);

    // Package meta
    const packageMeta = resolvePackageMeta(order.tiffinPlan) || {};
    const packageType = order.tiffinPlan?.packageType || packageMeta.packageType || null;
    const size = order.tiffinPlan?.size || packageMeta.size || null;
    const planDisplayName = order.tiffinPlan?.displayName
      || (packageType ? `${packageType === 'curry-only' ? 'Curry-Only Package' : 'Full Meal Package'} (${size ? size.charAt(0).toUpperCase() + size.slice(1) : ''})` : 'Tiffin Plan');

    // Categorize items for kitchen packing
    const standardPrepItems = [];
    const additionalItems = [];

    for (const item of tiffinItems) {
      const isExtra = Boolean(item.isAdditional || (item.additionalQuantity && item.additionalQuantity > 0));
      if (isExtra) {
        additionalItems.push({
          productName: item.productName,
          quantity: item.quantity,
          preparationType: item.preparationType || null,
          size: item.size || null
        });
      } else {
        standardPrepItems.push({
          productName: item.productName,
          quantity: item.quantity,
          preparationType: item.preparationType || null,
          size: item.size || null
        });
      }
    }

    eligibleCustomerEntries.push({
      orderId: order.orderId || String(order._id),
      _id: order._id,
      status: statusOnDate,
      packedAt: order.packedAt || null,
      customRequest: order.customRequest || '',
      planName: planDisplayName,
      packageType,
      size,
      customer: {
        _id: custDoc?._id || order.customer || order.customerId || null,
        name: fullName,
        firstName,
        lastName,
        phone,
        email,
        address,
        area
      },
      standardItems: standardPrepItems,
      additionalItems,
      allItems: tiffinItems
    });
  }

  eligibleCustomerEntries.sort((a, b) => a.customer.name.localeCompare(b.customer.name));

  res.json({
    selectedDate: dateKey,
    weekday,
    serviceDay: true,
    dateLabel: dateStr,
    menu,
    selectedMenu: selection || { date: dateKey, dalOption: 'Not selected', curryOption: 'Not selected' },
    customers: eligibleCustomerEntries,
    totalCount: eligibleCustomerEntries.length,
    packedCount: eligibleCustomerEntries.filter((c) => c.status === 'PACKED').length,
    acceptedCount: eligibleCustomerEntries.filter((c) => c.status === 'ACCEPTED').length
  });
}

module.exports = {
  overview, revenue, products, categories, customers, orderStatus, tiffins, customOrders, tiffinPreparation, saveTiffinMenuSelection, customerPreparation,
  hasEverBeenDeliveredExpression, revenueExpression, revenueEligibleItemsExpression
};
