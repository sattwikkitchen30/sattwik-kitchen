// ─── Constants & helpers ─────────────────────────────────────────────────────
const token = localStorage.getItem('sattwikCustomerToken');
const ordersList = document.getElementById('ordersList');
const ordersMessage = document.getElementById('ordersMessage');

// Delivery subscription status tracker steps
const deliveryStatusSteps = ['PENDING', 'ACCEPTED', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXPIRED'];

if (!token) window.location.href = `/customer/login.html?return=${encodeURIComponent('/customer/orders.html')}`;

(function redirectIfPendingPasswordChange() {
  if (!token) return;
  try {
    const stored = JSON.parse(localStorage.getItem('sattwikCustomer') || 'null');
    if (stored && stored.mustChangePassword) {
      window.location.replace(`/customer/login.html?forcePasswordChange=1&return=${encodeURIComponent('/customer/orders.html')}`);
    }
  } catch (_e) { /* ignore parse errors */ }
})();

// Current active tab (component-level tab state)
let activeTab = 'ongoing';
// All loaded fulfillment components (flat list derived from API orders)
let allComponents = [];

// ─── Formatting utilities ─────────────────────────────────────────────────────
function money(value) { return `$${Number(value || 0).toFixed(2)}`; }

function dateLabel(value) {
  return new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Vancouver' });
}

function pickupDateLabel(value) {
  if (!value) return '—';
  const dateKey = String(value).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
}

function orderDateLabel(value) {
  if (!value) return '—';
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.valueOf())
    ? '—'
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function statusLabel(status) {
  return ({
    PENDING: 'Pending',
    ACCEPTED: 'Accepted',
    PACKED: 'Packed',
    OUT_FOR_DELIVERY: 'Out for Delivery',
    DELIVERED: 'Delivered',
    CANCELLED: 'Cancelled',
    EXPIRED: 'Expired',
    BREAK: 'On Break'
  })[status] || String(status || '').replaceAll('_', ' ');
}

function pickupStatusLabel(status) {
  return ({ PENDING: 'Pending', ACCEPTED: 'Accepted', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' })[status] || status;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ─── Item classification ──────────────────────────────────────────────────────
/**
 * Returns the item-level pickup status for an order component.
 * Uses item.deliveryStatus when available, falling back to order.status for
 * pickup-only orders. Does NOT expose delivery status to pickup cards.
 */
function getPickupItemStatus(order, pickupItems) {
  // Prefer item-level deliveryStatus fields for pick-up items
  const statuses = pickupItems.map((item) => String(item.deliveryStatus || 'PENDING').toUpperCase());
  if (statuses.includes('DELIVERED')) return 'DELIVERED';
  if (statuses.includes('CANCELLED')) return 'CANCELLED';
  if (statuses.includes('ACCEPTED')) return 'ACCEPTED';
  // For pickup-only orders that use the order-level status
  const deliveryItems = (order.items || []).filter((i) => i.fulfillment === 'delivery');
  if (!deliveryItems.length) {
    const s = String(order.status || 'PENDING').toUpperCase();
    if (s === 'DELIVERED' || s === 'delivered') return 'DELIVERED';
    if (s === 'CANCELLED' || s === 'cancelled') return 'CANCELLED';
    if (['ACCEPTED', 'confirmed', 'preparing', 'ready'].includes(s)) return 'ACCEPTED';
  }
  return 'PENDING';
}

/**
 * Determine the current *overall* delivery status for the subscription component.
 * The order.status field is managed server-side and reflects the subscription-level status.
 */
function getDeliveryStatus(order) {
  return String(order.status || 'PENDING').toUpperCase();
}

/**
 * True if the *entire* tiffin subscription has completed all required service days.
 * Only backend-confirmed DELIVERED status (after all service dates exhausted) counts.
 * A single daily-delivery "DELIVERED" does NOT count — the server resets to ACCEPTED
 * for the next day's delivery, so by the time status truly stays DELIVERED, the
 * subscription window has ended.
 */
function isSubscriptionFullyComplete(order) {
  if (getDeliveryStatus(order) !== 'DELIVERED' && getDeliveryStatus(order) !== 'EXPIRED') return false;
  // Extra guard: if there are future service dates, don't treat as complete.
  const endDate = order.subscriptionEndDate;
  if (!endDate) return true;
  const today = new Date().toISOString().slice(0, 10);
  return String(endDate).slice(0, 10) <= today;
}

// ─── Tiffin name helper ───────────────────────────────────────────────────────
function tiffinPlanName(item, order, deliveryItems) {
  if (item.displayName && String(item.displayName).trim()) {
    return item.displayName.trim();
  }
  if (order.tiffinPlan?.displayName && String(order.tiffinPlan.displayName).trim()) {
    return order.tiffinPlan.displayName.trim();
  }
  if (item.productName && !/^tiffin plan$/i.test(item.productName.trim())) {
    const legacySyntheticMatch = item.productName.match(/^Tiffin Plan\s*[-—–:]\s*(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\((Single|Couple|Family)\)/i);
    if (!legacySyntheticMatch) {
      return item.productName;
    }
  }
  const identifiers = [
    item.packageType, item.planType, item.planName, item.planId, item.productName
  ].filter(Boolean).join(' ').toLowerCase();
  const packageType = /curry[\s_-]*only/.test(identifiers)
    ? 'Curry-Only'
    : /\bfull(?:[\s_-]*meal)?\b/.test(identifiers)
      ? 'Full Meal'
      : deliveryItems.length === 1
        ? ({ full: 'Full Meal', 'curry-only': 'Curry-Only' })[String(order.tiffinPlan?.packageType || '').toLowerCase()]
        : '';
  const savedSize = String(item.size || item.planSize || item.productName || '').match(/\b(single|couple|family)\b/i)?.[1]
    || (deliveryItems.length === 1 ? order.tiffinPlan?.size : '');
  const size = savedSize ? `${savedSize[0].toUpperCase()}${savedSize.slice(1).toLowerCase()}` : '';
  return packageType && size ? `${packageType} — ${size}` : size || item.productName || 'Tiffin Plan';
}

// ─── Component amount calculation ─────────────────────────────────────────────
/**
 * Compute the correct subtotal for a fulfillment component from item-level
 * subtotals. For pickup: sum of pickup item subtotals. For delivery: sum of
 * delivery item subtotals.
 *
 * Falls back gracefully: if items have no subtotal (legacy), falls back to
 * totalAmount only when the order is single-component (not mixed).
 */
function componentAmount(order, fulfillmentType) {
  const items = (order.items || []).filter((i) => i.fulfillment === fulfillmentType);
  if (items.length) {
    const sum = items.reduce((acc, i) => acc + (Number(i.subtotal) || 0), 0);
    if (sum > 0) return Math.round(sum * 100) / 100;
  }
  // Fallback: only use order.totalAmount when order is single-component
  const pickupCount = (order.items || []).filter((i) => i.fulfillment === 'pickup').length;
  const deliveryCount = (order.items || []).filter((i) => i.fulfillment === 'delivery').length;
  const isMixed = pickupCount > 0 && deliveryCount > 0;
  return isMixed ? 0 : (Number(order.totalAmount) || 0);
}

// ─── Tab classification ───────────────────────────────────────────────────────
/**
 * Classify a fulfillment component into 'ongoing', 'delivered', or 'cancelled'.
 */
function classifyComponent(component) {
  const status = String(component?.status || '').toUpperCase();
  if (status === 'CANCELLED') return 'cancelled';
  if (status === 'DELIVERED' || status === 'EXPIRED') return 'delivered';
  return 'ongoing';
}

// ─── Explode order → fulfillment components ───────────────────────────────────
/**
 * Break one DB order into 1–2 display components (pickup and/or delivery).
 * Each component carries enough information to render independently.
 */
function extractComponents(order) {
  const items = order.items || [];
  const pickupItems = items.filter((i) => i.fulfillment === 'pickup'
    || (!i.fulfillment && order.fulfillment === 'pickup'));
  const deliveryItems = items.filter((i) => i.fulfillment === 'delivery');

  const components = [];

  if (pickupItems.length > 0) {
    const status = getPickupItemStatus(order, pickupItems);
    const isCancelled = status === 'CANCELLED'
      || (order.fulfillment !== 'mixed' && String(order.status || '').toUpperCase() === 'CANCELLED');
    components.push({
      type: 'pickup',
      order,
      items: pickupItems,
      status: isCancelled ? 'CANCELLED' : status,
      amount: componentAmount(order, 'pickup')
    });
  }

  if (deliveryItems.length > 0) {
    const rawStatus = getDeliveryStatus(order);
    components.push({
      type: 'delivery',
      order,
      items: deliveryItems,
      status: rawStatus,
      amount: componentAmount(order, 'delivery'),
      // pass through for isSubscriptionFullyComplete
      subscriptionEndDate: order.subscriptionEndDate
    });
  }

  // Edge case: order with no classifiable items (e.g. custom/catering)
  if (!components.length) {
    const rawStatus = String(order.status || 'PENDING').toUpperCase();
    components.push({
      type: 'pickup',
      order,
      items: [],
      status: rawStatus,
      amount: Number(order.totalAmount) || 0
    });
  }

  return components;
}

// ─── Status tracker (preserved exactly) ──────────────────────────────────────
function renderTimeline(steps, currentStatus) {
  const timelineSteps = currentStatus === 'CANCELLED' ? [...steps, 'CANCELLED'] : steps;
  const currentIndex = timelineSteps.indexOf(currentStatus);
  const finalIndex = currentIndex >= 0 ? currentIndex : 0;
  return `<div class="timeline">${timelineSteps.map((step, index) => {
    const complete = index < finalIndex || (step === 'DELIVERED' && currentStatus === 'DELIVERED') || (step === 'EXPIRED' && currentStatus === 'EXPIRED');
    const current = index === finalIndex && !complete;
    return `<div class="timeline-step ${complete ? 'complete' : ''} ${current ? 'current' : ''}"><div class="dot">${complete ? '✓' : current ? '●' : '○'}</div><span>${statusLabel(step)}</span></div>`;
  }).join('')}</div>`;
}

function renderPickupTimeline(status) {
  const steps = status === 'CANCELLED' ? ['PENDING', 'CANCELLED'] : ['PENDING', 'ACCEPTED', 'DELIVERED'];
  const currentIndex = steps.indexOf(status);
  return `<div class="timeline">${steps.map((step, index) => {
    const complete = index < currentIndex || (step === 'DELIVERED' && status === 'DELIVERED');
    const current = index === currentIndex && !complete;
    return `<div class="timeline-step ${complete ? 'complete' : ''} ${current ? 'current' : ''}"><div class="dot">${complete ? '✓' : current ? '●' : '○'}</div><span>${pickupStatusLabel(step)}</span></div>`;
  }).join('')}</div>`;
}

// ─── Feedback & Comments section renderer ────────────────────────────────────
function getCustomerOrderComments(order, type) {
  if (!order) return [];
  const rawComments = Array.isArray(order.comments) ? order.comments : [];
  const comments = rawComments.filter((c) => !type || c.fulfillment === type).map((c) => ({ ...c }));

  // Check legacy customerFeedback
  const fb = order.customerFeedback || {};
  const legacyText = typeof fb === 'object' ? (fb[type] || '') : '';
  if (legacyText && legacyText.trim()) {
    const trimmed = legacyText.trim();
    const alreadyPresent = comments.some(
      (c) => c.fulfillment === type && c.authorType === 'customer' && String(c.text || '').trim() === trimmed
    );
    if (!alreadyPresent) {
      comments.unshift({
        _id: 'legacy-cust-' + (order._id || '0') + '-' + type,
        orderId: order._id,
        fulfillment: type,
        authorType: 'customer',
        authorName: 'You',
        text: trimmed,
        createdAt: order.updatedAt || order.createdAt || new Date().toISOString()
      });
    }
  }

  comments.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  return comments;
}

function renderFeedbackSection(component) {
  const { type, order } = component;
  const existing = (order.customerFeedback || {})[type] || '';
  const comments = getCustomerOrderComments(order, type);
  const safeId = `${order._id}-${type}`;

  const conversationHtml = comments.length
    ? `<div class="customer-comments-conversation" id="comments-conv-${escapeHtml(safeId)}">
        ${comments.map((c) => {
          const isAdmin = c.authorType === 'admin';
          const authorBadge = isAdmin ? 'badge-admin' : 'badge-customer';
          const bubbleClass = isAdmin ? 'comment-from-admin' : 'comment-from-customer';
          const authorName = isAdmin ? 'Admin' : 'You';
          const timeStr = c.createdAt
            ? new Date(c.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Vancouver' })
            : '';
          return `
            <div class="customer-comment-bubble ${bubbleClass}">
              <div class="comment-bubble-meta">
                <span class="comment-author ${authorBadge}">${escapeHtml(authorName)}</span>
                <span class="comment-time">${escapeHtml(timeStr)}</span>
              </div>
              <div class="comment-text">${escapeHtml(c.text)}</div>
            </div>
          `;
        }).join('')}
      </div>`
    : `<div class="customer-comments-conversation" id="comments-conv-${escapeHtml(safeId)}">
        <p class="comments-empty-notice">No comments yet. Share your feedback or comment below.</p>
      </div>`;

  return `
    <div class="feedback-section order-comments-section" data-feedback-id="${escapeHtml(safeId)}">
      <p class="feedback-heading">Order Comments & Feedback</p>
      ${conversationHtml}
      <label class="feedback-label" for="feedback-textarea-${escapeHtml(safeId)}">
        ${comments.length ? 'Add a comment:' : (existing ? 'Edit your feedback:' : 'Share your feedback (optional):')}
      </label>
      <textarea
        id="feedback-textarea-${escapeHtml(safeId)}"
        class="feedback-textarea"
        data-feedback-order="${escapeHtml(order._id)}"
        data-feedback-type="${escapeHtml(type)}"
        maxlength="2000"
        rows="3"
        placeholder="Write your feedback or comment about this order..."
        aria-label="Order feedback"
      ></textarea>
      <div class="feedback-meta">
        <span class="feedback-char-count" aria-live="polite"><span class="feedback-count-num">0</span>/2000</span>
        <div class="feedback-actions">
          <button type="button" class="feedback-save-btn comment-send-btn" data-feedback-order="${escapeHtml(order._id)}" data-feedback-type="${escapeHtml(type)}">
            Send Comment
          </button>
        </div>
      </div>
      <div class="feedback-message" aria-live="polite"></div>
    </div>
  `;
}

const TIFFIN_PACKAGE_RULES = {
  full: {
    single: { smallDal: 1, smallCurry: 1, chapathi: 4, riceBox: 1, smallCurd: 1 },
    couple: { mediumDal: 1, mediumCurry: 1, chapathi: 4, riceBox: 1, smallCurd: 1 },
    family: { largeDal: 1, largeCurry: 1, chapathi: 6, riceBox: 1, bigCurd: 1 }
  },
  'curry-only': {
    single: { smallDal: 1, smallCurry: 1 },
    couple: { mediumDal: 1, mediumCurry: 1 },
    family: { largeDal: 1, largeCurry: 1 }
  }
};

function getTiffinItemIdentity(item) {
  if (!item) return '';
  if (item.productId) return `product:${String(item.productId)}`;
  if (item.preparationType) return String(item.preparationType);
  const name = String(item.productName || '').toLowerCase();
  const size = /\b(big|large)\b/.test(name) ? 'large' : /\b(medium|med)\b/.test(name) ? 'medium' : 'small';
  if (/\bdal\b/.test(name)) return `${size}Dal`;
  if (/\bcurr(?:y|ies)\b/.test(name)) return `${size}Curry`;
  if (/\bcurd\b/.test(name)) return size === 'large' ? 'bigCurd' : 'smallCurd';
  if (/\bchapath?i\b|\bchapatti\b/.test(name)) return 'chapathi';
  if (/\brice\b/.test(name)) return 'riceBox';
  return name;
}

function resolvePackageMeta(planOrItem) {
  if (!planOrItem) return { packageType: null, size: null };
  const name = String(planOrItem?.displayName || planOrItem?.productName || planOrItem?.name || '').trim();
  const cat = String(planOrItem?.category || '').trim().toLowerCase();
  const rawSize = String(planOrItem?.size || '').trim();
  const combined = `${name} ${rawSize} ${cat}`.toLowerCase();

  let packageType = planOrItem?.packageType || null;
  if (!packageType || packageType === 'null') {
    if (/\bcurry\b/.test(combined)) {
      packageType = 'curry-only';
    } else if (/\bfull\b|\btrial\b/.test(combined) || cat === 'full meal' || cat === 'tiffin plans') {
      packageType = 'full';
    }
  }

  let size = null;
  if (/\bfamily\b/.test(combined)) size = 'family';
  else if (/\bcouple\b/.test(combined)) size = 'couple';
  else if (/\bsingle\b/.test(combined)) size = 'single';
  else if (['single', 'couple', 'family'].includes(rawSize.toLowerCase())) size = rawSize.toLowerCase();

  return { packageType, size };
}

function extractAdditionalTiffinItems(order) {
  if (!order || !Array.isArray(order.tiffinItems) || !order.tiffinItems.length) {
    return [];
  }
  const items = Array.isArray(order.items) ? order.items : [];
  const planItem = items.find((i) => (i.fulfillment || order.fulfillment) === 'delivery' && (
    i.category === 'Tiffin Plans' ||
    ['full meal', 'curry-only'].includes(String(i.category || '').toLowerCase()) ||
    /^(?:Tiffin Plan\s*[-—–:]\s*)?(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(/i.test(i.productName) ||
    /^(?:Full Meal|Curry(?:-|\s+)Only|Trial Pack|Trial Curry)\b/i.test(i.productName)
  )) || items.find((i) => i.category === 'Tiffin Plans');

  const meta = resolvePackageMeta({ ...(order.tiffinPlan || {}), ...(planItem || {}) });
  let pkgType = meta.packageType;
  let pkgSize = meta.size;
  let planQuantity = planItem ? (Number(planItem.quantity) || 1) : 1;

  const baseQuantities = new Map();
  const hasPackage = Boolean(pkgType && pkgSize && TIFFIN_PACKAGE_RULES[pkgType]?.[pkgSize]);

  if (hasPackage) {
    const rule = TIFFIN_PACKAGE_RULES[pkgType][pkgSize];
    for (const [prepType, qty] of Object.entries(rule)) {
      baseQuantities.set(prepType, qty * planQuantity);
    }
  } else {
    for (const item of items) {
      if ((item.fulfillment || order.fulfillment) === 'delivery') {
        const ident = getTiffinItemIdentity(item);
        if (ident) {
          baseQuantities.set(ident, (baseQuantities.get(ident) || 0) + (Number(item.quantity) || 0));
        }
      }
    }
  }

  const additional = [];
  for (const item of order.tiffinItems) {
    const ident = getTiffinItemIdentity(item);
    const baseQty = baseQuantities.get(ident) || 0;
    const itemTotalQty = Number(item.quantity) || 0;
    let extraQty = 0;

    if (baseQty > 0) {
      if (itemTotalQty > baseQty) {
        extraQty = itemTotalQty - baseQty;
      }
    } else {
      if (Number.isInteger(item.additionalQuantity) && item.additionalQuantity > 0) {
        extraQty = item.additionalQuantity;
      } else if (item.isAdditional) {
        extraQty = itemTotalQty;
      } else if (hasPackage) {
        extraQty = itemTotalQty;
      }
    }

    if (extraQty > 0) {
      const rawName = item.productName || 'Additional Item';
      additional.push({
        ...item,
        productName: rawName,
        quantity: extraQty,
        size: item.size || null
      });
    }
  }

  return additional;
}

// ─── Component card renderer ──────────────────────────────────────────────────
function renderComponent(component) {
  const { type, order, items, status, amount } = component;
  const isPickup = type === 'pickup';
  const isMixed = order.fulfillment === 'mixed';

  // ── Item summary ──
  const deliveryItems = (order.items || []).filter((i) => i.fulfillment === 'delivery');
  const additionalTiffin = !isPickup ? extractAdditionalTiffinItems(order) : [];
  const baseSummary = isPickup
    ? items.map((i) => `${escapeHtml(i.productName)} × ${Number(i.quantity) || 0}`).join(', ')
    : deliveryItems.map((i) => `${escapeHtml(tiffinPlanName(i, order, deliveryItems))} × ${Number(i.quantity) || 0}`).join(', ');
  const additionalSummary = additionalTiffin.length
    ? additionalTiffin.map((i) => `${escapeHtml(i.productName)} × ${Number(i.quantity) || 0}`).join(', ')
    : '';
  const itemSummary = additionalSummary ? `${baseSummary}, ${additionalSummary}` : baseSummary;

  // ── Date label ──
  const dateInfo = isPickup
    ? (order.pickupDate ? `Pickup: <strong>${escapeHtml(pickupDateLabel(order.pickupDate))}</strong>` : '')
    : (() => {
        const start = order.subscriptionStartDate;
        const end = order.subscriptionEndDate;
        if (start && end) return `<strong>${escapeHtml(orderDateLabel(start))}</strong> – <strong>${escapeHtml(orderDateLabel(end))}</strong>`;
        if (start) return `Starts: <strong>${escapeHtml(orderDateLabel(start))}</strong>`;
        return '';
      })();

  // ── Status badge class ──
  const statusClass = status === 'EXPIRED' ? 'status-expired'
    : status === 'DELIVERED' ? 'status-delivered'
    : status === 'CANCELLED' ? 'status-cancelled'
    : status === 'OUT_FOR_DELIVERY' ? 'status-out'
    : status === 'PACKED' ? 'status-packed'
    : status === 'ACCEPTED' ? 'status-accepted'
    : 'status-pending';

  // ── Cancel eligibility ──
  // Only show cancel button on the pickup component (or single-component orders).
  // For delivery subscriptions, admin handles cancellation.
  const pickupStatus = isPickup ? status : null;
  const cancelDisabled = isPickup
    ? ['DELIVERED', 'CANCELLED'].includes(status) || Boolean(order.firstDeliveredAt || order.deliveredAt)
    : true; // delivery subscriptions: no customer-cancel button
  const showCancel = isPickup;

  // ── Timeline ──
  const timeline = isPickup
    ? renderPickupTimeline(status)
    : renderTimeline(deliveryStatusSteps, status);

  // ── Overall order total (show on mixed orders so customer sees the full picture) ──
  const overallTotalNote = isMixed
    ? `<div class="component-overall-note">Overall order total: <strong>${escapeHtml(money(order.totalAmount))}</strong></div>`
    : '';

  // ── Delivery address (delivery components only) ──
  const deliveryAddressHtml = !isPickup && order.deliveryAddress
    ? `<div class="order-address"><strong>Delivery address</strong><br>${escapeHtml(order.deliveryAddress)}</div>`
    : '';

  // ── Customer contact (only show on pickup; on delivery, admin manages contact) ──
  const confirmedCustomer = order.customer || {};
  const customerHasDetails = confirmedCustomer.firstName || confirmedCustomer.lastName
    || confirmedCustomer.phone || confirmedCustomer.email;
  const customerDetailsHtml = isPickup && customerHasDetails
    ? `<div class="order-address"><strong>Order contact</strong><br>${escapeHtml([confirmedCustomer.firstName, confirmedCustomer.lastName].filter(Boolean).join(' '))}<br>${escapeHtml(confirmedCustomer.phone || '')}<br>${escapeHtml(confirmedCustomer.email || '')}${confirmedCustomer.address || confirmedCustomer.area ? `<br>${escapeHtml(confirmedCustomer.address || confirmedCustomer.area)}` : ''}</div>`
    : '';

  // ── Card ID (for socket.io live updates) ──
  const cardId = `${order._id}-${type}`;

  // ── Collapsed header summary ──
  const fulfillmentBadge = isPickup ? 'Pickup' : 'Delivery';
  const fulfillmentBadgeClass = isPickup ? 'badge-pickup' : 'badge-delivery';
  const compactDate = isPickup
    ? (order.pickupDate ? escapeHtml(pickupDateLabel(order.pickupDate)) : '')
    : (() => {
        const start = order.subscriptionStartDate;
        const end = order.subscriptionEndDate;
        if (start && end) return `${escapeHtml(orderDateLabel(start))} – ${escapeHtml(orderDateLabel(end))}`;
        return start ? escapeHtml(orderDateLabel(start)) : '';
      })();

  return `
    <article class="order-card" data-order-id="${order._id}" data-component-id="${escapeHtml(cardId)}" data-type="${escapeHtml(type)}">
      <!-- Collapsed header -->
      <div class="order-card-header">
        <div class="order-card-meta">
          <div class="order-card-top-row">
            <span class="order-id-label">Order #${escapeHtml(order.orderId)}</span>
            <span class="fulfillment-badge ${escapeHtml(fulfillmentBadgeClass)}">${escapeHtml(fulfillmentBadge)}</span>
          </div>
          <div class="order-card-summary">
            <span class="card-item-summary">${itemSummary}</span>
            ${compactDate ? `<span class="card-date-summary">${compactDate}</span>` : ''}
          </div>
        </div>
        <div class="order-card-aside">
          <span class="order-component-amount">${escapeHtml(money(amount))}</span>
          <span class="order-status-badge ${escapeHtml(statusClass)}">${escapeHtml(isPickup ? pickupStatusLabel(status) : statusLabel(status))}</span>
          <button type="button" class="details-toggle" aria-expanded="false" data-target="details-${escapeHtml(cardId)}">View details</button>
        </div>
      </div>

      <!-- Expanded details (hidden by default) -->
      <div class="order-details-panel hidden" id="details-${escapeHtml(cardId)}">
        <div class="order-details-grid">
          <div class="order-details-col">
            <dl class="order-detail-list">
              <div><dt>Order ID</dt><dd>${escapeHtml(order.orderId)}</dd></div>
              <div><dt>Order placed</dt><dd>${escapeHtml(dateLabel(order.placedAt || order.createdAt))}</dd></div>
              <div><dt>Fulfillment</dt><dd>${escapeHtml(fulfillmentBadge)}</dd></div>
              ${isPickup && order.pickupDate ? `<div><dt>Pickup date</dt><dd>${escapeHtml(pickupDateLabel(order.pickupDate))}</dd></div>` : ''}
              ${!isPickup && order.subscriptionStartDate ? `<div><dt>Start date</dt><dd>${escapeHtml(orderDateLabel(order.subscriptionStartDate))}</dd></div>` : ''}
              ${!isPickup && order.subscriptionEndDate ? `<div><dt>End date</dt><dd>${escapeHtml(orderDateLabel(order.subscriptionEndDate))}</dd></div>` : ''}
              <div><dt>Status</dt><dd>${escapeHtml(isPickup ? pickupStatusLabel(status) : statusLabel(status))}</dd></div>
              <div><dt>Component total</dt><dd>${escapeHtml(money(amount))}</dd></div>
            </dl>
          </div>
          <div class="order-details-col">
            <p class="order-details-items-heading">Items</p>
            <ul class="order-details-items">
              ${items.map((i) => `<li><span>${escapeHtml(isPickup ? i.productName : tiffinPlanName(i, order, deliveryItems))}</span><span>× ${Number(i.quantity) || 0}</span><span>${escapeHtml(money((Number(i.subtotal) || 0)))}</span></li>`).join('')}
              ${additionalTiffin.map((i) => `<li class="additional-order-item"><span>${escapeHtml(i.productName)} <small class="badge-additional" style="font-size:10px; background:#f2e9dc; color:#5c3a21; padding:1px 5px; border-radius:4px; font-weight:600; margin-left:4px;">Additional</small></span><span>× ${Number(i.quantity) || 0}</span><span>—</span></li>`).join('')}
            </ul>
            ${overallTotalNote}
          </div>
        </div>
        ${timeline}
        ${customerDetailsHtml}
        ${deliveryAddressHtml}
        ${isPickup && !cancelDisabled ? `<div class="order-actions"><button type="button" class="cancel-order-btn" data-cancel-order="${escapeHtml(order._id)}" data-cancel-type="${escapeHtml(type)}">Cancel Order</button></div>` : ''}
        ${isPickup && cancelDisabled && showCancel && ['DELIVERED', 'CANCELLED'].includes(status) ? `<div class="order-actions"><button type="button" class="cancel-order-btn" disabled aria-disabled="true">Cancel Order</button></div>` : ''}
        ${renderFeedbackSection(component)}
        <button type="button" class="details-toggle details-hide" aria-expanded="true" data-target="details-${escapeHtml(cardId)}">Hide details</button>
      </div>
    </article>
  `;
}

// ─── Tab filtering and rendering ──────────────────────────────────────────────
function updateTabCounts(components) {
  const counts = { ongoing: 0, delivered: 0, cancelled: 0 };
  for (const c of components) counts[classifyComponent(c)]++;
  ['ongoing', 'delivered', 'cancelled'].forEach((tab) => {
    const el = document.getElementById(`tabCount${tab.charAt(0).toUpperCase() + tab.slice(1)}`);
    if (el) el.textContent = counts[tab] > 0 ? counts[tab] : '';
  });
}

function renderTab(tab, components) {
  const filtered = components.filter((c) => classifyComponent(c) === tab);
  if (!filtered.length) {
    const label = tab === 'ongoing' ? 'ongoing orders' : tab === 'delivered' ? 'delivered orders' : 'cancelled orders';
    ordersList.innerHTML = `<div class="empty-orders">You have no ${label} right now.</div>`;
    return;
  }
  ordersList.innerHTML = filtered.map(renderComponent).join('');
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.orders-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  renderTab(tab, allComponents);
}

// ─── Main render ──────────────────────────────────────────────────────────────
function renderOrders(orders) {
  // Explode each DB order into fulfillment components
  allComponents = orders.flatMap(extractComponents);
  updateTabCounts(allComponents);
  renderTab(activeTab, allComponents);
}

// ─── Data loading ─────────────────────────────────────────────────────────────
async function loadOrders() {
  try {
    const response = await fetch('/api/customer-orders', { headers: { Authorization: `Bearer ${token}` } });
    const data = await response.json();
    if (response.status === 403 && data?.code === 'PASSWORD_CHANGE_REQUIRED') {
      window.location.replace(`/customer/login.html?forcePasswordChange=1&return=${encodeURIComponent('/customer/orders.html')}`);
      return;
    }
    if (!response.ok) throw new Error(data.message || 'Could not load orders');
    renderOrders(data.orders || []);
  } catch (error) {
    ordersMessage.textContent = error.message;
  }
}

// ─── Tab click handler ────────────────────────────────────────────────────────
document.querySelector('.orders-tabs')?.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-tab]');
  if (tab) switchTab(tab.dataset.tab);
});

// ─── Details toggle ───────────────────────────────────────────────────────────
ordersList.addEventListener('click', (event) => {
  // Details toggle
  const toggleBtn = event.target.closest('.details-toggle');
  if (toggleBtn) {
    const panelId = toggleBtn.dataset.target;
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const isHidden = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !isHidden);
    // Update all toggles pointing to this panel
    document.querySelectorAll(`[data-target="${CSS.escape(panelId)}"]`).forEach((btn) => {
      btn.setAttribute('aria-expanded', String(isHidden));
      if (btn.classList.contains('details-hide')) {
        btn.textContent = isHidden ? 'Hide details' : 'View details';
      } else {
        btn.textContent = isHidden ? 'Hide details' : 'View details';
      }
    });
    return;
  }

  // Cancel order
  const cancelBtn = event.target.closest('[data-cancel-order]');
  if (!cancelBtn || cancelBtn.disabled) return;
  handleCancelOrder(cancelBtn);
});

// ─── Feedback char counter ────────────────────────────────────────────────────
ordersList?.addEventListener('input', (event) => {
  const textarea = event.target.closest('.feedback-textarea');
  if (!textarea) return;
  const section = textarea.closest('.feedback-section');
  const countEl = section?.querySelector('.feedback-count-num');
  if (countEl) countEl.textContent = textarea.value.length;
});

// ─── Feedback & Comments save ────────────────────────────────────────────────
ordersList?.addEventListener('click', async (event) => {
  const saveBtn = event.target.closest('.feedback-save-btn');
  if (!saveBtn || saveBtn.disabled) return;

  const orderId = saveBtn.dataset.feedbackOrder;
  const type = saveBtn.dataset.feedbackType;
  const section = saveBtn.closest('.feedback-section');
  const textarea = section?.querySelector('.feedback-textarea');
  const messageEl = section?.querySelector('.feedback-message');
  const labelEl = section?.querySelector('.feedback-label');
  const convList = section?.querySelector('.customer-comments-conversation');
  if (!textarea || !messageEl) return;

  const text = textarea.value.trim();

  // Clear previous message
  messageEl.textContent = '';
  messageEl.className = 'feedback-message';

  if (!text) {
    messageEl.textContent = 'Feedback text cannot be empty.';
    messageEl.classList.add('feedback-message-error');
    return;
  }
  if (text.length > 2000) {
    messageEl.textContent = 'Comment must be 2,000 characters or fewer.';
    messageEl.classList.add('feedback-message-error');
    return;
  }

  saveBtn.disabled = true;
  const originalLabel = saveBtn.textContent.trim();
  saveBtn.textContent = 'Sending…';

  try {
    const response = await fetch(`/api/customer-orders/${encodeURIComponent(orderId)}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, text })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Could not save feedback.');

    textarea.value = '';
    if (section?.querySelector('.feedback-count-num')) {
      section.querySelector('.feedback-count-num').textContent = '0';
    }
    if (labelEl) labelEl.textContent = 'Add a comment:';
    saveBtn.textContent = 'Send Comment';
    messageEl.textContent = 'Comment sent!';
    messageEl.classList.add('feedback-message-success');

    // Update allComponents in-memory so tab switches preserve the saved feedback
    const component = allComponents.find((c) => c.order._id === orderId && c.type === type);
    if (component) {
      if (!component.order.comments) component.order.comments = [];
      if (data.comment) component.order.comments.push(data.comment);
      if (!component.order.customerFeedback) component.order.customerFeedback = {};
      component.order.customerFeedback[type] = text;
    }

    // Append to conversation DOM
    if (convList) {
      const emptyNotice = convList.querySelector('.comments-empty-notice');
      if (emptyNotice) emptyNotice.remove();

      const timeStr = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Vancouver' });
      const bubble = document.createElement('div');
      bubble.className = 'customer-comment-bubble comment-from-customer';
      bubble.innerHTML = `
        <div class="comment-bubble-meta">
          <span class="comment-author badge-customer">You</span>
          <span class="comment-time">${escapeHtml(timeStr)}</span>
        </div>
        <div class="comment-text">${escapeHtml(text)}</div>
      `;
      convList.appendChild(bubble);
      convList.scrollTop = convList.scrollHeight;
    }
  } catch (error) {
    messageEl.textContent = error.message || 'Could not save feedback.';
    messageEl.classList.add('feedback-message-error');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Send Comment';
  }
});

async function handleCancelOrder(button) {
  if (!window.confirm('Are you sure you want to cancel this order?')) return;
  button.disabled = true;
  ordersMessage.textContent = '';
  try {
    const response = await fetch(`/api/customer-orders/${encodeURIComponent(button.dataset.cancelOrder)}/cancel`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Could not cancel order.');
    await loadOrders();
  } catch (error) {
    ordersMessage.textContent = error.message || 'Could not cancel order.';
    await loadOrders();
  }
}

// ─── Logout ───────────────────────────────────────────────────────────────────
document.getElementById('logoutButton')?.addEventListener('click', async () => {
  try { await fetch('/api/customer-auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }); } catch (_e) { /* local logout still completes */ }
  localStorage.removeItem('sattwikCustomerToken');
  localStorage.removeItem('sattwikCustomer');
  window.location.href = '/';
});


// ─── Customer Edit Profile ──────────────────────────────────────────────────
let currentCustomerData = null;
try {
  const stored = localStorage.getItem('sattwikCustomer');
  if (stored) currentCustomerData = JSON.parse(stored);
} catch (_e) {
  currentCustomerData = null;
}

const customerProfileModal = document.getElementById('customerProfileModal');
const customerEditProfileBtn = document.getElementById('customerEditProfileBtn');
const closeCustomerProfileModal = document.getElementById('closeCustomerProfileModal');
const cancelCustomerProfileBtn = document.getElementById('cancelCustomerProfileBtn');
const customerProfileForm = document.getElementById('customerProfileForm');
const customerProfileMessage = document.getElementById('customerProfileMessage');
const editCustomerFirstName = document.getElementById('editCustomerFirstName');
const editCustomerLastName = document.getElementById('editCustomerLastName');
const editCustomerEmail = document.getElementById('editCustomerEmail');
const editCustomerPhone = document.getElementById('editCustomerPhone');
const editCustomerArea = document.getElementById('editCustomerArea');
const editCustomerAddress = document.getElementById('editCustomerAddress');
const saveCustomerProfileBtn = document.getElementById('saveCustomerProfileBtn');

async function fetchLatestCustomerProfile() {
  if (!token) return null;
  try {
    const res = await fetch('/api/customer-auth/me', {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.customer) {
        currentCustomerData = data.customer;
        localStorage.setItem('sattwikCustomer', JSON.stringify(data.customer));
        if (data.customer.mustChangePassword) {
          window.location.replace(`/customer/login.html?forcePasswordChange=1&return=${encodeURIComponent('/customer/orders.html')}`);
          return null;
        }
        return data.customer;
      }
    }
  } catch (_e) {
    // Fall back to current cached data
  }
  return currentCustomerData;
}

function populateCustomerProfileForm(cust) {
  const c = cust || currentCustomerData || {};
  if (editCustomerFirstName) editCustomerFirstName.value = c.firstName || '';
  if (editCustomerLastName) editCustomerLastName.value = c.lastName || '';
  if (editCustomerEmail) editCustomerEmail.value = c.email || '';
  if (editCustomerPhone) editCustomerPhone.value = c.phone || '';
  if (editCustomerArea) editCustomerArea.value = c.area || '';
  if (editCustomerAddress) editCustomerAddress.value = c.address || '';
}

function openCustomerProfileModal() {
  if (!customerProfileModal) return;
  customerProfileModal.style.display = 'flex';
  if (customerProfileMessage) {
    customerProfileMessage.textContent = '';
    customerProfileMessage.className = 'profile-message';
  }
  if (saveCustomerProfileBtn) {
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
  }

  populateCustomerProfileForm(currentCustomerData);

  // Background fetch to ensure latest data is loaded
  fetchLatestCustomerProfile().then((fresh) => {
    if (fresh && customerProfileModal.style.display === 'flex') {
      if (editCustomerFirstName && document.activeElement !== editCustomerFirstName) editCustomerFirstName.value = fresh.firstName || '';
      if (editCustomerLastName && document.activeElement !== editCustomerLastName) editCustomerLastName.value = fresh.lastName || '';
      if (editCustomerEmail && document.activeElement !== editCustomerEmail) editCustomerEmail.value = fresh.email || '';
      if (editCustomerPhone && document.activeElement !== editCustomerPhone) editCustomerPhone.value = fresh.phone || '';
      if (editCustomerArea && document.activeElement !== editCustomerArea) editCustomerArea.value = fresh.area || '';
      if (editCustomerAddress && document.activeElement !== editCustomerAddress) editCustomerAddress.value = fresh.address || '';
    }
  });

  setTimeout(() => {
    if (editCustomerFirstName) editCustomerFirstName.focus();
  }, 80);
}

function closeCustomerProfileModalDialog() {
  if (!customerProfileModal) return;
  customerProfileModal.style.display = 'none';
  if (customerProfileMessage) {
    customerProfileMessage.textContent = '';
    customerProfileMessage.className = 'profile-message';
  }
  populateCustomerProfileForm(currentCustomerData);
}

customerEditProfileBtn?.addEventListener('click', openCustomerProfileModal);
closeCustomerProfileModal?.addEventListener('click', closeCustomerProfileModalDialog);
cancelCustomerProfileBtn?.addEventListener('click', closeCustomerProfileModalDialog);

customerProfileModal?.addEventListener('click', (e) => {
  if (e.target === customerProfileModal) closeCustomerProfileModalDialog();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && customerProfileModal && customerProfileModal.style.display === 'flex') {
    closeCustomerProfileModalDialog();
  }
});

customerProfileForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (customerProfileMessage) {
    customerProfileMessage.textContent = 'Saving changes...';
    customerProfileMessage.className = 'profile-message';
  }
  if (saveCustomerProfileBtn) {
    saveCustomerProfileBtn.disabled = true;
    saveCustomerProfileBtn.textContent = 'Saving...';
  }

  const firstName = editCustomerFirstName ? editCustomerFirstName.value.trim() : '';
  const lastName = editCustomerLastName ? editCustomerLastName.value.trim() : '';
  const email = editCustomerEmail ? editCustomerEmail.value.trim().toLowerCase() : '';
  const phone = editCustomerPhone ? editCustomerPhone.value.trim() : '';
  const area = editCustomerArea ? editCustomerArea.value.trim() : '';
  const address = editCustomerAddress ? editCustomerAddress.value.trim() : '';

  // Validation
  if (!firstName) {
    customerProfileMessage.textContent = 'First name is required.';
    customerProfileMessage.className = 'profile-message error';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
    return;
  }
  if (!lastName) {
    customerProfileMessage.textContent = 'Last name is required.';
    customerProfileMessage.className = 'profile-message error';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    customerProfileMessage.textContent = 'Please provide a valid email address.';
    customerProfileMessage.className = 'profile-message error';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
    return;
  }
  if (!phone || !/^[\d+\-()\s]{7,40}$/.test(phone)) {
    customerProfileMessage.textContent = 'Please provide a valid phone number.';
    customerProfileMessage.className = 'profile-message error';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
    return;
  }

  try {
    const res = await fetch('/api/customer-auth/profile', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ firstName, lastName, email, phone, area, address })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Failed to update profile.');
    }

    if (data.customer) {
      currentCustomerData = data.customer;
      localStorage.setItem('sattwikCustomer', JSON.stringify(data.customer));
    }
    if (data.token) {
      localStorage.setItem('sattwikCustomerToken', data.token);
    }

    customerProfileMessage.textContent = data.message || 'Profile updated successfully!';
    customerProfileMessage.className = 'profile-message success';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Saved!';

    setTimeout(() => {
      if (customerProfileModal && customerProfileModal.style.display === 'flex') {
        closeCustomerProfileModalDialog();
      }
      if (typeof loadOrders === 'function') {
        loadOrders();
      }
    }, 1400);
  } catch (error) {
    customerProfileMessage.textContent = error.message || 'Could not update profile';
    customerProfileMessage.className = 'profile-message error';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
  }
});

// Prime profile data on load
if (token) {
  fetchLatestCustomerProfile();
}

// ─── Real-time updates ────────────────────────────────────────────────────────
const socket = window.io ? io({ auth: { token } }) : null;
socket?.on('order:updated', (updatedOrder) => {
  // Find and replace any component cards for this order, then re-render tab
  const existing = allComponents.filter((c) => c.order._id === updatedOrder._id);
  if (existing.length) {
    // Replace in allComponents
    allComponents = allComponents.filter((c) => c.order._id !== updatedOrder._id);
    allComponents.push(...extractComponents(updatedOrder));
    updateTabCounts(allComponents);
    renderTab(activeTab, allComponents);
  } else {
    loadOrders();
  }
});

// ─── Bootstrap ───────────────────────────────────────────────────────────────
loadOrders();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadOrders();
});


if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    openCustomerProfileModal,
    closeCustomerProfileModalDialog,
    populateCustomerProfileForm,
    renderFeedbackSection,
    getCustomerOrderComments,
    extractComponents,
    classifyComponent,
    extractAdditionalTiffinItems,
    renderComponent
  };
}
