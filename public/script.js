const navToggle = document.querySelector('.nav-toggle');
const navLinks = document.querySelector('.nav-links');
const cart = new Map();
const originalCartGet = cart.get.bind(cart);
cart.get = function(key) {
  const direct = originalCartGet(key);
  if (direct !== undefined) return direct;
  if (!key || typeof key !== 'string') return undefined;
  for (const item of cart.values()) {
    if (item.displayName === key || item.name === key) return item;
    if (item.packageType && item.size) {
      const synthetic = item.packageType === 'curry-only'
        ? `Curry-Only Package (${item.size.charAt(0).toUpperCase() + item.size.slice(1)})`
        : `Full Meal Package (${item.size.charAt(0).toUpperCase() + item.size.slice(1)})`;
      if (synthetic.toLowerCase() === key.toLowerCase()) return item;
    }
  }
  return undefined;
};
const originalCartHas = cart.has.bind(cart);
cart.has = function(key) {
  if (originalCartHas(key)) return true;
  return cart.get(key) !== undefined;
};
let customRequest = '';

const cartButton = document.getElementById('cartButton');
const cartDrawer = document.getElementById('cartDrawer');
const cartBackdrop = document.getElementById('cartBackdrop');
const cartClose = document.getElementById('cartClose');
const cartItems = document.getElementById('cartItems');
const cartEmpty = document.getElementById('cartEmpty');
const cartTotal = document.getElementById('cartTotal');
const cartCount = document.getElementById('cartCount');
const customCartNote = document.getElementById('customCartNote');
const customerDetailsForm = document.getElementById('customerDetailsForm');
const customerFirstName = document.getElementById('customerFirstName');
const customerLastName = document.getElementById('customerLastName');
const customerPhone = document.getElementById('customerPhone');
const customerEmail = document.getElementById('customerEmail');
const customerArea = document.getElementById('customerArea');
const pickupDateField = document.getElementById('pickupDateField');
const pickupDateInput = document.getElementById('pickupDate');
const customerFormStatus = document.getElementById('customerFormStatus');
const sendCartWhatsApp = document.getElementById('sendCartWhatsApp');
const orderToast = document.getElementById('orderToast');
const customerAccountLink = document.getElementById('customerAccountLink');
const customerOrdersLink = document.getElementById('customerOrdersLink');
const customerLogoutBtn = document.getElementById('customerLogoutBtn');
let customerProfileBtn = document.getElementById('customerProfileBtn');
let customerToken = localStorage.getItem('sattwikCustomerToken') || '';
const customOrderAmount = document.getElementById('customOrderAmount');

function normalizeProductName(itemName) {
  if (!itemName || typeof itemName !== 'string') return '';
  return itemName
    .trim()
    .replace(/^Tiffin Plan\s*[-—–:]*\s*/i, '')
    .replace(/\s*[-—–:]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isDeliveryEligibleName(itemName) {
  const normalized = normalizeProductName(itemName);
  if (!normalized) return false;
  return /^(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(\s*(Single|Couple|Family)\s*\)$/i.test(normalized);
}

function getOrderItemFulfillment(itemName, category = 'product') {
  return category === 'tiffin' && isDeliveryEligibleName(itemName) ? 'delivery' : 'pickup';
}

function localDateKey(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Vancouver',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric'
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find(p => p.type === 'year')?.value;
  const month = parts.find(p => p.type === 'month')?.value;
  const day = parts.find(p => p.type === 'day')?.value;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function hasPickupFulfillment() {
  return Array.from(cart.values()).some((item) => getOrderItemFulfillment(item.name, item.category) === 'pickup')
    || (!cart.size && Boolean(customRequest));
}

function isOrderableItem(itemName) {
  return Boolean(normalizeProductName(itemName));
}

function parseTiffinPlanId(planId) {
  const str = String(planId || '').trim();
  if (str.startsWith('curry-only-')) {
    return {
      packageType: 'curry-only',
      size: str.slice('curry-only-'.length)
    };
  }
  if (str.startsWith('curry-')) {
    return {
      packageType: 'curry-only',
      size: str.slice('curry-'.length)
    };
  }
  if (str.startsWith('full-')) {
    return {
      packageType: 'full',
      size: str.slice('full-'.length)
    };
  }
  const [packageType, ...sizeParts] = str.split('-');
  return {
    packageType: packageType === 'curry' ? 'curry-only' : packageType,
    size: sizeParts.join('-')
  };
}

// Modal Elements
const loginModal = document.getElementById('loginModal');
const loginModalCancel = document.getElementById('loginModalCancel');
const loginModalProceed = document.getElementById('loginModalProceed');
const loginModalDesc = document.getElementById('loginModalDesc');

const orderSuccessModal = document.getElementById('orderSuccessModal');
const orderSuccessClose = document.getElementById('orderSuccessClose');
const successOrderId = document.getElementById('successOrderId');
const successCustomerName = document.getElementById('successCustomerName');
const successTotalAmount = document.getElementById('successTotalAmount');
const successOrderItems = document.getElementById('successOrderItems');
const successWhatsAppBtn = document.getElementById('successWhatsAppBtn');

function showLoginRequiredModal(message) {
  if (loginModalDesc && message) loginModalDesc.textContent = message;
  if (loginModal) {
    loginModal.classList.remove('hidden');
    loginModal.setAttribute('aria-hidden', 'false');
  } else {
    alert(message || 'Please login to place your order.');
    const returnUrl = `${window.location.pathname}?checkout=1${window.location.hash || '#menu'}`;
    window.location.href = `/customer/login.html?return=${encodeURIComponent(returnUrl)}`;
  }
}

function hideLoginRequiredModal() {
  if (loginModal) {
    loginModal.classList.add('hidden');
    loginModal.setAttribute('aria-hidden', 'true');
  }
}

// ─── Customer Edit Profile Modal ──────────────────────────────────────────
const customerProfileModal = document.getElementById('customerProfileModal');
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

  let cust = null;
  try {
    const stored = localStorage.getItem('sattwikCustomer');
    if (stored) cust = JSON.parse(stored);
  } catch (_e) {}

  if (editCustomerFirstName) editCustomerFirstName.value = cust?.firstName || customerFirstName?.value || '';
  if (editCustomerLastName) editCustomerLastName.value = cust?.lastName || customerLastName?.value || '';
  if (editCustomerEmail) editCustomerEmail.value = cust?.email || customerEmail?.value || '';
  if (editCustomerPhone) editCustomerPhone.value = cust?.phone || customerPhone?.value || '';
  if (editCustomerArea) editCustomerArea.value = cust?.area || cust?.deliveryArea || customerArea?.value || '';
  if (editCustomerAddress) editCustomerAddress.value = cust?.address || cust?.deliveryAddress || '';

  // Fresh background fetch
  const currentTok = localStorage.getItem('sattwikCustomerToken');
  if (currentTok) {
    fetch('/api/customer-auth/me', { headers: { Authorization: `Bearer ${currentTok}` } })
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d && d.customer && customerProfileModal.style.display === 'flex') {
          const c = d.customer;
          localStorage.setItem('sattwikCustomer', JSON.stringify(c));
          if (editCustomerFirstName && document.activeElement !== editCustomerFirstName) editCustomerFirstName.value = c.firstName || '';
          if (editCustomerLastName && document.activeElement !== editCustomerLastName) editCustomerLastName.value = c.lastName || '';
          if (editCustomerEmail && document.activeElement !== editCustomerEmail) editCustomerEmail.value = c.email || '';
          if (editCustomerPhone && document.activeElement !== editCustomerPhone) editCustomerPhone.value = c.phone || '';
          if (editCustomerArea && document.activeElement !== editCustomerArea) editCustomerArea.value = c.area || c.deliveryArea || '';
          if (editCustomerAddress && document.activeElement !== editCustomerAddress) editCustomerAddress.value = c.address || c.deliveryAddress || '';
        }
      })
      .catch(() => {});
  }

  setTimeout(() => {
    editCustomerFirstName?.focus();
  }, 80);
}

function closeCustomerProfileModalDialog() {
  if (!customerProfileModal) return;
  customerProfileModal.style.display = 'none';
  if (customerProfileMessage) {
    customerProfileMessage.textContent = '';
    customerProfileMessage.className = 'profile-message';
  }
}

customerProfileBtn?.addEventListener('click', openCustomerProfileModal);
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

  const currentTok = localStorage.getItem('sattwikCustomerToken');
  try {
    const res = await fetch('/api/customer-auth/profile', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${currentTok}`
      },
      body: JSON.stringify({ firstName, lastName, email, phone, area, address, deliveryArea: area, deliveryAddress: address })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Failed to update profile.');
    }

    if (data.customer) {
      localStorage.setItem('sattwikCustomer', JSON.stringify(data.customer));
      if (customerFirstName) customerFirstName.value = data.customer.firstName || '';
      if (customerLastName) customerLastName.value = data.customer.lastName || '';
      if (customerPhone) customerPhone.value = data.customer.phone || '';
      if (customerEmail) customerEmail.value = data.customer.email || '';
      if (customerArea) customerArea.value = data.customer.area || data.customer.deliveryArea || '';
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
    }, 1400);
  } catch (error) {
    customerProfileMessage.textContent = error.message || 'Could not update profile';
    customerProfileMessage.className = 'profile-message error';
    saveCustomerProfileBtn.disabled = false;
    saveCustomerProfileBtn.textContent = 'Save Changes';
  }
});

loginModalCancel?.addEventListener('click', hideLoginRequiredModal);
loginModalProceed?.addEventListener('click', () => {
  hideLoginRequiredModal();
  persistCart();
  const returnUrl = `${window.location.pathname}?checkout=1${window.location.hash || '#menu'}`;
  window.location.href = `/customer/login.html?return=${encodeURIComponent(returnUrl)}`;
});

function showOrderSuccessModal(data) {
  if (successOrderId) successOrderId.textContent = data.orderId || '—';
  if (successCustomerName) successCustomerName.textContent = data.customerName || '—';
  if (successTotalAmount) successTotalAmount.textContent = money(data.totalAmount || 0);
  if (successOrderItems) {
    successOrderItems.innerHTML = (data.items || []).map((it) => `<div>• ${it.productName} × ${it.quantity} (${money(it.subtotal || it.priceAtPurchase * it.quantity)})</div>`).join('');
  }
  if (successWhatsAppBtn && data.whatsappUrl) {
    successWhatsAppBtn.href = data.whatsappUrl;
  }
  if (orderSuccessModal) {
    orderSuccessModal.classList.remove('hidden');
    orderSuccessModal.setAttribute('aria-hidden', 'false');
  } else {
    alert(`Order placed successfully!\nOrder ID: ${data.orderId}\nTotal: ${money(data.totalAmount)}\nYour order has been received.`);
  }
}

function hideOrderSuccessModal() {
  if (orderSuccessModal) {
    orderSuccessModal.classList.add('hidden');
    orderSuccessModal.setAttribute('aria-hidden', 'true');
  }
}

orderSuccessClose?.addEventListener('click', hideOrderSuccessModal);

function persistCart() {
  localStorage.setItem('sattwikCart', JSON.stringify({
    items: Array.from(cart.values()),
    customRequest,
    pickupDate: pickupDateInput?.value || ''
  }));
}

function restoreCart() {
  try {
    const saved = JSON.parse(localStorage.getItem('sattwikCart') || '{}');
    (saved.items || []).forEach((item) => {
      // Temporarily restore all items, will filter after products are loaded
      cart.set(item.name, item);
    });
    customRequest = saved.customRequest || '';
    if (pickupDateInput) pickupDateInput.value = saved.pickupDate || '';
  } catch (error) {
    localStorage.removeItem('sattwikCart');
  }
}

restoreCart();

function getStoredCustomerRecord() {
  try {
    const raw = localStorage.getItem('sattwikCustomer');
    return raw ? JSON.parse(raw) : null;
  } catch (_e) {
    return null;
  }
}

function updateCustomerAuthUI() {
  customerToken = localStorage.getItem('sattwikCustomerToken') || '';
  const storedCustomer = getStoredCustomerRecord();
  const pendingPasswordChange = Boolean(customerToken && storedCustomer?.mustChangePassword);
  if (!customerProfileBtn && typeof document !== 'undefined') {
    customerProfileBtn = document.getElementById('customerProfileBtn');
  }
  if (customerToken && !pendingPasswordChange) {
    customerAccountLink?.classList.add('hidden');
    customerOrdersLink?.classList.remove('hidden');
    customerProfileBtn?.classList.remove('hidden');
    customerLogoutBtn?.classList.remove('hidden');
  } else {
    if (customerAccountLink) {
      customerAccountLink.href = pendingPasswordChange ? '/customer/login.html?forcePasswordChange=1' : '/customer/login.html';
    }
    customerAccountLink?.classList.remove('hidden');
    customerOrdersLink?.classList.add('hidden');
    customerProfileBtn?.classList.add('hidden');
    customerLogoutBtn?.classList.add('hidden');
  }
}

async function performCustomerLogout() {
  try {
    if (customerToken) {
      await fetch('/api/customer-auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerToken}` }
      });
    }
  } catch (err) {
    // Local logout completes regardless of network status
  }
  localStorage.removeItem('sattwikCustomerToken');
  localStorage.removeItem('sattwikCustomer');
  // NOTE: do NOT clear shopping cart
  updateCustomerAuthUI();
  window.location.href = '/';
}

customerLogoutBtn?.addEventListener('click', (event) => {
  event.preventDefault();
  performCustomerLogout();
});

updateCustomerAuthUI();

if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', () => updateCustomerAuthUI());
  window.addEventListener('storage', (event) => {
    if (event.key === 'sattwikCustomerToken' || event.key === 'sattwikCustomer') updateCustomerAuthUI();
  });
}

async function loadSignedInCustomer() {
  customerToken = localStorage.getItem('sattwikCustomerToken') || '';
  if (!customerToken) {
    updateCustomerAuthUI();
    return;
  }
  try {
    const response = await fetch('/api/customer-auth/me', { headers: { Authorization: `Bearer ${customerToken}` } });
    if (!response.ok) {
      localStorage.removeItem('sattwikCustomerToken');
      localStorage.removeItem('sattwikCustomer');
      updateCustomerAuthUI();
      return;
    }
    const data = await response.json();
    const customer = data.customer || {};
    localStorage.setItem('sattwikCustomer', JSON.stringify(customer));
    if (customer.mustChangePassword) {
      updateCustomerAuthUI();
      if (new URLSearchParams(window.location.search).get('checkout') === '1') {
        window.location.href = `/customer/login.html?forcePasswordChange=1&return=${encodeURIComponent(window.location.pathname + window.location.search)}`;
      }
      return;
    }
    if (customerFirstName) customerFirstName.value = customer.firstName || '';
    if (customerLastName) customerLastName.value = customer.lastName || '';
    if (customerPhone) customerPhone.value = customer.phone || '';
    if (customerEmail) customerEmail.value = customer.email || '';
    if (customerArea) customerArea.value = customer.area || '';
    updateCustomerAuthUI();
    updateSendState();
  } catch (error) {
    // Checkout remains usable
  }
}

loadSignedInCustomer();

const money = (value) => `$${Number(value || 0).toFixed(2)}`;

function openCart() {
  cartDrawer?.classList.add('open');
  cartBackdrop?.classList.add('open');
  cartDrawer?.setAttribute('aria-hidden', 'false');
  cartBackdrop?.setAttribute('aria-hidden', 'false');
  cartButton?.setAttribute('aria-expanded', 'true');
  document.body.classList.add('cart-open');
}

function closeCart() {
  cartDrawer?.classList.remove('open');
  cartBackdrop?.classList.remove('open');
  cartDrawer?.setAttribute('aria-hidden', 'true');
  cartBackdrop?.setAttribute('aria-hidden', 'true');
  cartButton?.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('cart-open');
}

function showToast(message) {
  if (!orderToast) return;
  orderToast.textContent = message;
  orderToast.classList.remove('hidden');
  clearTimeout(showToast.timeoutId);
  showToast.timeoutId = setTimeout(() => orderToast.classList.add('hidden'), 2800);
}

cartButton?.addEventListener('click', openCart);
cartClose?.addEventListener('click', closeCart);
cartBackdrop?.addEventListener('click', closeCart);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCart(); });

navToggle?.addEventListener('click', () => {
  const open = navLinks.classList.toggle('open');
  navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
});

document.querySelectorAll('.nav-links a').forEach((link) => link.addEventListener('click', () => {
  navLinks.classList.remove('open');
  navToggle?.setAttribute('aria-expanded', 'false');
}));

const menuTabs = document.querySelectorAll('[data-menu-tab]');
const menuPanels = document.querySelectorAll('[data-menu-panel]');

// Use event delegation on the menu-toggle so dynamically added tab buttons are
// handled automatically — no need to re-bind when new categories appear.
const menuToggleEl = document.querySelector('.menu-toggle');
if (menuToggleEl) {
  menuToggleEl.addEventListener('click', (e) => {
    const button = e.target.closest('[data-menu-tab]');
    if (!button) return;
    const target = button.dataset.menuTab;

    // Update all tab buttons (static + dynamic)
    document.querySelectorAll('[data-menu-tab]').forEach((tab) => {
      const active = tab === button;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    // Update all panels (static + dynamic)
    document.querySelectorAll('[data-menu-panel]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.menuPanel !== target);
    });
  });
}

function renderProductTiles(products) {
  // Clear all existing product grids
  const picklesGrid = document.getElementById('picklesGrid');
  const powdersGrid = document.getElementById('powdersGrid');
  const tiffinsGrid = document.getElementById('tiffinsGrid');
  const sweetsGrid = document.getElementById('sweetsGrid');
  const snacksGrid = document.getElementById('snacksGrid');
  const dynamicCategories = document.getElementById('dynamicCategories');
  
  if (picklesGrid) picklesGrid.innerHTML = '';
  if (powdersGrid) powdersGrid.innerHTML = '';
  if (tiffinsGrid) tiffinsGrid.innerHTML = '';
  if (sweetsGrid) sweetsGrid.innerHTML = '';
  if (snacksGrid) snacksGrid.innerHTML = '';
  if (dynamicCategories) dynamicCategories.innerHTML = '';

  // Remove existing dynamic panels and their corresponding tab buttons cleanly.
  // Any tab button inside .menu-toggle that doesn't match a known static key is dynamic.
  const STATIC_TABS = new Set(['pickles', 'powders', 'breakfast', 'sweets', 'snacks', 'custom']);
  const menuToggle = document.querySelector('.menu-toggle');
  if (menuToggle) {
    menuToggle.querySelectorAll('[data-menu-tab]').forEach((btn) => {
      if (!STATIC_TABS.has(btn.dataset.menuTab)) btn.remove();
    });
  }

  // Product-category aliases that share the existing Breakfast pickup panel.
  const breakfastCategoryAliases = new Set(['breakfast', 'tiffin', 'tiffins']);
  const productsByCategory = Object.create(null);
  const seenProducts = new Set();
  products.forEach((product) => {
    const productKey = String(product._id || product.name || '');
    if (productKey && seenProducts.has(productKey)) return;
    if (productKey) seenProducts.add(productKey);

    const rawCategory = String(product.category || '').trim();
    const category = breakfastCategoryAliases.has(rawCategory.toLowerCase()) ? 'Breakfast' : rawCategory;
    if (!productsByCategory[category]) {
      productsByCategory[category] = [];
    }
    productsByCategory[category].push(product);
  });

  // Map canonical product categories to the existing menu panels.
  const existingCategories = {
    'Pickles': { grid: picklesGrid, tab: 'pickles' },
    'Powders': { grid: powdersGrid, tab: 'powders' },
    'Breakfast': { grid: tiffinsGrid, tab: 'breakfast' },
    'Sweets': { grid: sweetsGrid, tab: 'sweets' },
    'Snacks': { grid: snacksGrid, tab: 'snacks' }
  };

  // Render products for each category
  Object.keys(productsByCategory).forEach((category) => {
    const categoryProducts = productsByCategory[category];
    const existing = existingCategories[category];
    
    if (existing && existing.grid) {
      // Render into the existing static grid — never sent to Pickles by mistake
      renderProductsToGrid(categoryProducts, existing.grid);
    } else {
      // Unknown category: create a completely separate section with its own tab
      createDynamicCategorySection(category, categoryProducts);
    }
  });
}

function renderProductsToGrid(products, gridElement) {
  if (!gridElement) return;

  products.forEach((product) => {
    const card = createProductCard(product);
    gridElement.appendChild(card);
  });
}

function createDynamicCategorySection(category, products) {
  const dynamicCategories = document.getElementById('dynamicCategories');
  if (!dynamicCategories) return;

  // Generate a safe, lowercase, hyphenated key for use as data-menu-tab/panel value and DOM ID.
  // Strips anything that isn't a letter, digit, or space, then replaces spaces with hyphens.
  const safeKey = category
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

  // Create panel — hidden by default so it only shows when its tab is clicked
  const section = document.createElement('div');
  section.className = 'menu-tab-panel hidden';
  section.dataset.menuPanel = safeKey;
  section.id = `${safeKey}Menu`;
  section.setAttribute('role', 'tabpanel');

  // Create category heading
  const heading = document.createElement('div');
  heading.className = 'menu-category-heading';
  heading.innerHTML = `
    <span class="pill">New</span>
    <h3>${category.toUpperCase()}</h3>
    <p>Fresh items prepared with care.</p>
  `;

  // Create product grid
  const grid = document.createElement('div');
  grid.className = 'product-grid';
  grid.id = `${safeKey}Grid`;

  // Render products into grid
  products.forEach((product) => {
    const card = createProductCard(product);
    grid.appendChild(card);
  });

  section.appendChild(heading);
  section.appendChild(grid);
  dynamicCategories.appendChild(section);

  // Create tab button — insert before the Custom Order button
  const menuToggle = document.querySelector('.menu-toggle');
  if (menuToggle) {
    const tabButton = document.createElement('button');
    tabButton.type = 'button';
    tabButton.setAttribute('role', 'tab');
    tabButton.setAttribute('aria-selected', 'false');
    tabButton.dataset.menuTab = safeKey;
    tabButton.textContent = category;
    // Clicking is handled by the delegated listener on .menu-toggle (set up above).

    const customButton = menuToggle.querySelector('[data-menu-tab="custom"]');
    if (customButton) {
      menuToggle.insertBefore(tabButton, customButton);
    } else {
      menuToggle.appendChild(tabButton);
    }
  }
}

function escapeProductHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PRODUCT_DESCRIPTION_MAX_CHARS = 100;

function renderProductDescriptionHtml(description) {
  if (!description || typeof description !== 'string' || !description.trim()) return '';
  const text = description.trim();
  if (text.length <= PRODUCT_DESCRIPTION_MAX_CHARS) {
    return `<p class="product-description">${escapeProductHtml(text)}</p>`;
  }
  const truncated = text.slice(0, PRODUCT_DESCRIPTION_MAX_CHARS).trim();
  return `<p class="product-description" data-full-text="${escapeProductHtml(text)}" data-truncated-text="${escapeProductHtml(truncated)}"><span class="desc-text">${escapeProductHtml(truncated)}</span> <button type="button" class="desc-toggle-btn" aria-expanded="false">...more</button></p>`;
}

function toggleProductDescription(toggleBtn) {
  if (!toggleBtn) return;
  const descContainer = toggleBtn.closest ? toggleBtn.closest('.product-description') : toggleBtn.parentElement;
  if (!descContainer) return;
  const descText = descContainer.querySelector ? descContainer.querySelector('.desc-text') : null;
  const fullText = (descContainer.dataset && descContainer.dataset.fullText) || (descContainer.getAttribute && descContainer.getAttribute('data-full-text')) || '';
  const truncatedText = (descContainer.dataset && descContainer.dataset.truncatedText) || (descContainer.getAttribute && descContainer.getAttribute('data-truncated-text')) || '';
  const isExpanded = toggleBtn.getAttribute('aria-expanded') === 'true';

  if (isExpanded) {
    if (descText) descText.textContent = truncatedText;
    toggleBtn.textContent = '...more';
    toggleBtn.setAttribute('aria-expanded', 'false');
  } else {
    if (descText) descText.textContent = fullText;
    toggleBtn.textContent = '...less';
    toggleBtn.setAttribute('aria-expanded', 'true');
  }
}

function initStaticProductDescriptions() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('.product-card .product-description').forEach((descEl) => {
    if (descEl.dataset?.fullText || descEl.getAttribute?.('data-full-text')) return;
    const fullText = (descEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (fullText.length > PRODUCT_DESCRIPTION_MAX_CHARS) {
      const truncated = fullText.slice(0, PRODUCT_DESCRIPTION_MAX_CHARS).trim();
      if (descEl.dataset) {
        descEl.dataset.fullText = fullText;
        descEl.dataset.truncatedText = truncated;
      } else if (descEl.setAttribute) {
        descEl.setAttribute('data-full-text', fullText);
        descEl.setAttribute('data-truncated-text', truncated);
      }
      descEl.innerHTML = `<span class="desc-text">${escapeProductHtml(truncated)}</span> <button type="button" class="desc-toggle-btn" aria-expanded="false">...more</button>`;
      const btn = descEl.querySelector('.desc-toggle-btn');
      if (btn) {
        btn.addEventListener('click', (e) => {
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          if (typeof e.preventDefault === 'function') e.preventDefault();
          toggleProductDescription(btn);
        });
      }
    }
  });
}

function createProductCard(product) {
  const card = document.createElement('article');
  card.className = 'product-card';
  card.dataset.productId = product._id;
  card.dataset.name = product.name;
  card.dataset.price = String(product.price);
  card.dataset.category = product.category;
  card.dataset.stock = String(product.stock || 0);

  const categorySlug = String(product.category || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (categorySlug) card.classList.add(`category-${categorySlug}`);

  const qty = cart.get(product.name)?.qty || 0;
  if (qty > 0) card.classList.add('selected');

  const isOutOfStock = (product.stock || 0) === 0;
  const stockDisplay = isOutOfStock ? 'Out of Stock' : 'In Stock';
  const stockClass = isOutOfStock ? 'out-of-stock' : 'in-stock';

  const isOrderable = !isOutOfStock;

  // Display description if available, otherwise omit
  const descriptionHtml = renderProductDescriptionHtml(product.description);

  card.innerHTML = `
    <div class="product-image-shell product-image-container">
      <img src="${product.image || 'assets/product-placeholder.svg'}" alt="${escapeProductHtml(product.name)}" />
    </div>
    <div class="product-info">
      <h4>${escapeProductHtml(product.name)}</h4>
      ${descriptionHtml}
      <div class="product-price-stock">
        <strong>${money(product.price)}</strong>
        <small class="stock-status ${stockClass}">${stockDisplay}</small>
      </div>
    </div>
    <div class="product-actions">
      ${isOrderable ? `
      <div class="qty-control">
        <button type="button" class="qty-minus" aria-label="Decrease ${escapeProductHtml(product.name)} quantity">−</button>
        <span class="qty-value">${qty}</span>
        <button type="button" class="qty-plus" aria-label="Increase ${escapeProductHtml(product.name)} quantity">+</button>
      </div>
      <span class="auto-cart-note">Updates cart automatically</span>
      ` : ''}
    </div>
  `;

  const toggleBtn = card.querySelector('.desc-toggle-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', (e) => {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.preventDefault === 'function') e.preventDefault();
      toggleProductDescription(toggleBtn);
    });
  }

  // Only add event listeners for orderable products
  if (isOrderable) {
    const minus = card.querySelector('.qty-minus');
    const plus = card.querySelector('.qty-plus');
    
    minus.addEventListener('click', () => {
      updateQty(product.name, Number(product.price), (cart.get(product.name)?.qty || 0) - 1, product.stock, 'product', null, null, null, null, product._id, false);
    });
    plus.addEventListener('click', () => {
      updateQty(product.name, Number(product.price), (cart.get(product.name)?.qty || 0) + 1, product.stock, 'product', null, null, null, null, product._id, false);
    });
  }
  
  return card;
}

function extractTiffinMeta(item) {
  let packageType = item.packageType;
  let size = item.size;
  
  if ((!packageType || !size) && item.name) {
    const match = item.name.match(/^(Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(\s*(Single|Couple|Family)\s*\)/i);
    if (match) {
      if (!packageType) {
        packageType = /^curry/i.test(match[1]) ? 'curry-only' : 'full';
      }
      if (!size) {
        size = match[2].toLowerCase();
      }
    }
  }
  return { packageType, size };
}

function getPlanCardCartQuantity(card) {
  if (!card) return 0;
  const cardDisplayName = card.dataset?.tiffinDisplayName || card.getAttribute?.('data-tiffin-display-name') || card.querySelector?.('.plan-top span')?.textContent?.trim() || '';
  const cardPlanId = card.dataset?.tiffinPlan || card.getAttribute?.('data-tiffin-plan') || '';
  const cardPlanRecordId = card.dataset?.tiffinPlanId || card.getAttribute?.('data-tiffin-plan-id') || '';
  const cardPkg = (card.dataset?.tiffinPackageType || card.getAttribute?.('data-tiffin-package-type') || '').toLowerCase();
  const cardSize = (card.dataset?.tiffinSize || card.getAttribute?.('data-tiffin-size') || '').toLowerCase();

  // 1. Direct lookup by cardDisplayName in cart
  if (cardDisplayName) {
    const item = cart.get(cardDisplayName);
    if (item && item.qty !== undefined) return Math.max(0, Number(item.qty) || 0);
  }

  // 2. Synthetic lookup for standard full / curry packages
  if (cardPkg && cardSize) {
    const sizeCap = cardSize.charAt(0).toUpperCase() + cardSize.slice(1);
    const synthetic = (cardPkg === 'curry-only' || cardPkg === 'curry')
      ? `Curry-Only Package (${sizeCap})`
      : `Full Meal Package (${sizeCap})`;
    const item = cart.get(synthetic);
    if (item && item.qty !== undefined) return Math.max(0, Number(item.qty) || 0);
  }

  // 3. Scan cart items for match
  for (const item of cart.values()) {
    if (!item) continue;
    if (cardDisplayName && (item.name === cardDisplayName || item.displayName === cardDisplayName)) {
      return Math.max(0, Number(item.qty) || 0);
    }
    if (cardPlanRecordId && item.planRecordId === cardPlanRecordId) {
      return Math.max(0, Number(item.qty) || 0);
    }
    if (cardPkg && cardSize && item.packageType && item.size) {
      const itPkg = String(item.packageType).toLowerCase();
      const itSize = String(item.size).toLowerCase();
      const pkgMatch = itPkg === cardPkg ||
        ((itPkg === 'curry' || itPkg === 'curry-only') && (cardPkg === 'curry' || cardPkg === 'curry-only'));
      if (pkgMatch && itSize === cardSize) {
        return Math.max(0, Number(item.qty) || 0);
      }
    }
    if (cardPlanId && item.size && (cardPlanId === `custom-${item.size}` || cardPlanId === `${item.packageType}-${item.size}`)) {
      return Math.max(0, Number(item.qty) || 0);
    }
  }

  return 0;
}
function syncTiffinPlanQuantity(packageType, size, quantity) {
  if (!packageType || !size) return;
  const directPkg = String(packageType).toLowerCase();
  const legacyPkg = directPkg === 'curry-only' ? 'curry' : (directPkg === 'curry' ? 'curry-only' : directPkg);
  const sizeLower = String(size).toLowerCase();
  
  const selectors = [
    `[data-tiffin-qty="${directPkg}-${sizeLower}"]`,
    `[data-tiffin-qty="${legacyPkg}-${sizeLower}"]`,
    `[data-tiffin-plan="${directPkg}-${sizeLower}"] [data-tiffin-qty]`,
    `[data-tiffin-plan="${legacyPkg}-${sizeLower}"] [data-tiffin-qty]`,
    `[data-tiffin-plan="${directPkg}-${sizeLower}"] .qty-value`,
    `[data-tiffin-plan="${legacyPkg}-${sizeLower}"] .qty-value`,
    `[data-tiffin-package-type="${directPkg}"][data-tiffin-size="${sizeLower}"] .qty-value`,
    `[data-tiffin-package-type="${legacyPkg}"][data-tiffin-size="${sizeLower}"] .qty-value`
  ];
  
  const elements = document.querySelectorAll(selectors.join(', '));
  elements.forEach((el) => {
    el.textContent = String(Math.max(0, quantity));
  });
}

function syncCatalogQuantity(item, quantity) {
  const safeQty = Math.max(0, Number(quantity) || 0);

  if (item.isDeliveryPlan || (item.category === 'tiffin' && !item.productId) || isDeliveryEligibleName(item.name)) {
    const { packageType, size } = extractTiffinMeta(item);
    if (packageType && size) {
      syncTiffinPlanQuantity(packageType, size, safeQty);
    }

    // Always synchronize all .plan-card elements against cart state
    document.querySelectorAll('.plan-card').forEach((card) => {
      const cardQty = getPlanCardCartQuantity(card);
      const value = card.querySelector('.qty-value');
      if (value) value.textContent = String(cardQty);
      card.classList.toggle('selected', cardQty > 0);
    });
    return;
  }

  document.querySelectorAll('.product-card').forEach((card) => {
    if (card.dataset.name !== item.name) return;
    const value = card.querySelector('.qty-value');
    if (value) value.textContent = String(safeQty);
    card.classList.toggle('selected', safeQty > 0);

    const plusButton = card.querySelector('.qty-plus');
    const product = productMap.get(item.name);
    if (plusButton && product) plusButton.disabled = safeQty >= (product.stock || 0);
  });
}

function updateQty(name, price, nextQty, maxStock = null, category = 'product', packageType = null, size = null, planRecordId = null, displayName = null, productId = null, isDeliveryPlan = null) {
  const safeQty = Math.max(0, Number(nextQty) || 0);
  
  if (!isOrderableItem(name) && safeQty > 0) {
    showToast('This product cannot be ordered right now.');
    return;
  }
  
  // Enforce stock limits for regular products
  if (maxStock !== null && safeQty > maxStock && category !== 'tiffin') {
    showToast(`Only ${maxStock} items available`);
    return;
  }
  
  if (safeQty === 0) {
    cart.delete(name);
  } else {
    const existing = cart.get(name);
    const resolvedPackageType = packageType !== null && packageType !== undefined ? packageType : (existing?.packageType ?? null);
    const resolvedSize = size !== null && size !== undefined ? size : (existing?.size ?? null);
    const resolvedPlanRecordId = planRecordId || existing?.planRecordId || null;
    const resolvedDisplayName = displayName || existing?.displayName || name;
    const resolvedProductId = productId || existing?.productId || productMap.get(name)?._id || null;
    const resolvedIsDeliveryPlan = isDeliveryPlan !== null && isDeliveryPlan !== undefined
      ? isDeliveryPlan
      : (existing?.isDeliveryPlan ?? (category === 'tiffin' || Boolean(resolvedPlanRecordId)));

    cart.set(name, {
      name,
      price,
      qty: safeQty,
      category,
      packageType: resolvedPackageType,
      size: resolvedSize,
      planRecordId: resolvedPlanRecordId,
      displayName: resolvedDisplayName,
      productId: resolvedProductId,
      isDeliveryPlan: resolvedIsDeliveryPlan
    });
  }

  syncCatalogQuantity({ name, category, packageType, size, planRecordId, displayName: displayName || name, productId, isDeliveryPlan }, safeQty);
  persistCart();
  renderCart();
}

function hasEnquiry() {
  return cart.size > 0 || Boolean(customRequest);
}

function customerDetailsValid() {
  const contactDetailsValid = [customerFirstName, customerLastName, customerPhone, customerEmail, customerArea]
    .every((field) => field && field.value.trim() && field.checkValidity());
  const pickupDateValid = Boolean(pickupDateInput?.value && pickupDateInput.checkValidity());
  return contactDetailsValid && pickupDateValid;
}

function updateSendState() {
  const hasItems = hasEnquiry();
  customerToken = localStorage.getItem('sattwikCustomerToken') || '';
  if (pickupDateField) pickupDateField.hidden = !hasItems;
  if (pickupDateInput) {
    pickupDateInput.required = hasItems;
    pickupDateInput.min = localDateKey();
  }
  
  if (sendCartWhatsApp) {
    sendCartWhatsApp.disabled = !hasItems;
    sendCartWhatsApp.textContent = 'Place Order';
  }
  
  if (!customerFormStatus) return;

  if (!hasItems) {
    customerFormStatus.textContent = 'Your cart is empty. Add a package to place an order.';
    customerFormStatus.classList.remove('ready');
  } else if (!customerToken) {
    customerFormStatus.textContent = 'Please log in to place your order.';
    customerFormStatus.classList.add('ready');
  } else if (!pickupDateInput?.value) {
    customerFormStatus.textContent = 'Please select a Pickup Date for your order.';
    customerFormStatus.classList.add('ready');
  } else if (!pickupDateInput.checkValidity()) {
    customerFormStatus.textContent = 'Pickup Date must be today or a future date.';
    customerFormStatus.classList.add('ready');
  } else if (!customerDetailsValid()) {
    customerFormStatus.textContent = 'Please complete your contact details below.';
    customerFormStatus.classList.add('ready');
  } else {
    customerFormStatus.textContent = 'Ready — click Place Order to submit your order.';
    customerFormStatus.classList.add('ready');
  }
}

function buildWhatsAppText() {
  const lines = ['Hi Sattwik Kitchen, I would like to send an order enquiry.', ''];
  lines.push('Customer details:', `First name: ${customerFirstName.value.trim()}`, `Last name: ${customerLastName.value.trim()}`, `Phone: ${customerPhone.value.trim()}`, `Email: ${customerEmail.value.trim()}`, `Area: ${customerArea.value.trim() || 'Not provided'}`, '');
  lines.push('Order requirement:');
  let subtotal = 0;
  cart.forEach((item) => {
    const lineTotal = Number(item.price) * Number(item.qty);
    subtotal += lineTotal;
    const fulfillment = getOrderItemFulfillment(item.name, item.category) === 'delivery' ? 'Delivery' : 'Pickup';
    lines.push(`• ${item.name} × ${item.qty} — ${money(lineTotal)} (${fulfillment})`);
  });
  if (customRequest) lines.push(`• Custom request: ${customRequest}`);
  lines.push('', `Estimated item subtotal: ${money(subtotal)}`);
  lines.push('Please confirm availability, final price, and delivery/pickup options.');
  return lines.join('\n');
}

function renderCart() {
  cartItems.innerHTML = '';
  let subtotal = 0;
  let count = 0;

  cart.forEach((item) => {
    if (!item || !isOrderableItem(item.name)) {
      cart.delete(item?.name || '');
      persistCart();
      return;
    }

    subtotal += Number(item.price) * Number(item.qty);
    count += Number(item.qty);

    const row = document.createElement('div');
    row.className = 'cart-item';
    const fulfillmentText = getOrderItemFulfillment(item.name, item.category) === 'delivery' ? 'Delivery eligible' : 'Pickup only';
    row.innerHTML = `
      <div class="cart-item-main">
        <strong>${item.name}</strong>
        <small>${money(item.price)} each • ${fulfillmentText}</small>
      </div>
      <div class="cart-item-price">${money(Number(item.price) * Number(item.qty))}</div>
      <div class="cart-item-stepper">
        <button type="button" aria-label="Decrease ${item.name}" data-product="${item.name}" data-delta="-1">−</button>
        <span>${item.qty}</span>
        <button type="button" aria-label="Increase ${item.name}" data-product="${item.name}" data-delta="1">+</button>
      </div>
      <button type="button" class="cart-item-remove" data-remove="${item.name}">Remove</button>
    `;
    cartItems.appendChild(row);
  });

  cartEmpty.classList.toggle('hidden', cart.size > 0 || Boolean(customRequest));
  const customAmt = customRequest ? Number(localStorage.getItem('sattwikCustomAmount') || 0) : 0;
  customCartNote.textContent = customRequest ? `Custom request: ${customRequest}${customAmt > 0 ? ` (${money(customAmt)})` : ''}` : '';
  customCartNote.classList.toggle('hidden', !customRequest);
  cartTotal.textContent = money(subtotal + customAmt);
  cartCount.textContent = String(count + (customRequest ? 1 : 0));
  cartButton?.classList.toggle('has-items', hasEnquiry());
  updateSendState();
  initializeTiffinPlanQuantities();
}

cartItems?.addEventListener('click', (event) => {
  const stepper = event.target.closest('[data-delta]');
  if (stepper) {
    const productName = stepper.dataset.product;
    const item = cart.get(productName);
    if (item) {
      // Get current stock from product map
      const product = productMap.get(productName);
      const maxStock = product ? (product.stock || 0) : null;
      updateQty(productName, item.price, Number(item.qty) + Number(stepper.dataset.delta), maxStock, item.category, item.packageType, item.size, item.planRecordId, item.displayName, item.productId, item.isDeliveryPlan);
    }
    return;
  }
  const removeButton = event.target.closest('[data-remove]');
  if (removeButton) {
    const productName = removeButton.dataset.remove;
    const item = cart.get(productName);
    cart.delete(productName);
    if (item) syncCatalogQuantity(item, 0);
    persistCart();
    renderCart();
  }
});

const productMap = new Map();
const fetchProducts = async () => {
  try {
    const response = await fetch('/api/products');
    if (!response.ok) throw new Error('Unable to load menu');
    const data = await response.json();
    const products = Array.isArray(data.products) ? data.products : [];
    products.forEach((product) => {
      productMap.set(product.name, product);
      if (product._id) productMap.set(String(product._id), product);
    });
    
    // Clean cart to remove non-orderable products after products are loaded
    cleanCartForTiffinOnly();
    
    // Initialize Tiffin Plan quantities after products are loaded
    initializeTiffinPlanQuantities();
    
    renderProductTiles(products);
  } catch (error) {
    const fallback = [
      { _id: '1', name: 'Tomato Pickle', category: 'Pickles', image: 'assets/product-placeholder.svg', price: 8.99 },
      { _id: '2', name: 'Mango Pickle', category: 'Pickles', image: 'https://res.cloudinary.com/spfurewl/image/upload/v1789330097/pickles.png', price: 9.99 },
      { _id: '3', name: 'Peanut Powder', category: 'Powders', image: 'assets/product-placeholder.svg', price: 6.99 },
      { _id: '4', name: 'Curry Leaf Powder', category: 'Powders', image: 'https://res.cloudinary.com/spfurewl/image/upload/v1789330130/powders.png', price: 11.99 }
    ];
    renderProductTiles(fallback);
    showToast('Menu loaded in offline fallback mode');
  }
};

function cleanCartForTiffinOnly() {
  let cleaned = false;
  cart.forEach((item, name) => {
    if (!isOrderableItem(name)) {
      cart.delete(name);
      cleaned = true;
    }
  });
  if (cleaned) {
    persistCart();
    renderCart();
  }
}

function initializeTiffinPlanQuantities() {
  const planCards = document.querySelectorAll('.plan-card');
  if (planCards.length > 0) {
    planCards.forEach((card) => {
      const qty = getPlanCardCartQuantity(card);
      const qtyValue = card.querySelector('.qty-value');
      if (qtyValue) qtyValue.textContent = String(qty);
      card.classList.toggle('selected', qty > 0);
    });
  } else {
    document.querySelectorAll('[data-tiffin-qty], .plan-card .qty-value').forEach((el) => {
      el.textContent = '0';
    });
  }

  cart.forEach((item) => {
    if ((item.isDeliveryPlan || (item.category === 'tiffin' && !item.productId)) && isDeliveryEligibleName(item.name)) {
      const { packageType, size } = extractTiffinMeta(item);
      if (packageType && size) {
        item.category = 'tiffin';
        item.packageType = packageType;
        item.size = size;
        syncTiffinPlanQuantity(packageType, size, item.qty);
      }
    }
  });
}

async function fetchPromotions() {
  const section = document.getElementById('promotionsSection');
  const container = document.getElementById('promotionsContainer');
  if (!section || !container) return;

  try {
    const response = await fetch('/api/promotions');
    if (!response.ok) throw new Error('Failed to load promotions');
    const data = await response.json();
    const promotions = Array.isArray(data.promotions) ? data.promotions : [];
    const activePromotions = promotions.filter((p) => p && p.isActive !== false);

    if (activePromotions.length === 0) {
      container.innerHTML = '';
      section.hidden = true;
      return;
    }

    renderPromotions(activePromotions);
    section.hidden = false;
  } catch (error) {
    console.warn('[promotions] Failed to load promotions:', error.message);
    container.innerHTML = '';
    section.hidden = true;
  }
}

function renderPromotions(promotions) {
  const container = document.getElementById('promotionsContainer');
  if (!container) return;

  container.innerHTML = promotions.map((p) => `
    <article class="promotion-banner" role="region" aria-label="${escapeProductHtml(p.title)}">
      <h3 class="promotion-title">${escapeProductHtml(p.title)}</h3>
      <p class="promotion-description">${escapeProductHtml(p.description)}</p>
    </article>
  `).join('');
}

async function fetchDeliveryPlans() {
  try {
    const response = await fetch('/api/delivery-plans/public');
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Failed to load delivery plans');
    renderDeliveryPlans(data.plans || []);
  } catch (error) {
    console.error('Failed to load delivery plans:', error);
    document.getElementById('plansContainer').innerHTML = '<p class="error">Could not load delivery plans. Please refresh the page.</p>';
  }
}

function renderDeliveryPlans(plans) {
  const container = document.getElementById('plansContainer');
  const toggle = document.getElementById('planToggle');
  
  if (!container || !toggle) return;
  
  if (!plans || plans.length === 0) {
    container.innerHTML = '<p>No delivery plans available at this time.</p>';
    return;
  }
  
  // Group plans by category in the exact order received from API (creation order)
  const categories = {};
  plans.forEach(plan => {
    if (!categories[plan.category]) {
      categories[plan.category] = [];
    }
    categories[plan.category].push(plan);
  });

  // Create category buttons - ensure Full Meal is first/default, then Curry-Only, then others alphabetically
  const categoryNames = Object.keys(categories);
  const sortedCategories = categoryNames.sort((a, b) => {
    const categoryOrder = { 'Full Meal': 0, 'Curry-Only': 1 };
    const orderA = categoryOrder[a] ?? 999;
    const orderB = categoryOrder[b] ?? 999;
    if (orderA !== orderB) return orderA - orderB;
    return a.localeCompare(b);
  });
  
  toggle.innerHTML = sortedCategories.map((cat, index) => {
    const displayName = cat === 'Full Meal' ? 'Full meal packages' : 
                         cat === 'Curry-Only' ? 'Only curries' : 
                         cat;
    return `<button class="${index === 0 ? 'active' : ''}" data-plan-category="${cat}">${displayName}</button>`;
  }).join('');

  // Create plan grids for each category, preserving exact creation order within each category
  container.innerHTML = sortedCategories.map((cat, index) => `
    <div class="plans-grid reveal ${index === 0 ? 'visible' : 'hidden'}" data-plan-grid="${cat}">
      ${categories[cat].map(plan => {
        const planId = `${plan.packageType || 'custom'}-${plan.size}`;
        const itemsList = renderPlanItems(plan);
        const isPopular = plan.category === 'Full Meal' && plan.size === 'couple';
        const isGreatForTwo = plan.category === 'Curry-Only' && plan.size === 'couple';
        const featuredClass = (isPopular || isGreatForTwo) ? 'featured' : '';
        const badge = isPopular ? '<div class="popular">POPULAR CHOICE</div>' : '';
        const greatForTwoLabel = isGreatForTwo ? '<div class="great-for-two">GREAT FOR TWO</div>' : '';
        const formattedPrice = String(plan.price != null ? plan.price : '').trim();
        const displayPrice = formattedPrice.startsWith('$') ? formattedPrice : `$${formattedPrice}`;
        const planDisplayName = (plan.displayName && String(plan.displayName).trim())
          ? String(plan.displayName).trim()
          : (plan.size ? (plan.size.charAt(0).toUpperCase() + plan.size.slice(1)) : 'Package');
        return `
          <article class="plan-card ${featuredClass}" data-tiffin-plan="${planId}" data-tiffin-plan-id="${plan._id}" data-tiffin-price="${plan.price}" data-tiffin-package-type="${plan.packageType || ''}" data-tiffin-size="${plan.size}" data-tiffin-display-name="${escapeProductHtml(planDisplayName)}">
            ${badge}
            ${greatForTwoLabel}
            <div class="plan-top"><span>${escapeProductHtml(planDisplayName)}</span><strong>${displayPrice}</strong></div>
            <p>${escapeProductHtml(plan.description || planDisplayName)}</p>
            <ul>${itemsList}</ul>
            <div class="plan-actions">
              <div class="qty-control">
                <button type="button" class="qty-minus" data-tiffin-action="decrease" data-tiffin-plan="${planId}">−</button>
                <span class="qty-value" data-tiffin-qty="${planId}">0</span>
                <button type="button" class="qty-plus" data-tiffin-action="increase" data-tiffin-plan="${planId}">+</button>
              </div>
              <button type="button" class="plan-choose-btn" data-tiffin-choose="${planId}">Choose Plan</button>
            </div>
          </article>
        `;
      }).join('')}
    </div>
  `).join('');
  
  // Add category toggle listeners
  toggle.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      toggle.querySelectorAll('button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const category = btn.dataset.planCategory;
      container.querySelectorAll('[data-plan-grid]').forEach(grid => {
        const isActive = grid.dataset.planGrid === category;
        grid.classList.toggle('hidden', !isActive);
        grid.classList.toggle('visible', isActive);
      });
      initializeTiffinPlanQuantities();
    });
  });

  // Add plan event listeners
  container.querySelectorAll('.plan-card').forEach(card => {
    const planId = card.dataset.tiffinPlan;
    const planRecordId = card.dataset.tiffinPlanId;
    const price = Number(card.dataset.tiffinPrice);
    const packageType = card.dataset.tiffinPackageType || null;
    const size = card.dataset.tiffinSize;
    const displayName = card.dataset.tiffinDisplayName || card.querySelector('.plan-top span')?.textContent || size;
    const planName = displayName;
    
    const minus = card.querySelector('.qty-minus');
    const plus = card.querySelector('.qty-plus');
    const choose = card.querySelector('.plan-choose-btn');
    
    minus.addEventListener('click', () => {
      const currentQty = getPlanCardCartQuantity(card);
      updateQty(planName, price, Math.max(0, currentQty - 1), null, 'tiffin', packageType, size, planRecordId, displayName);
    });
    
    plus.addEventListener('click', () => {
      const currentQty = getPlanCardCartQuantity(card);
      updateQty(planName, price, currentQty + 1, null, 'tiffin', packageType, size, planRecordId, displayName);
    });
    
    choose.addEventListener('click', () => {
      const currentQty = getPlanCardCartQuantity(card);
      updateQty(planName, price, currentQty + 1, null, 'tiffin', packageType, size, planRecordId, displayName);
    });
  });
  
  // Initialize quantities from cart
  initializeTiffinPlanQuantities();
}

function renderPlanItems(plan) {
  const items = [];
  
  // Map size to ounces
  const sizeToOz = { small: '8 oz', medium: '12 oz', large: '16 oz' };
  
  if (plan.items) {
    // Check for dynamicItems first (new structure)
    if (plan.items.dynamicItems && plan.items.dynamicItems.length > 0) {
      plan.items.dynamicItems.forEach(item => {
        // Convert quantity names to ounces if they match size names
        let quantity = item.quantity;
        if (sizeToOz[quantity]) {
          quantity = sizeToOz[quantity];
        }
        items.push(`${quantity} ${item.name}`);
      });
    } else {
      // Fallback to legacy fixed structure
      // Dal
      if (plan.items.dal) {
        items.push(`${sizeToOz[plan.items.dal]} dal`);
      }
      
      // Curry
      if (plan.items.curry) {
        items.push(`${sizeToOz[plan.items.curry]} curry`);
      }
      
      // Chapati (only for full meal)
      if (plan.packageType === 'full' && plan.items.chapati > 0) {
        items.push(`${plan.items.chapati} chapati`);
      }
      
      // Rice (only for full meal)
      if (plan.packageType === 'full' && plan.items.rice > 0) {
        items.push(`${plan.items.rice * 16} oz rice`);
      }
      
      // Curd (only for full meal)
      if (plan.packageType === 'full' && plan.items.curd) {
        items.push('Homemade curd');
      }
    }
  }
  
  // Add standard items for full meal packages only
  if (plan.packageType === 'full') {
    items.push('Sweet once a week');
    items.push('Friday special');
  }
  
  // For curry-only, add Monday–Friday service
  if (plan.packageType === 'curry-only') {
    items.push('Monday–Friday service');
  }
  
  return items.map(item => `<li>✓ ${item}</li>`).join('');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    fetchProducts();
    fetchDeliveryPlans();
    fetchPromotions();
  });
} else {
  fetchProducts();
  fetchDeliveryPlans();
  fetchPromotions();
}

customerDetailsForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  
  if (!hasEnquiry()) {
    showToast('Your cart is empty. Please add a package to order.');
    return;
  }

  customerToken = localStorage.getItem('sattwikCustomerToken') || '';
  const storedCustomer = getStoredCustomerRecord();
  if (!customerToken) {
    persistCart();
    showLoginRequiredModal('Please login to place your order.');
    return;
  }
  if (storedCustomer?.mustChangePassword) {
    persistCart();
    const returnUrl = `${window.location.pathname}?checkout=1${window.location.hash || '#menu'}`;
    window.location.href = `/customer/login.html?forcePasswordChange=1&return=${encodeURIComponent(returnUrl)}`;
    return;
  }

  if (!customerDetailsValid()) {
    customerDetailsForm.reportValidity?.();
    if (customerFormStatus) {
      customerFormStatus.textContent = !pickupDateInput?.value
        ? 'Please select a Pickup Date for your order.'
        : !pickupDateInput.checkValidity()
          ? 'Pickup Date must be today or a future date.'
          : 'Please complete all required fields before placing your order.';
      customerFormStatus.classList.add('ready');
    }
    return;
  }

  const cartItemsList = Array.from(cart.values());
  const hasNonOrderableItems = cartItemsList.some((item) => !item || !isOrderableItem(item.name));

  if (hasNonOrderableItems) {
    customerFormStatus.textContent = 'One or more cart items are invalid. Please remove them and try again.';
    customerFormStatus.classList.add('ready');
    showToast('One or more cart items are invalid.');
    return;
  }

  const customAmountVal = Number(localStorage.getItem('sattwikCustomAmount') || 0);
  const itemsSubtotal = cartItemsList.reduce((sum, it) => sum + (Number(it.price || 0) * Number(it.qty || 0)), 0);
  const calculatedTotal = Math.round((itemsSubtotal + (customRequest ? customAmountVal : 0)) * 100) / 100;

  const catalogProductItems = [];
  const subscriptionPlanItems = [];

  cartItemsList.forEach((item) => {
    const matchedProduct = (item.productId && productMap.get(String(item.productId))) || productMap.get(item.name);
    const isCatalogProduct = Boolean(matchedProduct) || (item.productId && !item.isDeliveryPlan && !item.planRecordId);

    if (isCatalogProduct) {
      catalogProductItems.push({
        productId: matchedProduct?._id || item.productId,
        productName: matchedProduct?.name || item.name,
        quantity: item.qty
      });
    } else {
      subscriptionPlanItems.push({
        planId: item.planRecordId || undefined,
        displayName: item.displayName || item.name,
        packageType: item.packageType || null,
        size: item.size || null,
        quantity: item.qty,
        price: item.price,
        fulfillment: getOrderItemFulfillment(item.name, item.category)
      });
    }
  });

  const payload = {
    customer: {
      firstName: customerFirstName.value.trim(),
      lastName: customerLastName.value.trim(),
      phone: customerPhone.value.trim(),
      email: customerEmail.value.trim(),
      area: customerArea.value.trim()
    },
    customRequest,
    customAmount: customAmountVal,
    totalAmount: calculatedTotal,
    items: catalogProductItems,
    tiffinPlans: subscriptionPlanItems,
    type: customRequest ? 'custom' : (subscriptionPlanItems.length > 0 ? 'tiffin' : 'product')
  };
  payload.pickupDate = pickupDateInput.value;

  if (sendCartWhatsApp) {
    sendCartWhatsApp.disabled = true;
    sendCartWhatsApp.textContent = 'Placing Order...';
  }

  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify(payload)
    });
    const data = await response.json();

    if (!response.ok) {
      if (response.status === 403 && data?.code === 'PASSWORD_CHANGE_REQUIRED') {
        persistCart();
        const returnUrl = `${window.location.pathname}?checkout=1${window.location.hash || '#menu'}`;
        window.location.href = `/customer/login.html?forcePasswordChange=1&return=${encodeURIComponent(returnUrl)}`;
        return;
      }
      if (response.status === 401) {
        localStorage.removeItem('sattwikCustomerToken');
        localStorage.removeItem('sattwikCustomer');
        updateCustomerAuthUI();
        showLoginRequiredModal('Your session has expired. Please login to place your order.');
        if (sendCartWhatsApp) {
          sendCartWhatsApp.disabled = false;
          sendCartWhatsApp.textContent = 'Place Order';
        }
        return;
      }
      throw new Error(data.message || 'Unable to place your order. Please try again.');
    }

    const order = data.order;
    const itemsText = cartItemsList.map((item) => `• ${item.name} × ${item.qty} — ${money(item.price * item.qty)} (${getOrderItemFulfillment(item.name, item.category) === 'delivery' ? 'Delivery' : 'Pickup'})`).join('\n');
    const whatsappText = `Hi Sattwik Kitchen, I have placed order ${order.orderId || 'SK-ORDER'}.\n\nCustomer: ${customerFirstName.value.trim()} ${customerLastName.value.trim()}\nPhone: ${customerPhone.value.trim()}\nEmail: ${customerEmail.value.trim()}\nArea: ${customerArea.value.trim() || 'Not provided'}\n\nItems:\n${itemsText}${customRequest ? `\n• Custom request: ${customRequest}` : ''}\n\nTotal: ${money(order.totalAmount || 0)}\nPlease confirm my order.`;
    const whatsappUrl = `https://wa.me/16725881282?text=${encodeURIComponent(whatsappText)}`;

    // Clear cart after successful database order creation
    cartItemsList.forEach((item) => syncCatalogQuantity(item, 0));
    cart.clear();
    customRequest = '';
    localStorage.removeItem('sattwikCustomAmount');
    localStorage.removeItem('sattwikCart');
    renderCart();

    // Show clear success popup with order details
    showOrderSuccessModal({
      orderId: order.orderId,
      totalAmount: order.totalAmount,
      customerName: `${customerFirstName.value.trim()} ${customerLastName.value.trim()}`,
      items: order.items || [],
      whatsappUrl
    });

    closeCart();

    // Only AFTER successful database creation, open WhatsApp
    try {
      window.open(whatsappUrl, '_blank', 'noopener');
    } catch (e) {
      console.warn('WhatsApp window open notice:', e);
    }
  } catch (error) {
    customerFormStatus.textContent = error.message || 'Unable to place your order. Please try again.';
    customerFormStatus.classList.add('ready');
    showToast(error.message || 'Unable to place your order. Please try again.');
  } finally {
    if (sendCartWhatsApp) {
      sendCartWhatsApp.disabled = !hasEnquiry();
      sendCartWhatsApp.textContent = 'Place Order';
    }
  }
});

[customerFirstName, customerLastName, customerPhone, customerEmail, customerArea].forEach((field) => {
  field?.addEventListener('input', updateSendState);
  field?.addEventListener('change', updateSendState);
});

pickupDateInput?.addEventListener('input', () => {
  persistCart();
  updateSendState();
});
pickupDateInput?.addEventListener('change', () => {
  persistCart();
  updateSendState();
});
document.getElementById('addCustomOrder')?.addEventListener('click', () => {
  const input = document.getElementById('customOrderText');
  const status = document.getElementById('customOrderStatus');
  const value = input.value.trim();
  if (!value) {
    status.textContent = 'Please add your custom order details first.';
    input.focus();
    return;
  }
  customRequest = value;
  const amount = customOrderAmount ? Number(customOrderAmount.value || 0) : 0;
  if (!Number.isFinite(amount) || amount < 0) {
    status.textContent = 'Enter a valid non-negative amount.';
    return;
  }
  localStorage.setItem('sattwikCustomAmount', String(amount));
  persistCart();
  status.textContent = 'Custom request added to your cart.';
  renderCart();
  openCart();
});

// Old hardcoded tiffin plan event listeners removed - now handled dynamically in renderDeliveryPlans()

document.getElementById('orderForm')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = document.getElementById('name').value.trim();
  const interest = document.getElementById('interest').value;
  const area = document.getElementById('area').value.trim();
  const details = document.getElementById('details').value.trim();
  const lines = [`Hi Sattwik Kitchen, my name is ${name}.`, `I'm interested in: ${interest}.`];
  if (area) lines.push(`My area: ${area}.`);
  if (details) lines.push(`Order details: ${details}`);
  lines.push('Please let me know the availability and price.');
  window.open(`https://wa.me/16725881282?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener');
});

document.getElementById('year').textContent = new Date().getFullYear();

const observer = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    }
  });
}, { threshold: 0.1 });
document.querySelectorAll('.reveal').forEach((element) => observer.observe(element));

renderCart();
loadSignedInCustomer();
if (new URLSearchParams(window.location.search).get('checkout') === '1') setTimeout(openCart, 0);

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', (event) => {
    const toggleBtn = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('.desc-toggle-btn')
      : null;
    if (!toggleBtn) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    toggleProductDescription(toggleBtn);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initStaticProductDescriptions);
  } else {
    initStaticProductDescriptions();
  }
}

/* Full-screen image viewer for catering photos */
let cateringImageViewerScrollY = 0;
let lastActiveElementBeforeViewer = null;

function ensureImageViewerElements() {
  if (typeof document === 'undefined') return { viewer: null, img: null, closeBtn: null };

  let viewer = document.getElementById('imageViewer');
  if (!viewer) {
    viewer = document.createElement('div');
    viewer.id = 'imageViewer';
    viewer.className = 'image-viewer';
    viewer.setAttribute('aria-hidden', 'true');
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');
    viewer.setAttribute('aria-label', 'Catering photo viewer');
    viewer.hidden = true;
    viewer.innerHTML = [
      '<button id="imageViewerClose" class="image-viewer-close" type="button" aria-label="Close image viewer">&times;</button>',
      '<div class="image-viewer-content">',
      '  <img id="imageViewerImg" class="image-viewer-img" src="" alt="Catering photo" />',
      '</div>'
    ].join('\n');
    document.body.appendChild(viewer);
  }
  return {
    viewer,
    img: viewer.querySelector('#imageViewerImg') || document.getElementById('imageViewerImg'),
    closeBtn: viewer.querySelector('#imageViewerClose') || document.getElementById('imageViewerClose')
  };
}

function openImageViewer(imgSrc, altText) {
  if (!imgSrc || typeof document === 'undefined') return;
  const { viewer, img, closeBtn } = ensureImageViewerElements();
  if (!viewer || !img) return;

  lastActiveElementBeforeViewer = document.activeElement;
  cateringImageViewerScrollY = (typeof window !== 'undefined' ? (window.pageYOffset || document.documentElement.scrollTop) : 0) || 0;

  img.src = imgSrc;
  img.alt = altText || 'Sattwik Kitchen catering photo';
  viewer.hidden = false;
  viewer.classList.add('open');
  viewer.setAttribute('aria-hidden', 'false');

  if (document.body) {
    document.body.style.overflow = 'hidden';
  }

  if (closeBtn && typeof closeBtn.focus === 'function') {
    setTimeout(() => {
      try { closeBtn.focus(); } catch (_) {}
    }, 50);
  }
}

function closeImageViewer() {
  if (typeof document === 'undefined') return;
  const viewer = document.getElementById('imageViewer');
  if (!viewer) return;

  const img = viewer.querySelector('#imageViewerImg') || document.getElementById('imageViewerImg');
  viewer.classList.remove('open');
  viewer.setAttribute('aria-hidden', 'true');
  viewer.hidden = true;
  if (img) img.src = '';

  if (document.body) {
    document.body.style.overflow = '';
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, cateringImageViewerScrollY);
  }

  if (lastActiveElementBeforeViewer && typeof lastActiveElementBeforeViewer.focus === 'function') {
    try { lastActiveElementBeforeViewer.focus(); } catch (_) {}
  }
}

let cateringViewerInitialized = false;
function initCateringImageViewer() {
  if (typeof document === 'undefined' || cateringViewerInitialized) return;
  cateringViewerInitialized = true;

  const { viewer, closeBtn } = ensureImageViewerElements();

  closeBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    closeImageViewer();
  });

  // Clicking backdrop / content area outside the image closes viewer
  viewer?.addEventListener('click', (event) => {
    if (event.target && (event.target.id === 'imageViewerImg' || (event.target.closest && event.target.closest('#imageViewerImg')))) {
      return; // Do not close if clicking the image itself
    }
    closeImageViewer();
  });

  // Escape key closes viewer
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const v = document.getElementById('imageViewer');
      if (v && (v.getAttribute('aria-hidden') === 'false' || v.classList.contains('open')) && !v.hidden) {
        closeImageViewer();
      }
    }
  });

  // Event delegation on document for all catering photos (static or dynamically loaded)
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target) return;

    // Ignore clicks inside the open viewer
    if (target.closest && target.closest('#imageViewer')) {
      return;
    }

    let cateringImg = null;
    if (target.tagName === 'IMG' && target.closest && target.closest('.catering, #catering')) {
      cateringImg = target;
    } else if (target.closest) {
      const container = target.closest('.catering-visual, .catering-panel, .catering, #catering');
      if (container) {
        cateringImg = target.tagName === 'IMG' ? target : container.querySelector('img');
      }
    }

    if (cateringImg && cateringImg.tagName === 'IMG') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      const src = cateringImg.currentSrc || cateringImg.getAttribute('src') || cateringImg.src;
      openImageViewer(src, cateringImg.alt);
    }
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCateringImageViewer);
  } else {
    initCateringImageViewer();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    updateCustomerAuthUI,
    openCustomerProfileModal,
    closeCustomerProfileModalDialog,
    cart,
    parseTiffinPlanId,
    extractTiffinMeta,
    getPlanCardCartQuantity,
    syncTiffinPlanQuantity,
    syncCatalogQuantity,
    updateQty,
    initializeTiffinPlanQuantities,
    renderDeliveryPlans,
    fetchPromotions,
    renderPromotions,
    renderProductDescriptionHtml,
    toggleProductDescription,
    initStaticProductDescriptions,
    createProductCard,
    PRODUCT_DESCRIPTION_MAX_CHARS,
    openImageViewer,
    closeImageViewer,
    ensureImageViewerElements,
    initCateringImageViewer
  };
}
