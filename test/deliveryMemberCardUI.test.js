'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('Delivery Member Card UI Improvements Suite', async (t) => {
  const deliveryJs = fs.readFileSync(path.join(__dirname, '../delivery/delivery.js'), 'utf8');
  const deliveryCss = fs.readFileSync(path.join(__dirname, '../delivery/delivery.css'), 'utf8');

  // Extract orderCard function in isolated scope
  const sandboxFn = new Function(`
    function money(v) { return '$' + Number(v||0).toFixed(2); }
    function escapeHtml(s) { return String(s||''); }
    ${deliveryJs.substring(deliveryJs.indexOf('function formatWhatsAppPhone'), deliveryJs.indexOf('async function loadDeliveryOrders'))}
    return orderCard;
  `);
  const orderCard = sandboxFn();

  const sampleOrder = {
    _id: '672b1234abcd5678ef012345',
    orderId: '26110500001',
    status: 'OUT_FOR_DELIVERY',
    totalAmount: 55.00,
    acceptedAt: '2026-11-05T18:30:00.000Z',
    customer: {
      firstName: 'lmn',
      lastName: 'Customer',
      phone: '4836123490',
      email: 'lmn@gmail.com',
      address: '789 Broadway Ave, Vancouver, BC'
    },
    items: [
      {
        productName: 'Full Meal (Couple)',
        quantity: 1,
        fulfillment: 'delivery',
        deliveryStatus: 'OUT_FOR_DELIVERY'
      }
    ]
  };

  await t.test('1. Customer name is the main highlighted heading', () => {
    const cardHtml = orderCard(sampleOrder);
    assert.ok(cardHtml.includes('<h2 class="delivery-customer-name">lmn Customer</h2>'), 'Customer name must be in h2.delivery-customer-name');
    // Order ID must not be inside h2
    assert.ok(!cardHtml.includes('<h2>26110500001</h2>'), 'Order ID must not be in h2');
  });

  await t.test('2. Customer phone and email are clearly visible immediately below name', () => {
    const cardHtml = orderCard(sampleOrder);
    assert.ok(cardHtml.includes('<div class="delivery-customer-phone">4836123490</div>'), 'Phone number must be visible');
    assert.ok(cardHtml.includes('<div class="delivery-customer-email"><a href="mailto:lmn@gmail.com">lmn@gmail.com</a></div>'), 'Email must be visible below phone');

    // Check DOM sequence: Name -> Phone -> Email
    const nameIdx = cardHtml.indexOf('lmn Customer');
    const phoneIdx = cardHtml.indexOf('4836123490');
    const emailIdx = cardHtml.indexOf('lmn@gmail.com');
    assert.ok(nameIdx !== -1 && phoneIdx !== -1 && emailIdx !== -1);
    assert.ok(nameIdx < phoneIdx, 'Name must appear before phone');
    assert.ok(phoneIdx < emailIdx, 'Phone must appear before email');
  });

  await t.test('3. Order ID is displayed as smaller secondary text below contact details', () => {
    const cardHtml = orderCard(sampleOrder);
    assert.ok(cardHtml.includes('<div class="delivery-order-id">Order ID: 26110500001</div>'), 'Order ID must be displayed as secondary text with Order ID prefix');

    const emailIdx = cardHtml.indexOf('lmn@gmail.com');
    const orderIdIdx = cardHtml.indexOf('Order ID: 26110500001');
    assert.ok(emailIdx < orderIdIdx, 'Order ID must appear below contact details');
  });

  await t.test('4. Order amount is completely removed from delivery member order cards', () => {
    const cardHtml = orderCard(sampleOrder);
    assert.ok(!cardHtml.includes('delivery-order-total'), 'delivery-order-total class must not exist');
    assert.ok(!cardHtml.includes('$55.00'), '$55.00 must not be rendered anywhere in the order card');
    assert.ok(!cardHtml.includes('55.00'), 'Amount value must not appear in the order card');
  });

  await t.test('5. Delivery details (address, status, timestamp, products, actions) are fully preserved', () => {
    const cardHtml = orderCard(sampleOrder);
    assert.ok(cardHtml.includes('MY ACTIVE DELIVERY'), 'Active delivery label must be present for OUT_FOR_DELIVERY');
    assert.ok(cardHtml.includes('789 Broadway Ave, Vancouver, BC'), 'Delivery address must be preserved');
    assert.ok(cardHtml.includes('Out for Delivery'), 'Current status must be preserved');
    assert.ok(cardHtml.includes('Full Meal (Couple) × 1'), 'Delivery product and quantity must be preserved');
    assert.ok(cardHtml.includes('Mark as Delivered'), 'Next status action button must be preserved');
    assert.ok(cardHtml.includes('notify-button'), 'Notify button must be preserved');
    assert.ok(cardHtml.includes('Cancel Order'), 'Cancel button must be preserved');
  });

  await t.test('6. CSS contains dedicated styling for customer info and secondary order ID', () => {
    assert.ok(deliveryCss.includes('.delivery-customer-info'), 'delivery.css must style .delivery-customer-info');
    assert.ok(deliveryCss.includes('.delivery-customer-name'), 'delivery.css must style .delivery-customer-name');
    assert.ok(deliveryCss.includes('.delivery-customer-phone'), 'delivery.css must style .delivery-customer-phone');
    assert.ok(deliveryCss.includes('.delivery-customer-email'), 'delivery.css must style .delivery-customer-email');
    assert.ok(deliveryCss.includes('.delivery-order-id'), 'delivery.css must style .delivery-order-id');
  });

  await t.test('7. Works across all statuses (ACCEPTED, OUT_FOR_DELIVERY, DELIVERED, CANCELLED)', () => {
    const statuses = ['ACCEPTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'];
    for (const status of statuses) {
      const card = orderCard({ ...sampleOrder, status });
      assert.ok(card.includes('<h2 class="delivery-customer-name">lmn Customer</h2>'));
      assert.ok(card.includes('4836123490'));
      assert.ok(card.includes('lmn@gmail.com'));
      assert.ok(card.includes('Order ID: 26110500001'));
      assert.ok(!card.includes('$55.00'));
      assert.ok(!card.includes('delivery-order-total'));
    }
  });

  await t.test('8. Admin Orders page is unaffected and retains order amount displays', () => {
    const adminJs = fs.readFileSync(path.join(__dirname, '../admin/admin.js'), 'utf8');
    assert.ok(adminJs.includes('renderOrderAmountEditor'), 'Admin JS must retain renderOrderAmountEditor');
    assert.ok(adminJs.includes('totalAmount'), 'Admin JS must retain totalAmount display logic');
  });
});
