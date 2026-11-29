'use strict';

/**
 * Customer Preparation Feature & PACKED Status Workflow Test Suite
 */

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const {
  DELIVERY_STATUSES,
  ORDER_STATUSES,
  STATUS_TRANSITIONS,
  TIFFIN_PREPARATION_RULES
} = require('../server/utils/constants');

const Order = require('../server/models/Order');

const {
  normalizeStatus,
  transitionOrderStatus
} = require('../server/utils/orderStatus');

const {
  isOrderOnBreak,
  getOrderServiceDates,
  resolveDeliveryStatus,
  isTiffinPreparationEligible
} = require('../server/utils/deliveryStatus');

const {
  formatDateKey,
  parseDateInput,
  getSubscriptionServiceDates,
  isServiceDay
} = require('../server/utils/tiffinPreparation');

const {
  getLegacyOrderTiffinItems,
  buildOrderTiffinItems,
  resolvePackageMeta
} = require('../server/utils/tiffinItems');

function createMockOrder(overrides = {}) {
  const baseOrder = {
    _id: new mongoose.Types.ObjectId(),
    orderId: '26112600001',
    status: 'ACCEPTED',
    fulfillment: 'delivery',
    type: 'tiffin',
    tiffinPlan: {
      packageType: 'full',
      size: 'couple',
      displayName: 'Full Meal Package (Couple)'
    },
    items: [
      {
        productName: 'Full Meal Package (Couple)',
        fulfillment: 'delivery',
        deliveryStatus: 'ACCEPTED',
        priceAtPurchase: 300,
        quantity: 1,
        subtotal: 300
      }
    ],
    subscriptionStartDate: parseDateInput('2026-11-23'),
    subscriptionEndDate: parseDateInput('2026-12-18'),
    deliveryStatusDate: null,
    deliveryMemberId: new mongoose.Types.ObjectId(),
    customer: {
      _id: new mongoose.Types.ObjectId(),
      firstName: 'Rahul',
      lastName: 'Sharma',
      phone: '6041234567',
      email: 'rahul@example.com',
      address: '123 Main St',
      area: 'Vancouver'
    },
    customerSnapshot: {
      firstName: 'Rahul',
      lastName: 'Sharma',
      phone: '6041234567',
      email: 'rahul@example.com',
      address: '123 Main St',
      area: 'Vancouver'
    },
    customRequest: 'Less spicy please',
    totalAmount: 300,
    acceptedAt: new Date(),
    packedAt: null,
    outForDeliveryAt: null,
    deliveredAt: null,
    firstDeliveredAt: null,
    cancelledAt: null,
    breakStartDate: null,
    breakEndDate: null,
    finalDeliveryCompleted: false
  };

  return { ...baseOrder, ...overrides };
}

function setupDomMock() {
  global.window = { location: { pathname: '/admin/dashboard.html' } };
  global.document = {
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}
setupDomMock();

describe('Customer Preparation & PACKED Status Workflow', () => {
  it('1. Constants include PACKED status and strict sequential transitions', () => {
    assert.ok(DELIVERY_STATUSES.includes('PACKED'), 'DELIVERY_STATUSES must include PACKED');
    assert.ok(ORDER_STATUSES.includes('PACKED'), 'ORDER_STATUSES must include PACKED');

    assert.equal(STATUS_TRANSITIONS.PENDING, 'ACCEPTED', 'PENDING -> ACCEPTED');
    assert.equal(STATUS_TRANSITIONS.ACCEPTED, 'PACKED', 'ACCEPTED -> PACKED');
    assert.equal(STATUS_TRANSITIONS.PACKED, 'OUT_FOR_DELIVERY', 'PACKED -> OUT_FOR_DELIVERY');
    assert.equal(STATUS_TRANSITIONS.OUT_FOR_DELIVERY, 'DELIVERED', 'OUT_FOR_DELIVERY -> DELIVERED');
  });

  it('2. Order schema includes PACKED in deliveryStatus and packedAt timestamp', () => {
    const itemDeliveryStatusEnum = Order.schema.path('items').schema.path('deliveryStatus').enumValues;
    assert.ok(itemDeliveryStatusEnum.includes('PACKED'), 'Item deliveryStatus enum must include PACKED');

    const packedAtPath = Order.schema.path('packedAt');
    assert.ok(packedAtPath, 'Order schema must define packedAt');
    assert.equal(packedAtPath.instance, 'Date', 'packedAt must be a Date');
  });

  it('3. Workflow rule: ACCEPTED -> PACKED is allowed, setting packedAt', async () => {
    const today = parseDateInput('2026-11-23'); // Monday service day
    const order = createMockOrder({ status: 'ACCEPTED' });

    let updatedSet = null;
    const MockOrderModel = {
      findOneAndUpdate: (filter, update) => {
        updatedSet = update.$set;
        return { ...order, ...update.$set };
      }
    };

    const res = await transitionOrderStatus(MockOrderModel, order, 'PACKED', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: today
    });

    assert.ifError(res.error);
    assert.equal(res.order.status, 'PACKED');
    assert.ok(updatedSet.packedAt, 'packedAt must be set when transitioned to PACKED');
  });

  it('4. Workflow rule: Direct transition ACCEPTED -> OUT_FOR_DELIVERY is PREVENTED until PACKED', async () => {
    const today = parseDateInput('2026-11-23');
    const order = createMockOrder({ status: 'ACCEPTED' });

    const MockOrderModel = {
      findOneAndUpdate: () => order
    };

    const res = await transitionOrderStatus(MockOrderModel, order, 'OUT_FOR_DELIVERY', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: today
    });

    assert.ok(res.error, 'Must prevent ACCEPTED -> OUT_FOR_DELIVERY');
    assert.equal(res.error.status, 400);
    assert.match(res.error.message, /Invalid transition from ACCEPTED to OUT_FOR_DELIVERY/i);
  });

  it('5. Workflow rule: PACKED -> OUT_FOR_DELIVERY is allowed', async () => {
    const today = parseDateInput('2026-11-23');
    const order = createMockOrder({
      status: 'PACKED',
      packedAt: today,
      deliveryMemberId: new mongoose.Types.ObjectId()
    });

    let updatedSet = null;
    const MockOrderModel = {
      findOneAndUpdate: (filter, update) => {
        updatedSet = update.$set;
        return { ...order, ...update.$set };
      }
    };

    const res = await transitionOrderStatus(MockOrderModel, order, 'OUT_FOR_DELIVERY', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: today
    });

    assert.ifError(res.error);
    assert.equal(res.order.status, 'OUT_FOR_DELIVERY');
    assert.ok(updatedSet.outForDeliveryAt, 'outForDeliveryAt must be set');
  });

  it('6. Workflow rule: Direct transition PACKED -> DELIVERED is PREVENTED until OUT_FOR_DELIVERY', async () => {
    const today = parseDateInput('2026-11-23');
    const order = createMockOrder({
      status: 'PACKED',
      packedAt: today
    });

    const MockOrderModel = {
      findOneAndUpdate: () => order
    };

    const res = await transitionOrderStatus(MockOrderModel, order, 'DELIVERED', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: today
    });

    assert.ok(res.error, 'Must prevent PACKED -> DELIVERED');
    assert.equal(res.error.status, 400);
    assert.match(res.error.message, /Invalid transition from PACKED to DELIVERED/i);
  });

  it('7. Workflow rule: Non-admin actors cannot set status to PACKED', async () => {
    const today = parseDateInput('2026-11-23');
    const order = createMockOrder({ status: 'ACCEPTED' });

    const MockOrderModel = { findOneAndUpdate: () => order };

    const resDelivery = await transitionOrderStatus(MockOrderModel, order, 'PACKED', {
      actor: 'delivery',
      fulfillment: 'delivery',
      now: today
    });
    assert.ok(resDelivery.error);
    assert.equal(resDelivery.error.status, 400);

    const resCustomer = await transitionOrderStatus(MockOrderModel, order, 'PACKED', {
      actor: 'customer',
      fulfillment: 'delivery',
      now: today
    });
    assert.ok(resCustomer.error);
    assert.equal(resCustomer.error.status, 403);
  });

  it('8. PACKED orders can still transition to BREAK or CANCELLED', async () => {
    const today = parseDateInput('2026-11-23');
    const order = createMockOrder({ status: 'PACKED', packedAt: today });

    const MockOrderModel = {
      findOneAndUpdate: (filter, update) => ({ ...order, ...update.$set })
    };

    const resBreak = await transitionOrderStatus(MockOrderModel, order, 'BREAK', {
      actor: 'admin',
      fulfillment: 'delivery',
      breakStartDate: '2026-11-24',
      breakEndDate: '2026-11-27',
      now: today
    });
    assert.ifError(resBreak.error);
    assert.equal(resBreak.order.status, 'BREAK');

    const resCancel = await transitionOrderStatus(MockOrderModel, order, 'CANCELLED', {
      actor: 'admin',
      fulfillment: 'delivery',
      now: today
    });
    assert.ifError(resCancel.error);
    assert.equal(resCancel.order.status, 'CANCELLED');
  });

  it('9. Customer Eligibility: Service date matching and exclusions', () => {
    const mondayServiceDate = parseDateInput('2026-11-23'); // Monday
    const sundayNonServiceDate = parseDateInput('2026-11-22'); // Sunday

    assert.equal(isServiceDay(mondayServiceDate), true);
    assert.equal(isServiceDay(sundayNonServiceDate), false);

    // Active delivery order on Monday: eligible
    const activeOrder = createMockOrder({ status: 'ACCEPTED' });
    const resolvedActive = resolveDeliveryStatus(activeOrder, mondayServiceDate);
    assert.equal(resolvedActive, 'ACCEPTED');

    // Pickup-only order:
    const pickupOrder = createMockOrder({
      fulfillment: 'pickup',
      items: [{ productName: 'Pickle', fulfillment: 'pickup', priceAtPurchase: 10, quantity: 1, subtotal: 10 }]
    });
    const hasDelivery = (pickupOrder.items || []).some((i) => i.fulfillment === 'delivery');
    assert.equal(hasDelivery, false, 'Pickup only has no delivery items');

    // On Break order:
    const breakOrder = createMockOrder({
      status: 'BREAK',
      breakStartDate: parseDateInput('2026-11-23'),
      breakEndDate: parseDateInput('2026-11-25')
    });
    assert.equal(isOrderOnBreak(breakOrder, mondayServiceDate), true);

    // Delivered order (already completed today):
    const deliveredOrder = createMockOrder({
      status: 'DELIVERED',
      deliveredAt: mondayServiceDate,
      deliveryStatusDate: mondayServiceDate
    });
    const resolvedDelivered = resolveDeliveryStatus(deliveredOrder, mondayServiceDate);
    assert.equal(resolvedDelivered, 'DELIVERED');

    // Cancelled order:
    const cancelledOrder = createMockOrder({ status: 'CANCELLED' });
    assert.equal(resolveDeliveryStatus(cancelledOrder, mondayServiceDate), 'CANCELLED');
  });

  it('10. Customer Preparation items breakdown: Full Meal and Curry-Only plans', () => {
    // Full Meal Couple: Medium Dal, Medium Curry, 4 Chapati, 1 Rice, Small Curd
    const fullCoupleOrder = createMockOrder({
      tiffinPlan: { packageType: 'full', size: 'couple' },
      items: []
    });
    const coupleItems = getLegacyOrderTiffinItems(fullCoupleOrder);
    const itemNames = coupleItems.map((i) => `${i.productName} x ${i.quantity}`);

    assert.ok(coupleItems.some((i) => i.preparationType === 'mediumDal' && i.quantity === 1), 'Medium Dal x 1');
    assert.ok(coupleItems.some((i) => i.preparationType === 'mediumCurry' && i.quantity === 1), 'Medium Curry x 1');
    assert.ok(coupleItems.some((i) => i.preparationType === 'chapathi' && i.quantity === 4), 'Chapathi x 4');
    assert.ok(coupleItems.some((i) => i.preparationType === 'riceBox' && i.quantity === 1), 'Rice Box x 1');
    assert.ok(coupleItems.some((i) => i.preparationType === 'smallCurd' && i.quantity === 1), 'Small Curd x 1');

    // Curry-Only Single: Small Dal, Small Curry, 0 Chapati, 0 Rice, 0 Curd
    const currySingleOrder = createMockOrder({
      tiffinPlan: { packageType: 'curry-only', size: 'single' },
      items: []
    });
    const curryItems = getLegacyOrderTiffinItems(currySingleOrder);
    assert.ok(curryItems.some((i) => i.preparationType === 'smallDal' && i.quantity === 1));
    assert.ok(curryItems.some((i) => i.preparationType === 'smallCurry' && i.quantity === 1));
    assert.ok(!curryItems.some((i) => i.preparationType === 'chapathi'));
    assert.ok(!curryItems.some((i) => i.preparationType === 'riceBox'));

    // Additional items support:
    const orderWithExtras = createMockOrder({
      tiffinPlan: { packageType: 'full', size: 'couple' },
      tiffinItems: [
        { productName: 'Medium Dal', preparationType: 'mediumDal', quantity: 1, isAdditional: false },
        { productName: 'Medium Curry', preparationType: 'mediumCurry', quantity: 1, isAdditional: false },
        { productName: 'Chapathi', preparationType: 'chapathi', quantity: 8, isAdditional: true, additionalQuantity: 4 }
      ]
    });
    const extraItems = getLegacyOrderTiffinItems(orderWithExtras);
    assert.equal(extraItems.length, 3);
    assert.equal(extraItems.find((i) => i.preparationType === 'chapathi').quantity, 8);
  });

  it('11. Admin dashboard UI includes Customer Preparation button and grid/details panels', () => {
    const htmlPath = path.join(__dirname, '..', 'admin', 'dashboard.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');

    assert.ok(htmlContent.includes('id="openCustomerPreparationBtn"'), 'Customer Preparation button must exist');
    assert.ok(htmlContent.includes('Customer Preparation'), 'Button text must be Customer Preparation');
    assert.ok(htmlContent.includes('id="customerPreparationView"'), 'customerPreparationView section must exist');
    assert.ok(htmlContent.includes('id="backToTiffinPrepBtn"'), 'Back to Tiffin Preparation button must exist');
    assert.ok(htmlContent.includes('id="customerGridContainer"'), 'Customer grid container must exist');
    assert.ok(htmlContent.includes('id="customerPrepGrid"'), 'Customer prep grid must exist');
    assert.ok(htmlContent.includes('id="customerDetailsContainer"'), 'Customer details container must exist');
    assert.ok(htmlContent.includes('id="backToCustomerGridBtn"'), 'Back to Customers grid button must exist');
    assert.ok(htmlContent.includes('id="customerPrepDetails"'), 'Customer preparation details container must exist');
    assert.ok(htmlContent.includes('id="customerPrepEmptyState"'), 'Empty state element must exist');
  });

  it('12. Admin Orders status dropdown and badges support PACKED and grid styles exist', () => {
    const adminJsPath = path.join(__dirname, '..', 'admin', 'admin.js');
    const adminJsContent = fs.readFileSync(adminJsPath, 'utf8');

    assert.ok(adminJsContent.includes("PACKED: 'Packed'"), 'deliveryStatusLabel must include PACKED');
    assert.ok(adminJsContent.includes("'PACKED'"), 'renderDeliveryStatusOptions must include PACKED');

    const adminCssPath = path.join(__dirname, '..', 'admin', 'admin.css');
    const adminCssContent = fs.readFileSync(adminCssPath, 'utf8');
    assert.ok(adminCssContent.includes('.badge.packed'), '.badge.packed CSS style must exist');
    assert.ok(adminCssContent.includes('.customer-prep-grid'), 'Customer prep grid styles must exist');
    assert.ok(adminCssContent.includes('.customer-grid-card'), 'Customer grid card styles must exist');
  });

  it('13. Delivery Member dashboard updates: next status from PACKED is OUT_FOR_DELIVERY', () => {
    const deliveryJsPath = path.join(__dirname, '..', 'delivery', 'delivery.js');
    const deliveryJsContent = fs.readFileSync(deliveryJsPath, 'utf8');

    assert.ok(deliveryJsContent.includes("PACKED: 'Packed'"), 'deliveryStatusLabel in delivery.js must include PACKED');
    assert.ok(deliveryJsContent.includes("PACKED: 'OUT_FOR_DELIVERY'"), 'next status map must transition PACKED to OUT_FOR_DELIVERY');
    assert.ok(!deliveryJsContent.includes("ACCEPTED: 'OUT_FOR_DELIVERY'"), 'ACCEPTED must NOT transition directly to OUT_FOR_DELIVERY in delivery.js');

    const deliveryOrdersRoutePath = path.join(__dirname, '..', 'server', 'routes', 'deliveryOrders.js');
    const deliveryOrdersContent = fs.readFileSync(deliveryOrdersRoutePath, 'utf8');
    assert.ok(deliveryOrdersContent.includes("'PACKED'"), 'deliveryOrders.js query must include PACKED status');
  });

  it('14. Customer My Orders updates: PACKED recognized in deliveryStatusSteps and Ongoing tab', () => {
    const customerOrdersPath = path.join(__dirname, '..', 'customer', 'customer-orders.js');
    const customerOrdersContent = fs.readFileSync(customerOrdersPath, 'utf8');

    assert.ok(customerOrdersContent.includes("'PACKED'"), 'deliveryStatusSteps must include PACKED');
    assert.ok(customerOrdersContent.includes("PACKED: 'Packed'"), 'statusLabel must include Packed');
    assert.ok(customerOrdersContent.includes("status === 'PACKED' ? 'status-packed'"), 'statusClass must handle PACKED');

    const customerCssPath = path.join(__dirname, '..', 'customer', 'customer.css');
    const customerCssContent = fs.readFileSync(customerCssPath, 'utf8');
    assert.ok(customerCssContent.includes('.status-packed'), '.status-packed CSS class must exist in customer.css');
  });

  it('15. admin.js defines and exports safe escapeHtml and escHtml sanitizers', () => {
    // Setup minimal DOM mocks for requiring admin.js
    global.window = { location: { pathname: '/admin/dashboard.html' } };
    global.document = {
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    };
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

    const adminExports = require('../admin/admin.js');
    assert.ok(typeof adminExports.escapeHtml === 'function', 'escapeHtml must be a function in admin.js');
    assert.ok(typeof adminExports.escHtml === 'function', 'escHtml must be a function in admin.js');

    // Test escaping of HTML characters
    const dirty = `<script>alert('xss & "attack"')</script>`;
    const clean = adminExports.escapeHtml(dirty);
    assert.equal(clean, '&lt;script&gt;alert(&#39;xss &amp; &quot;attack&quot;&#39;)&lt;/script&gt;');

    // Test alias consistency
    assert.equal(adminExports.escHtml(dirty), clean);

    // Test null/undefined and numbers
    assert.equal(adminExports.escapeHtml(null), '');
    assert.equal(adminExports.escapeHtml(undefined), '');
    assert.equal(adminExports.escapeHtml(0), '0');
    assert.equal(adminExports.escapeHtml(42), '42');

    // Test customer names with apostrophes / ampersands
    const customerName = "O'Connor & Sons <VIP>";
    assert.equal(adminExports.escapeHtml(customerName), 'O&#39;Connor &amp; Sons &lt;VIP&gt;');
  });

  it('16. Responsive Matrix Grid CSS defines desktop ~4 columns, medium ~3, and mobile ~2', () => {
    const adminCssPath = path.join(__dirname, '..', 'admin', 'admin.css');
    const adminCssContent = fs.readFileSync(adminCssPath, 'utf8');

    assert.ok(adminCssContent.includes('repeat(4, 1fr)'), 'Desktop grid must have 4 columns repeat(4, 1fr)');
    assert.ok(adminCssContent.includes('repeat(3, 1fr)'), 'Medium screen media query must have repeat(3, 1fr)');
    assert.ok(adminCssContent.includes('repeat(2, 1fr)'), 'Mobile screen media query must have repeat(2, 1fr)');
    assert.ok(adminCssContent.includes('.customer-grid-card:hover'), 'Hover effect must be styled for grid cards');
  });

  it('17. Deduplication: groupOrdersByCustomer combines multiple orders for the same customer into a single grid entry', () => {
    global.window = { location: { pathname: '/admin/dashboard.html' } };
    global.document = { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} };
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

    const { groupOrdersByCustomer } = require('../admin/admin.js');
    assert.equal(typeof groupOrdersByCustomer, 'function', 'groupOrdersByCustomer must be exported');

    const customerAId = new mongoose.Types.ObjectId().toString();
    const customerBId = new mongoose.Types.ObjectId().toString();

    const sampleOrders = [
      {
        _id: 'order1',
        orderId: '26112600001',
        customer: { _id: customerAId, name: 'Alice Customer' },
        status: 'ACCEPTED'
      },
      {
        _id: 'order2',
        orderId: '26112600002',
        customer: { _id: customerAId, name: 'Alice Customer' },
        status: 'PACKED'
      },
      {
        _id: 'order3',
        orderId: '26112600003',
        customer: { _id: customerBId, name: 'Bob Customer' },
        status: 'ACCEPTED'
      }
    ];

    const groups = groupOrdersByCustomer(sampleOrders);
    assert.equal(groups.length, 2, 'Must group 3 orders into 2 distinct customer entries');

    const aliceGroup = groups.find((g) => g.customerKey === customerAId);
    assert.ok(aliceGroup, 'Alice group must exist');
    assert.equal(aliceGroup.orders.length, 2, 'Alice must have both order1 and order2');
    assert.equal(aliceGroup.customer.name, 'Alice Customer');

    const bobGroup = groups.find((g) => g.customerKey === customerBId);
    assert.ok(bobGroup, 'Bob group must exist');
    assert.equal(bobGroup.orders.length, 1, 'Bob must have 1 order');
  });

  it('18. Customer grid cards display ONLY customer name (no order numbers, item quantities, or status badges)', () => {
    const adminJs = require('../admin/admin.js');

    let innerHtmlWritten = '';
    const mockGridEl = {
      set innerHtml(v) { innerHtmlWritten = v; },
      set innerHTML(v) { innerHtmlWritten = v; },
      get innerHTML() { return innerHtmlWritten; },
      querySelectorAll: () => []
    };

    global.document = {
      getElementById: (id) => {
        if (id === 'customerPrepGrid' || id === 'customerPrepList') return mockGridEl;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {}
    };

    adminJs.state.customerPreparation = {
      customers: [
        {
          _id: 'ordA1',
          orderId: 'ORD-999',
          customer: { _id: 'custA', name: 'John Doe' },
          status: 'ACCEPTED',
          items: [{ productName: 'Rice Box', quantity: 2 }]
        }
      ],
      selectedCustomerKey: null
    };

    adminJs.renderCustomerPrepGrid();

    // Verify grid card contains customer name
    assert.ok(innerHtmlWritten.includes('John Doe'), 'Grid card must render John Doe');
    assert.ok(innerHtmlWritten.includes('customer-grid-card'), 'Grid card must have customer-grid-card class');

    // Verify grid card does NOT contain order number, quantities, status badge, or packed buttons
    assert.ok(!innerHtmlWritten.includes('ORD-999'), 'Grid card must NOT show order number');
    assert.ok(!innerHtmlWritten.includes('Rice Box'), 'Grid card must NOT show item names');
    assert.ok(!innerHtmlWritten.includes('badge'), 'Grid card must NOT show status badges');
    assert.ok(!innerHtmlWritten.includes('btn-pack'), 'Grid card must NOT show packed buttons');
  });

  it('19. View toggling: showCustomerDetails hides grid and shows details; showCustomerGrid hides details and shows grid', () => {
    const adminJs = require('../admin/admin.js');

    const gridContainerMock = { style: { display: 'none' } };
    const detailsContainerMock = { style: { display: 'none' } };

    global.document = {
      getElementById: (id) => {
        if (id === 'customerGridContainer') return gridContainerMock;
        if (id === 'customerDetailsContainer') return detailsContainerMock;
        if (id === 'customerPrepDetails') return { innerHTML: '', querySelectorAll: () => [] };
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {}
    };

    adminJs.state.customerPreparation = {
      customers: [
        {
          _id: 'ord1',
          customer: { _id: 'cust1', name: 'Jane Smith' },
          status: 'ACCEPTED'
        }
      ],
      selectedCustomerKey: null
    };

    // Selecting a customer
    adminJs.showCustomerDetails('cust1');
    assert.equal(gridContainerMock.style.display, 'none', 'Grid must be hidden when customer selected');
    assert.equal(detailsContainerMock.style.display, 'block', 'Details must be displayed when customer selected');
    assert.equal(adminJs.state.customerPreparation.selectedCustomerKey, 'cust1');

    // Returning to customer grid
    adminJs.showCustomerGrid();
    assert.equal(gridContainerMock.style.display, 'block', 'Grid must be displayed when returning to grid');
    assert.equal(detailsContainerMock.style.display, 'none', 'Details must be hidden when returning to grid');
    assert.equal(adminJs.state.customerPreparation.selectedCustomerKey, null);
  });

  it('20. Change customer name color when packed: green when all orders packed; default when any order is not packed', () => {
    const adminJs = require('../admin/admin.js');

    let gridHtml = '';
    const mockGridEl = {
      set innerHTML(v) { gridHtml = v; },
      get innerHTML() { return gridHtml; },
      querySelectorAll: () => []
    };

    global.document = {
      getElementById: (id) => (id === 'customerPrepGrid' || id === 'customerPrepList' ? mockGridEl : null),
      querySelectorAll: () => [],
      addEventListener: () => {}
    };

    // Case A: Single order, ACCEPTED -> customer name is NOT green
    adminJs.state.customerPreparation = {
      customers: [
        {
          _id: 'ord1',
          orderId: '26112600001',
          customer: { _id: 'custA', name: 'Alice Green' },
          status: 'ACCEPTED'
        }
      ],
      selectedCustomerKey: null
    };

    adminJs.renderCustomerPrepGrid();
    assert.ok(gridHtml.includes('Alice Green'));
    assert.ok(!gridHtml.includes('color: #16a34a;'), 'Customer with ACCEPTED order must NOT be styled green');
    assert.ok(!gridHtml.includes('class="customer-grid-card is-packed"'), 'Card must not have is-packed class when order is ACCEPTED');

    // Case B: Single order, PACKED -> customer name IS green
    adminJs.state.customerPreparation.customers[0].status = 'PACKED';
    adminJs.renderCustomerPrepGrid();
    assert.ok(gridHtml.includes('Alice Green'));
    assert.ok(gridHtml.includes('color: #16a34a;'), 'Customer with PACKED order must be styled green');
    assert.ok(gridHtml.includes('is-packed'), 'Card or name must have is-packed class');

    // Case C: Multiple orders for same customer: one PACKED, one ACCEPTED -> NOT green
    adminJs.state.customerPreparation = {
      customers: [
        {
          _id: 'ord2',
          orderId: '26112600002',
          customer: { _id: 'custB', name: 'Bob Multi' },
          status: 'PACKED'
        },
        {
          _id: 'ord3',
          orderId: '26112600003',
          customer: { _id: 'custB', name: 'Bob Multi' },
          status: 'ACCEPTED'
        }
      ],
      selectedCustomerKey: null
    };

    adminJs.renderCustomerPrepGrid();
    assert.ok(gridHtml.includes('Bob Multi'));
    assert.ok(!gridHtml.includes('color: #16a34a;'), 'Customer with 1 PACKED and 1 ACCEPTED must NOT be green');

    // Case D: Both orders become PACKED -> turns green
    adminJs.state.customerPreparation.customers[1].status = 'PACKED';
    adminJs.renderCustomerPrepGrid();
    assert.ok(gridHtml.includes('Bob Multi'));
    assert.ok(gridHtml.includes('color: #16a34a;'), 'Customer with all orders PACKED must be styled green');
  });

  it('21. Show only order details when clicking customer: personal info is excluded while order items, plans, and Packed button are preserved', () => {
    const adminJs = require('../admin/admin.js');

    let detailsHtml = '';
    const mockDetailsEl = {
      set innerHTML(v) { detailsHtml = v; },
      get innerHTML() { return detailsHtml; },
      querySelectorAll: () => []
    };

    global.document = {
      getElementById: (id) => (id === 'customerPrepDetails' ? mockDetailsEl : null),
      querySelectorAll: () => [],
      addEventListener: () => {}
    };

    adminJs.state.customerPreparation = {
      customers: [
        {
          _id: 'ord100',
          orderId: '26112610001',
          customer: {
            _id: 'custPriv',
            name: 'Secret Customer',
            phone: '604-999-8888',
            email: 'secret@example.com',
            address: '777 Private Way',
            area: 'Surrey'
          },
          status: 'ACCEPTED',
          planName: 'Full Meal Package (Couple)',
          standardItems: [
            { productName: 'Medium Dal', quantity: 1 },
            { productName: 'Medium Curry', quantity: 1 },
            { productName: 'Chapathi', quantity: 4 }
          ],
          additionalItems: [
            { productName: 'Extra Chapati', quantity: 2 }
          ],
          customRequest: 'No onion no garlic'
        }
      ],
      selectedCustomerKey: 'custPriv',
      data: { selectedMenu: { dalOption: 'Tadka Dal', curryOption: 'Paneer Curry' } }
    };

    adminJs.renderCustomerPrepDetails('custPriv');

    // Assert that personal information is NOT rendered
    assert.ok(!detailsHtml.includes('Secret Customer'), 'Customer name must NOT be displayed in details view');
    assert.ok(!detailsHtml.includes('604-999-8888'), 'Phone number must NOT be displayed in details view');
    assert.ok(!detailsHtml.includes('secret@example.com'), 'Email address must NOT be displayed in details view');
    assert.ok(!detailsHtml.includes('777 Private Way'), 'Address must NOT be displayed in details view');
    assert.ok(!detailsHtml.includes('Surrey'), 'Area/address must NOT be displayed in details view');

    // Assert that relevant order information IS rendered
    assert.ok(detailsHtml.includes('26112610001'), 'Order ID must be displayed');
    assert.ok(detailsHtml.includes('Full Meal Package (Couple)'), 'Subscription plan name must be displayed');
    assert.ok(detailsHtml.includes('Tadka Dal (Medium Dal)'), 'Menu-substituted Dal item must be displayed');
    assert.ok(detailsHtml.includes('Chapathi'), 'Chapathi item must be displayed');
    assert.ok(detailsHtml.includes('Extra Chapati'), 'Additional item must be displayed');
    assert.ok(detailsHtml.includes('No onion no garlic'), 'Special instructions must be displayed');
    assert.ok(detailsHtml.includes('mark-order-packed-btn'), 'Packed action button must be present');
    assert.ok(detailsHtml.includes('download-order-pdf-btn'), 'Download Order button must be present');
  });

  it('22. Download Order option: UI includes jsPDF script, Download Order button, and CSS styles', () => {
    const htmlPath = path.join(__dirname, '..', 'admin', 'dashboard.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');
    assert.ok(htmlContent.includes('jspdf.umd.min.js'), 'dashboard.html must include jsPDF script');

    const adminCssPath = path.join(__dirname, '..', 'admin', 'admin.css');
    const adminCssContent = fs.readFileSync(adminCssPath, 'utf8');
    assert.ok(adminCssContent.includes('.download-order-pdf-btn'), 'admin.css must style .download-order-pdf-btn');
    assert.ok(adminCssContent.includes('.customer-grid-card-name.is-packed'), 'admin.css must style packed customer name in green');
    assert.ok(adminCssContent.includes('#16a34a'), 'admin.css must use green (#16a34a) for packed customer name');
  });

  it('23. Item extraction for PDF: getOrderPreparationPdfItems handles Full Meal, Curry-Only, and additional items', () => {
    const { getOrderPreparationPdfItems } = require('../admin/admin.js');
    assert.equal(typeof getOrderPreparationPdfItems, 'function', 'getOrderPreparationPdfItems must be exported');

    // Full meal with extras
    const fullOrder = {
      standardItems: [
        { productName: 'Medium Dal', quantity: 1 },
        { productName: 'Medium Curry', quantity: 1 },
        { productName: 'Chapathi', quantity: 4 },
        { productName: 'Rice Box', quantity: 1 },
        { productName: 'Small Curd', quantity: 1 }
      ],
      additionalItems: [
        { productName: 'Extra Chapati', quantity: 2 }
      ]
    };
    const menu = { dalOption: 'Moong Dal', curryOption: 'Aloo Gobi' };
    const fullItems = getOrderPreparationPdfItems(fullOrder, menu);

    assert.equal(fullItems.length, 6, 'Full meal order with extra chapati must yield 6 items');
    assert.ok(fullItems.some((i) => i.name === 'Moong Dal (Medium Dal)' && i.quantity === 1));
    assert.ok(fullItems.some((i) => i.name === 'Aloo Gobi (Medium Curry)' && i.quantity === 1));
    assert.ok(fullItems.some((i) => i.name === 'Chapathi' && i.quantity === 4));
    assert.ok(fullItems.some((i) => i.name === 'Extra Chapati' && i.quantity === 2));

    // Curry only (no menu substitution)
    const curryOrder = {
      standardItems: [
        { productName: 'Small Dal', quantity: 1 },
        { productName: 'Small Curry', quantity: 1 }
      ],
      additionalItems: []
    };
    const curryItems = getOrderPreparationPdfItems(curryOrder, null);
    assert.equal(curryItems.length, 2, 'Curry-only must yield 2 items');
    assert.equal(curryItems[0].name, 'Small Dal');
    assert.equal(curryItems[1].name, 'Small Curry');
  });

  it('24. PDF document generator: generateStandaloneOrderPdf produces valid PDF with logo/header, Ordered Item table, and NO personal/payment info', () => {
    const { generateStandaloneOrderPdf } = require('../admin/admin.js');
    assert.equal(typeof generateStandaloneOrderPdf, 'function', 'generateStandaloneOrderPdf must be exported');

    const sampleOrder = {
      _id: '67450123456789abcdef0123',
      orderId: '26112600099',
      customer: {
        name: 'Private Customer',
        phone: '604-555-0199',
        email: 'secret@kitchen.test',
        address: '100 Secret Ave'
      }
    };

    const sampleItems = [
      { name: 'Moong Dal (Medium Dal)', quantity: 1 },
      { name: 'Aloo Gobi (Medium Curry)', quantity: 1 },
      { name: 'Chapathi', quantity: 4 },
      { name: 'Rice Box', quantity: 1 },
      { name: 'Small Curd', quantity: 1 },
      { name: 'Extra Chapati', quantity: 2 }
    ];

    const pdfOutput = generateStandaloneOrderPdf(sampleOrder, sampleItems);
    assert.ok(typeof pdfOutput === 'string', 'PDF output must be a string or byte sequence');
    assert.ok(pdfOutput.startsWith('%PDF-1.4'), 'Must have standard PDF 1.4 header');
    assert.ok(pdfOutput.includes('%%EOF'), 'Must end with standard PDF EOF marker');

    // Layout elements
    assert.ok(pdfOutput.includes('Sattwik Kitchen'), 'Must include Sattwik Kitchen logo/header centered at top');
    assert.ok(pdfOutput.includes('(ORDER DETAILS)'), 'Must include ORDER DETAILS heading');
    assert.ok(pdfOutput.includes('Order #26112600099'), 'Must include Order ID clearly beneath heading');
    assert.ok(pdfOutput.includes('(ITEM)'), 'Must include ITEM table header');
    assert.ok(pdfOutput.includes('(QUANTITY)'), 'Must include QUANTITY table header');
    assert.ok(pdfOutput.includes('Sattwik Kitchen | Freshly prepared with care'), 'Must include subtle footer');

    // Items
    assert.ok(pdfOutput.includes('Moong Dal'), 'Must include ordered item name');
    assert.ok(pdfOutput.includes('Extra Chapati'), 'Must include additional item name');

    // Privacy exclusions
    assert.ok(!pdfOutput.includes('Private Customer'), 'Must NOT include customer name');
    assert.ok(!pdfOutput.includes('604-555-0199'), 'Must NOT include customer phone');
    assert.ok(!pdfOutput.includes('secret@kitchen.test'), 'Must NOT include customer email');
    assert.ok(!pdfOutput.includes('100 Secret Ave'), 'Must NOT include customer address');
    assert.ok(!pdfOutput.includes('$'), 'Must NOT include payment amounts or dollar signs');
    assert.ok(!pdfOutput.includes('Payment'), 'Must NOT include payment details');
  });

  it('25. PDF visual styling: verifies dark-green header, light-green accents, and footer divider', () => {
    const { generateStandaloneOrderPdf } = require('../admin/admin.js');

    const sampleOrder = { orderId: '26112600088' };
    const sampleItems = [{ name: 'Full Meal Package (Single)', quantity: 1 }];

    const pdfOutput = generateStandaloneOrderPdf(sampleOrder, sampleItems);

    // Verify dark green color used for table header and divider: 0.047 0.478 0.384 (#0c7a62)
    assert.ok(pdfOutput.includes('0.047 0.478 0.384 rg'), 'Dark green fill must be used for table header');
    assert.ok(pdfOutput.includes('0.047 0.478 0.384 RG'), 'Dark green stroke must be used for borders and divider');

    // Verify light green background used for order box and alternating rows: 0.941 0.992 0.957 (#f0fdf4)
    assert.ok(pdfOutput.includes('0.941 0.992 0.957 rg'), 'Light green fill must be used for order details box');

    // Verify white text used on dark green table header: 1 1 1 rg
    assert.ok(pdfOutput.includes('1 1 1 rg'), 'White text must be used for table header');

    // Verify footer text and divider
    assert.ok(pdfOutput.includes('Sattwik Kitchen | Freshly prepared with care'), 'Footer text must be present');
  });
});
