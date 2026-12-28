const mongoose = require('mongoose');
const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Product = require('../models/Product');
const TiffinSubscription = require('../models/TiffinSubscription');
const { TIFFIN_PRICES, tiffinDisplayName, ORDER_STATUSES } = require('../utils/constants');
const { emitOrderUpdate } = require('../utils/orderEvents');
const { parseDateInput, formatDateKey, addDays, startOfDay, getSubscriptionServiceDates } = require('../utils/tiffinPreparation');
const { getOrderServiceDates, getCurrentServiceDate, resolveDeliveryStatus, applyDeliveryStatus, withCurrentDeliveryStatus, isOrderOnBreak } = require('../utils/deliveryStatus');
const { PREPARATION_TYPES, TIFFIN_PREPARATION_ITEMS, TIFFIN_PREP_KEY_MAP, getTiffinPreparationType, buildDefaultTiffinItems, buildOrderTiffinItems, getLegacyOrderTiffinItems, isDeliveryTiffinOrder, resolvePackageMeta } = require('../utils/tiffinItems');
const DeliveryPlan = require('../models/DeliveryPlan');
const { extractDeliveryCatalogItems, resolveDeliveryCatalogSelection, normalizeItemKey, getCanonicalIdentity, resolveCustomItem } = require('../utils/deliveryCatalogItems');
const { getOrderCustomer } = require('../utils/orderCustomer');
const { normalizeStatus, transitionOrderStatus } = require('../utils/orderStatus');
const { parseDateOnly } = require('../utils/dateFilter');
const { expireSubscriptionOrders, resetBreakOrders } = require('../utils/dailyDeliveryReset');
const { getEffectiveOrderComments, migrateLegacyFeedbackToComments, validateCommentText } = require('../utils/orderComments');
const { findOrCreateCustomerWithDefaultPassword } = require('../utils/customerAccount');

function extractOrderFulfillment(orderItems = []) {
  if (!orderItems.length) return 'pickup';
  const deliveryCount = orderItems.filter((item) => item.fulfillment === 'delivery').length;
  if (deliveryCount === 0) return 'pickup';
  if (deliveryCount === orderItems.length) return 'delivery';
  return 'mixed';
}

function getOrderFulfillmentAmount(order, fulfillment) {
  if (!order) return 0;
  const normFulfillment = String(fulfillment || '').toLowerCase();
  if (normFulfillment === 'delivery') {
    if (order.deliveryAmount !== null && order.deliveryAmount !== undefined) {
      return Number(order.deliveryAmount);
    }
    if (order.fulfillment === 'delivery') {
      return Number(order.totalAmount ?? order.tiffinPlan?.price ?? 0);
    }
    if (order.fulfillment === 'mixed') {
      const deliveryItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
      const delItemTotal = deliveryItems.reduce((sum, item) => sum + (item.subtotal || 0), 0);
      if (delItemTotal > 0) return Math.round((delItemTotal + Number.EPSILON) * 100) / 100;
      if (order.tiffinPlan?.price) return Number(order.tiffinPlan.price);
    }
    return Number(order.totalAmount || 0);
  }
  if (normFulfillment === 'pickup') {
    if (order.pickupAmount !== null && order.pickupAmount !== undefined) {
      return Number(order.pickupAmount);
    }
    if (order.fulfillment === 'pickup') {
      return Number(order.totalAmount || 0);
    }
    if (order.fulfillment === 'mixed') {
      const pickupItems = (order.items || []).filter((item) => item.fulfillment === 'pickup');
      const pickupItemTotal = pickupItems.reduce((sum, item) => sum + (item.subtotal || 0), 0);
      if (pickupItemTotal > 0) return Math.round((pickupItemTotal + Number.EPSILON) * 100) / 100;
      const delAmount = getOrderFulfillmentAmount(order, 'delivery');
      if (typeof order.totalAmount === 'number' && order.totalAmount > delAmount) {
        return Math.round((order.totalAmount - delAmount + Number.EPSILON) * 100) / 100;
      }
    }
    return Number(order.totalAmount || 0);
  }
  return Number(order.totalAmount || 0);
}

async function migrateMixedOrderAmounts(OrderModel) {
  try {
    const mixedOrders = await OrderModel.find({
      fulfillment: 'mixed',
      $or: [
        { deliveryAmount: null },
        { pickupAmount: null },
        { deliveryAmount: { $exists: false } },
        { pickupAmount: { $exists: false } }
      ]
    });
    for (const order of mixedOrders) {
      const delItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
      const picItems = (order.items || []).filter((item) => item.fulfillment === 'pickup');
      const delTotal = delItems.reduce((sum, item) => sum + (item.subtotal || 0), 0);
      const picTotal = picItems.reduce((sum, item) => sum + (item.subtotal || 0), 0);
      const sum = Math.round((delTotal + picTotal + Number.EPSILON) * 100) / 100;
      if (delTotal > 0 && picTotal > 0 && Math.abs(sum - (order.totalAmount || 0)) < 0.01) {
        order.deliveryAmount = delTotal;
        order.pickupAmount = picTotal;
        await order.save();
      }
    }
  } catch (err) {
    console.error('Failed to migrate mixed order amounts:', err);
  }
}

function parseOrderDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = parseDateInput(value);
  if (formatDateKey(date) !== value || value < formatDateKey(new Date())) return null;
  return date;
}

function deriveSubscriptionDates(startDateValue, endDateValue) {
  const fallbackStart = parseDateInput(startDateValue || new Date());
  const { startDate, endDate } = getSubscriptionServiceDates(fallbackStart, endDateValue || null);
  const resolvedStart = startDate || fallbackStart;
  const resolvedEnd = endDate || addDays(resolvedStart, 27);
  return { startDate: resolvedStart, endDate: resolvedEnd };
}

async function createTiffinSubscriptionsForOrder(order, payload = {}) {
  if (!order || order.type !== 'tiffin') return [];
  const rawEntries = Array.isArray(payload.tiffinPlans) ? payload.tiffinPlans : [];
  const entries = rawEntries.map((entry) => {
    if (!entry) return null;
    const meta = resolvePackageMeta(entry);
    const packageType = entry.packageType || meta.packageType;
    const size = meta.size || entry.size;
    if (!packageType || !size) return null;
    return { ...entry, packageType, size };
  }).filter(Boolean);
  if (!entries.length) return [];

  const { startDate, endDate } = deriveSubscriptionDates(payload.pickupDate || entries[0].startDate, entries[0].endDate || payload.endDate);
  const subscriptions = [];

  for (const entry of entries) {
    const quantity = Math.max(1, parseInt(entry.quantity, 10) || 1);
    const subscription = await TiffinSubscription.findOneAndUpdate(
      { customerId: order.customer, orderId: order._id, packageType: entry.packageType, size: entry.size },
      {
        customerId: order.customer,
        orderId: order._id,
        packageType: entry.packageType,
        size: entry.size,
        quantity,
        startDate,
        endDate,
        status: 'ACTIVE',
        isDemo: Boolean(order.isDemo)
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    subscriptions.push(subscription);
  }

  return subscriptions;
}

async function syncTiffinSubscriptionStatus(order) {
  if (!order || order.type !== 'tiffin') return;
  const status = order.status === 'CANCELLED' ? 'CANCELLED' : 
                order.status === 'EXPIRED' ? 'EXPIRED' : 'ACTIVE';
  await TiffinSubscription.updateMany({ orderId: order._id }, { $set: { status } });
}

async function syncTiffinSubscriptionDates(order) {
  if (!order || order.type !== 'tiffin') return;
  await TiffinSubscription.updateOne(
    { orderId: order._id },
    { $set: { startDate: order.subscriptionStartDate, endDate: order.subscriptionEndDate } }
  );
}

function setTiffinAcceptanceDates(order) {
  order.acceptedAt = new Date();
  if (!order.subscriptionStartDate) {
    const dates = getSubscriptionServiceDates(order.acceptedAt);
    order.subscriptionStartDate = dates.startDate;
    order.subscriptionEndDate = dates.endDate;
  }
}

async function createOrder(req, res) {
  if (!req.customer || !req.customer._id) {
    return res.status(401).json({ message: 'Customer sign-in required before placing an order.' });
  }

  const customerDoc = await Customer.findById(req.customer._id);
  if (!customerDoc) {
    return res.status(401).json({ message: 'Customer account no longer exists.' });
  }

  const { items = [], tiffinPlans = [], customRequest = '', customAmount = 0, type = 'product' } = req.body || {};

  const checkoutCustomer = req.body?.customer || {};
  const firstName = String(checkoutCustomer.firstName ?? customerDoc.firstName ?? req.customer.firstName ?? '').trim();
  const lastName = String(checkoutCustomer.lastName ?? customerDoc.lastName ?? req.customer.lastName ?? '').trim();
  const phone = String(checkoutCustomer.phone ?? customerDoc.phone ?? req.customer.phone ?? '').trim();
  const email = String(checkoutCustomer.email ?? customerDoc.email ?? req.customer.email ?? '').trim().toLowerCase();
  const area = String(checkoutCustomer.area ?? customerDoc.area ?? req.customer.area ?? '').trim();
  const address = String(checkoutCustomer.address ?? area ?? customerDoc.address ?? req.customer.address ?? '').trim();

  if (!firstName || !lastName || !phone || !email.includes('@')) {
    return res.status(400).json({ message: 'Please provide first name, last name, phone and a valid email.' });
  }
  if (firstName.length > 100 || lastName.length > 100 || phone.length > 40 || email.length > 254 || area.length > 200 || address.length > 500
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: 'Please provide valid checkout contact details and address.' });
  }
  const customerSnapshot = { firstName, lastName, phone, email, address, area };

  const orderItems = [];
  let totalAmount = 0;
  let orderType = ['tiffin', 'catering', 'custom'].includes(type) ? type : 'product';

  if (Array.isArray(items) && items.length) {
    const ids = items.map((i) => i.productId).filter((id) => mongoose.isValidObjectId(id));
    const products = ids.length ? await Product.find({ _id: { $in: ids }, active: true }).lean() : [];
    const byId = new Map(products.map((p) => [String(p._id), p]));

    for (const raw of items) {
      let product = null;
      if (raw && mongoose.isValidObjectId(raw.productId)) {
        product = byId.get(String(raw.productId));
      }
      if (!product && raw && (raw.productName || raw.name)) {
        product = await Product.findOne({ name: String(raw.productName || raw.name).trim(), active: true }).lean();
      }

      if (!product) {
        return res.status(400).json({ message: 'Each product order item must reference a catalog product.' });
      }

      const quantity = Math.max(1, Math.min(99, parseInt(raw.quantity, 10) || 1));
      if (product.stock === 0) {
        return res.status(400).json({ message: `${product.name} is currently out of stock.` });
      }
      if (product.stock < quantity) {
        return res.status(400).json({ message: `Insufficient stock for ${product.name}. Available: ${product.stock}, requested: ${quantity}.` });
      }
      const subtotal = Math.round(product.price * quantity * 100) / 100;
      totalAmount += subtotal;
      orderItems.push({
        productId: product._id,
        productName: product.name,
        category: product.category,
        priceAtPurchase: product.price,
        quantity,
        subtotal,
        fulfillment: 'pickup',
        deliveryStatus: 'PENDING'
      });
    }
  }

  let tiffinPlanMeta = { packageType: null, size: null, price: null };
  const normalizedTiffinPlans = [];
  if (Array.isArray(tiffinPlans) && tiffinPlans.length) {
    orderType = 'tiffin';

    for (const tp of tiffinPlans) {
      if (!tp || (!tp.packageType && !tp.size && !tp.displayName && !tp.planId)) continue;

      let planRecord = null;
      if (tp.planId && mongoose.isValidObjectId(tp.planId)) {
        planRecord = await DeliveryPlan.findById(tp.planId).lean();
      }
      if (!planRecord && tp.displayName) {
        planRecord = await DeliveryPlan.findOne({ displayName: String(tp.displayName).trim() }).lean();
      }
      if (!planRecord && tp.packageType && tp.size) {
        planRecord = await DeliveryPlan.findOne({
          category: tp.packageType === 'curry-only' ? 'Curry-Only' : 'Full Meal',
          size: tp.size
        }).lean();
        if (!planRecord) {
          planRecord = await DeliveryPlan.findOne({
            $or: [
              { packageType: tp.packageType, size: tp.size },
              { size: tp.size }
            ]
          }).lean();
        }
      }

      // Requirement 6: Do not treat individual pickup products as DeliveryPlan or tiffin subscription plans.
      if (!planRecord && !tp.packageType) {
        let catalogProduct = null;
        if (tp.planId && mongoose.isValidObjectId(tp.planId)) {
          catalogProduct = await Product.findById(tp.planId).lean();
        }
        if (!catalogProduct && (tp.displayName || tp.name)) {
          catalogProduct = await Product.findOne({ name: String(tp.displayName || tp.name).trim(), active: true }).lean();
        }
        if (catalogProduct) {
          const quantity = Math.max(1, Math.min(99, parseInt(tp.quantity, 10) || 1));
          if (catalogProduct.stock === 0) {
            return res.status(400).json({ message: `${catalogProduct.name} is currently out of stock.` });
          }
          if (catalogProduct.stock < quantity) {
            return res.status(400).json({ message: `Insufficient stock for ${catalogProduct.name}. Available: ${catalogProduct.stock}, requested: ${quantity}.` });
          }
          const subtotal = Math.round(catalogProduct.price * quantity * 100) / 100;
          totalAmount += subtotal;
          orderItems.push({
            productId: catalogProduct._id,
            productName: catalogProduct.name,
            category: catalogProduct.category,
            priceAtPurchase: catalogProduct.price,
            quantity,
            subtotal,
            fulfillment: 'pickup',
            deliveryStatus: 'PENDING'
          });
          continue;
        }
      }

      const packagePrices = tp.packageType && Object.prototype.hasOwnProperty.call(TIFFIN_PRICES, tp.packageType)
        ? TIFFIN_PRICES[tp.packageType]
        : null;
      let price = packagePrices && Object.prototype.hasOwnProperty.call(packagePrices, tp.size)
        ? packagePrices[tp.size]
        : null;

      if (!price && planRecord && typeof planRecord.price === 'number') {
        price = planRecord.price;
      }
      if (!price && typeof tp.price === 'number' && tp.price > 0) {
        price = tp.price;
      }

      if (!price) {
        return res.status(400).json({ message: 'Invalid tiffin plan selection.' });
      }
      const quantity = Math.max(1, parseInt(tp.quantity, 10) || 1);
      const meta = resolvePackageMeta(planRecord || tp);
      const resolvedPkgType = planRecord?.packageType || meta.packageType || (tp.packageType ? String(tp.packageType) : null);
      const resolvedSize = meta.size || planRecord?.size || (tp.size ? String(tp.size) : 'standard');
      const normalizedPlan = {
        ...tp,
        packageType: resolvedPkgType,
        size: resolvedSize,
        quantity
      };
      normalizedTiffinPlans.push(normalizedPlan);

      // Display name resolution: exact unmutated displayName entered by admin
      let name = (tp.displayName && String(tp.displayName).trim()) || '';
      if (!name && planRecord && planRecord.displayName) {
        name = planRecord.displayName.trim();
      }
      if (!name) {
        name = tiffinDisplayName(normalizedPlan.packageType, normalizedPlan.size);
      }

      const subtotal = price * quantity;
      totalAmount += subtotal;
      orderItems.push({
        productId: null,
        productName: name,
        category: (planRecord && planRecord.category) || 'Tiffin Plans',
        priceAtPurchase: price,
        quantity,
        subtotal,
        fulfillment: 'delivery',
        deliveryStatus: 'PENDING'
      });
      tiffinPlanMeta = {
        packageType: normalizedPlan.packageType,
        size: normalizedPlan.size,
        price,
        displayName: name
      };
    }
  }

  if (normalizedTiffinPlans.length === 0 && orderType === 'tiffin') {
    orderType = 'product';
  }

  const fulfillment = extractOrderFulfillment(orderItems);
  const pickupDateValue = String(req.body?.pickupDate || '').trim();
  if (!pickupDateValue) {
    return res.status(400).json({ message: 'Pickup date is required for every order.' });
  }
  const selectedOrderDate = parseOrderDate(pickupDateValue);
  if (!selectedOrderDate) {
    return res.status(400).json({ message: 'Pickup date must be a valid date on or after today.' });
  }
  const pickupDate = selectedOrderDate;

  // ── Delivery Member validation (if provided) ─────────────────────────────
  const rawDeliveryMemberId = req.body?.deliveryMemberId ? String(req.body.deliveryMemberId).trim() : null;
  let assignedDeliveryMemberId = null;
  if (rawDeliveryMemberId) {
    const DeliveryMember = require('../models/DeliveryMember');
    const member = await DeliveryMember.findById(rawDeliveryMemberId);
    if (!member) return res.status(400).json({ message: 'Delivery member not found' });
    if (!member.active) return res.status(400).json({ message: 'Cannot assign order to an inactive delivery member' });
    assignedDeliveryMemberId = member._id;
  }

  const deliveryDates = fulfillment !== 'pickup'
    ? getSubscriptionServiceDates(selectedOrderDate)
    : null;
  const subscriptionDates = normalizedTiffinPlans.length ? deliveryDates : null;

  if (orderType === 'tiffin' && subscriptionDates?.startDate && tiffinPlanMeta.packageType) {
    const existingTiffinOrder = await Order.findOne({
      customer: customerDoc._id,
      type: 'tiffin',
      'tiffinPlan.packageType': tiffinPlanMeta.packageType,
      'tiffinPlan.size': tiffinPlanMeta.size,
      subscriptionStartDate: subscriptionDates.startDate,
      status: { $ne: 'CANCELLED' }
    }).sort({ createdAt: -1 }).lean();

    if (existingTiffinOrder) {
      const populated = await Order.findById(existingTiffinOrder._id).populate('customer', 'firstName lastName phone email address area');
      return res.status(200).json({ message: 'Existing tiffin subscription order found.', order: populated });
    }
  }

  const cleanCustom = String(customRequest || '').trim().slice(0, 2000);
  if (!orderItems.length && !cleanCustom) {
    return res.status(400).json({ message: 'Your cart is empty — add a product, tiffin plan or custom request.' });
  }

  const explicitCustomAmount = Number(customAmount ?? req.body?.amount ?? 0);
  if (Number.isFinite(explicitCustomAmount) && explicitCustomAmount > 0) {
    totalAmount += Math.round(explicitCustomAmount * 100) / 100;
  }

  if (cleanCustom) {
    orderType = orderType === 'product' ? (type === 'catering' ? 'catering' : 'custom') : orderType;
    if (totalAmount <= 0) {
      const trayMatch = cleanCustom.match(/(\d+)\s*trays?/i);
      const guestMatch = cleanCustom.match(/(\d+)\s*guests?/i);
      if (trayMatch) {
        totalAmount = parseInt(trayMatch[1], 10) * 50;
      } else if (guestMatch) {
        totalAmount = parseInt(guestMatch[1], 10) * 25;
      } else {
        totalAmount = orderType === 'catering' ? 3000 : 1500;
      }
    }
  }

  totalAmount = Math.round(totalAmount * 100) / 100;

  const order = await Order.create({
    customer: customerDoc._id,
    customerId: customerDoc._id,
    customerSnapshot,
    items: orderItems,
    ...(orderType === 'tiffin' && normalizedTiffinPlans.length ? {
      tiffinItems: buildDefaultTiffinItems(normalizedTiffinPlans)
    } : {}),
    fulfillment,
    type: orderType,
    tiffinPlan: tiffinPlanMeta,
    customRequest: cleanCustom,
    totalAmount,
    pickupDate,
    subscriptionStartDate: deliveryDates?.startDate || null,
    subscriptionEndDate: deliveryDates?.endDate || null,
    deliveryStatusDate: deliveryDates?.serviceDates[0] || null,
    deliveryAddress: address || area,
    deliveryMemberId: assignedDeliveryMemberId,
    status: 'PENDING',
    placedAt: new Date()
  });

  if (orderType === 'tiffin' && normalizedTiffinPlans.length > 0) {
    try {
      await createTiffinSubscriptionsForOrder(order, { ...(req.body || {}), tiffinPlans: normalizedTiffinPlans });
    } catch (error) {
      await TiffinSubscription.deleteMany({ orderId: order._id });
      await Order.deleteOne({ _id: order._id });
      throw error;
    }
  }

  const stockChanges = new Map();
  try {
    for (const item of orderItems.filter((entry) => entry.productId)) {
      const updated = await Product.findOneAndUpdate(
        { _id: item.productId, active: true, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
        { new: true }
      ).lean();
      if (!updated) {
        const currentProduct = await Product.findById(item.productId).lean();
        if (!currentProduct || !currentProduct.active) {
          throw new Error(`Product ${item.productName} is no longer available.`);
        }
        if (currentProduct.stock === 0) {
          throw new Error(`${item.productName} is currently out of stock.`);
        }
        throw new Error(`Insufficient stock for ${item.productName}. Available: ${currentProduct.stock}, requested: ${item.quantity}.`);
      }
      stockChanges.set(String(item.productId), item.quantity);
      req.app.get('io')?.emit('product:stockUpdated', { productId: updated._id, stock: updated.stock, product: updated });
    }
  } catch (error) {
    for (const [productId, quantity] of stockChanges) await Product.updateOne({ _id: productId }, { $inc: { stock: quantity } });
    await Order.deleteOne({ _id: order._id });
    return res.status(400).json({ message: error.message || 'Could not reserve product stock.' });
  }

  const populated = await Order.findById(order._id).populate('customer', 'firstName lastName phone email address area');
  emitOrderUpdate(req.app, populated);
  const responseOrder = populated.toObject();
  responseOrder.customer = getOrderCustomer(responseOrder);
  responseOrder.customerDoc = responseOrder.customer;
  responseOrder.deliveryAddress = responseOrder.customer.address || responseOrder.customer.area || responseOrder.deliveryAddress || responseOrder.customerSnapshot?.address || '';
  responseOrder.pickupDate = formatDateKey(populated.pickupDate);
  responseOrder.subscriptionStartDate = formatDateKey(populated.subscriptionStartDate);
  responseOrder.subscriptionEndDate = formatDateKey(populated.subscriptionEndDate);
  res.status(201).json({ message: 'Order saved', order: responseOrder });
}

async function createManualOrder(req, res) {
  const {
    firstName, lastName, phone, email,
    items: rawItems,
    plans: rawPlans,
    amount, fulfillment, address = '', area, customerId: rawCustomerId, pickupDate: pickupDateValue
  } = req.body || {};

  const cleanCustomerId = rawCustomerId ? String(rawCustomerId).trim() : '';
  const cleanFirstName = String(firstName || '').trim();
  const cleanLastName = String(lastName || '').trim();
  const cleanPhone = String(phone || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const hasAreaInput = req.body && Object.prototype.hasOwnProperty.call(req.body, 'area') && area !== undefined && area !== null;
  const cleanArea = hasAreaInput ? String(area).trim() : '';
  const hasAddressInput = req.body && Object.prototype.hasOwnProperty.call(req.body, 'address') && address !== undefined && address !== null;
  const cleanAddress = String(address || '').trim();
  const parsedAmount = Number(amount);

  // ── Customer validation ───────────────────────────────────────────────────
  if (cleanCustomerId && !/^[a-fA-F0-9]{24}$/.test(cleanCustomerId)) {
    return res.status(400).json({ message: 'Invalid selected customer ID.' });
  }
  if (!cleanFirstName || !cleanLastName || !cleanPhone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ message: 'First name, last name, phone and a valid email are required.' });
  }
  if (!/^[\d+\-()\s]{7,40}$/.test(cleanPhone) || !/\d/.test(cleanPhone)) {
    return res.status(400).json({ message: 'Please enter a valid phone number.' });
  }
  if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
    return res.status(400).json({ message: 'Enter a valid non-negative amount.' });
  }
  const roundedAmount = Math.round((parsedAmount + Number.EPSILON) * 100) / 100;

  // ── Items validation ──────────────────────────────────────────────────────
  const itemsInput = Array.isArray(rawItems) ? rawItems : [];
  if (itemsInput.length > 50) {
    return res.status(400).json({ message: 'An order can contain at most 50 items.' });
  }
  for (const item of itemsInput) {
    const qty = parseInt(item?.quantity, 10);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      return res.status(400).json({ message: 'Each item quantity must be between 1 and 99.' });
    }
    if (!item?.productName || !String(item.productName).trim()) {
      return res.status(400).json({ message: 'Each item must have a product name.' });
    }
  }

  // ── Plans validation ────────────────────────────────────────────────────────
  const plansInput = Array.isArray(rawPlans) ? rawPlans : [];
  if (plansInput.length > 10) {
    return res.status(400).json({ message: 'An order can contain at most 10 subscription plans.' });
  }
  
  // Require at least one item or one plan
  if (!itemsInput.length && !plansInput.length) {
    return res.status(400).json({ message: 'Add at least one item or subscription plan.' });
  }
  
  // Validate and fetch delivery plans
  const DeliveryPlan = require('../models/DeliveryPlan');
  const validatedPlans = [];
  for (const planInput of plansInput) {
    const qty = parseInt(planInput?.quantity, 10);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      return res.status(400).json({ message: 'Each plan quantity must be between 1 and 99.' });
    }
    if (!planInput?.planId || !/^[a-fA-F0-9]{24}$/.test(String(planInput.planId))) {
      return res.status(400).json({ message: 'Invalid plan ID.' });
    }
    
    const plan = await DeliveryPlan.findById(planInput.planId).lean();
    if (!plan || plan.active === false) {
      return res.status(400).json({ message: `Plan not found or inactive.` });
    }
    
    validatedPlans.push({
      plan,
      quantity: qty
    });
  }

  // ── Date validation ───────────────────────────────────────────────────────
  if (!String(pickupDateValue || '').trim()) {
    return res.status(400).json({ message: 'Pickup date is required for every order.' });
  }
  const selectedOrderDate = parseOrderDate(String(pickupDateValue).trim());
  if (!selectedOrderDate) {
    return res.status(400).json({ message: 'Pickup date must be a valid date on or after today.' });
  }
  const pickupDate = selectedOrderDate;

  // ── Delivery Member validation (if provided) ─────────────────────────────
  const rawDeliveryMemberId = req.body?.deliveryMemberId ? String(req.body.deliveryMemberId).trim() : null;
  let assignedDeliveryMemberId = null;
  if (rawDeliveryMemberId) {
    const DeliveryMember = require('../models/DeliveryMember');
    const member = await DeliveryMember.findById(rawDeliveryMemberId);
    if (!member) return res.status(400).json({ message: 'Delivery member not found' });
    if (!member.active) return res.status(400).json({ message: 'Cannot assign order to an inactive delivery member' });
    assignedDeliveryMemberId = member._id;
  }

  // ── Pre-validate selected existing customer before stock changes ──────────
  let existingSelectedCustomer = null;
  if (cleanCustomerId) {
    existingSelectedCustomer = await Customer.findById(cleanCustomerId);
    if (!existingSelectedCustomer) {
      return res.status(404).json({ message: 'Selected customer was not found.' });
    }
    if (typeof Customer.findOne === 'function') {
      const emailConflict = await Customer.findOne({
        _id: { $ne: existingSelectedCustomer._id },
        email: cleanEmail
      }).lean();
      if (emailConflict) {
        return res.status(409).json({ message: 'A customer with this email address already exists.' });
      }
    }
  }

  // ── Build order items: stock-check and decrement pickup products ──────────
  const orderItems = [];
  const stockChanges = new Map(); // productId -> quantity decremented (for rollback)
  
  // ── Add subscription plan items to order items ───────────────────────────
  for (const { plan, quantity: planQty } of validatedPlans) {
    const packageLabel = plan.packageType === 'curry-only' ? 'Curry-Only' : 'Full Meal';
    const sizeLabel = plan.size ? (plan.size.charAt(0).toUpperCase() + plan.size.slice(1)) : '';
    const fallbackName = sizeLabel ? `${packageLabel} (${sizeLabel})` : packageLabel;
    const productName = plan.displayName || fallbackName;
    
    orderItems.push({
      productId: null,
      productName,
      category: plan.category || 'Tiffin Plans',
      fulfillment: 'delivery',
      deliveryStatus: 'PENDING',
      priceAtPurchase: Number(plan.price),
      quantity: planQty,
      subtotal: Math.round(Number(plan.price) * planQty * 100) / 100,
      preparationType: null,
      itemKey: null,
      size: null
    });
  }

  try {
    for (const raw of itemsInput) {
      const qty = parseInt(raw.quantity, 10);
      const itemFulfillment = String(raw.fulfillment || '').toLowerCase() === 'pickup' ? 'pickup' : 'delivery';
      const rawProductId = raw.productId && /^[a-fA-F0-9]{24}$/.test(String(raw.productId))
        ? String(raw.productId) : null;

      if (rawProductId && itemFulfillment === 'pickup') {
        // Pickup product — validate stock and decrement
        const product = await Product.findOneAndUpdate(
          { _id: rawProductId, active: true, stock: { $gte: qty } },
          { $inc: { stock: -qty } },
          { new: true }
        ).lean();
        if (!product) {
          const existing = await Product.findById(rawProductId).lean();
          if (!existing || !existing.active) {
            throw new Error(`Product "${raw.productName}" is no longer available.`);
          }
          throw new Error(`Insufficient stock for ${existing.name}. Available: ${existing.stock}, requested: ${qty}.`);
        }
        stockChanges.set(rawProductId, (stockChanges.get(rawProductId) || 0) + qty);
        orderItems.push({
          productId: product._id,
          productName: product.name,
          category: product.category || 'General',
          fulfillment: 'pickup',
          deliveryStatus: 'PENDING',
          priceAtPurchase: Number(raw.priceAtPurchase) || product.price,
          quantity: qty,
          subtotal: Math.round((Number(raw.priceAtPurchase) || product.price) * qty * 100) / 100,
          preparationType: raw.preparationType || undefined,
          itemKey: raw.itemKey || undefined,
          size: raw.size || undefined
        });
      } else {
        // Delivery/tiffin item — no stock check
        orderItems.push({
          productId: null,
          productName: String(raw.productName).trim(),
          category: String(raw.category || 'Tiffin Preparation').trim(),
          fulfillment: 'delivery',
          deliveryStatus: 'PENDING',
          priceAtPurchase: Number(raw.priceAtPurchase) || 0,
          quantity: qty,
          subtotal: Math.round((Number(raw.priceAtPurchase) || 0) * qty * 100) / 100,
          preparationType: raw.preparationType || undefined,
          itemKey: raw.itemKey || undefined,
          size: raw.size || undefined
        });
      }
    }
  } catch (error) {
    // Roll back any stock already decremented
    for (const [productId, qty] of stockChanges) {
      await Product.updateOne({ _id: productId }, { $inc: { stock: qty } });
    }
    return res.status(400).json({ message: error.message || 'Could not validate order items.' });
  }

  // ── Determine order-level fulfillment and subscription dates ─────────────
  const hasDelivery = orderItems.some((item) => item.fulfillment === 'delivery');
  const hasPickup = orderItems.some((item) => item.fulfillment === 'pickup');
  const orderFulfillment = hasDelivery && hasPickup ? 'mixed' : hasDelivery ? 'delivery' : 'pickup';
  const subscriptionDates = hasDelivery ? getSubscriptionServiceDates(selectedOrderDate) : null;

  // ── Associate existing selected customer or find/create with default password ─
  let customer;
  try {
    if (existingSelectedCustomer) {
      // Preserve passwordHash, mustChangePassword, and tokenVersion untouched.
      // Only update editable profile fields when admin corrected them in the form.
      const isPickupMode = String(fulfillment || '').toLowerCase() === 'pickup';
      let changed = false;
      if (existingSelectedCustomer.firstName !== cleanFirstName) {
        existingSelectedCustomer.firstName = cleanFirstName;
        changed = true;
      }
      if (existingSelectedCustomer.lastName !== cleanLastName) {
        existingSelectedCustomer.lastName = cleanLastName;
        changed = true;
      }
      if (existingSelectedCustomer.phone !== cleanPhone) {
        existingSelectedCustomer.phone = cleanPhone;
        changed = true;
      }
      if (existingSelectedCustomer.email !== cleanEmail) {
        existingSelectedCustomer.email = cleanEmail;
        changed = true;
      }
      if (hasAreaInput && existingSelectedCustomer.area !== cleanArea) {
        existingSelectedCustomer.area = cleanArea;
        changed = true;
      }
      if (hasAddressInput && (!isPickupMode || cleanAddress !== '') && existingSelectedCustomer.address !== cleanAddress) {
        existingSelectedCustomer.address = cleanAddress;
        changed = true;
      }
      if (changed && typeof existingSelectedCustomer.save === 'function') {
        await existingSelectedCustomer.save();
      }
      customer = existingSelectedCustomer;
    } else {
      const result = await findOrCreateCustomerWithDefaultPassword(Customer, {
        firstName: cleanFirstName,
        lastName: cleanLastName,
        phone: cleanPhone,
        email: cleanEmail,
        area: cleanArea,
        address: cleanAddress
      });
      customer = result.customer;
    }
  } catch (error) {
    // Roll back stock on customer lookup/creation/update failure
    for (const [productId, qty] of stockChanges) {
      await Product.updateOne({ _id: productId }, { $inc: { stock: qty } });
    }
    if (error && error.code === 11000) {
      return res.status(409).json({ message: 'A customer with this email address already exists.' });
    }
    throw error;
  }

  let detectedTiffinPlan = null;
  if (hasDelivery && validatedPlans.length > 0) {
    // Use the first validated plan (for mixed orders, this represents the primary plan)
    const primaryPlan = validatedPlans[0].plan;
    detectedTiffinPlan = {
      packageType: primaryPlan.packageType,
      size: primaryPlan.size,
      price: Number(primaryPlan.price),
      displayName: primaryPlan.displayName
    };
  } else if (hasDelivery) {
    // Fallback to detection for backward compatibility with orders created without explicit plans
    for (const item of orderItems) {
      const meta = resolvePackageMeta(item);
      if (meta.packageType && meta.size) {
        detectedTiffinPlan = {
          packageType: meta.packageType,
          size: meta.size,
          price: Number(item.priceAtPurchase) || 0,
          displayName: item.productName
        };
        break;
      }
    }
  }

  // Combine plan preparation items with individual delivery items for Tiffin Preparation
  const allDeliveryItems = [...orderItems.filter(item => item.fulfillment === 'delivery')];

  const deliveryTiffinItems = hasDelivery ? buildOrderTiffinItems(allDeliveryItems, detectedTiffinPlan) : undefined;

  let order;
  try {
    order = await Order.create({
      customer: customer._id,
      customerId: customer._id,
      customerSnapshot: {
        firstName: cleanFirstName,
        lastName: cleanLastName,
        phone: cleanPhone,
        email: cleanEmail,
        address: String(cleanAddress || customer.address || cleanArea || customer.area || '').trim(),
        area: hasAreaInput ? cleanArea : (customer.area || '')
      },
      items: orderItems,
      fulfillment: orderFulfillment,
      type: hasDelivery ? 'tiffin' : 'product',
      ...(hasDelivery && detectedTiffinPlan ? { tiffinPlan: detectedTiffinPlan } : {}),
      ...(hasDelivery && deliveryTiffinItems ? { tiffinItems: deliveryTiffinItems } : {}),
      totalAmount: roundedAmount,
      pickupDate,
      subscriptionStartDate: subscriptionDates?.startDate || null,
      subscriptionEndDate: subscriptionDates?.endDate || null,
      deliveryStatusDate: subscriptionDates?.serviceDates?.[0] || null,
      deliveryAddress: String(address || customer.address || customer.area || '').trim(),
      deliveryMemberId: assignedDeliveryMemberId,
      status: 'PENDING',
      placedAt: new Date()
    });
  } catch (error) {
    // Roll back stock on order creation failure
    for (const [productId, qty] of stockChanges) {
      await Product.updateOne({ _id: productId }, { $inc: { stock: qty } });
    }
    throw error;
  }

  // ── Emit socket events for stock updates ─────────────────────────────────
  for (const [productId] of stockChanges) {
    const updatedProduct = await Product.findById(productId).lean();
    if (updatedProduct) {
      req.app.get('io')?.emit('product:stockUpdated', { productId: updatedProduct._id, stock: updatedProduct.stock, product: updatedProduct });
    }
  }

  // ── Create TiffinSubscriptions for validated plans ────────────────────────
  if (validatedPlans.length > 0) {
    const tiffinPlansPayload = validatedPlans.map(({ plan, quantity: planQty }) => ({
      packageType: plan.packageType,
      size: plan.size,
      quantity: planQty,
      startDate: subscriptionDates?.startDate,
      endDate: subscriptionDates?.endDate
    }));
    
    await createTiffinSubscriptionsForOrder(order, { tiffinPlans: tiffinPlansPayload });
  }

  const populated = await Order.findById(order._id).populate('customer', 'firstName lastName phone email address area');
  emitOrderUpdate(req.app, populated);
  const responseOrder = populated.toObject();
  responseOrder.customer = getOrderCustomer(responseOrder);
  responseOrder.pickupDate = formatDateKey(populated.pickupDate);
  responseOrder.subscriptionStartDate = formatDateKey(populated.subscriptionStartDate);
  responseOrder.subscriptionEndDate = formatDateKey(populated.subscriptionEndDate);
  return res.status(201).json({ message: 'Manual order saved', order: responseOrder });
}

async function listOrders(req, res) {
  try { await resetBreakOrders(Order, { now: new Date(), app: req.app }); } catch (e) { /* ignore */ }
  try { await expireSubscriptionOrders(Order, { now: new Date(), app: req.app }); } catch (e) { /* ignore */ }
  try { await migrateMixedOrderAmounts(Order); } catch (e) { /* ignore */ }
  const { status, type, area, search, sort = '-createdAt', page = 1, limit = 50, from, to, createdFrom, createdTo, orderDate, fulfillment } = req.query;
  const fulfillmentFilter = String(fulfillment || '').toLowerCase();
  if (fulfillmentFilter && !['delivery', 'pickup'].includes(fulfillmentFilter)) {
    return res.status(400).json({ message: 'Fulfillment must be delivery or pickup.' });
  }
  const match = {};
  const rawStatuses = Array.isArray(status)
    ? status.flatMap((s) => String(s || '').split(','))
    : String(status || '').split(',');
  const statusFilters = [...new Set(rawStatuses.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (statusFilters.length > 0) {
    const statusRegexes = statusFilters.map((s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
    if (fulfillmentFilter === 'pickup') {
      match.$or = [
        { status: { $in: statusRegexes } },
        { 'items.deliveryStatus': { $in: statusRegexes } }
      ];
    } else {
      match.status = { $in: statusRegexes };
    }
  }
  if (type) match.type = type;
  const createdAt = {};
  if (from) {
    const fromDate = parseDateOnly(from);
    if (fromDate) {
      createdAt.$gte = startOfDay(fromDate);
    }
  }
  if (to) {
    const toDate = parseDateOnly(to);
    if (toDate) {
      const nextDay = addDays(toDate, 1);
      createdAt.$lt = startOfDay(nextDay);
    }
  }
  if (createdFrom) {
    const date = new Date(createdFrom);
    if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid order creation start time.' });
    createdAt.$gte = date;
  }
  if (createdTo) {
    const date = new Date(createdTo);
    if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid order creation end time.' });
    createdAt.$lt = date;
  }
  if (Object.keys(createdAt).length) match.createdAt = createdAt;
  if (orderDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || formatDateKey(parseDateInput(orderDate)) !== orderDate) {
      return res.status(400).json({ message: 'Invalid order date.' });
    }
    const selectedDate = startOfDay(parseDateInput(orderDate));
    const nextDate = addDays(selectedDate, 1);
    const dateField = fulfillmentFilter === 'delivery' ? 'subscriptionStartDate' : 'pickupDate';
    match[dateField] = { $gte: selectedDate, $lt: nextDate };
  }
  const conditions = [];
  if (area) {
    conditions.push({ $or: [
      { 'customerDoc.area': new RegExp(area, 'i') },
      { 'customerDoc.address': new RegExp(area, 'i') },
      { deliveryAddress: new RegExp(area, 'i') }
    ] });
  }
  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    const escapedSearch = cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = new RegExp(escapedSearch, 'i');
    const searchableFields = [
      { orderId: searchRegex },
      { 'customerDoc.firstName': searchRegex },
      { 'customerDoc.lastName': searchRegex },
      { 'customerDoc.email': searchRegex },
      { 'customerDoc.phone': searchRegex },
      { 'customerDoc.address': searchRegex },
      { 'customerDoc.area': searchRegex },
      { deliveryAddress: searchRegex },
      { type: searchRegex },
      { fulfillment: searchRegex },
      { customRequest: searchRegex },
      { 'items.productName': searchRegex },
      { 'items.category': searchRegex }
    ];
    const normalizedStatusSearch = cleanSearch.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
    const statusAliases = {
      'pickup completed': 'DELIVERED',
      'out for delivery': 'OUT_FOR_DELIVERY',
      'pickup complete': 'DELIVERED'
    };
    const statusSearch = (statusAliases[normalizedStatusSearch] || normalizedStatusSearch.replace(/\s+/g, '_'))
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const statusRegex = new RegExp(statusSearch.replace(/[_\s-]+/g, '[_\\s-]*'), 'i');
    searchableFields.push(
      { status: statusRegex },
      { 'items.deliveryStatus': statusRegex }
    );
    const phoneDigits = cleanSearch.replace(/\D/g, '');
    if (phoneDigits) {
      searchableFields.push({
        $expr: {
          $regexMatch: {
            input: { $ifNull: ['$customerDoc.phone', ''] },
            regex: phoneDigits.split('').map((digit) => `\\D*${digit}`).join(''),
            options: 'i'
          }
        }
      });
    }
    searchableFields.push(
      {
        $expr: {
          $regexMatch: {
            input: {
              $concat: [
                { $ifNull: ['$customerDoc.firstName', ''] },
                ' ',
                { $ifNull: ['$customerDoc.lastName', ''] }
              ]
            },
            regex: escapedSearch,
            options: 'i'
          }
        }
      }
    );
    conditions.push({ $or: searchableFields });
  }
  if (conditions.length) match.$and = conditions;

  const safeSort = ['createdAt', '-createdAt', 'totalAmount', '-totalAmount', 'status', '-status'].includes(sort) ? sort : '-createdAt';
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

  const pipeline = [
    { $lookup: { from: 'customers', localField: 'customer', foreignField: '_id', as: 'customerDoc' } },
    { $unwind: { path: '$customerDoc', preserveNullAndEmptyArrays: true } },
    {
      $set: {
        customerDoc: {
          $mergeObjects: [
            { $ifNull: ['$customerSnapshot', {}] },
            { $ifNull: ['$customerDoc', {}] }
          ]
        }
      }
    },
    { $lookup: { from: 'deliverymembers', localField: 'deliveryMemberId', foreignField: '_id', as: 'deliveryMemberDoc' } },
    { $unwind: { path: '$deliveryMemberDoc', preserveNullAndEmptyArrays: true } },
    {
      $set: {
        items: {
          $map: {
            input: { $ifNull: ['$items', []] },
            as: 'it',
            in: {
              $mergeObjects: [
                '$$it',
                {
                  fulfillment: {
                    $cond: [
                      {
                        $or: [
                          { $eq: ['$$it.fulfillment', 'delivery'] },
                          { $in: [{ $toLower: { $ifNull: ['$$it.category', ''] } }, ['tiffin plans', 'tiffin preparation', 'tiffin']] },
                          {
                            $regexMatch: {
                              input: { $ifNull: ['$$it.productName', ''] },
                              regex: '^(Full Meal Package|Curry[- ]Only Package)',
                              options: 'i'
                            }
                          }
                        ]
                      },
                      'delivery',
                      'pickup'
                    ]
                  }
                }
              ]
            }
          }
        }
      }
    }
  ];

  if (Object.keys(match).length) {
    pipeline.push({ $match: match });
  }

  if (fulfillmentFilter === 'delivery') {
    pipeline.push({ $match: { 'items.fulfillment': 'delivery' } });
  } else if (fulfillmentFilter === 'pickup') {
    pipeline.push({
      $match: {
        $or: [
          { 'items.fulfillment': 'pickup' },
          { items: { $size: 0 }, fulfillment: { $ne: 'delivery' } }
        ]
      }
    });
  }

  const fulfillmentProjection = fulfillmentFilter ? [
    {
      $set: {
        _orderAmount: { $ifNull: ['$totalAmount', { $ifNull: ['$tiffinPlan.price', 0] }] },
        _allItemTotal: { $sum: { $map: { input: { $ifNull: ['$items', []] }, as: 'item', in: { $ifNull: ['$$item.subtotal', 0] } } } },
        _hasPickupItems: { $in: ['pickup', { $map: { input: { $ifNull: ['$items', []] }, as: 'item', in: '$$item.fulfillment' } }] },
        _hasDeliveryItems: { $in: ['delivery', { $map: { input: { $ifNull: ['$items', []] }, as: 'item', in: '$$item.fulfillment' } }] },
        _pickupItemTotal: {
          $sum: {
            $map: {
              input: {
                $filter: {
                  input: { $ifNull: ['$items', []] },
                  as: 'item',
                  cond: { $eq: ['$$item.fulfillment', 'pickup'] }
                }
              },
              as: 'item',
              in: { $ifNull: ['$$item.subtotal', 0] }
            }
          }
        },
        _deliveryItemTotal: {
          $sum: {
            $map: {
              input: {
                $filter: {
                  input: { $ifNull: ['$items', []] },
                  as: 'item',
                  cond: { $eq: ['$$item.fulfillment', 'delivery'] }
                }
              },
              as: 'item',
              in: { $ifNull: ['$$item.subtotal', 0] }
            }
          }
        }
      }
    },
    {
      $set: {
        items: {
          $filter: {
            input: { $ifNull: ['$items', []] },
            as: 'item',
            cond: { $eq: ['$$item.fulfillment', fulfillmentFilter] }
          }
        }
      }
    },
    {
      $set: {
        orderAmount: '$_orderAmount',
        combinedOrderTotal: '$_orderAmount',
        type: {
          $cond: [
            { $eq: [fulfillmentFilter, 'pickup'] },
            {
              $cond: [
                { $eq: ['$type', 'tiffin'] },
                'product',
                '$type'
              ]
            },
            {
              $cond: [
                { $eq: [fulfillmentFilter, 'delivery'] },
                {
                  $cond: [
                    { $eq: ['$type', 'product'] },
                    'tiffin',
                    '$type'
                  ]
                },
                '$type'
              ]
            }
          ]
        },
        totalAmount: {
          $cond: [
            { $eq: ['$fulfillment', 'mixed'] },
            {
              $cond: [
                { $eq: [fulfillmentFilter, 'pickup'] },
                { $ifNull: ['$pickupAmount', '$_pickupItemTotal'] },
                { $ifNull: ['$deliveryAmount', '$_deliveryItemTotal'] }
              ]
            },
            '$_orderAmount'
          ]
        },
        customRequest: {
          $cond: [
            fulfillmentFilter === 'pickup'
              ? { $or: [{ $eq: ['$_hasPickupItems', true] }, { $eq: ['$_hasDeliveryItems', false] }] }
              : { $and: [{ $eq: ['$_hasDeliveryItems', true] }, { $eq: ['$_hasPickupItems', false] }] },
            '$customRequest',
            ''
          ]
        }
      }
    },
    { $unset: ['_orderAmount', '_allItemTotal', '_hasPickupItems', '_hasDeliveryItems', '_pickupItemTotal', '_deliveryItemTotal'] }
  ] : [];

  pipeline.push({
    $facet: {
      data: [
        { $sort: { [safeSort.replace('-', '')]: safeSort.startsWith('-') ? -1 : 1 } },
        { $skip: (p - 1) * l },
        { $limit: l },
        ...fulfillmentProjection
      ],
      total: [{ $count: 'n' }]
    }
  });

  const [result] = await Order.aggregate(pipeline);
  const total = result?.total?.[0]?.n || 0;

  const statusCounts = await Order.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);

  res.json({
    orders: (result?.data || []).map((order) => {
      const hasDeliveryItems = (order.items || []).some((item) => item.fulfillment === 'delivery');
      const deliveryStartDate = hasDeliveryItems
        ? order.subscriptionStartDate || order.pickupDate
        : order.subscriptionStartDate;
      const derivedDeliveryDates = hasDeliveryItems && deliveryStartDate && !order.subscriptionEndDate
        ? getSubscriptionServiceDates(parseDateInput(deliveryStartDate))
        : null;
      const deliveryStatusOrder = withCurrentDeliveryStatus({
        ...order,
        subscriptionStartDate: deliveryStartDate,
        subscriptionEndDate: order.subscriptionEndDate || derivedDeliveryDates?.endDate
      });
      const resolvedCustomer = getOrderCustomer({
        customer: order.customerDoc,
        customerSnapshot: order.customerSnapshot
      });
      const resolvedAddress = resolvedCustomer.address || resolvedCustomer.area || order.deliveryAddress || order.customerSnapshot?.address || '';
      return {
        ...deliveryStatusOrder,
        customer: resolvedCustomer,
        customerDoc: resolvedCustomer,
        deliveryAddress: resolvedAddress,
        orderAmount: order.orderAmount ?? order.totalAmount,
        combinedOrderTotal: order.combinedOrderTotal ?? order.orderAmount ?? order.totalAmount,
        deliveryAmount: order.deliveryAmount,
        pickupAmount: order.pickupAmount,
        pickupDate: formatDateKey(order.pickupDate),
        subscriptionStartDate: formatDateKey(deliveryStartDate),
        subscriptionEndDate: formatDateKey(order.subscriptionEndDate || derivedDeliveryDates?.endDate),
        deliveryStatusDate: formatDateKey(order.deliveryStatusDate),
        breakStartDate: formatDateKey(order.breakStartDate),
        breakEndDate: formatDateKey(order.breakEndDate),
        comments: getEffectiveOrderComments(order)
      };
    }),
    total,
    page: p,
    pages: Math.ceil(total / l),
    statusCounts: Object.fromEntries(statusCounts.map((s) => [s._id, s.n]))
  });
}

async function getOrder(req, res) {
  try { await expireSubscriptionOrders(Order, { now: new Date(), app: req.app }); } catch (e) { /* ignore */ }
  try { await resetBreakOrders(Order, { now: new Date(), app: req.app }); } catch (e) { /* ignore */ }
  const order = await Order.findById(req.params.id).populate('customer', 'firstName lastName phone email address area');
  if (!order) return res.status(404).json({ message: 'Order not found' });
  const responseOrder = order.toObject();
  Object.assign(responseOrder, withCurrentDeliveryStatus(responseOrder));
  responseOrder.customer = getOrderCustomer(responseOrder);
  if (isDeliveryTiffinOrder(responseOrder)) {
    responseOrder.tiffinItems = getLegacyOrderTiffinItems(responseOrder);
  }
  responseOrder.pickupDate = formatDateKey(order.pickupDate);
  responseOrder.subscriptionStartDate = formatDateKey(order.subscriptionStartDate);
  responseOrder.subscriptionEndDate = formatDateKey(order.subscriptionEndDate);
  responseOrder.deliveryStatusDate = formatDateKey(order.deliveryStatusDate);
  responseOrder.breakStartDate = formatDateKey(order.breakStartDate);
  responseOrder.breakEndDate = formatDateKey(order.breakEndDate);
  // Normalize customerFeedback Map to plain object for the admin response
  if (responseOrder.customerFeedback instanceof Map) {
    responseOrder.customerFeedback = Object.fromEntries(responseOrder.customerFeedback);
  } else if (!responseOrder.customerFeedback) {
    responseOrder.customerFeedback = {};
  }
  responseOrder.comments = getEffectiveOrderComments(responseOrder);
  res.json({ order: responseOrder });
}

async function updateAmount(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }

  const amount = req.body?.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER / 100) {
    return res.status(400).json({ message: 'Order amount must be a valid non-negative number.' });
  }

  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });

  const fulfillmentScope = String(req.body?.fulfillment || '').toLowerCase();
  const roundedAmount = Math.round((amount + Number.EPSILON) * 100) / 100;

  if (order.fulfillment === 'mixed') {
    const currentDeliveryAmount = getOrderFulfillmentAmount(order, 'delivery');
    const currentPickupAmount = getOrderFulfillmentAmount(order, 'pickup');

    if (fulfillmentScope === 'delivery') {
      order.deliveryAmount = roundedAmount;
      order.pickupAmount = currentPickupAmount;
      order.totalAmount = Math.round((roundedAmount + currentPickupAmount + Number.EPSILON) * 100) / 100;
    } else if (fulfillmentScope === 'pickup') {
      order.pickupAmount = roundedAmount;
      order.deliveryAmount = currentDeliveryAmount;
      order.totalAmount = Math.round((currentDeliveryAmount + roundedAmount + Number.EPSILON) * 100) / 100;
    } else {
      order.totalAmount = roundedAmount;
    }
  } else if (order.fulfillment === 'delivery') {
    order.deliveryAmount = roundedAmount;
    order.totalAmount = roundedAmount;
  } else if (order.fulfillment === 'pickup') {
    order.pickupAmount = roundedAmount;
    order.totalAmount = roundedAmount;
  } else {
    order.totalAmount = roundedAmount;
  }

  await order.save();
  emitOrderUpdate(req.app, order);
  const responseAmount = fulfillmentScope === 'pickup'
    ? (order.pickupAmount ?? order.totalAmount)
    : (fulfillmentScope === 'delivery' ? (order.deliveryAmount ?? order.totalAmount) : order.totalAmount);
  return res.json({
    message: 'Order amount updated successfully.',
    amount: responseAmount,
    totalAmount: order.totalAmount,
    deliveryAmount: order.deliveryAmount,
    pickupAmount: order.pickupAmount,
    order
  });
}

async function updateTiffinItems(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  const isDeliveryTiffin = isDeliveryTiffinOrder(order);
  if (!isDeliveryTiffin) {
    return res.status(400).json({ message: 'Only delivery tiffin orders can update preparation items.' });
  }

  const items = req.body?.items;
  if (!Array.isArray(items) || items.length > 50) {
    return res.status(400).json({ message: 'Provide a valid list of up to 50 tiffin items.' });
  }

  const productIds = new Set();
  let catalog = null;
  const needsDeliveryCatalog = items.some((item) => {
    const isPrep = PREPARATION_TYPES.includes(item?.preparationType) || PREPARATION_TYPES.includes(getTiffinPreparationType(item?.productName));
    const isProd = item?.productId && mongoose.isValidObjectId(item.productId);
    return !isPrep && !isProd;
  });
  if (needsDeliveryCatalog) {
    const plans = await DeliveryPlan.find({}).select('items').lean();
    catalog = extractDeliveryCatalogItems(plans);
  }

  for (const item of items) {
    const quantity = Number(item?.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      return res.status(400).json({ message: 'Tiffin item quantities must be positive whole numbers.' });
    }
    const hasValidProductId = item?.productId && mongoose.isValidObjectId(item.productId);
    const isPrep = PREPARATION_TYPES.includes(item?.preparationType) || PREPARATION_TYPES.includes(getTiffinPreparationType(item?.productName));
    if (hasValidProductId) {
      productIds.add(String(item.productId));
    } else if (isPrep) {
      continue;
    } else {
      const catalogItem = catalog?.find((entry) => (
        entry.key === item.itemKey || entry.key === normalizeItemKey(item.productName)
      ));
      if (catalogItem) {
        const resolved = resolveDeliveryCatalogSelection(catalogItem, item.size);
        if (resolved.error) {
          return res.status(400).json({ message: resolved.error });
        }
      } else {
        const customRes = resolveCustomItem(item);
        if (customRes.error) {
          return res.status(400).json({ message: customRes.error });
        }
      }
    }
  }

  const products = productIds.size
    ? await Product.find({ _id: { $in: [...productIds] } }).select('name category active').lean()
    : [];
  const productsById = new Map(products.map((product) => [String(product._id), product]));
  const savedProductsById = new Map(
    (order.tiffinItems || [])
      .filter((item) => item.productId)
      .map((item) => [String(item.productId), item])
  );
  const previousAmount = order.totalAmount;

  const deliveryTiffinItem = (order.items || []).find((i) => (i.fulfillment || order.fulfillment) === 'delivery' && (
    i.category === 'Tiffin Plans'
    || ['full meal', 'curry-only'].includes(String(i.category || '').toLowerCase())
    || /^(?:Tiffin Plan\s*[-—–:]\s*)?(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(/i.test(i.productName)
    || /^(?:Full Meal|Curry(?:-|\s+)Only|Trial Pack|Trial Curry)\b/i.test(i.productName)
  )) || (order.items || []).find((i) => i.category === 'Tiffin Plans');

  const meta = resolvePackageMeta({ ...deliveryTiffinItem, ...order.tiffinPlan });
  let pkgType = meta.packageType;
  let pkgSize = meta.size;

  const planDefaults = buildDefaultTiffinItems([{
    packageType: pkgType,
    size: pkgSize,
    quantity: deliveryTiffinItem?.quantity || 1
  }]);
  const defaultQuantityByCanonical = new Map();
  for (const def of planDefaults) {
    const ident = getCanonicalIdentity(def);
    defaultQuantityByCanonical.set(ident, def.quantity);
  }

  const resolvedItems = [];
  for (const item of items) {
    const quantity = Number(item?.quantity);
    const isAdditional = Boolean(item?.isAdditional);
    const hasValidProductId = item?.productId && mongoose.isValidObjectId(item.productId);
    if (hasValidProductId) {
      const productId = String(item.productId);
      const product = productsById.get(productId);
      const savedProduct = savedProductsById.get(productId);
      if (!product && !savedProduct) return res.status(400).json({ message: 'Selected product is unavailable.' });
      if (product && !product.active && !savedProduct) {
        return res.status(400).json({ message: 'Selected product is inactive.' });
      }
      resolvedItems.push({
        productId: product?._id || savedProduct.productId,
        productName: product?.name || savedProduct.productName,
        category: product?.category || savedProduct.category,
        preparationType: product ? getTiffinPreparationType(product.name) : savedProduct.preparationType,
        quantity,
        isAdditional,
        originalQuantity: Number.isInteger(item.originalQuantity) ? item.originalQuantity : undefined,
        additionalQuantity: Number.isInteger(item.additionalQuantity) ? item.additionalQuantity : undefined
      });
      continue;
    }

    const prepType = (item?.preparationType && PREPARATION_TYPES.includes(item.preparationType))
      ? item.preparationType
      : getTiffinPreparationType(item?.productName);

    if (prepType && PREPARATION_TYPES.includes(prepType)) {
      const component = TIFFIN_PREPARATION_ITEMS[prepType];
      const mapped = TIFFIN_PREP_KEY_MAP[prepType];
      resolvedItems.push({
        productId: null,
        productName: component.productName,
        category: component.category,
        preparationType: prepType,
        quantity,
        isAdditional,
        itemKey: item.itemKey || mapped?.itemKey || null,
        size: item.size !== undefined ? item.size : (mapped?.size || null),
        originalQuantity: Number.isInteger(item.originalQuantity) ? item.originalQuantity : undefined,
        additionalQuantity: Number.isInteger(item.additionalQuantity) ? item.additionalQuantity : undefined
      });
      continue;
    }

    const catalogItem = catalog?.find((entry) => (
      entry.key === item.itemKey || entry.key === normalizeItemKey(item.productName)
    ));
    if (catalogItem) {
      const resolved = resolveDeliveryCatalogSelection(catalogItem, item.size);
      resolvedItems.push({
        ...resolved,
        quantity,
        isAdditional: item.isAdditional !== undefined ? Boolean(item.isAdditional) : true,
        itemKey: catalogItem.key,
        size: item.size || null,
        originalQuantity: Number.isInteger(item.originalQuantity) ? item.originalQuantity : undefined,
        additionalQuantity: Number.isInteger(item.additionalQuantity) ? item.additionalQuantity : undefined
      });
      continue;
    }

    const customRes = resolveCustomItem(item);
    if (!customRes.error) {
      resolvedItems.push({
        ...customRes,
        quantity,
        isAdditional: item.isAdditional !== undefined ? Boolean(item.isAdditional) : true,
        originalQuantity: Number.isInteger(item.originalQuantity) ? item.originalQuantity : undefined,
        additionalQuantity: Number.isInteger(item.additionalQuantity) ? item.additionalQuantity : undefined
      });
    }
  }

  const mergedMap = new Map();
  for (const resItem of resolvedItems) {
    const identity = getCanonicalIdentity(resItem);
    if (!mergedMap.has(identity)) {
      const defaultOriginal = defaultQuantityByCanonical.get(identity) || 0;
      const originalQuantity = defaultOriginal > 0
        ? defaultOriginal
        : (Number.isInteger(resItem.originalQuantity)
            ? resItem.originalQuantity
            : (!resItem.isAdditional ? (defaultOriginal || resItem.quantity) : defaultOriginal));
      const additionalQuantity = defaultOriginal > 0
        ? Math.max(0, resItem.quantity - defaultOriginal)
        : (Number.isInteger(resItem.additionalQuantity)
            ? resItem.additionalQuantity
            : (resItem.isAdditional ? resItem.quantity : Math.max(0, resItem.quantity - originalQuantity)));

      mergedMap.set(identity, {
        productId: resItem.productId || null,
        productName: resItem.productName,
        category: resItem.category || 'Tiffin Preparation',
        preparationType: resItem.preparationType || null,
        quantity: resItem.quantity,
        isAdditional: Boolean(additionalQuantity > 0 || (defaultOriginal === 0 && resItem.isAdditional)),
        itemKey: resItem.itemKey || null,
        size: resItem.size || null,
        originalQuantity,
        additionalQuantity
      });
    } else {
      const existing = mergedMap.get(identity);
      existing.quantity += resItem.quantity;
      const defaultOriginal = defaultQuantityByCanonical.get(identity) || 0;
      if (defaultOriginal > 0) {
        existing.originalQuantity = defaultOriginal;
        existing.additionalQuantity = Math.max(0, existing.quantity - defaultOriginal);
        existing.isAdditional = existing.additionalQuantity > 0;
      } else {
        const addQty = Number.isInteger(resItem.additionalQuantity)
          ? resItem.additionalQuantity
          : (resItem.isAdditional ? resItem.quantity : 0);
        const origQty = Number.isInteger(resItem.originalQuantity)
          ? resItem.originalQuantity
          : (!resItem.isAdditional ? resItem.quantity : 0);
        existing.additionalQuantity += addQty;
        existing.originalQuantity += origQty;
        existing.isAdditional = existing.additionalQuantity > 0 || existing.originalQuantity === 0;
      }
    }
  }

  order.tiffinItems = [...mergedMap.values()];
  order.tiffinItemsCustomized = true;

  // Synchronize delivery items in order.items with updated tiffinItems
  const existingItems = Array.isArray(order.items)
    ? order.items.map((i) => (i.toObject ? i.toObject() : { ...i }))
    : [];
  const pickupItems = existingItems.filter((i) => (i.fulfillment || order.fulfillment) === 'pickup');

  const isPackageItem = (item) => {
    if ((item?.fulfillment || order.fulfillment) !== 'delivery') return false;
    const cat = String(item?.category || '').toLowerCase();
    const name = String(item?.productName || '');
    if (getTiffinPreparationType(name) || item?.preparationType) return false;
    const meta = resolvePackageMeta(item);
    if (meta.packageType && meta.size) return true;
    return /^(?:Tiffin Plan\s*[-—–:]\s*)?(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(/i.test(name)
      || /^(?:Full Meal|Curry(?:-|\s+)Only|Trial Pack|Trial Curry)\b/i.test(name)
      || (['tiffin plans', 'full meal', 'curry-only'].includes(cat) && !getTiffinPreparationType(name));
  };

  const packageItems = existingItems.filter(isPackageItem);
  const hasPackage = packageItems.length > 0 || Boolean(pkgType && pkgSize) || Boolean(order.tiffinPlan?.packageType);

  if (hasPackage) {
    order.items = existingItems.map((item) => {
      if ((item.fulfillment || order.fulfillment) === 'pickup' || isPackageItem(item)) {
        return item;
      }
      const ident = getCanonicalIdentity(item);
      const match = order.tiffinItems.find((t) => (
        getCanonicalIdentity(t) === ident ||
        (t.productName || '').toLowerCase() === (item.productName || '').toLowerCase() ||
        (t.productId && String(t.productId) === String(item.productId))
      ));
      if (!match) return item;
      const qty = match.isAdditional && match.additionalQuantity !== undefined ? match.additionalQuantity : match.quantity;
      const price = Number(item.priceAtPurchase) || 0;
      return {
        ...item,
        quantity: qty,
        subtotal: Math.round(price * qty * 100) / 100
      };
    });
  } else {
    const validDeliveryStatuses = ['PENDING', 'ACCEPTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'];
    const fallbackStatus = validDeliveryStatuses.includes(String(order.status || '').toUpperCase())
      ? String(order.status).toUpperCase()
      : 'ACCEPTED';

    const matchedTiffinItemIndices = new Set();
    const updatedItems = [];

    for (const item of existingItems) {
      if ((item.fulfillment || order.fulfillment) === 'pickup') {
        updatedItems.push(item);
        continue;
      }
      const ident = getCanonicalIdentity(item);
      const matchIndex = order.tiffinItems.findIndex((t, idx) => (
        !matchedTiffinItemIndices.has(idx) && (
          getCanonicalIdentity(t) === ident ||
          (t.productName || '').toLowerCase() === (item.productName || '').toLowerCase() ||
          (t.productId && String(t.productId) === String(item.productId))
        )
      ));
      if (matchIndex !== -1) {
        matchedTiffinItemIndices.add(matchIndex);
        const tItem = order.tiffinItems[matchIndex];
        const qty = Number(tItem.quantity) || 1;
        const price = Number(item.priceAtPurchase) || 0;
        const rawStatus = String(item.deliveryStatus || fallbackStatus).toUpperCase();
        const deliveryStatus = validDeliveryStatuses.includes(rawStatus) ? rawStatus : fallbackStatus;
        updatedItems.push({
          ...item,
          productName: tItem.productName,
          category: tItem.category || item.category || 'Tiffin Preparation',
          fulfillment: 'delivery',
          deliveryStatus,
          quantity: qty,
          subtotal: Math.round(price * qty * 100) / 100
        });
      }
    }

    order.tiffinItems.forEach((tItem, idx) => {
      if (!matchedTiffinItemIndices.has(idx)) {
        const qty = Number(tItem.quantity) || 1;
        updatedItems.push({
          productId: tItem.productId || null,
          productName: tItem.productName,
          category: tItem.category || 'Tiffin Preparation',
          fulfillment: 'delivery',
          deliveryStatus: fallbackStatus,
          priceAtPurchase: 0,
          quantity: qty,
          subtotal: 0
        });
      }
    });

    order.items = updatedItems;
  }

  order.totalAmount = previousAmount;
  await order.save();
  emitOrderUpdate(req.app, order);
  const responseOrder = order.toObject();
  Object.assign(responseOrder, withCurrentDeliveryStatus(responseOrder));
  return res.json({ message: 'Order items updated successfully.', order: responseOrder });
}

async function updatePickupDate(req, res) {
  const rawDate = String(req.body?.pickupDate || '').trim();
  if (!rawDate) return res.status(400).json({ message: 'Pickup date is required.' });
  const pickupDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? parseDateInput(rawDate) : null;
  if (!pickupDate || formatDateKey(pickupDate) !== rawDate) {
    return res.status(400).json({ message: 'Invalid pickup date.' });
  }

  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  const pickupItems = (order.items || []).filter((item) => item.fulfillment === 'pickup');
  if (!pickupItems.length && order.fulfillment !== 'pickup') {
    return res.status(400).json({ message: 'Only orders with pickup items can update the pickup date.' });
  }

  order.pickupDate = pickupDate;
  await order.save();
  const populated = await Order.findById(order._id)
    .populate('customer', 'firstName lastName phone email address area')
    .populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  return res.json({
    message: 'Pickup date updated.',
    pickupDate: formatDateKey(populated.pickupDate),
    order: populated
  });
}

async function updateStatus(req, res) {
  const status = normalizeStatus(req.body?.status);
  if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ message: 'Invalid status' });
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found' });
  const fulfillmentScope = String(req.body?.fulfillment || '').toLowerCase();
  if (fulfillmentScope && !['pickup', 'delivery'].includes(fulfillmentScope)) {
    return res.status(400).json({ message: 'Fulfillment must be pickup or delivery.' });
  }
  const result = await transitionOrderStatus(Order, order, status, {
    fulfillment: fulfillmentScope || undefined,
    actor: 'admin',
    breakStartDate: req.body?.breakStartDate,
    breakEndDate: req.body?.breakEndDate
  });
  if (result.error) return res.status(result.error.status).json({ message: result.error.message });
  if (result.order.type === 'tiffin') {
    if (result.scope === 'delivery' && !result.cancellation && status === 'ACCEPTED') {
      await syncTiffinSubscriptionDates(result.order);
    }
    if (result.scope === 'delivery' || result.cancellation) {
      await syncTiffinSubscriptionStatus(result.order);
    }
  }
  const populated = await Order.findById(order._id).populate('customer', 'firstName lastName phone email address area').populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  res.json({ message: `Order marked as ${status}`, order: populated });
}

async function setOrderBreak(req, res) {
  const { breakStartDate, breakEndDate } = req.body || {};
  if (!breakStartDate || !breakEndDate) {
    return res.status(400).json({ message: 'Both Break From Date and Break To Date are required.' });
  }
  const startDate = parseDateInput(breakStartDate);
  const endDate = parseDateInput(breakEndDate);
  if (!startDate || !endDate) {
    return res.status(400).json({ message: 'Invalid break date format.' });
  }
  const startKey = formatDateKey(startDate);
  const endKey = formatDateKey(endDate);
  if (endKey < startKey) {
    return res.status(400).json({ message: 'Break To Date cannot be earlier than Break From Date.' });
  }

  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found' });

  const hasDeliveryItems = (order.items || []).some((item) => item.fulfillment === 'delivery');
  if (!hasDeliveryItems && order.fulfillment !== 'delivery' && order.type !== 'tiffin') {
    return res.status(400).json({ message: 'Break is only available for delivery orders.' });
  }

  const result = await transitionOrderStatus(Order, order, 'BREAK', {
    fulfillment: 'delivery',
    actor: 'admin',
    breakStartDate,
    breakEndDate
  });
  if (result.error) return res.status(result.error.status).json({ message: result.error.message });

  if (result.order.type === 'tiffin') {
    await syncTiffinSubscriptionStatus(result.order);
  }

  const populated = await Order.findById(order._id)
    .populate('customer', 'firstName lastName phone email address area')
    .populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  return res.json({
    message: 'Order marked as BREAK',
    breakStartDate: formatDateKey(populated.breakStartDate),
    breakEndDate: formatDateKey(populated.breakEndDate),
    order: populated
  });
}

async function clearOrderBreak(req, res) {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found' });

  const result = await transitionOrderStatus(Order, order, 'ACCEPTED', {
    fulfillment: 'delivery',
    actor: 'admin'
  });
  if (result.error) return res.status(result.error.status).json({ message: result.error.message });

  if (result.order.type === 'tiffin') {
    await syncTiffinSubscriptionDates(result.order);
    await syncTiffinSubscriptionStatus(result.order);
  }

  const populated = await Order.findById(order._id)
    .populate('customer', 'firstName lastName phone email address area')
    .populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  return res.json({
    message: 'Order marked as ACCEPTED',
    order: populated
  });
}

async function assignDeliveryMember(req, res) {
  const { deliveryMemberId } = req.body || {};
  
  if (!deliveryMemberId) return res.status(400).json({ message: 'Delivery member ID is required' });
  
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found' });
  
  const DeliveryMember = require('../models/DeliveryMember');
  const deliveryMember = await DeliveryMember.findById(deliveryMemberId);
  if (!deliveryMember) return res.status(404).json({ message: 'Delivery member not found' });
  if (!deliveryMember.active) return res.status(400).json({ message: 'Cannot assign order to an inactive delivery member' });

  const deliveryItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
  if (!deliveryItems.length) {
    return res.status(400).json({ message: 'Pickup-only orders cannot be assigned to a delivery member.' });
  }
  
  const currentStatus = resolveDeliveryStatus(order);
  const currentServiceDate = getCurrentServiceDate(order);
  if (['CANCELLED', 'DELIVERED', 'BREAK'].includes(currentStatus) || order.status === 'BREAK') {
    return res.status(400).json({ message: 'Cannot assign an order that is on break, cancelled, or delivered.' });
  }

  const previousMemberId = order.deliveryMemberId ? String(order.deliveryMemberId) : null;
  const isMemberChanged = previousMemberId && previousMemberId !== String(deliveryMemberId);

  let targetRanking = null;
  if ('ranking' in (req.body || {})) {
    const rawRanking = req.body.ranking;
    if (rawRanking !== null && rawRanking !== '' && rawRanking !== undefined) {
      const num = Number(rawRanking);
      if (!Number.isInteger(num) || num < 1) {
        return res.status(400).json({ message: 'Ranking must be a positive integer (1, 2, 3, etc.).' });
      }
      targetRanking = num;
    }
  } else if (!isMemberChanged && order.deliveryRanking !== null && order.deliveryRanking !== undefined && order.deliveryRanking !== '') {
    targetRanking = Number(order.deliveryRanking);
  }

  if (targetRanking !== null) {
    if (!mongoose.connection || mongoose.connection.readyState === 1 || Order.findOne !== mongoose.Model.findOne) {
      const duplicate = await Order.findOne({
        _id: { $ne: order._id },
        deliveryMemberId,
        deliveryRanking: targetRanking
      });
      if (duplicate) {
        return res.status(400).json({
          message: `Ranking number ${targetRanking} is already assigned to another order for this delivery member. Please choose a different ranking number.`
        });
      }
    }
  }

  order.deliveryMemberId = deliveryMemberId;
  order.deliveryRanking = targetRanking;
  const acceptingTiffin = order.type === 'tiffin' && (currentStatus === 'PENDING' || !currentStatus);
  if ((currentStatus === 'PENDING' || !currentStatus) && currentServiceDate) {
    applyDeliveryStatus(order, 'ACCEPTED');
    if (acceptingTiffin) setTiffinAcceptanceDates(order);
    else order.acceptedAt = new Date();
  } else if (currentServiceDate) {
    applyDeliveryStatus(order, currentStatus);
  }
  await order.save();
  if (acceptingTiffin) await syncTiffinSubscriptionDates(order);
  
  const populated = await Order.findById(order._id).populate('customer', 'firstName lastName phone email address area').populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  res.json({ message: 'Order assigned to delivery member', order: populated });
}

async function updateTiffinEndDate(req, res) {
  const hasStartDate = Object.prototype.hasOwnProperty.call(req.body || {}, 'startDate');
  const hasEndDate = Object.prototype.hasOwnProperty.call(req.body || {}, 'endDate');
  const hasPickupDate = Object.prototype.hasOwnProperty.call(req.body || {}, 'pickupDate');
  if ([hasStartDate, hasEndDate, hasPickupDate].filter(Boolean).length !== 1) {
    return res.status(400).json({ message: 'Provide exactly one of start date, end date or pickup date.' });
  }

  const dateType = hasStartDate ? 'start' : hasPickupDate ? 'pickup' : 'end';
  const rawDate = String((hasStartDate ? req.body.startDate : hasPickupDate ? req.body.pickupDate : req.body.endDate) || '').trim();
  if (!rawDate) return res.status(400).json({ message: `${dateType === 'start' ? 'Start' : dateType === 'pickup' ? 'Pickup' : 'End'} date is required.` });

  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (hasPickupDate) {
    const pickupItems = (order.items || []).filter((item) => item.fulfillment === 'pickup');
    if (!pickupItems.length && order.fulfillment !== 'pickup') {
      return res.status(400).json({ message: 'Only pickup orders can update the pickup date.' });
    }
  } else {
    const deliveryItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
    if (!deliveryItems.length && order.fulfillment !== 'delivery') {
      return res.status(400).json({ message: 'Only delivery orders can update delivery dates.' });
    }
  }

  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? parseDateInput(rawDate) : null;
  if (!parsedDate || formatDateKey(parsedDate) !== rawDate) {
    return res.status(400).json({ message: `Invalid ${dateType} date.` });
  }

  if (hasPickupDate) {
    order.pickupDate = parsedDate;
  } else if (hasStartDate) {
    const dates = getSubscriptionServiceDates(parsedDate);
    if (!dates.startDate || !dates.endDate || dates.serviceDates.length !== 20) {
      return res.status(400).json({ message: 'Could not calculate 20 serviceable weekdays for the start date.' });
    }
    const startDateChanged = formatDateKey(order.subscriptionStartDate) !== rawDate;
    order.subscriptionStartDate = dates.startDate;
    order.subscriptionEndDate = dates.endDate;
    if (startDateChanged) {
      const deliveryItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
      if (deliveryItems.length) {
        order.status = 'PENDING';
        deliveryItems.forEach((item) => { item.deliveryStatus = 'PENDING'; });
        order.deliveryStatusDate = getOrderServiceDates(order)[0] || null;
        order.acceptedAt = null;
        order.outForDeliveryAt = null;
        order.deliveredAt = null;
      }
    }
  } else {
    const startDate = order.subscriptionStartDate || new Date(order.createdAt || Date.now());
    if (parsedDate < new Date(startDate)) return res.status(400).json({ message: 'End date cannot be before the start date.' });
    order.subscriptionEndDate = parsedDate;
  }

  if (!hasPickupDate) {
    const now = new Date();
    const todayKey = formatDateKey(now);
    const newEndDateKey = formatDateKey(order.subscriptionEndDate);
    const onBreak = isOrderOnBreak(order, now);

    if (!onBreak) {
      if (newEndDateKey && todayKey > newEndDateKey) {
        order.status = 'EXPIRED';
        order.finalDeliveryCompleted = true;
        (order.items || []).forEach((item) => {
          if (item.fulfillment === 'delivery') item.deliveryStatus = 'DELIVERED';
        });
      } else {
        if (String(order.status).toUpperCase() === 'EXPIRED') {
          order.status = 'ACCEPTED';
          order.finalDeliveryCompleted = false;
          (order.items || []).forEach((item) => {
            if (item.fulfillment === 'delivery') item.deliveryStatus = 'ACCEPTED';
          });
        }
      }
    }
  }

  await order.save();

  if (order.type === 'tiffin' && !hasPickupDate) {
    const tiffinStatus = String(order.status).toUpperCase() === 'EXPIRED'
      ? 'EXPIRED'
      : (String(order.status).toUpperCase() === 'CANCELLED' ? 'CANCELLED' : 'ACTIVE');
    await TiffinSubscription.updateMany(
      { orderId: order._id },
      {
        $set: {
          ...(hasStartDate ? { startDate: order.subscriptionStartDate } : {}),
          endDate: order.subscriptionEndDate,
          status: tiffinStatus
        }
      }
    );
  }

  const populated = await Order.findById(order._id).populate('customer', 'firstName lastName phone email address area').populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  res.json({
    message: hasPickupDate ? 'Pickup date updated.' : hasStartDate ? 'Tiffin delivery dates updated.' : 'Tiffin delivery end date updated.',
    pickupDate: formatDateKey(populated.pickupDate),
    startDate: formatDateKey(populated.subscriptionStartDate),
    endDate: formatDateKey(populated.subscriptionEndDate),
    order: populated
  });
}

async function deleteOrder(req, res) {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found' });
  await syncTiffinSubscriptionStatus({ ...order.toObject(), status: 'CANCELLED', type: order.type });
  await Order.findByIdAndDelete(req.params.id);
  res.json({ message: 'Order deleted' });
}

async function getPayments(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }

  const order = await Order.findById(req.params.id).populate('customer', 'firstName lastName');
  if (!order) return res.status(404).json({ message: 'Order not found.' });

  const requestedFulfillment = String(req.query.fulfillment || '').toLowerCase();
  const isMixed = order.fulfillment === 'mixed';
  const fulfillmentScope = isMixed && ['delivery', 'pickup'].includes(requestedFulfillment)
    ? requestedFulfillment
    : (['delivery', 'pickup'].includes(requestedFulfillment) ? requestedFulfillment : (order.fulfillment || 'delivery'));

  let orderTotal;
  if (isMixed) {
    orderTotal = getOrderFulfillmentAmount(order, fulfillmentScope);
  } else {
    orderTotal = Math.round(((order.totalAmount ?? order.tiffinPlan?.price ?? 0) + Number.EPSILON) * 100) / 100;
  }

  const allPayments = order.payments || [];
  const fulfillmentPayments = isMixed
    ? allPayments.filter((p) => (p.fulfillment || 'delivery') === fulfillmentScope)
    : allPayments;

  const payments = fulfillmentPayments.map((payment) => ({
    _id: payment._id,
    amount: payment.amount,
    paymentDate: payment.paymentDate,
    method: payment.method,
    notes: payment.notes,
    fulfillment: payment.fulfillment || fulfillmentScope,
    createdAt: payment.createdAt
  }));

  const totalPaid = Math.round((payments.reduce((sum, p) => sum + (p.amount || 0), 0) + Number.EPSILON) * 100) / 100;
  const outstandingBalance = Math.max(0, Math.round((orderTotal - totalPaid + Number.EPSILON) * 100) / 100);

  res.json({
    orderId: order.orderId,
    customerName: order.customer ? `${order.customer.firstName} ${order.customer.lastName}`.trim() : '—',
    fulfillment: fulfillmentScope,
    isMixed,
    totalAmount: orderTotal,
    combinedOrderTotal: order.totalAmount,
    totalPaid,
    outstandingBalance,
    payments: payments.sort((a, b) => {
      const dateA = new Date(a.paymentDate || 0);
      const dateB = new Date(b.paymentDate || 0);
      if (dateA.getTime() !== dateB.getTime()) {
        return dateB.getTime() - dateA.getTime();
      }
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    })
  });
}

async function addPayment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }

  const { amount, paymentDate, method, notes, fulfillment } = req.body || {};

  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Payment amount must be a positive number.' });
  }

  if (!paymentDate || typeof paymentDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    return res.status(400).json({ message: 'Payment date is required and must be in YYYY-MM-DD format.' });
  }

  const validMethods = ['Cash', 'E-transfer', 'Other'];
  if (!method || !validMethods.includes(method)) {
    return res.status(400).json({ message: 'Payment method must be one of: Cash, E-transfer, Other.' });
  }

  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });

  const isMixed = order.fulfillment === 'mixed';
  const requestedFulfillment = String(fulfillment || req.query.fulfillment || '').toLowerCase();
  const fulfillmentScope = isMixed && ['delivery', 'pickup'].includes(requestedFulfillment)
    ? requestedFulfillment
    : (['delivery', 'pickup'].includes(requestedFulfillment) ? requestedFulfillment : (order.fulfillment || 'delivery'));

  let orderTotal;
  if (isMixed) {
    orderTotal = getOrderFulfillmentAmount(order, fulfillmentScope);
  } else {
    orderTotal = Math.round(((order.totalAmount ?? order.tiffinPlan?.price ?? 0) + Number.EPSILON) * 100) / 100;
  }

  const existingPayments = isMixed
    ? (order.payments || []).filter((p) => (p.fulfillment || 'delivery') === fulfillmentScope)
    : (order.payments || []);

  const currentTotalPaid = Math.round((existingPayments.reduce((sum, p) => sum + (p.amount || 0), 0) + Number.EPSILON) * 100) / 100;
  const roundedAmount = Math.round((amount + Number.EPSILON) * 100) / 100;
  const newTotalPaid = Math.round((currentTotalPaid + roundedAmount + Number.EPSILON) * 100) / 100;

  if (newTotalPaid > orderTotal) {
    return res.status(400).json({
      message: `Payment amount would exceed the outstanding balance. Current paid: $${currentTotalPaid.toFixed(2)}, Order total: $${orderTotal.toFixed(2)}`
    });
  }

  const parsedPaymentDate = new Date(paymentDate);
  if (Number.isNaN(parsedPaymentDate.getTime())) {
    return res.status(400).json({ message: 'Invalid payment date.' });
  }

  const lastPayment = (order.payments || []).length > 0 ? order.payments[order.payments.length - 1] : null;
  if (lastPayment) {
    const lastPaymentTime = new Date(lastPayment.createdAt || 0);
    const timeDiff = Date.now() - lastPaymentTime.getTime();
    if (timeDiff < 5000 &&
        Math.abs(lastPayment.amount - roundedAmount) < 0.01 &&
        lastPayment.method === method &&
        (lastPayment.fulfillment || 'delivery') === fulfillmentScope &&
        new Date(lastPayment.paymentDate).getTime() === parsedPaymentDate.getTime()) {
      return res.status(400).json({ message: 'Duplicate payment detected. A payment with the same details was just recorded.' });
    }
  }

  const newPayment = {
    amount: roundedAmount,
    paymentDate: parsedPaymentDate,
    method,
    notes: String(notes || '').trim().slice(0, 500),
    fulfillment: fulfillmentScope,
    createdAt: new Date()
  };

  order.payments = order.payments || [];
  order.payments.push(newPayment);
  await order.save();

  emitOrderUpdate(req.app, order);

  const updatedFulfillmentPayments = isMixed
    ? order.payments.filter((p) => (p.fulfillment || 'delivery') === fulfillmentScope)
    : order.payments;

  const updatedPayments = updatedFulfillmentPayments.map((payment) => ({
    _id: payment._id,
    amount: payment.amount,
    paymentDate: payment.paymentDate,
    method: payment.method,
    notes: payment.notes,
    fulfillment: payment.fulfillment || fulfillmentScope,
    createdAt: payment.createdAt
  }));

  const updatedTotalPaid = Math.round((updatedPayments.reduce((sum, p) => sum + (p.amount || 0), 0) + Number.EPSILON) * 100) / 100;
  const updatedOutstandingBalance = Math.max(0, Math.round((orderTotal - updatedTotalPaid + Number.EPSILON) * 100) / 100);

  res.json({
    message: 'Payment recorded successfully.',
    payment: newPayment,
    fulfillment: fulfillmentScope,
    totalAmount: orderTotal,
    combinedOrderTotal: order.totalAmount,
    totalPaid: updatedTotalPaid,
    outstandingBalance: updatedOutstandingBalance,
    payments: updatedPayments.sort((a, b) => {
      const dateA = new Date(a.paymentDate || 0);
      const dateB = new Date(b.paymentDate || 0);
      if (dateA.getTime() !== dateB.getTime()) {
        return dateB.getTime() - dateA.getTime();
      }
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    })
  });
}

async function getOrderComments(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }
  const order = await Order.findById(req.params.id).lean();
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  const fulfillment = req.query.fulfillment || req.query.type;
  const comments = getEffectiveOrderComments(order, fulfillment);
  res.json({ comments });
}

async function addOrderComment(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });

  const fulfillment = String(req.body?.fulfillment || req.body?.type || (order.fulfillment === 'pickup' ? 'pickup' : 'delivery')).toLowerCase();
  if (!['pickup', 'delivery'].includes(fulfillment)) {
    return res.status(400).json({ message: 'Fulfillment component must be pickup or delivery.' });
  }

  const validation = validateCommentText(req.body?.text);
  if (validation.error) {
    return res.status(400).json({ message: validation.error });
  }

  migrateLegacyFeedbackToComments(order);

  const newComment = {
    _id: new mongoose.Types.ObjectId(),
    orderId: order._id,
    fulfillment,
    authorType: 'admin',
    authorId: req.admin?.id || null,
    authorName: req.admin?.name || 'Admin',
    text: validation.trimmed,
    createdAt: new Date()
  };

  order.comments.push(newComment);
  order.markModified('comments');
  await order.save();

  emitOrderUpdate(req.app, order);

  res.status(201).json({
    message: 'Comment added.',
    comment: order.comments[order.comments.length - 1],
    comments: getEffectiveOrderComments(order, fulfillment)
  });
}

async function updateDeliveryRanking(req, res) {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found' });

  const deliveryItems = (order.items || []).filter((item) => item.fulfillment === 'delivery');
  if (!deliveryItems.length && order.fulfillment === 'pickup') {
    return res.status(400).json({ message: 'Ranking is only applicable to delivery orders.' });
  }

  const rawRanking = req.body?.ranking;
  if (rawRanking === null || rawRanking === '' || rawRanking === undefined) {
    order.deliveryRanking = null;
  } else {
    const num = Number(rawRanking);
    if (!Number.isInteger(num) || num < 1) {
      return res.status(400).json({ message: 'Ranking must be a positive integer (1, 2, 3, etc.).' });
    }

    if (order.deliveryMemberId) {
      if (!mongoose.connection || mongoose.connection.readyState === 1 || Order.findOne !== mongoose.Model.findOne) {
        const duplicate = await Order.findOne({
          _id: { $ne: order._id },
          deliveryMemberId: order.deliveryMemberId,
          deliveryRanking: num
        });
        if (duplicate) {
          return res.status(400).json({
            message: `Ranking number ${num} is already assigned to another order for this delivery member. Please choose a different ranking number.`
          });
        }
      }
    }

    order.deliveryRanking = num;
  }

  try {
    await order.save();
  } catch (err) {
    if (err.code === 11000 && order.deliveryRanking) {
      return res.status(400).json({
        message: `Ranking number ${order.deliveryRanking} is already assigned to another order for this delivery member. Please choose a different ranking number.`
      });
    }
    throw err;
  }

  const populated = await Order.findById(order._id).populate('customer', 'firstName lastName phone email address area').populate('deliveryMemberId', 'name phone email');
  emitOrderUpdate(req.app, populated);
  res.json({ message: 'Delivery ranking updated successfully.', order: populated, deliveryRanking: order.deliveryRanking });
}

module.exports = { updateDeliveryRanking, createOrder, createManualOrder, listOrders, getOrder, updateAmount, updateTiffinItems, updateStatus, setOrderBreak, clearOrderBreak, deleteOrder, assignDeliveryMember, updatePickupDate, updateTiffinEndDate, getPayments, addPayment, getOrderComments, addOrderComment, customerPreparation: require('./analyticsController').customerPreparation };
