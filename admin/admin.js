const API_PREFIX = '/api';
let token = localStorage.getItem('sattwikToken') || '';
let state = { overview: null, orders: [], products: [], customers: [], custom: null, ordersFulfillment: 'delivery', ordersRequestId: 0, deliveryStatusFilter: [], pickupStatusFilter: [], promotions: [] };

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escHtml(value) {
  return escapeHtml(value);
}

const DELIVERY_STATUS_FILTERS = [
  { value: 'PENDING', label: 'Pending' },
  { value: 'ACCEPTED', label: 'Accepted' },
  { value: 'PACKED', label: 'Packed' },
  { value: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'BREAK', label: 'Break' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'CANCELLED', label: 'Cancelled' }
];

const PICKUP_STATUS_FILTERS = [
  { value: 'PENDING', label: 'Pending' },
  { value: 'ACCEPTED', label: 'Accepted' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'CANCELLED', label: 'Cancelled' }
];

function normalizeSelectedStatuses(value, allowedOptions = null) {
  const rawList = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(',') : []);
  const allowedSet = Array.isArray(allowedOptions)
    ? new Set(allowedOptions.map((opt) => String(opt.value || '').toUpperCase()).filter(Boolean))
    : null;
  const seen = new Set();
  const result = [];
  for (const entry of rawList) {
    const normalized = String(entry || '').trim().toUpperCase();
    if (!normalized) continue;
    if (allowedSet && !allowedSet.has(normalized)) continue;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function getActiveOrderStatuses(fulfillment = state.ordersFulfillment || 'delivery') {
  const isPickup = fulfillment === 'pickup';
  const options = isPickup ? PICKUP_STATUS_FILTERS : DELIVERY_STATUS_FILTERS;
  const raw = isPickup ? state.pickupStatusFilter : state.deliveryStatusFilter;
  return normalizeSelectedStatuses(raw, options);
}

function formatStatusFilterSummary(selectedValues, filterOptions) {
  const selected = normalizeSelectedStatuses(selectedValues, filterOptions);
  if (selected.length === 0) {
    return { text: 'All Statuses', title: 'All Statuses', hasSelection: false };
  }
  const labelMap = new Map(filterOptions.map((opt) => [opt.value, opt.label]));
  const selectedLabels = selected.map((val) => labelMap.get(val) || val);
  const fullTitle = selectedLabels.join(', ');
  if (selected.length === filterOptions.length) {
    return { text: `All Selected (${selected.length})`, title: fullTitle, hasSelection: true };
  }
  if (selected.length <= 2) {
    return { text: fullTitle, title: fullTitle, hasSelection: true };
  }
  return {
    text: `${selected.length} selected (${selectedLabels.slice(0, 2).join(', ')}…)`,
    title: fullTitle,
    hasSelection: true
  };
}

function closeStatusFilterPopover(fulfillment) {
  const menu = document.getElementById(`${fulfillment}StatusFilterMenu`);
  const toggle = document.getElementById(`${fulfillment}StatusFilterToggle`);
  if (menu) menu.hidden = true;
  if (toggle) toggle.setAttribute?.('aria-expanded', 'false');
}

function closeAllStatusFilterPopovers() {
  closeStatusFilterPopover('delivery');
  closeStatusFilterPopover('pickup');
}

function renderMultiSelectStatusControl(fulfillment, filterOptions) {
  const isPickup = fulfillment === 'pickup';
  const rawValue = isPickup ? state.pickupStatusFilter : state.deliveryStatusFilter;
  const selected = normalizeSelectedStatuses(rawValue, filterOptions);
  if (isPickup) {
    state.pickupStatusFilter = selected;
  } else {
    state.deliveryStatusFilter = selected;
  }

  const summaryEl = document.getElementById(`${fulfillment}StatusFilterSummary`);
  const toggleBtn = document.getElementById(`${fulfillment}StatusFilterToggle`);
  const optionsEl = document.getElementById(`${fulfillment}StatusFilterOptions`);
  const summary = formatStatusFilterSummary(selected, filterOptions);

  if (summaryEl) summaryEl.textContent = summary.text;
  if (toggleBtn) {
    toggleBtn.title = summary.title;
    toggleBtn.classList?.toggle('has-selection', summary.hasSelection);
  }
  if (optionsEl) {
    const selectedSet = new Set(selected);
    optionsEl.innerHTML = filterOptions.map((opt) => {
      const checked = selectedSet.has(opt.value);
      const inputId = `${fulfillment}StatusOpt_${opt.value}`;
      return `
        <label class="status-multiselect-option ${checked ? 'is-checked' : ''}" for="${inputId}">
          <input
            type="checkbox"
            id="${inputId}"
            class="status-filter-checkbox"
            data-fulfillment="${fulfillment}"
            value="${escHtml(opt.value)}"
            ${checked ? 'checked' : ''}
          />
          <span>${escHtml(opt.label)}</span>
        </label>
      `;
    }).join('');
  }
}

function renderOrdersStatusDropdown() {
  const isPickup = state.ordersFulfillment === 'pickup';
  const deliveryLabel = document.getElementById('deliveryStatusFilterLabel');
  const pickupLabel = document.getElementById('pickupStatusFilterLabel');

  if (deliveryLabel) deliveryLabel.hidden = isPickup;
  if (pickupLabel) pickupLabel.hidden = !isPickup;

  renderMultiSelectStatusControl('delivery', DELIVERY_STATUS_FILTERS);
  renderMultiSelectStatusControl('pickup', PICKUP_STATUS_FILTERS);
}
const renderOrdersStatusFilters = renderOrdersStatusDropdown;
// ==========================================
// PROMOTIONS MANAGEMENT
// ==========================================
let promotionPendingDeleteId = null;

async function loadPromotions() {
  try {
    const data = await api('/promotions/all');
    state.promotions = Array.isArray(data.promotions) ? data.promotions : [];
    renderPromotionsTable();
  } catch (error) {
    console.error('Failed to load promotions:', error);
    const container = document.getElementById('promotionsTable');
    if (container) {
      container.innerHTML = `<div class="empty-cell" style="padding: 20px; color: var(--rose);">Could not load promotions: ${escHtml(error.message || 'Server error')}</div>`;
    }
  }
}

function renderPromotionsTable() {
  const container = document.getElementById('promotionsTable');
  const countBadge = document.getElementById('promotionsCountBadge');
  if (!container) return;

  const promotions = state.promotions || [];
  if (countBadge) {
    countBadge.textContent = `${promotions.length} ${promotions.length === 1 ? 'promotion' : 'promotions'}`;
  }

  if (promotions.length === 0) {
    container.innerHTML = `<div class="empty-cell" style="padding: 32px 20px; text-align: center; color: var(--muted); font-size: 14px;">No promotions created yet. Use the form above to add your first active promotion.</div>`;
    return;
  }

  container.innerHTML = `
    <table>
      <thead>
        <tr>
          <th style="min-width: 180px;">Title</th>
          <th style="min-width: 280px;">Description</th>
          <th style="width: 120px;">Status</th>
          <th style="width: 140px;">Created</th>
          <th style="min-width: 220px;">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${promotions.map((p) => {
          const isActive = p.isActive !== false;
          const statusLabel = isActive ? 'Active' : 'Inactive';
          const statusClass = isActive ? 'active' : 'inactive';
          const toggleBtnText = isActive ? 'Deactivate' : 'Activate';
          const toggleBtnClass = isActive ? 'btn-secondary' : 'btn-primary';
          const createdStr = p.createdAt ? new Date(p.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
          return `
            <tr data-promotion-id="${p._id}">
              <td><strong style="color: var(--brown); font-size: 14px;">${escHtml(p.title)}</strong></td>
              <td class="promotion-desc-cell">${escHtml(p.description)}</td>
              <td><span class="badge ${statusClass}">${isActive ? '● Active' : '○ Inactive'}</span></td>
              <td><small class="muted">${createdStr}</small></td>
              <td>
                <div class="promotions-actions-cell">
                  <button type="button" class="btn btn-secondary edit-promotion-btn" data-id="${p._id}">Edit</button>
                  <button type="button" class="btn ${toggleBtnClass} toggle-promotion-btn" data-id="${p._id}" data-current-status="${isActive}">${toggleBtnText}</button>
                  <button type="button" class="btn btn-danger delete-promotion-btn" data-id="${p._id}" data-title="${escHtml(p.title)}">Delete</button>
                </div>
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;

  container.querySelectorAll('.edit-promotion-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const promo = state.promotions.find((p) => String(p._id) === String(id));
      if (promo) openPromotionEditModal(promo);
    });
  });

  container.querySelectorAll('.toggle-promotion-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const currentStatus = btn.dataset.currentStatus === 'true';
      await handleTogglePromotionStatus(id, !currentStatus, btn);
    });
  });

  container.querySelectorAll('.delete-promotion-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const promoTitle = btn.dataset.title || 'this promotion';
      openDeletePromotionModal(id, promoTitle);
    });
  });
}

function openPromotionEditModal(promo) {
  const modal = document.getElementById('promotionEditModal');
  if (!modal) return;
  document.getElementById('editPromotionId').value = promo._id;
  document.getElementById('editPromotionTitle').value = promo.title || '';
  document.getElementById('editPromotionDescription').value = promo.description || '';
  
  const titleErr = document.getElementById('editPromotionTitleError');
  const descErr = document.getElementById('editPromotionDescriptionError');
  const msg = document.getElementById('editPromotionMessage');
  if (titleErr) { titleErr.hidden = true; titleErr.textContent = ''; }
  if (descErr) { descErr.hidden = true; descErr.textContent = ''; }
  if (msg) { msg.textContent = ''; msg.className = 'form-message'; }
  
  modal.hidden = false;
  document.getElementById('editPromotionTitle')?.focus();
}

function closePromotionEditModal() {
  const modal = document.getElementById('promotionEditModal');
  if (modal) modal.hidden = true;
}

function openDeletePromotionModal(id, title) {
  promotionPendingDeleteId = id;
  const modal = document.getElementById('deletePromotionModal');
  const msg = document.getElementById('deletePromotionMessageText');
  if (msg) msg.textContent = `Are you sure you want to permanently delete "${title}"?`;
  if (modal) modal.hidden = false;
}

function closeDeletePromotionModal() {
  promotionPendingDeleteId = null;
  const modal = document.getElementById('deletePromotionModal');
  if (modal) modal.hidden = true;
}

async function handleCreatePromotion(event) {
  event.preventDefault();
  const titleInput = document.getElementById('promotionTitle');
  const descInput = document.getElementById('promotionDescription');
  const titleErr = document.getElementById('promotionTitleError');
  const descErr = document.getElementById('promotionDescriptionError');
  const messageEl = document.getElementById('createPromotionMessage');
  const saveBtn = document.getElementById('savePromotionBtn');

  if (titleErr) { titleErr.hidden = true; titleErr.textContent = ''; }
  if (descErr) { descErr.hidden = true; descErr.textContent = ''; }
  setMessage(messageEl, '');

  const title = (titleInput?.value || '').trim();
  const description = (descInput?.value || '').trim();

  let hasError = false;
  if (!title) {
    if (titleErr) { titleErr.textContent = 'Promotion title is required.'; titleErr.hidden = false; }
    hasError = true;
  }
  if (!description) {
    if (descErr) { descErr.textContent = 'Promotion description is required.'; descErr.hidden = false; }
    hasError = true;
  }

  if (hasError) return;

  try {
    if (saveBtn) saveBtn.disabled = true;
    setMessage(messageEl, 'Creating promotion...');
    await api('/promotions', {
      method: 'POST',
      body: JSON.stringify({ title, description })
    });
    setMessage(messageEl, 'Promotion created successfully! It is now active on the customer menu.', true);
    showAdminToast('Promotion created successfully');
    if (titleInput) titleInput.value = '';
    if (descInput) descInput.value = '';
    await loadPromotions();
    setTimeout(() => { setMessage(messageEl, ''); }, 4000);
  } catch (error) {
    console.error('Failed to create promotion:', error);
    setMessage(messageEl, error.message || 'Could not create promotion.');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleSavePromotionEdit(event) {
  event.preventDefault();
  const id = document.getElementById('editPromotionId')?.value;
  const titleInput = document.getElementById('editPromotionTitle');
  const descInput = document.getElementById('editPromotionDescription');
  const titleErr = document.getElementById('editPromotionTitleError');
  const descErr = document.getElementById('editPromotionDescriptionError');
  const messageEl = document.getElementById('editPromotionMessage');
  const saveBtn = document.getElementById('savePromotionEditBtn');

  if (titleErr) { titleErr.hidden = true; titleErr.textContent = ''; }
  if (descErr) { descErr.hidden = true; descErr.textContent = ''; }
  setMessage(messageEl, '');

  const title = (titleInput?.value || '').trim();
  const description = (descInput?.value || '').trim();

  let hasError = false;
  if (!title) {
    if (titleErr) { titleErr.textContent = 'Promotion title is required.'; titleErr.hidden = false; }
    hasError = true;
  }
  if (!description) {
    if (descErr) { descErr.textContent = 'Promotion description is required.'; descErr.hidden = false; }
    hasError = true;
  }

  if (hasError || !id) return;

  try {
    if (saveBtn) saveBtn.disabled = true;
    setMessage(messageEl, 'Saving changes...');
    await api(`/promotions/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ title, description })
    });
    showAdminToast('Promotion updated successfully');
    closePromotionEditModal();
    await loadPromotions();
  } catch (error) {
    console.error('Failed to update promotion:', error);
    setMessage(messageEl, error.message || 'Could not update promotion.');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleTogglePromotionStatus(id, newStatus, btn) {
  if (!id) return;
  try {
    if (btn) btn.disabled = true;
    await api(`/promotions/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: newStatus })
    });
    showAdminToast(`Promotion ${newStatus ? 'activated' : 'deactivated'} successfully`);
    await loadPromotions();
  } catch (error) {
    console.error('Failed to toggle promotion status:', error);
    alert(error.message || 'Could not update promotion status');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleConfirmDeletePromotion() {
  if (!promotionPendingDeleteId) return;
  const btn = document.getElementById('confirmDeletePromotionBtn');
  try {
    if (btn) btn.disabled = true;
    await api(`/promotions/${promotionPendingDeleteId}`, {
      method: 'DELETE'
    });
    showAdminToast('Promotion deleted successfully');
    closeDeletePromotionModal();
    await loadPromotions();
  } catch (error) {
    console.error('Failed to delete promotion:', error);
    alert(error.message || 'Could not delete promotion');
  } finally {
    if (btn) btn.disabled = false;
  }
}

let tiffinEditorOrder = null;
let tiffinEditorItems = [];
let tiffinEditorProducts = [];
let tiffinEditorCatalog = [];
let tiffinEditorAdditionalRows = [];
let tiffinEditorRowSeq = 0;

const loginForm = document.getElementById('loginForm');
const loginMessage = document.getElementById('loginMessage');
const adminName = document.getElementById('adminName');

const MIN_PASSWORD_LENGTH = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
 
function setMessage(element, text, isSuccess = false) {
  if (!element) return;
  element.textContent = text;
  element.classList.toggle('success', Boolean(isSuccess));
}

let adminDateSaveToastTimer;
function showAdminToast(message) {
  const toast = document.getElementById('adminDateSaveToast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(adminDateSaveToastTimer);
  adminDateSaveToastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
}

function showAdminDateSaveToast() {
  showAdminToast('Changes saved successfully.');
}

function getAuthHeaders() {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API_PREFIX}${path}`, {
    ...options,
    headers,
    credentials: 'include'
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text || 'Request failed' }; }
  if (!response.ok) {
    const err = new Error(data.message || 'Request failed');
    err.status = response.status;
    throw err;
  }
  return data;
}

async function loginAdmin(email, password) {
  const data = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  token = data.token;
  localStorage.setItem('sattwikToken', token);
  return data.admin;
}

function redirectToDashboard() {
  if (window.location.pathname.endsWith('/login.html')) {
    window.location.href = '/admin/dashboard.html';
  }
}

async function loadProfile() {
  try {
    const data = await api('/auth/me');
    adminName.textContent = data.admin?.name || 'Owner';
    if (window.io && !window.adminSocket) {
      window.adminSocket = io({ auth: { token } });
      window.adminSocket.on('order:updated', loadDashboardData);
    }
    document.documentElement.removeAttribute('data-admin-auth-pending');
    if (window.location.pathname.endsWith('/dashboard.html')) {
      loadDashboardData();
      loadAdmins();
      loadPromotions();
    }
    redirectToDashboard();
  } catch (error) {
    localStorage.removeItem('sattwikToken');
    token = '';
    if (window.location.pathname.endsWith('/dashboard.html')) {
      window.location.href = '/admin/login.html';
    }
  }
}

if (loginForm) {
  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value.trim();
    loginMessage.textContent = 'Signing in...';

    try {
      const admin = await loginAdmin(email, password);
      loginMessage.textContent = `Welcome ${admin.name || admin.email}`;
      window.location.href = '/admin/dashboard.html';
    } catch (error) {
      loginMessage.textContent = error.message || 'Login failed';
    }
  });
}

if (window.location.pathname.endsWith('/dashboard.html')) {
  loadProfile();

  const navButtons = document.querySelectorAll('.nav-item');
  const views = document.querySelectorAll('.view-panel');
  navButtons.forEach((button) => {
    button.addEventListener('click', () => {
      navButtons.forEach((btn) => btn.classList.toggle('active', btn === button));
      views.forEach((view) => view.classList.toggle('active', view.id === `${button.dataset.view}View`));
      if (button.dataset.view === 'promotions') {
        loadPromotions();
      }
    });
  });

  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (error) {
      console.warn(error.message || 'Logout failed');
    }
    localStorage.removeItem('sattwikToken');
    token = '';
    window.location.href = '/admin/login.html';
  });

  document.getElementById('refreshBtn')?.addEventListener('click', loadDashboardData);

  // Promotions form and modal listeners
  document.getElementById('createPromotionForm')?.addEventListener('submit', handleCreatePromotion);
  document.getElementById('promotionEditForm')?.addEventListener('submit', handleSavePromotionEdit);
  document.getElementById('promotionEditCloseBtn')?.addEventListener('click', closePromotionEditModal);
  document.getElementById('cancelPromotionEditBtn')?.addEventListener('click', closePromotionEditModal);
  document.getElementById('deletePromotionCloseBtn')?.addEventListener('click', closeDeletePromotionModal);
  document.getElementById('cancelDeletePromotionBtn')?.addEventListener('click', closeDeletePromotionModal);
  document.getElementById('confirmDeletePromotionBtn')?.addEventListener('click', handleConfirmDeletePromotion);
  document.getElementById('promotionEditModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'promotionEditModal') closePromotionEditModal();
  });
  document.getElementById('deletePromotionModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'deletePromotionModal') closeDeletePromotionModal();
  });
  document.querySelectorAll('[data-export]').forEach((button) => {
    button.addEventListener('click', () => exportData(button.dataset.export));
  });

  document.getElementById('statusFilter')?.addEventListener('change', loadDashboardData);
  document.getElementById('typeFilter')?.addEventListener('change', loadDashboardData);
  document.getElementById('fromDate')?.addEventListener('change', loadDashboardData);
  document.getElementById('toDate')?.addEventListener('change', loadDashboardData);
  document.getElementById('ordersCreatedDate')?.addEventListener('change', renderOrdersTable);
  document.getElementById('ordersSearch')?.addEventListener('input', scheduleOrdersSearch);

  ['delivery', 'pickup'].forEach((fulfillmentKey) => {
    const filterOptions = fulfillmentKey === 'pickup' ? PICKUP_STATUS_FILTERS : DELIVERY_STATUS_FILTERS;
    const toggleBtn = document.getElementById(`${fulfillmentKey}StatusFilterToggle`);
    const menuEl = document.getElementById(`${fulfillmentKey}StatusFilterMenu`);
    const optionsEl = document.getElementById(`${fulfillmentKey}StatusFilterOptions`);

    toggleBtn?.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!menuEl) return;
      const willOpen = Boolean(menuEl.hidden);
      closeAllStatusFilterPopovers();
      menuEl.hidden = !willOpen;
      toggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    optionsEl?.addEventListener('change', async (event) => {
      if (!event.target.matches('.status-filter-checkbox')) return;
      const checkedValues = [...optionsEl.querySelectorAll('.status-filter-checkbox:checked')]
        .map((cb) => cb.value);
      const normalized = normalizeSelectedStatuses(checkedValues, filterOptions);
      if (fulfillmentKey === 'pickup') {
        state.pickupStatusFilter = normalized;
      } else {
        state.deliveryStatusFilter = normalized;
      }
      renderOrdersStatusDropdown();
      await renderOrdersTable();
    });

    menuEl?.addEventListener('click', async (event) => {
      const actionBtn = event.target.closest('.status-multiselect-action-btn');
      if (!actionBtn) return;
      const action = actionBtn.dataset.statusAction;
      const nextValues = action === 'select-all' ? filterOptions.map((opt) => opt.value) : [];
      if (fulfillmentKey === 'pickup') {
        state.pickupStatusFilter = nextValues;
      } else {
        state.deliveryStatusFilter = nextValues;
      }
      renderOrdersStatusDropdown();
      await renderOrdersTable();
    });
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('.status-multiselect')) {
      closeAllStatusFilterPopovers();
    }
  });

  document.getElementById('ordersFilterReset')?.addEventListener('click', () => {
    const date = document.getElementById('ordersCreatedDate');
    const search = document.getElementById('ordersSearch');
    if (date) date.value = '';
    if (search) search.value = '';
    state.deliveryStatusFilter = [];
    state.pickupStatusFilter = [];
    closeAllStatusFilterPopovers();
    renderOrdersStatusDropdown();
    renderOrdersTable();
  });
  document.getElementById('pickupProductSearch')?.addEventListener('input', () => {
    renderFilteredProductsTable();
  });
  document.getElementById('pickupProductSearch')?.addEventListener('search', () => {
    renderFilteredProductsTable();
  });
  document.getElementById('pickupSearchReset')?.addEventListener('click', () => {
    const search = document.getElementById('pickupProductSearch');
    if (search) search.value = '';
    renderFilteredProductsTable();
  });
  document.querySelectorAll('[data-fulfillment-tab]').forEach((button) => button.addEventListener('click', async () => {
    state.ordersFulfillment = button.dataset.fulfillmentTab;
    document.querySelectorAll('[data-fulfillment-tab]').forEach((tab) => {
      const active = tab === button;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const dateLabel = document.getElementById('ordersDateLabel');
    if (dateLabel) dateLabel.textContent = state.ordersFulfillment === 'delivery' ? 'Delivery start date' : 'Pickup date';
    // Show/hide the appropriate Add Order button
    const deliveryBtn = document.getElementById('addDeliveryOrderBtn');
    const pickupBtn = document.getElementById('addPickupOrderBtn');
    if (deliveryBtn) deliveryBtn.hidden = state.ordersFulfillment !== 'delivery';
    if (pickupBtn) pickupBtn.hidden = state.ordersFulfillment !== 'pickup';
    closeAllStatusFilterPopovers();
    renderOrdersStatusDropdown();
    await renderOrdersTable();
  }));
  const dateLabel = document.getElementById('ordersDateLabel');
  if (dateLabel) dateLabel.textContent = state.ordersFulfillment === 'delivery' ? 'Delivery start date' : 'Pickup date';
  // Initialise button visibility to match initial tab (delivery)
  const deliveryBtnInit = document.getElementById('addDeliveryOrderBtn');
  const pickupBtnInit = document.getElementById('addPickupOrderBtn');
  if (deliveryBtnInit) deliveryBtnInit.hidden = state.ordersFulfillment !== 'delivery';
  if (pickupBtnInit) pickupBtnInit.hidden = state.ordersFulfillment !== 'pickup';
  renderOrdersStatusDropdown();

}

function getLocalDateString(date = new Date()) {
  const value = new Date(date);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Vancouver',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric'
  });
  const parts = formatter.formatToParts(value);
  const year = parts.find(p => p.type === 'year')?.value;
  const month = parts.find(p => p.type === 'month')?.value;
  const day = parts.find(p => p.type === 'day')?.value;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function currency(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0));
}

function pickupStatusForOrder(order, items) {
  const pickupStatuses = items.filter((item) => item.fulfillment === 'pickup').map((item) => String(item.deliveryStatus || 'PENDING').toUpperCase());
  const rawStatus = pickupStatuses.includes('DELIVERED')
    ? 'DELIVERED'
    : pickupStatuses.includes('CANCELLED')
      ? 'CANCELLED'
      : pickupStatuses[0] || (order.fulfillment === 'pickup' ? String(order.status || 'PENDING').toUpperCase() : 'PENDING');
  if (rawStatus === 'CANCELLED') return 'CANCELLED';
  if (rawStatus === 'DELIVERED') return 'DELIVERED';
  if (rawStatus === 'OUT_FOR_DELIVERY') return rawStatus;
  if (['ACCEPTED', 'CONFIRMED', 'PREPARING', 'READY'].includes(rawStatus)) return 'ACCEPTED';
  return 'PENDING';
}

function pickupStatusLabel(status) {
  return ({ PENDING: 'Pending', ACCEPTED: 'Accepted', OUT_FOR_DELIVERY: 'Out for Delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' })[status] || status;
}

function deliveryStatusLabel(status) {
  return ({
    PENDING: 'Pending',
    ACCEPTED: 'Accepted',
    PACKED: 'Packed',
    OUT_FOR_DELIVERY: 'Out for Delivery',
    DELIVERED: 'Delivered',
    CANCELLED: 'Cancelled',
    EXPIRED: 'Expired',
    BREAK: 'Break'
  })[status] || status;
}

function formatBreakDateDisplay(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return dateStr;
}

function isOrderOnBreakFrontend(order, now = new Date()) {
  if (!order) return false;
  const status = String(order.status || '').toUpperCase();
  if (order.breakStartDate && order.breakEndDate) {
    const today = toDateOnly(now);
    const start = toDateOnly(order.breakStartDate);
    const end = toDateOnly(order.breakEndDate);
    if (today && start && end) {
      return today >= start && today <= end;
    }
  }
  return status === 'BREAK';
}

/**
 * Renders the read-only customer feedback cell for the admin orders table.
 * Shows a short preview (≤120 chars) with a tooltip containing the full text.
 * Returns '—' when no feedback has been submitted.
 */
function getOrderComments(order, componentType) {
  if (!order) return [];
  const rawComments = Array.isArray(order.comments) ? order.comments : [];
  const comments = rawComments.filter((c) => !componentType || c.fulfillment === componentType).map((c) => ({ ...c }));

  // Check legacy customerFeedback
  const fb = order.customerFeedback || {};
  const legacyText = typeof fb === 'object' ? (fb[componentType] || '') : '';
  if (legacyText && legacyText.trim()) {
    const trimmed = legacyText.trim();
    const alreadyPresent = comments.some(
      (c) => c.fulfillment === componentType && c.authorType === 'customer' && String(c.text || '').trim() === trimmed
    );
    if (!alreadyPresent) {
      comments.unshift({
        _id: 'legacy-fb-' + (order._id || '0') + '-' + componentType,
        orderId: order._id,
        fulfillment: componentType,
        authorType: 'customer',
        authorName: (order.customer && [order.customer.firstName, order.customer.lastName].filter(Boolean).join(' ')) || 'Customer',
        text: trimmed,
        createdAt: order.updatedAt || order.createdAt || new Date().toISOString()
      });
    }
  }

  comments.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  return comments;
}

/**
 * Renders the compact comments / feedback cell for the admin orders table.
 * Shows a short single-line preview with an em-dash if empty, or truncated text
 * with a blue "More" link if the comment exceeds available space or has multiple comments.
 */
function renderAdminFeedbackCell(order, componentType) {
  const comments = getOrderComments(order, componentType);
  if (!comments.length) {
    return `<div class="admin-comments-cell"><span class="admin-feedback-empty">—</span> <button type="button" class="open-comments-btn" data-order-id="${escHtml(order._id)}" data-component-type="${escHtml(componentType)}" title="Add comment">Add</button></div>`;
  }

  const latest = comments[comments.length - 1];
  const count = comments.length;
  const author = latest.authorType === 'admin' ? 'Admin' : 'Customer';
  const fullText = latest.text || '';
  const previewClean = fullText.replace(/\s+/g, ' ').trim();
  const isLong = previewClean.length > 50 || fullText.includes('\n') || count > 1;
  const truncated = previewClean.length > 45 ? `${previewClean.slice(0, 42)}…` : previewClean;

  return `
    <div class="admin-comments-cell">
      <span class="admin-feedback-preview" title="${escHtml(fullText)}" data-order-id="${escHtml(order._id)}" data-component-type="${escHtml(componentType)}"><strong>${escHtml(author)}:</strong> ${escHtml(truncated)}</span>
      ${isLong || count > 1 ? `<a href="#" class="comment-more-link" data-order-id="${escHtml(order._id)}" data-component-type="${escHtml(componentType)}" role="button">More</a>` : ''}
      ${count > 1 ? `<span class="comment-count-pill" title="${count} comments">(${count})</span>` : ''}
    </div>
  `;
}

function renderDeliveryStatusOptions(status, includeCancelled = false, canCancel = true) {
  const values = ['PENDING', 'ACCEPTED', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXPIRED', 'BREAK'];
  if (includeCancelled) values.push('CANCELLED');
  return values.map((value) => `<option value="${value}" ${status === value ? 'selected' : ''} ${value === 'CANCELLED' && (!canCancel || ['DELIVERED', 'CANCELLED', 'EXPIRED'].includes(status)) ? 'disabled' : ''}>${deliveryStatusLabel(value)}</option>`).join('');
}

function renderPickupStatusControl(orderId, status, canCancel = true) {
  const values = ['PENDING', 'ACCEPTED', 'DELIVERED', 'CANCELLED'];
  if (!values.includes(status)) values.unshift(status);
  const options = values
    .map((value) => `<option value="${value}" ${value === status ? 'selected' : ''} ${value === 'CANCELLED' && (!canCancel || ['DELIVERED', 'CANCELLED'].includes(status)) ? 'disabled' : ''}>${pickupStatusLabel(value)}</option>`)
    .join('');
  const disabled = ['DELIVERED', 'CANCELLED'].includes(status) ? 'disabled' : '';
  return `<select class="pickup-status-select" data-order-id="${orderId}" data-current-status="${status}" ${disabled}>${options}</select>`;
}

function dateLabel(date) {
  const d = new Date(date);
  if (Number.isNaN(d.valueOf())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Vancouver' });
}

function pickupDateLabel(value) {
  if (!value) return '—';
  const dateKey = typeof value === 'string' ? value.slice(0, 10) : getLocalDateString(value);
  const date = new Date(`${dateKey}T12:00:00`);
  return Number.isNaN(date.valueOf()) ? '—' : dateLabel(date);
}

function toDateOnly(dateValue) {
  let dateKey;
  if (typeof dateValue === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(dateValue);
    dateKey = match?.[1] || null;
  } else {
    const value = new Date(dateValue);
    if (!Number.isNaN(value.getTime())) {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Vancouver',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric'
      });
      const parts = formatter.formatToParts(value);
      const year = parts.find(p => p.type === 'year')?.value;
      const month = parts.find(p => p.type === 'month')?.value;
      const day = parts.find(p => p.type === 'day')?.value;
      dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  if (!dateKey) return null;
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function getDateInputValue(dateValue) {
  const value = new Date(dateValue);
  if (typeof dateValue === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(dateValue);
    if (match) return toDateOnly(dateValue) ? match[1] : '';
  }
  if (Number.isNaN(value.getTime())) return '';
  return getLocalDateString(value);
}

function getTiffinRowState(startDate, endDate, order = null, now = new Date()) {
  if (order && isOrderOnBreakFrontend(order, now)) return 'order-row-break';

  const orderStatus = String(order?.status || '').toUpperCase();
  if (orderStatus === 'EXPIRED') return 'row-expired';
  if (orderStatus === 'CANCELLED') return '';

  const finalEnd = toDateOnly(endDate);
  const today = toDateOnly(now);
  if (!finalEnd || !today) return '';

  const diffDays = Math.round((finalEnd.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

  // Two days before End Date & End Date itself: Yellow (#fef3c7 / warning)
  // E.g. End Date 2026-11-24:
  // 2026-11-22 -> diffDays = 2 (Yellow)
  // 2026-11-23 -> diffDays = 1 (Yellow)
  // 2026-11-24 -> diffDays = 0 (Yellow)
  if (diffDays >= 0 && diffDays <= 2) {
    return 'row-warning';
  }

  // If past End Date:
  if (diffDays < 0) {
    return 'row-expired';
  }

  return '';
}

function parseFilters() {
  const params = new URLSearchParams();
  const status = document.getElementById('statusFilter')?.value ?? '';
  const type = document.getElementById('typeFilter')?.value ?? '';
  const from = document.getElementById('fromDate')?.value ?? '';
  const to = document.getElementById('toDate')?.value ?? '';
  if (status) params.set('status', status);
  if (type) params.set('type', type);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
}

let ordersSearchTimer;
function scheduleOrdersSearch() {
  clearTimeout(ordersSearchTimer);
  ordersSearchTimer = setTimeout(renderOrdersTable, 250);
}

async function loadDashboardData() {
  try {
    const params = parseFilters();
    const [overview, revenue, products, categories, customers, orderStatus, custom] = await Promise.all([
      api(`/analytics/overview?${params.toString()}`),
      api(`/analytics/revenue?group=day&${params.toString()}`),
      api(`/analytics/products?${params.toString()}`),
      api(`/analytics/categories?${params.toString()}`),
      api(`/analytics/customers?${params.toString()}`),
      api(`/analytics/order-status?${params.toString()}`),
      api(`/analytics/custom?${params.toString()}`)
    ]);

    state.overview = overview;
    renderStats(overview);
    renderRevenueChart(revenue);
    renderStatusChart(orderStatus);
    renderTopProducts(products);
    renderCustomerInsights(customers);
    renderCustomTable(custom);
    await renderOrdersTable();
    renderProductsTable();
    await renderCustomersTable();
    await renderDeliveryMembersTable();
    renderExports();
    await loadTiffinPreparation();
  } catch (error) {
    console.error(error);
  }
}

async function loadTiffinPreparation(dateString = state.tiffinPreparationDate || getLocalDateString(new Date())) {
  state.tiffinPreparationDate = dateString;
  const datePicker = document.getElementById('prepDatePicker');
  const dateLabelEl = document.getElementById('prepDateLabel');
  const statusMessage = document.getElementById('prepStatusMessage');
  const content = document.getElementById('tiffinPreparationContent');
  if (!datePicker || !dateLabelEl || !content) return;

  datePicker.value = dateString;
  const [y, m, d] = dateString.split('-').map(Number);
  const vancouverNoon = new Date(Date.UTC(y, m - 1, d, 20, 0, 0));
  dateLabelEl.textContent = vancouverNoon.toLocaleDateString('en-US', {
    timeZone: 'America/Vancouver',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  });

  try {
    const data = await api(`/analytics/tiffin-preparation?date=${encodeURIComponent(dateString)}`, { cache: 'no-store' });
    if (data.dateLabel) {
      dateLabelEl.textContent = data.dateLabel;
    }
    const totals = data.totals || {};
    const counts = data.activePlanCounts || { full: { single: 0, couple: 0, family: 0 }, 'curry-only': { single: 0, couple: 0, family: 0 } };
    const selectedMenu = data.selectedMenu || { dalOption: 'Not selected', curryOption: 'Not selected' };
    const menu = data.menu || null;

    statusMessage.textContent = data.message || '';

    if (!data.serviceExists) {
      content.innerHTML = `
        <div class="prep-empty-state">
          <strong>${escHtml(data.message || 'No tiffin service on this day.')}</strong>
        </div>
      `;
      return;
    }

    const dailyItemRows = [
      { item: 'Dal', quantity: 'Small', count: totals.smallDal || 0 },
      { item: 'Dal', quantity: 'Medium', count: totals.mediumDal || 0 },
      { item: 'Dal', quantity: 'Large', count: totals.largeDal || 0 },
      { item: 'Curries', quantity: 'Small', count: totals.smallCurries || 0 },
      { item: 'Curries', quantity: 'Medium', count: totals.mediumCurries || 0 },
      { item: 'Curries', quantity: 'Large', count: totals.largeCurries || 0 },
      { item: 'Curd', quantity: 'Small', count: totals.smallCurd || 0 },
      { item: 'Curd', quantity: 'Big', count: totals.bigCurd || 0 },
      { item: 'Rice', quantity: '—', count: totals.riceBoxes || 0 },
      { item: 'Chapathi', quantity: '—', count: totals.chapathiCount || 0 },
      ...(totals.otherItems || []).map((item) => ({ item: item.item, quantity: '—', count: item.count }))
    ];

    const menuRows = menu ? [
      `<li><strong>Dal:</strong> ${menu.dalOptions?.join(' / ') || 'Not available'}</li>`,
      `<li><strong>Curry:</strong> ${menu.curryOptions?.join(' / ') || 'Not available'}</li>`,
      `<li><strong>Rice:</strong> ${menu.rice?.join(' / ') || 'Not available'}</li>`,
      `<li><strong>Chapati:</strong> ${menu.chapati?.join(' / ') || 'Not available'}</li>`,
      `<li><strong>Curd:</strong> ${menu.curd?.join(' / ') || 'Not available'}</li>`
    ] : [
      `<li><em>Menu is unavailable for this service day.</em></li>`
    ];

    const menuControls = menu ? `
      <div class="prep-capture-controls">
        <label>
          <span>Dal</span>
          <select id="prepDalOptionSelect">
            <option value="Not selected" ${selectedMenu.dalOption === 'Not selected' ? 'selected' : ''}>Not selected</option>
            ${(menu.dalOptions || []).map((option) => `<option value="${option}" ${selectedMenu.dalOption === option ? 'selected' : ''}>${option}</option>`).join('')}
          </select>
        </label>
        <label>
          <span>Curry</span>
          <select id="prepCurryOptionSelect">
            <option value="Not selected" ${selectedMenu.curryOption === 'Not selected' ? 'selected' : ''}>Not selected</option>
            ${(menu.curryOptions || []).map((option) => `<option value="${option}" ${selectedMenu.curryOption === option ? 'selected' : ''}>${option}</option>`).join('')}
          </select>
        </label>
      </div>
    ` : '';

    content.innerHTML = `
      <div class="tiffin-prep-grid">
        <div class="panel card prep-card">
          <div class="panel-head"><h3>Today’s Menu</h3></div>
          <ul class="prep-menu-list">${menuRows.join('')}</ul>
          ${menuControls}
        </div>

        <div class="panel card prep-card">
          <div class="panel-head"><h3>Active Tiffin Plans</h3></div>
          <div class="active-plan-group">
            <h4>Full Meal</h4>
            <p>Single: ${counts.full.single || 0}</p>
            <p>Couple: ${counts.full.couple || 0}</p>
            <p>Family: ${counts.full.family || 0}</p>
          </div>
          <div class="active-plan-group">
            <h4>Curry-Only</h4>
            <p>Single: ${counts['curry-only'].single || 0}</p>
            <p>Couple: ${counts['curry-only'].couple || 0}</p>
            <p>Family: ${counts['curry-only'].family || 0}</p>
          </div>
        </div>
      </div>

      <div class="panel card prep-card">
        <div class="panel-head"><h3>Daily Items</h3></div>
        <div class="prep-table-wrap">
          <table class="prep-items-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Quantity</th>
                <th>Count</th>
              </tr>
            </thead>
            <tbody>
              ${dailyItemRows.map((row) => `
                <tr>
                  <td>${escHtml(row.item)}</td>
                  <td>${row.quantity}</td>
                  <td>${row.count}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('prepDalOptionSelect')?.addEventListener('change', async (event) => {
      try {
        const dalValue = event.target.value || 'Not selected';
        const curryValue = document.getElementById('prepCurryOptionSelect')?.value || 'Not selected';
        await api('/analytics/tiffin-preparation/menu', {
          method: 'PUT',
          body: JSON.stringify({ date: dateString, dalOption: dalValue, curryOption: curryValue })
        });
        statusMessage.textContent = 'Menu choice saved.';
      } catch (error) {
        statusMessage.textContent = error.message || 'Could not save menu selection.';
      }
    });

    document.getElementById('prepCurryOptionSelect')?.addEventListener('change', async (event) => {
      try {
        const curryValue = event.target.value || 'Not selected';
        const dalValue = document.getElementById('prepDalOptionSelect')?.value || 'Not selected';
        await api('/analytics/tiffin-preparation/menu', {
          method: 'PUT',
          body: JSON.stringify({ date: dateString, dalOption: dalValue, curryOption: curryValue })
        });
        statusMessage.textContent = 'Menu choice saved.';
      } catch (error) {
        statusMessage.textContent = error.message || 'Could not save menu selection.';
      }
    });
  } catch (error) {
    statusMessage.textContent = error.message || 'Could not load tiffin preparation data.';
    content.innerHTML = '<div class="prep-empty-state"><strong>Could not load data.</strong></div>';
  }
}

function shiftDateKey(dateKey, deltaDays) {
  const [y, m, d] = String(dateKey).slice(0, 10).split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return utc.toISOString().slice(0, 10);
}

function bindTiffinPreparationControls() {
  const prevDayBtn = document.getElementById('prepPrevDay');
  if (prevDayBtn) {
    prevDayBtn.addEventListener('click', () => {
      const dateStr = state.tiffinPreparationDate || getLocalDateString(new Date());
      loadTiffinPreparation(shiftDateKey(dateStr, -1));
    });
  }

  const nextDayBtn = document.getElementById('prepNextDay');
  if (nextDayBtn) {
    nextDayBtn.addEventListener('click', () => {
      const dateStr = state.tiffinPreparationDate || getLocalDateString(new Date());
      loadTiffinPreparation(shiftDateKey(dateStr, 1));
    });
  }

  const datePicker = document.getElementById('prepDatePicker');
  if (datePicker) {
    datePicker.addEventListener('change', () => {
      if (datePicker.value) loadTiffinPreparation(datePicker.value);
    });
  }
}

if (window.location.pathname.endsWith('/dashboard.html')) {
  bindTiffinPreparationControls();
  bindCustomerPreparationControls();
}

state.customerPreparation = {
  customers: [],
  selectedCustomerKey: null,
  data: null
};

function groupOrdersByCustomer(orders) {
  const customerMap = new Map();
  for (const order of (orders || [])) {
    const custKey = String(order.customer?._id || order.customer?.name || order.orderId || order._id);
    if (!customerMap.has(custKey)) {
      customerMap.set(custKey, {
        customerKey: custKey,
        customer: order.customer || {},
        orders: []
      });
    }
    customerMap.get(custKey).orders.push(order);
  }
  return [...customerMap.values()];
}

function bindCustomerPreparationControls() {
  const openBtn = document.getElementById('openCustomerPreparationBtn');
  const backBtn = document.getElementById('backToTiffinPrepBtn');
  const backToGridBtn = document.getElementById('backToCustomerGridBtn');

  if (openBtn) {
    openBtn.addEventListener('click', () => {
      const views = document.querySelectorAll('.view-panel');
      views.forEach((v) => v.classList.remove('active'));
      const prepView = document.getElementById('customerPreparationView');
      if (prepView) prepView.classList.add('active');
      showCustomerGrid();
      loadCustomerPreparation();
    });
  }

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      const views = document.querySelectorAll('.view-panel');
      views.forEach((v) => v.classList.remove('active'));
      const tiffinView = document.getElementById('tiffinPreparationView');
      if (tiffinView) tiffinView.classList.add('active');
      loadTiffinPreparation();
    });
  }

  if (backToGridBtn) {
    backToGridBtn.addEventListener('click', () => {
      showCustomerGrid();
    });
  }
}

function showCustomerGrid() {
  state.customerPreparation.selectedCustomerKey = null;
  const gridContainer = document.getElementById('customerGridContainer');
  const detailsContainer = document.getElementById('customerDetailsContainer');
  if (gridContainer) gridContainer.style.display = 'block';
  if (detailsContainer) detailsContainer.style.display = 'none';
}

function showCustomerDetails(customerKey) {
  state.customerPreparation.selectedCustomerKey = customerKey;
  const gridContainer = document.getElementById('customerGridContainer');
  const detailsContainer = document.getElementById('customerDetailsContainer');
  if (gridContainer) gridContainer.style.display = 'none';
  if (detailsContainer) detailsContainer.style.display = 'block';
  renderCustomerPrepDetails(customerKey);
}

async function loadCustomerPreparation(dateString) {
  const container = document.getElementById('customerPreparationView');
  if (!container) return;
  const dateBadge = document.getElementById('customerPrepDateBadge');
  const emptyState = document.getElementById('customerPrepEmptyState');
  const gridContainer = document.getElementById('customerGridContainer');
  const detailsContainer = document.getElementById('customerDetailsContainer');
  const statusMessage = document.getElementById('customerPrepStatusMessage');
  const countEl = document.getElementById('customerPrepCount');
  const acceptedEl = document.getElementById('customerPrepAcceptedCount');
  const packedEl = document.getElementById('customerPrepPackedCount');

  try {
    const query = dateString ? `?date=${encodeURIComponent(dateString)}` : '';
    const data = await api(`/analytics/customer-preparation${query}`, { cache: 'no-store' });
    state.customerPreparation.data = data;
    state.customerPreparation.customers = data.customers || [];

    if (dateBadge) {
      dateBadge.textContent = data.dateLabel || dateString || 'Today';
    }

    if (!data.customers || data.customers.length === 0) {
      if (emptyState) {
        emptyState.style.display = 'block';
        const msgP = emptyState.querySelector('p');
        if (msgP && data.message) msgP.textContent = data.message;
      }
      if (gridContainer) gridContainer.style.display = 'none';
      if (detailsContainer) detailsContainer.style.display = 'none';
      if (countEl) countEl.textContent = '0';
      if (acceptedEl) acceptedEl.textContent = '0';
      if (packedEl) packedEl.textContent = '0';
      return;
    }

    if (emptyState) emptyState.style.display = 'none';

    const groups = groupOrdersByCustomer(data.customers);
    if (countEl) countEl.textContent = String(groups.length);
    if (acceptedEl) acceptedEl.textContent = String(data.acceptedCount || 0);
    if (packedEl) packedEl.textContent = String(data.packedCount || 0);

    if (state.customerPreparation.selectedCustomerKey) {
      const stillExists = groups.some((g) => g.customerKey === state.customerPreparation.selectedCustomerKey);
      if (stillExists) {
        showCustomerDetails(state.customerPreparation.selectedCustomerKey);
      } else {
        showCustomerGrid();
      }
    } else {
      showCustomerGrid();
    }

    renderCustomerPrepGrid();
  } catch (err) {
    console.error('Failed to load customer preparation:', err);
    if (statusMessage) {
      statusMessage.textContent = err.message || 'Failed to load customer preparation.';
      statusMessage.className = 'form-message error';
    }
  }
}

function renderCustomerPrepGrid() {
  const gridEl = document.getElementById('customerPrepGrid') || document.getElementById('customerPrepList');
  if (!gridEl) return;
  const customers = state.customerPreparation.customers || [];
  const groups = groupOrdersByCustomer(customers);

  gridEl.innerHTML = groups.map((group) => {
    const custName = group.customer?.name || 'Customer';
    const isAllPacked = Array.isArray(group.orders) && group.orders.length > 0 && group.orders.every((o) => o.status === 'PACKED');
    const packedCardClass = isAllPacked ? ' is-packed' : '';
    const packedNameClass = isAllPacked ? ' is-packed' : '';
    const nameStyle = isAllPacked ? ' style="color: #16a34a;"' : '';
    return `
      <div class="customer-grid-card${packedCardClass}" data-customer-key="${escapeHtml(group.customerKey)}">
        <div class="customer-grid-card-name${packedNameClass}"${nameStyle}>${escapeHtml(custName)}</div>
      </div>
    `;
  }).join('');

  gridEl.querySelectorAll('.customer-grid-card').forEach((card) => {
    card.addEventListener('click', () => {
      const key = card.dataset.customerKey;
      showCustomerDetails(key);
    });
  });
}

const renderCustomerPrepList = renderCustomerPrepGrid;

const SATTWIK_LOGO_URL = 'https://res.cloudinary.com/spfurewl/image/upload/v1789330411/sattwik-logo.png';

function getOrderPreparationPdfItems(order, selectedMenu) {
  if (!order) return [];
  const items = [];
  const standardItems = order.standardItems || [];
  const additionalItems = order.additionalItems || [];

  for (const item of standardItems) {
    let displayName = item.productName || 'Item';
    if (selectedMenu) {
      if (/\bdal\b/i.test(displayName) && selectedMenu.dalOption && selectedMenu.dalOption !== 'Not selected') {
        displayName = `${selectedMenu.dalOption} (${displayName})`;
      } else if (/\bcurry\b/i.test(displayName) && selectedMenu.curryOption && selectedMenu.curryOption !== 'Not selected') {
        displayName = `${selectedMenu.curryOption} (${displayName})`;
      }
    }
    items.push({
      name: displayName,
      quantity: Number(item.quantity) || 1
    });
  }

  for (const item of additionalItems) {
    items.push({
      name: item.productName || 'Additional Item',
      quantity: Number(item.quantity) || 1
    });
  }

  if (items.length === 0 && Array.isArray(order.allItems)) {
    for (const item of order.allItems) {
      items.push({
        name: item.productName || 'Item',
        quantity: Number(item.quantity) || 1
      });
    }
  }

  return items;
}

function loadLogoImage() {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') return resolve(null);
    const existing = document.querySelector('.brand img') || document.querySelector('.brand-block img');
    if (existing && existing.complete && existing.naturalWidth > 0) {
      return resolve(existing);
    }
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = SATTWIK_LOGO_URL;
  });
}

function generateStandaloneOrderPdf(order, items) {
  const pageW = 595.28;
  const pageH = 841.89;
  const marginX = 48;
  const contentW = pageW - marginX * 2;
  const col1W = contentW - 90;
  const col2X = marginX + col1W;
  const col2Center = col2X + 45;
  const rowH = 30;

  const orderNum = String(order.orderId || order._id || '');

  let y = pageH - 45;
  const streamOps = [];

  // Sattwik Kitchen Centered Header / Logo text
  streamOps.push('BT /F2 22 Tf 0.047 0.478 0.384 rg ' + ((pageW - 150) / 2) + ' ' + y + ' Td (Sattwik Kitchen) Tj ET');
  y -= 18;

  // Thin green divider below logo
  streamOps.push('0.047 0.478 0.384 RG 1 w ' + marginX + ' ' + y + ' m ' + (marginX + contentW) + ' ' + y + ' l s');
  y -= 14;

  // Order Details Box (light green background and border)
  const boxH = 48;
  const boxY = y - boxH;
  streamOps.push('0.941 0.992 0.957 rg ' + marginX + ' ' + boxY + ' ' + contentW + ' ' + boxH + ' re f');
  streamOps.push('0.525 0.937 0.674 RG 1 w ' + marginX + ' ' + boxY + ' ' + contentW + ' ' + boxH + ' re s');

  // Small elegant heading: ORDER DETAILS
  streamOps.push('0.024 0.373 0.275 rg BT /F2 9.5 Tf ' + ((pageW - 85) / 2) + ' ' + (y - 18) + ' Td (ORDER DETAILS) Tj ET');

  // Order ID clearly beneath heading
  const orderIdText = 'Order #' + orderNum;
  const orderIdEstW = orderIdText.length * 8;
  streamOps.push('0.059 0.09 0.165 rg BT /F2 13.5 Tf ' + ((pageW - orderIdEstW) / 2) + ' ' + (y - 36) + ' Td (' + orderIdText + ') Tj ET');
  y = boxY - 18;

  // Items Table Header Row (Dark green background with white text)
  streamOps.push('0.047 0.478 0.384 rg ' + marginX + ' ' + (y - rowH) + ' ' + contentW + ' ' + rowH + ' re f');
  streamOps.push('0.047 0.478 0.384 RG 1 w ' + marginX + ' ' + (y - rowH) + ' ' + contentW + ' ' + rowH + ' re s');

  // Header column text: ITEM and QUANTITY
  streamOps.push('1 1 1 rg BT /F2 10.5 Tf ' + (marginX + 16) + ' ' + (y - 19) + ' Td (ITEM) Tj ET');
  streamOps.push('1 1 1 rg BT /F2 10.5 Tf ' + (col2Center - 24) + ' ' + (y - 19) + ' Td (QUANTITY) Tj ET');

  y -= rowH;
  const tableTop = y;

  // Table Data Rows
  (items || []).forEach((item, idx) => {
    // Alternating very light green and white row backgrounds
    if (idx % 2 !== 0) {
      streamOps.push('0.941 0.992 0.957 rg ' + marginX + ' ' + (y - rowH) + ' ' + contentW + ' ' + rowH + ' re f');
    }
    // Row separation line
    streamOps.push('0.82 0.98 0.89 RG 0.75 w ' + marginX + ' ' + (y - rowH) + ' m ' + (marginX + contentW) + ' ' + (y - rowH) + ' l s');

    // Item name
    const cleanName = String(item.name || '').replace(/[()\\\r\n]/g, '');
    streamOps.push('0.12 0.16 0.23 rg BT /F1 10 Tf ' + (marginX + 16) + ' ' + (y - 19) + ' Td (' + cleanName + ') Tj ET');

    // Prominent quantity badge
    const badgeW = 34;
    const badgeH = 18;
    const badgeX = col2Center - badgeW / 2;
    const badgeY = y - 24;
    streamOps.push('0.863 0.988 0.906 rg ' + badgeX + ' ' + badgeY + ' ' + badgeW + ' ' + badgeH + ' re f');
    streamOps.push('0.525 0.937 0.674 RG 0.5 w ' + badgeX + ' ' + badgeY + ' ' + badgeW + ' ' + badgeH + ' re s');
    const qtyStr = String(item.quantity ?? 1);
    const qtyTextX = col2Center - (qtyStr.length * 3.5);
    streamOps.push('0.024 0.373 0.275 rg BT /F2 10.5 Tf ' + qtyTextX + ' ' + (y - 19) + ' Td (' + qtyStr + ') Tj ET');

    y -= rowH;
  });

  const tableHeight = tableTop - y;
  // Outer table border
  streamOps.push('0.047 0.478 0.384 RG 1 w ' + marginX + ' ' + y + ' ' + contentW + ' ' + (tableHeight + rowH) + ' re s');

  // Bottom Footer: thin divider and subtle text
  const footerDividerY = 52;
  const footerTextY = 38;
  streamOps.push('0.525 0.937 0.674 RG 0.75 w ' + marginX + ' ' + footerDividerY + ' m ' + (marginX + contentW) + ' ' + footerDividerY + ' l s');
  const footerStr = 'Sattwik Kitchen | Freshly prepared with care';
  const footerEstW = footerStr.length * 5.2;
  streamOps.push('0.02 0.588 0.412 rg BT /F1 8.5 Tf ' + ((pageW - footerEstW) / 2) + ' ' + footerTextY + ' Td (' + footerStr + ') Tj ET');

  const streamContent = streamOps.join('\n');
  const streamLen = typeof Buffer !== 'undefined'
    ? Buffer.byteLength(streamContent, 'utf8')
    : (typeof Blob !== 'undefined' ? new Blob([streamContent]).size : streamContent.length);

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + '] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj',
    '4 0 obj\n<< /Length ' + streamLen + ' >>\nstream\n' + streamContent + '\nendstream\nendobj',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj'
  ];

  let offset = 9;
  const xref = ['xref', '0 ' + (objects.length + 1), '0000000000 65535 f '];
  let body = '%PDF-1.4\n';

  for (let i = 0; i < objects.length; i++) {
    xref.push(String(offset).padStart(10, '0') + ' 00000 n ');
    body += objects[i] + '\n';
    offset = typeof Buffer !== 'undefined'
      ? Buffer.byteLength(body, 'utf8')
      : (typeof Blob !== 'undefined' ? new Blob([body]).size : body.length);
  }

  const startxref = offset;
  body += xref.join('\n') + '\ntrailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + startxref + '\n%%EOF';
  return body;
}

function triggerPdfDownload(pdfData, filename) {
  if (typeof document === 'undefined') return;
  const blob = typeof pdfData === 'string'
    ? new Blob([pdfData], { type: 'application/pdf' })
    : pdfData;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

async function generateAndDownloadOrderPdf(order, items, orderNumber) {
  const filename = `Order-${orderNumber}-Preparation.pdf`;
  const jsPDFClass = (typeof window !== 'undefined' && window.jspdf && window.jspdf.jsPDF) || (typeof jsPDF !== 'undefined' && jsPDF);

  if (jsPDFClass) {
    try {
      const doc = new jsPDFClass({ orientation: 'portrait', unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const margin = 48;
      const contentWidth = pageWidth - margin * 2;

      // 1. Header Design: Centered Sattwik Kitchen Logo (maintaining 3.333 ratio)
      const logoWidth = 150;
      const logoHeight = 45;
      const logoX = (pageWidth - logoWidth) / 2;
      let currentY = 36;

      const logoImg = await loadLogoImage();
      if (logoImg) {
        try {
          doc.addImage(logoImg, 'PNG', logoX, currentY, logoWidth, logoHeight);
        } catch (imgErr) {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(22);
          doc.setTextColor(12, 122, 98);
          doc.text('Sattwik Kitchen', pageWidth / 2, currentY + 28, { align: 'center' });
        }
      } else {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(22);
        doc.setTextColor(12, 122, 98);
        doc.text('Sattwik Kitchen', pageWidth / 2, currentY + 28, { align: 'center' });
      }

      currentY += logoHeight + 8;

      // Thin green divider below the logo
      doc.setDrawColor(12, 122, 98);
      doc.setLineWidth(1);
      doc.line(margin, currentY, margin + contentWidth, currentY);

      currentY += 12;

      // 2. Order Information Section: Subtle light-green background & border
      const boxHeight = 48;
      doc.setFillColor(240, 253, 244);
      doc.roundedRect(margin, currentY, contentWidth, boxHeight, 4, 4, 'F');
      doc.setDrawColor(167, 243, 208);
      doc.setLineWidth(1);
      doc.roundedRect(margin, currentY, contentWidth, boxHeight, 4, 4, 'S');

      // Small elegant heading: ORDER DETAILS
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(6, 95, 70);
      doc.text('ORDER DETAILS', pageWidth / 2, currentY + 18, { align: 'center' });

      // Order ID clearly beneath the heading
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`Order #${orderNumber}`, pageWidth / 2, currentY + 36, { align: 'center' });

      currentY += boxHeight + 16;

      // 3. Ordered items table:
      const colItemWidth = contentWidth - 90;
      const colQtyWidth = 90;
      const colQtyCenter = margin + colItemWidth + (colQtyWidth / 2);
      const rowHeight = 30;

      // Dark-green header row with white text
      doc.setFillColor(12, 122, 98);
      doc.rect(margin, currentY, contentWidth, rowHeight, 'F');
      doc.setDrawColor(12, 122, 98);
      doc.setLineWidth(1);
      doc.rect(margin, currentY, contentWidth, rowHeight, 'S');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(255, 255, 255);
      doc.text('ITEM', margin + 16, currentY + 19);
      doc.text('QUANTITY', colQtyCenter, currentY + 19, { align: 'center' });

      currentY += rowHeight;
      const tableTop = currentY - rowHeight;

      // Alternating very light green and white row backgrounds
      (items || []).forEach((item, index) => {
        const isOdd = index % 2 !== 0;
        if (isOdd) {
          doc.setFillColor(240, 253, 244);
        } else {
          doc.setFillColor(255, 255, 255);
        }
        doc.rect(margin, currentY, contentWidth, rowHeight, 'F');

        // Row separation line
        doc.setDrawColor(209, 250, 229);
        doc.setLineWidth(0.75);
        doc.line(margin, currentY + rowHeight, margin + contentWidth, currentY + rowHeight);

        // Left-aligned item name
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        doc.setTextColor(30, 41, 59);
        const maxTextWidth = colItemWidth - 28;
        const itemName = String(item.name || '');
        const wrappedText = doc.splitTextToSize(itemName, maxTextWidth);
        doc.text(wrappedText, margin + 16, currentY + 19);

        // Visually prominent quantity badge
        const badgeW = 34;
        const badgeH = 18;
        const badgeX = colQtyCenter - badgeW / 2;
        const badgeY = currentY + (rowHeight - badgeH) / 2;

        doc.setFillColor(220, 252, 231);
        doc.roundedRect(badgeX, badgeY, badgeW, badgeH, 3, 3, 'F');
        doc.setDrawColor(134, 239, 172);
        doc.setLineWidth(0.5);
        doc.roundedRect(badgeX, badgeY, badgeW, badgeH, 3, 3, 'S');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.setTextColor(6, 95, 70);
        doc.text(String(item.quantity ?? 1), colQtyCenter, badgeY + 13, { align: 'center' });

        currentY += rowHeight;
      });

      // Outer table border
      doc.setDrawColor(12, 122, 98);
      doc.setLineWidth(1);
      doc.rect(margin, tableTop, contentWidth, currentY - tableTop, 'S');

      // 4. Footer: Thin divider and subtle footer text
      const footerDividerY = pageHeight - 52;
      doc.setDrawColor(167, 243, 208);
      doc.setLineWidth(0.75);
      doc.line(margin, footerDividerY, margin + contentWidth, footerDividerY);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(71, 85, 105);
      doc.text('Sattwik Kitchen | Freshly prepared with care', pageWidth / 2, pageHeight - 38, { align: 'center' });

      doc.save(filename);
      return;
    } catch (pdfErr) {
      console.error('jsPDF generation failed, falling back to standalone PDF builder:', pdfErr);
    }
  }

  const pdfBytes = generateStandaloneOrderPdf(order, items);
  triggerPdfDownload(pdfBytes, filename);
}

async function downloadOrderPdf(orderId) {
  const customers = state.customerPreparation.customers || [];
  const order = customers.find((o) => String(o._id) === String(orderId) || String(o.orderId) === String(orderId));
  if (!order) {
    alert('Order not found.');
    return;
  }

  const selectedMenu = state.customerPreparation.data?.selectedMenu;
  const items = getOrderPreparationPdfItems(order, selectedMenu);
  const orderNumber = order.orderId || order._id || 'Order';

  await generateAndDownloadOrderPdf(order, items, orderNumber);
}

function renderCustomerPrepDetails(customerKey = state.customerPreparation.selectedCustomerKey) {
  const detailsEl = document.getElementById('customerPrepDetails');
  if (!detailsEl) return;
  const groups = groupOrdersByCustomer(state.customerPreparation.customers || []);
  const selectedGroup = groups.find((g) => g.customerKey === customerKey);

  if (!selectedGroup) {
    detailsEl.innerHTML = '<div class="empty-selection">Customer not found. Please return to the customer grid.</div>';
    return;
  }

  const orders = selectedGroup.orders || [];
  const data = state.customerPreparation.data || {};
  const selectedMenu = data.selectedMenu || {};

  const ordersHtml = orders.map((order) => {
    const statusLower = String(order.status || 'accepted').toLowerCase();
    const statusDisplay = deliveryStatusLabel(order.status);
    const standardItems = order.standardItems || [];
    const additionalItems = order.additionalItems || [];

    const standardHtml = standardItems.length ? standardItems.map((item) => {
      let displayName = item.productName;
      if (selectedMenu) {
        if (/\bdal\b/i.test(item.productName) && selectedMenu.dalOption && selectedMenu.dalOption !== 'Not selected') {
          displayName = `${selectedMenu.dalOption} (${item.productName})`;
        } else if (/\bcurry\b/i.test(item.productName) && selectedMenu.curryOption && selectedMenu.curryOption !== 'Not selected') {
          displayName = `${selectedMenu.curryOption} (${item.productName})`;
        }
      }
      return `
        <div class="customer-prep-item-tile">
          <span class="customer-prep-item-name">${escapeHtml(displayName)}</span>
          <span class="customer-prep-item-qty">× ${Number(item.quantity) || 1}</span>
        </div>
      `;
    }).join('') : '<p class="text-muted">Standard items as per package plan.</p>';

    const additionalHtml = additionalItems.length ? `
      <div style="margin-top: 14px;">
        <h5 style="margin: 0 0 8px 0; font-size: 13px; font-weight: 700; color: #b45309;">Additional / Extra Items</h5>
        <div class="customer-prep-items-grid">
          ${additionalItems.map((item) => `
            <div class="customer-prep-item-tile additional">
              <span class="customer-prep-item-name">${escapeHtml(item.productName)}</span>
              <span class="customer-prep-item-qty">× ${Number(item.quantity) || 1}</span>
            </div>
          `).join('')}
        </div>
      </div>
    ` : '';

    const customRequestHtml = order.customRequest && order.customRequest.trim() ? `
      <div class="customer-prep-custom-request">
        <h4><span>⚠️</span> Special Instructions</h4>
        <p>${escapeHtml(order.customRequest)}</p>
      </div>
    ` : '';

    const isPacked = order.status === 'PACKED';
    const isDelivered = order.status === 'DELIVERED';
    const isOut = order.status === 'OUT_FOR_DELIVERY';

    let actionHtml = '';
    if (isPacked) {
      actionHtml = `
        <div class="customer-prep-packed-info">
          <span>✓</span> Marked as Packed${order.packedAt ? ` at ${new Date(order.packedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Vancouver' })}` : ''}
        </div>
        <button type="button" class="btn btn-packed" disabled>✓ Packed</button>
      `;
    } else if (isOut) {
      actionHtml = `
        <div class="customer-prep-packed-info" style="color: #2563eb;">Out for Delivery</div>
      `;
    } else if (isDelivered) {
      actionHtml = `
        <div class="customer-prep-packed-info" style="color: #059669;">Delivered</div>
      `;
    } else {
      actionHtml = `
        <button type="button" class="btn btn-pack mark-order-packed-btn" data-order-id="${escapeHtml(order._id)}" data-order-num="${escapeHtml(order.orderId || '')}">
          Mark as Packed
        </button>
      `;
    }

    return `
      <div class="customer-order-block">
        <div class="customer-order-block-head">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <h4 class="customer-order-block-title">Order #${escapeHtml(order.orderId || '')}</h4>
            <span class="badge ${statusLower}" style="font-size: 13px; padding: 5px 12px;">${escapeHtml(statusDisplay)}</span>
          </div>
          <button type="button" class="btn btn-secondary download-order-pdf-btn" data-order-id="${escapeHtml(order._id)}" data-order-num="${escapeHtml(order.orderId || '')}" title="Download Order PDF">
            📥 Download Order
          </button>
        </div>

        ${customRequestHtml}

        <div class="customer-prep-plan-box">
          <h4><span>🍱</span> ${escapeHtml(order.planName || 'Tiffin Package')}</h4>
          <div class="customer-prep-items-grid">
            ${standardHtml}
          </div>
          ${additionalHtml}
        </div>

        <div class="customer-prep-action-bar">
          <div>
            <small style="color: #64748b;">Status: <strong>${order.status === 'ACCEPTED' ? 'Ready to Pack' : statusDisplay}</strong></small>
          </div>
          <div>
            ${actionHtml}
          </div>
        </div>
      </div>
    `;
  }).join('');

  const multipleOrdersInfo = orders.length > 1 ? `
    <div class="customer-prep-meta-row" style="margin-bottom: 16px;">
      <div class="customer-prep-meta-item"><strong>Scheduled Orders Today:</strong> ${orders.length}</div>
    </div>
  ` : '';

  detailsEl.innerHTML = `
    <div class="customer-orders-list">
      ${multipleOrdersInfo}
      ${ordersHtml}
    </div>
  `;

  detailsEl.querySelectorAll('.download-order-pdf-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      const orderId = btn.dataset.orderId;
      btn.disabled = true;
      const originalText = btn.innerHTML;
      btn.innerHTML = '⏳ Generating...';
      try {
        await downloadOrderPdf(orderId);
      } catch (err) {
        console.error('Failed to download order PDF:', err);
        alert('Failed to generate PDF. Please try again.');
      } finally {
        btn.disabled = false;
        btn.innerHTML = originalText;
      }
    });
  });

  detailsEl.querySelectorAll('.mark-order-packed-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const orderId = btn.dataset.orderId;
      const orderNum = btn.dataset.orderNum;
      btn.disabled = true;
      btn.textContent = 'Packing...';

      try {
        await api(`/orders/${orderId}/status`, {
          method: 'PUT',
          body: JSON.stringify({ status: 'PACKED', fulfillment: 'delivery' })
        });

        const targetOrder = (state.customerPreparation.customers || []).find((o) => String(o._id) === String(orderId));
        if (targetOrder) {
          targetOrder.status = 'PACKED';
          targetOrder.packedAt = new Date();
        }

        const data = state.customerPreparation.data;
        if (data) {
          data.packedCount = (data.packedCount || 0) + 1;
          data.acceptedCount = Math.max(0, (data.acceptedCount || 0) - 1);
          const acceptedEl = document.getElementById('customerPrepAcceptedCount');
          const packedEl = document.getElementById('customerPrepPackedCount');
          if (acceptedEl) acceptedEl.textContent = String(data.acceptedCount);
          if (packedEl) packedEl.textContent = String(data.packedCount);
        }

        renderCustomerPrepGrid();
        renderCustomerPrepDetails(customerKey);
        showAdminToast(`Order #${orderNum || orderId} marked as Packed!`);
      } catch (err) {
        alert(err.message || 'Failed to update order status to Packed.');
        btn.disabled = false;
        btn.textContent = 'Mark as Packed';
      }
    });
  });
}

function renderStats(data) {
  const cards = [
    { label: 'Total orders', value: data.totalOrders || 0 },
    { label: 'Revenue', value: currency(data.totalRevenue) },
    { label: 'Pending', value: data.pendingOrders || 0 },
    { label: 'Delivered', value: data.completedOrders || 0 }
  ];

  document.getElementById('statsGrid').innerHTML = cards.map((card) => `
    <div class="stat-card">
      <small>${card.label}</small>
      <strong>${card.value}</strong>
    </div>
  `).join('');
}

function renderRevenueChart(data) {
  const canvas = document.getElementById('revenueChart');
  if (!canvas) return;
  if (window.revenueChartInstance) window.revenueChartInstance.destroy();
  window.revenueChartInstance = new Chart(canvas, {
    type: 'line',
    data: {
      labels: data.labels || [],
      datasets: [{
        label: 'Revenue',
        data: data.revenue || [],
        borderColor: '#0c7a62',
        backgroundColor: 'rgba(12,122,98,.15)',
        tension: 0.3,
        fill: true
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true } }
    }
  });
}

function renderStatusChart(data) {
  const canvas = document.getElementById('statusChart');
  if (!canvas) return;
  if (window.statusChartInstance) window.statusChartInstance.destroy();
  window.statusChartInstance = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: (data.statuses || []).map((x) => x.status),
      datasets: [{
        data: (data.statuses || []).map((x) => x.count),
        backgroundColor: ['#4a230f', '#0c7a62', '#c89b54', '#79a3ff', '#7fc4a7', '#c95f57']
      }]
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
  });
}

function renderTopProducts(products) {
  const rows = (products.products || []).slice(0, 5);
  document.getElementById('topProductsTable').innerHTML = `
    <table>
      <thead><tr><th>Product</th><th>Qty</th><th>Revenue</th></tr></thead>
      <tbody>
        ${rows.map((row) => `
          <tr>
            <td>${row.name}</td>
            <td>${row.quantity}</td>
            <td>${currency(row.revenue)}</td>
          </tr>
        `).join('') || '<tr><td colspan="3">No data</td></tr>'}
      </tbody>
    </table>
  `;
}

function renderCustomerInsights(customers) {
  const customerRows = (customers.byArea || []).slice(0, 5);
  document.getElementById('customerInsights').innerHTML = `
    <table>
      <thead><tr><th>Area</th><th>Orders</th><th>Revenue</th></tr></thead>
      <tbody>
        ${customerRows.map((row) => `
          <tr>
            <td>${row.area}</td>
            <td>${row.orders}</td>
            <td>${currency(row.revenue)}</td>
          </tr>
        `).join('') || '<tr><td colspan="3">No data</td></tr>'}
      </tbody>
    </table>
  `;
}

function formatCompactItemName(name) {
  if (!name || typeof name !== 'string') return '';
  const trimmed = name.trim();
  const prefixMatch = trimmed.match(/^Tiffin\s*Plan\s*[-—–:]\s*(.+)$/i);
  if (prefixMatch) {
    return prefixMatch[1].trim();
  }
  return trimmed;
}

function isDeliveryTiffinOrder(order) {
  if (!order) return false;
  const items = Array.isArray(order.items) ? order.items : [];

  const hasDeliveryItems = items.some((item) => (item.fulfillment || order.fulfillment) === 'delivery');
  const isOrderDeliveryFulfillment = order.fulfillment === 'delivery' || order.fulfillment === 'mixed';
  if (!hasDeliveryItems && !isOrderDeliveryFulfillment) {
    return false;
  }

  if (items.length > 0 && items.every((i) => i.fulfillment === 'pickup')) {
    return false;
  }

  if ((Array.isArray(order.tiffinItems) && order.tiffinItems.length > 0) || order.tiffinItemsCustomized) {
    return true;
  }

  const hasDeliveryPlanItem = items.some((item) => {
    const isDelivery = (item.fulfillment || order.fulfillment) === 'delivery';
    if (!isDelivery) return false;
    const cat = String(item.category || '').toLowerCase();
    const name = String(item.productName || '');
    return cat === 'tiffin plans'
      || cat === 'tiffin preparation'
      || cat === 'tiffin'
      || cat === 'full meal'
      || cat === 'curry-only'
      || /^(?:Tiffin Plan\s*[-—–:]\s*)?(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(/i.test(name)
      || /^(?:Full Meal|Curry(?:-|\s+)Only|Trial Pack|Trial Curry)\b/i.test(name)
      || Boolean(item.preparationType)
      || /\b(dal|curry|curries|curd|chapathi|chapati|chapatti|rice)\b/i.test(name);
  });

  if (hasDeliveryPlanItem) return true;

  const hasTiffinTypeOrPlan = order.type === 'tiffin'
    || Boolean(order.tiffinPlan?.packageType)
    || Boolean(order.tiffinPlan?.size);

  if (hasTiffinTypeOrPlan && (hasDeliveryItems || isOrderDeliveryFulfillment)) {
    return true;
  }

  return false;
}

function renderDeliveryMemberSelectOptions(assignedMemberId, deliveryMembers) {
  const assignedStr = String(assignedMemberId || '');
  const assignedMember = assignedStr ? (deliveryMembers || []).find((m) => String(m.id) === assignedStr) : null;
  const isAssignedInactive = assignedMember && assignedMember.active === false;

  let options = '<option value="">Unassigned</option>';

  if (isAssignedInactive) {
    options += `<option value="${assignedMember.id}" selected disabled>${escHtml(assignedMember.name)} (Inactive)</option>`;
  }

  const activeMembers = (deliveryMembers || []).filter((m) => m.active !== false);
  options += activeMembers.map((m) => {
    const isSelected = !isAssignedInactive && assignedStr === String(m.id);
    return `<option value="${m.id}" ${isSelected ? 'selected' : ''}>${escHtml(m.name)}</option>`;
  }).join('');

  return options;
}

async function renderOrdersTable() {
  const params = parseFilters();
  const fulfillment = state.ordersFulfillment || 'delivery';
  params.set('fulfillment', fulfillment);
  const isPickup = fulfillment === 'pickup';
  const activeStatuses = getActiveOrderStatuses(fulfillment);
  if (activeStatuses.length > 0) {
    params.set('status', activeStatuses.join(','));
  } else {
    params.delete('status');
  }
  const requestId = ++state.ordersRequestId;
  const dateValue = document.getElementById('ordersCreatedDate')?.value || '';
  const searchValue = document.getElementById('ordersSearch')?.value.trim() || '';
  if (dateValue) params.set('orderDate', dateValue);
  if (searchValue) params.set('search', searchValue);
  const filterActive = Boolean(dateValue || searchValue || activeStatuses.length > 0);
  params.set('page', '1');
  params.set('limit', '100');
  const firstPage = await api(`/orders?${params.toString()}`);
  let orders = firstPage.orders || [];
  if (filterActive && firstPage.pages > 1) {
    const remainingPages = [];
    for (let page = 2; page <= firstPage.pages; page += 1) {
      const pageParams = new URLSearchParams(params);
      pageParams.set('page', String(page));
      remainingPages.push(api(`/orders?${pageParams.toString()}`));
    }
    const pages = await Promise.all(remainingPages);
    pages.forEach((result) => orders.push(...(result.orders || [])));
  }
  if (requestId !== state.ordersRequestId) return;
  if (isPickup && activeStatuses.length > 0) {
    orders = orders.filter((o) => activeStatuses.includes(pickupStatusForOrder(o, o.items || [])));
  } else if (!isPickup && activeStatuses.length > 0) {
    orders = orders.filter((o) => activeStatuses.includes(String(o.status || 'PENDING').toUpperCase()));
  }
  let deliveryMembers = [];
  if (state.ordersFulfillment === 'delivery') try {
    const deliveryMembersData = await api('/delivery-members');
    deliveryMembers = deliveryMembersData.members || [];
  } catch (error) {
    console.error('Failed to load delivery members:', error);
  }
  if (requestId !== state.ordersRequestId) return;
  state.orders = orders;
  const table = document.getElementById('ordersTable');
  const resultCount = document.getElementById('ordersResultCount');
  if (resultCount) resultCount.textContent = `${orders.length} ${orders.length === 1 ? 'order' : 'orders'} found`;
  const headers = state.ordersFulfillment === 'delivery'
    ? ['Order ID', 'Ranking', 'Customer Name', 'Contact Details', 'Item', 'Type', 'Fulfillment', 'Start Date', 'End Date', 'Delivery Member', 'Amount', 'Status', 'Customer Feedback']
    : ['Order', 'Ranking', 'Customer / contact', 'Items', 'Type', 'Fulfillment', 'Date', 'Pickup Date', 'Status', 'Amount', 'Customer Feedback'];

  table.innerHTML = `
    <table>
      <thead>
        <tr>
          ${headers.map((label) => `<th>${label}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${orders.map((order) => {
          const items = order.items || [];
          const pickupStatus = pickupStatusForOrder(order, items);
          const customer = (order.customer && typeof order.customer === 'object' ? order.customer : order.customerDoc) || {};
          const customerName = [customer.firstName, customer.lastName].filter(Boolean).join(' ') || '—';
          const canCancel = !order.firstDeliveredAt && !order.deliveredAt;
          const isTiffinDelivery = isDeliveryTiffinOrder(order);

          const displayedItems = state.ordersFulfillment === 'pickup'
            ? items.filter((item) => (item.fulfillment || 'pickup') === 'pickup')
            : state.ordersFulfillment === 'delivery'
            ? items.filter((item) => item.fulfillment === 'delivery')
            : items;

          const displayType = state.ordersFulfillment === 'pickup'
            ? (order.type === 'tiffin' ? 'product' : (order.type || 'product'))
            : (order.type === 'product' && items.some((i) => i.fulfillment === 'delivery') ? 'tiffin' : (order.type || 'tiffin'));

          if (state.ordersFulfillment === 'delivery' && isTiffinDelivery) {
            const deliveryPlanItems = displayedItems;
            const itemEntries = deliveryPlanItems.map((item) => {
              const rawName = item.productName || 'Tiffin Plan';
              const compact = formatCompactItemName(rawName);
              const qty = Number(item.quantity) || 0;
              return `<span class="order-item-entry" title="${escHtml(rawName)} × ${qty}">${escHtml(compact)} × ${qty}</span>`;
            });
            const itemNames = itemEntries.join('<br>');
            const itemDetails = itemNames || (
              order.tiffinPlan?.packageType
                ? `<span class="order-item-entry" title="${order.tiffinPlan.packageType === 'curry-only' ? 'Curry-Only' : 'Full Meal'} Package${order.tiffinPlan.size ? ` (${order.tiffinPlan.size})` : ''}">${order.tiffinPlan.packageType === 'curry-only' ? 'Curry-Only' : 'Full Meal'}${order.tiffinPlan.size ? ` — ${order.tiffinPlan.size[0].toUpperCase()}${order.tiffinPlan.size.slice(1).toLowerCase()}` : ' Package'}</span>`
                : 'Tiffin Plan'
            );
            const tiffinStatus = String(order.status || 'PENDING').toUpperCase();
            const onBreak = isOrderOnBreakFrontend(order);
            const startDate = order.subscriptionStartDate;
            const endDate = order.subscriptionEndDate || order.createdAt;
            const rowClass = getTiffinRowState(startDate, endDate, order);
            const amountEditor = renderOrderAmountEditor(order);
            const startDateVal = startDate ? getDateInputValue(startDate) : '';
            const endDateVal = endDate ? getDateInputValue(endDate) : '';
            const breakIndicator = onBreak && (order.breakStartDate || order.breakEndDate)
              ? `<div class="break-date-indicator">${escHtml(formatBreakDateDisplay(order.breakStartDate))} to ${escHtml(formatBreakDateDisplay(order.breakEndDate))}</div>`
              : '';
            return `
              <tr class="${rowClass}" data-order-id="${order._id}">
                <td>${escHtml(order.orderId)}</td>
                <td class="order-ranking-cell">${renderOrderRankingEditor(order)}</td>
                <td><strong>${escHtml(customerName)}</strong></td>
                <td>${escHtml(customer.phone || '—')}<br>${escHtml(customer.email || '—')}<br><strong>Address:</strong> ${escHtml(customer.address || customer.area || order.deliveryAddress || '—')}</td>
                <td class="order-item-cell">${itemDetails}${renderAdditionalTiffinItems(order)}<br><button type="button" class="edit-tiffin-items-btn" data-order-id="${order._id}">Add Items</button></td>
                <td>${displayType}</td>
                <td>Delivery</td>
                <td>
                  <div class="tiffin-end-date-cell">
                    <span class="saved-date">${startDateVal || '—'}</span>
                    <input type="date" class="delivery-start-date-input" data-order-id="${order._id}" value="${startDateVal}" />
                    <button class="delivery-start-date-save" data-order-id="${order._id}">Save</button>
                  </div>
                </td>
                <td>
                  <div class="tiffin-end-date-cell">
                    <span class="saved-date">${endDateVal || '—'}</span>
                    <input type="date" class="delivery-end-date-input" data-order-id="${order._id}" value="${endDateVal}" />
                    <button class="delivery-end-date-save" data-order-id="${order._id}">Save</button>
                  </div>
                </td>
                <td>
                  ${onBreak
                    ? `<select class="delivery-member-select" data-order-id="${order._id}" data-current-member="" disabled title="Order is on break">
                         <option value="">— Unassigned (On Break) —</option>
                       </select>`
                    : `<select class="delivery-member-select" data-order-id="${order._id}" data-current-member="${order.deliveryMemberId || ''}">
                         ${renderDeliveryMemberSelectOptions(order.deliveryMemberId, deliveryMembers)}
                       </select>`
                  }
                </td>
                <td>${amountEditor}</td>
                <td>
                  <select class="tiffin-status-select order-status-select" data-order-id="${order._id}" data-current-status="${tiffinStatus}">
                    ${renderDeliveryStatusOptions(tiffinStatus, true, canCancel)}
                  </select>
                  <span class="badge ${String(tiffinStatus).toLowerCase()}">${deliveryStatusLabel(tiffinStatus)}</span>
                  ${breakIndicator ? `<br>${breakIndicator}` : ''}
                </td>
                <td class="order-feedback-cell">${renderAdminFeedbackCell(order, 'delivery')}</td>
              </tr>
            `;
          }

          const onBreak = isOrderOnBreakFrontend(order);
          const breakIndicator = onBreak && (order.breakStartDate || order.breakEndDate)
            ? `<div class="break-date-indicator">${escHtml(formatBreakDateDisplay(order.breakStartDate))} to ${escHtml(formatBreakDateDisplay(order.breakEndDate))}</div>`
            : '';
          const itemEntries = displayedItems.map((it) => {
            const rawName = it.productName || 'Product';
            const compact = formatCompactItemName(rawName);
            const qty = Number(it.quantity) || 0;
            return `<span class="order-item-entry" title="${escHtml(rawName)} × ${qty}">${escHtml(compact)} × ${qty}</span>`;
          });
          const itemDetails = itemEntries.join('<br>');
          const additionalDetails = (state.ordersFulfillment !== 'pickup' && isTiffinDelivery)
            ? renderAdditionalTiffinItems(order)
            : '';
          const orderDetails = [itemDetails, additionalDetails, order.customRequest ? `Custom request: ${order.customRequest}` : ''].filter(Boolean).join('<br>') || '—';
          const savedLocation = customer.address || customer.area || order.deliveryAddress || '—';
          const deliveryAddress = state.ordersFulfillment === 'delivery'
            ? `<br><strong>Address:</strong> ${escHtml(savedLocation)}`
            : `<br><strong>Location:</strong> ${escHtml(savedLocation)}`;
          const escapedCustomerName = escHtml(customerName);
          const escapedPhone = escHtml(customer.phone || '—');
          const escapedEmail = escHtml(customer.email || '—');
          const orderDateTime = new Date(order.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Vancouver' });
          const deliveryAssignment = state.ordersFulfillment === 'delivery' ? `
            <td>${onBreak
              ? `<select class="delivery-member-select" data-order-id="${order._id}" data-current-member="" disabled title="Order is on break">
                   <option value="">— Unassigned (On Break) —</option>
                 </select>`
              : `<select class="delivery-member-select" data-order-id="${order._id}" data-current-member="${order.deliveryMemberId || ''}">
                   ${renderDeliveryMemberSelectOptions(order.deliveryMemberId, deliveryMembers)}
                 </select>`
            }</td>` : '';
          const pickupDateVal = order.pickupDate ? getDateInputValue(order.pickupDate) : '';
          const deliveryStartDateVal = order.subscriptionStartDate ? getDateInputValue(order.subscriptionStartDate) : '';
          const deliveryEndDateVal = order.subscriptionEndDate ? getDateInputValue(order.subscriptionEndDate) : '';
          const rowClass = state.ordersFulfillment === 'delivery'
            ? getTiffinRowState(order.subscriptionStartDate, order.subscriptionEndDate, order)
            : '';
          return `
          <tr class="${rowClass}" data-order-id="${order._id}">
            <td>${escHtml(order.orderId)}</td>
            ${state.ordersFulfillment === 'delivery'
              ? `<td class="order-ranking-cell">${renderOrderRankingEditor(order)}</td><td><strong>${escapedCustomerName}</strong></td><td>${escapedPhone}<br>${escapedEmail}${deliveryAddress}</td>`
              : `<td>—</td><td><strong>${escapedCustomerName}</strong><br>${escapedPhone}<br>${escapedEmail}${deliveryAddress}</td>`}
            <td class="order-item-cell">${orderDetails}</td>
            <td>${displayType}</td>
            ${state.ordersFulfillment === 'delivery'
              ? `<td>Delivery</td><td><div class="tiffin-end-date-cell"><span class="saved-date">${deliveryStartDateVal || '—'}</span><input type="date" class="delivery-start-date-input" data-order-id="${order._id}" value="${deliveryStartDateVal}" /><button class="delivery-start-date-save" data-order-id="${order._id}">Save</button></div></td><td><div class="tiffin-end-date-cell"><span class="saved-date">${deliveryEndDateVal || '—'}</span><input type="date" class="delivery-end-date-input" data-order-id="${order._id}" value="${deliveryEndDateVal}" /><button class="delivery-end-date-save" data-order-id="${order._id}">Save</button></div></td>${deliveryAssignment}<td>${renderOrderAmountEditor(order)}</td>`
              : `<td>Pickup</td><td>${orderDateTime}</td><td><div class="tiffin-end-date-cell pickup-date-editor" data-order-id="${order._id}"><span class="saved-date">${pickupDateVal || '—'}</span><input type="date" class="pickup-date-input" data-order-id="${order._id}" value="${pickupDateVal}" /><button type="button" class="pickup-date-save" data-order-id="${order._id}">Save</button></div></td>`}
            <td>
              ${state.ordersFulfillment === 'delivery' ? `<select class="order-status-select" data-order-id="${order._id}" data-current-status="${order.status}">
                ${renderDeliveryStatusOptions(order.status, true, canCancel)}
              </select><span class="badge ${String(order.status).toLowerCase()}">${deliveryStatusLabel(order.status)}</span>${breakIndicator ? `<br>${breakIndicator}` : ''}` : renderPickupStatusControl(order._id, pickupStatus, canCancel)}
            </td>
            ${state.ordersFulfillment === 'pickup' ? `<td>${renderOrderAmountEditor(order)}</td>` : ''}
            <td class="order-feedback-cell">${renderAdminFeedbackCell(order, state.ordersFulfillment === 'delivery' ? 'delivery' : 'pickup')}</td>
          </tr>
        `;
        }).join('') || `<tr><td colspan="${state.ordersFulfillment === 'delivery' ? 13 : 11}">No ${state.ordersFulfillment} orders match the selected filters.</td></tr>`}
      </tbody>
    </table>
  `;

  table.querySelectorAll('.edit-tiffin-items-btn').forEach((button) => button.addEventListener('click', async () => {
    try {
      await openTiffinItemsEditor(button.dataset.orderId);
    } catch (error) {
      showAdminToast(error.message || 'Could not open tiffin order items.');
    }
  }));

  table.querySelectorAll('.order-ranking-save').forEach((button) => button.addEventListener('click', async () => {
    const input = table.querySelector(`.order-ranking-input[data-order-id="${button.dataset.orderId}"]`);
    const raw = input?.value?.trim();
    let ranking = null;
    if (raw !== '' && raw !== null && raw !== undefined) {
      const num = Number(raw);
      if (!Number.isInteger(num) || num < 1) {
        showAdminToast('Ranking must be a positive integer (1, 2, 3, etc.).');
        return;
      }
      ranking = num;
    }
    button.disabled = true;
    try {
      await api(`/orders/${button.dataset.orderId}/ranking`, {
        method: 'PUT',
        body: JSON.stringify({ ranking })
      });
      showAdminToast('Delivery ranking saved successfully.');
      await loadDashboardData();
    } catch (error) {
      showAdminToast(error.message || 'Could not save ranking.');
    } finally {
      button.disabled = false;
    }
  }));

  table.querySelectorAll('.order-ranking-input').forEach((input) => input.addEventListener('keydown', async (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const saveBtn = table.querySelector(`.order-ranking-save[data-order-id="${input.dataset.orderId}"]`);
      if (saveBtn) saveBtn.click();
    }
  }));

  table.querySelectorAll('.order-amount-save').forEach((button) => button.addEventListener('click', async () => {
    const fulfillment = button.dataset.fulfillment || state.ordersFulfillment || 'delivery';
    const input = table.querySelector(`.order-amount-input[data-order-id="${button.dataset.orderId}"][data-fulfillment="${fulfillment}"]`)
      || table.querySelector(`.order-amount-input[data-order-id="${button.dataset.orderId}"]`);
    const amount = Number(input?.value);
    if (!input || input.value.trim() === '' || !Number.isFinite(amount) || amount < 0) {
      showAdminToast('Enter a valid non-negative order amount.');
      return;
    }

    button.disabled = true;
    try {
      await api(`/orders/${button.dataset.orderId}/amount`, {
        method: 'PUT',
        body: JSON.stringify({ amount, fulfillment })
      });
      showAdminToast('Order amount saved successfully.');
      if (currentPaymentOrderId && String(currentPaymentOrderId) === String(button.dataset.orderId)) {
        await openPaymentHistoryModal(currentPaymentOrderId, currentPaymentFulfillment);
      }
      await loadDashboardData();
    } catch (error) {
      showAdminToast(error.message || 'Could not save order amount.');
    } finally {
      button.disabled = false;
    }
  }));

  table.querySelectorAll('.delivery-start-date-save').forEach((button) => button.addEventListener('click', async () => {
    const input = table.querySelector(`.delivery-start-date-input[data-order-id="${button.dataset.orderId}"]`);
    const startDate = input?.value;
    if (!startDate) return alert('Please choose a start date.');
    try {
      await api(`/orders/${button.dataset.orderId}/tiffin-end-date`, { method: 'PUT', body: JSON.stringify({ startDate }) });
      showAdminDateSaveToast();
      await renderOrdersTable();
    } catch (error) {
      alert(error.message || 'Could not update the start date');
    }
  }));

  table.querySelectorAll('.delivery-end-date-save').forEach((button) => button.addEventListener('click', async () => {
    const input = table.querySelector(`.delivery-end-date-input[data-order-id="${button.dataset.orderId}"]`);
    const endDate = input?.value;
    if (!endDate) return alert('Please choose an end date.');
    try {
      await api(`/orders/${button.dataset.orderId}/tiffin-end-date`, { method: 'PUT', body: JSON.stringify({ endDate }) });
      showAdminDateSaveToast();
      await renderOrdersTable();
    } catch (error) {
      alert(error.message || 'Could not update the end date');
    }
  }));

  table.querySelectorAll('.pickup-date-save').forEach((button) => button.addEventListener('click', async () => {
    const input = table.querySelector(`.pickup-date-input[data-order-id="${button.dataset.orderId}"]`);
    if (!input?.value) return alert('Please choose a pickup date.');
    try {
      await api(`/orders/${button.dataset.orderId}/pickup-date`, { method: 'PUT', body: JSON.stringify({ pickupDate: input.value }) });
      showAdminDateSaveToast();
      await renderOrdersTable();
    } catch (error) {
      alert(error.message || 'Could not update the pickup date');
    }
  }));

  table.querySelectorAll('.order-status-select').forEach((select) => select.addEventListener('change', async () => {
    const previous = select.dataset.currentStatus;
    const orderId = select.dataset.orderId;
    if (select.value === 'CANCELLED' && !window.confirm('Are you sure you want to cancel this order?')) {
      select.value = previous;
      return;
    }
    if (select.value === 'OUT_FOR_DELIVERY') {
      const memberSelect = table.querySelector(`.delivery-member-select[data-order-id="${orderId}"]`);
      if (!memberSelect?.value) {
        select.value = previous;
        showAdminToast('Choose a delivery member');
        return;
      }
    }
    if (select.value === 'BREAK') {
      openBreakDateModal(orderId, previous, select);
      return;
    }
    try {
      await api(`/orders/${orderId}/status`, { method: 'PUT', body: JSON.stringify({ status: select.value }) });
      await loadDashboardData();
    } catch (error) {
      select.value = previous;
      alert(error.message || 'Status update failed');
    }
  }));
  table.querySelectorAll('.delivery-member-select').forEach((select) => select.addEventListener('change', async () => {
    const previous = select.dataset.currentMember;
    if (!select.value) {
      select.value = previous;
      return;
    }
    try {
      await api(`/orders/${select.dataset.orderId}/assign`, { method: 'PUT', body: JSON.stringify({ deliveryMemberId: select.value }) });
      await loadDashboardData();
    } catch (error) {
      select.value = previous;
      alert(error.message || 'Assignment failed');
    }
  }));
  table.querySelectorAll('.pickup-status-select').forEach((select) => select.addEventListener('change', async () => {
    const previous = select.dataset.currentStatus;
    if (select.value === 'CANCELLED' && !window.confirm('Are you sure you want to cancel this order?')) {
      select.value = previous;
      return;
    }
    try {
      await api(`/orders/${select.dataset.orderId}/status`, { method: 'PUT', body: JSON.stringify({ status: select.value, fulfillment: 'pickup' }) });
      await loadDashboardData();
    } catch (error) {
      select.value = previous;
      alert(error.message || 'Pickup status update failed');
    }
  }));
  table.querySelectorAll('.assign-btn').forEach((btn) => btn.addEventListener('click', async () => {
    const select = table.querySelector(`.delivery-member-select[data-order-id="${btn.dataset.orderId}"]`);
    const deliveryMemberId = select.value;
    if (!deliveryMemberId) {
      alert('Please select a delivery member');
      return;
    }
    try {
      await api(`/orders/${btn.dataset.orderId}/assign`, { method: 'PUT', body: JSON.stringify({ deliveryMemberId }) });
      await loadDashboardData();
    } catch (error) {
      alert(error.message || 'Assignment failed');
    }
  }));

  table.querySelectorAll('.payment-history-btn').forEach((button) => button.addEventListener('click', async () => {
    try {
      const fulfillment = button.dataset.fulfillment || state.ordersFulfillment || 'delivery';
      await openPaymentHistoryModal(button.dataset.orderId, fulfillment);
    } catch (error) {
      showAdminToast(error.message || 'Could not open payment history.');
    }
  }));

  table.querySelectorAll('.open-comments-btn, .comment-more-link, .admin-feedback-preview').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        await openOrderCommentsModal(btn.dataset.orderId, btn.dataset.componentType);
      } catch (error) {
        showAdminToast(error.message || 'Could not open order comments.');
      }
    });
  });
}

function renderOrderRankingEditor(order) {
  const rankingVal = (order.deliveryRanking !== null && order.deliveryRanking !== undefined && order.deliveryRanking !== '')
    ? Number(order.deliveryRanking)
    : '';
  const displayVal = rankingVal !== '' ? rankingVal : '—';
  return `
    <div class="order-ranking-editor">
      <span class="saved-ranking" title="Saved ranking: ${displayVal}">${displayVal}</span>
      <input class="order-ranking-input" type="number" min="1" step="1" value="${rankingVal}" data-order-id="${order._id}" placeholder="—" aria-label="Delivery ranking" />
      <button type="button" class="order-ranking-save" data-order-id="${order._id}">Save</button>
    </div>
  `;
}

function renderOrderAmountEditor(order) {
  const fulfillment = state.ordersFulfillment || 'delivery';
  const amount = Number(order.totalAmount ?? order.orderAmount ?? order.tiffinPlan?.price ?? 0);
  return `
    <div class="order-amount-editor">
      <span>${currency(amount)}</span>
      <input class="order-amount-input" type="number" min="0" step="0.01" value="${amount.toFixed(2)}" data-order-id="${order._id}" data-fulfillment="${fulfillment}" aria-label="Order amount" />
      <button type="button" class="order-amount-save" data-order-id="${order._id}" data-fulfillment="${fulfillment}">Save</button>
      <button type="button" class="payment-history-btn" data-order-id="${order._id}" data-fulfillment="${fulfillment}">Payment History</button>
    </div>
  `;
}

let currentPaymentOrderId = null;
let currentPaymentFulfillment = 'delivery';
let currentEditCustomerId = null;

async function openPaymentHistoryModal(orderId, fulfillment) {
  if (!orderId) return;
  currentPaymentOrderId = orderId;
  currentPaymentFulfillment = fulfillment || state.ordersFulfillment || 'delivery';

  const modal = document.getElementById('paymentHistoryModal');
  const modalTitle = document.getElementById('paymentHistoryTitle');
  const formMessage = document.getElementById('paymentFormMessage');
  const table = document.getElementById('paymentHistoryTable');

  modalTitle.textContent = 'Payment History';
  formMessage.textContent = '';
  table.innerHTML = '<div class="table-empty-message">Loading payment history...</div>';

  try {
    const data = await api(`/orders/${orderId}/payments?fulfillment=${encodeURIComponent(currentPaymentFulfillment)}`);

    document.getElementById('paymentOrderId').textContent = data.orderId || '—';
    document.getElementById('paymentCustomerName').textContent = data.customerName || '—';
    document.getElementById('paymentOrderTotal').textContent = currency(data.totalAmount);
    document.getElementById('paymentTotalPaid').textContent = currency(data.totalPaid);
    document.getElementById('paymentOutstandingBalance').textContent = currency(data.outstandingBalance);

    let paymentStatus = 'Unpaid';
    if (data.totalPaid >= data.totalAmount) {
      paymentStatus = 'Paid';
    } else if (data.totalPaid > 0) {
      paymentStatus = 'Partially Paid';
    }
    document.getElementById('paymentStatus').textContent = paymentStatus;

    if (data.payments && data.payments.length > 0) {
      table.innerHTML = `
        <table>
          <thead>
            <tr>
              <th>Amount</th>
              <th>Date</th>
              <th>Method</th>
              <th>Notes</th>
              <th>Recorded</th>
            </tr>
          </thead>
          <tbody>
            ${data.payments.map((payment) => `
              <tr>
                <td>${currency(payment.amount)}</td>
                <td>${payment.paymentDate ? new Date(payment.paymentDate).toLocaleDateString('en-US', { timeZone: 'America/Vancouver' }) : '—'}</td>
                <td>${escHtml(payment.method)}</td>
                <td>${escHtml(payment.notes || '—')}</td>
                <td>${payment.createdAt ? new Date(payment.createdAt).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Vancouver' }) : '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else {
      table.innerHTML = '<div class="table-empty-message">No payments recorded yet.</div>';
    }

    document.getElementById('paymentDate').value = getLocalDateString(new Date());
    document.getElementById('paymentAmount').value = '';
    document.getElementById('paymentMethod').value = '';
    document.getElementById('paymentNotes').value = '';

    modal.hidden = false;
  } catch (error) {
    table.innerHTML = '<div class="table-empty-message">Failed to load payment history.</div>';
    showAdminToast(error.message || 'Could not load payment history.');
  }
}

function closePaymentHistoryModal() {
  const modal = document.getElementById('paymentHistoryModal');
  modal.hidden = true;
  currentPaymentOrderId = null;
  currentPaymentFulfillment = 'delivery';
}


let currentCommentOrderId = null;
let currentCommentComponentType = null;

async function openOrderCommentsModal(orderId, componentType) {
  if (!orderId) return;
  currentCommentOrderId = orderId;
  currentCommentComponentType = componentType || 'delivery';

  const modal = document.getElementById('orderCommentsModal');
  const infoEl = document.getElementById('orderCommentsOrderInfo');
  const msgEl = document.getElementById('orderCommentsMessage');
  const inputEl = document.getElementById('orderCommentInput');
  const orderIdInput = document.getElementById('orderCommentOrderId');
  const compInput = document.getElementById('orderCommentComponentType');
  const charCountEl = document.getElementById('orderCommentCharCount');

  if (orderIdInput) orderIdInput.value = orderId;
  if (compInput) compInput.value = currentCommentComponentType;
  if (msgEl) { msgEl.textContent = ''; msgEl.className = 'form-message'; }
  if (inputEl) { inputEl.value = ''; }
  if (charCountEl) { charCountEl.textContent = '0'; }

  // Find order in state.orders
  let order = (state.orders || []).find((o) => String(o._id) === String(orderId));

  if (infoEl) {
    const cust = (order && (order.customer || order.customerSnapshot)) || {};
    const custName = [cust.firstName, cust.lastName].filter(Boolean).join(' ') || cust.name || 'Customer';
    const orderNum = order ? (order.orderId || order._id) : orderId;
    const compLabel = currentCommentComponentType === 'pickup' ? 'Pickup' : 'Delivery';
    infoEl.innerHTML = `
      <div class="order-info-chip"><strong>Order:</strong> #${escHtml(orderNum)}</div>
      <div class="order-info-chip"><strong>Customer:</strong> ${escHtml(custName)}</div>
      <div class="order-info-chip"><span class="order-info-component ${currentCommentComponentType}">${escHtml(compLabel)}</span></div>
    `;
  }

  renderOrderCommentsConversation(order, currentCommentComponentType);

  if (modal) modal.hidden = false;

  // Also fetch latest from backend
  try {
    const data = await api(`/orders/${encodeURIComponent(orderId)}/comments?fulfillment=${encodeURIComponent(currentCommentComponentType)}`);
    if (data && Array.isArray(data.comments)) {
      if (order) {
        if (!order.comments) order.comments = [];
        // Update in-memory comments for this fulfillment
        order.comments = order.comments.filter((c) => c.fulfillment !== currentCommentComponentType).concat(data.comments);
      }
      renderOrderCommentsConversation(order || { _id: orderId, comments: data.comments }, currentCommentComponentType);
    }
  } catch (err) {
    // Silent fallback to existing in-memory comments
  }
}

function renderOrderCommentsConversation(order, componentType) {
  const listEl = document.getElementById('orderCommentsList');
  if (!listEl) return;
  const comments = getOrderComments(order, componentType);
  if (!comments.length) {
    listEl.innerHTML = `
      <div class="comments-empty-message">
        <div class="comments-empty-icon">💬</div>
        <div class="comments-empty-text">No comments yet for this order.</div>
        <div class="comments-empty-subtext">Send a message below to start the conversation with the customer.</div>
      </div>
    `;
    return;
  }

  listEl.innerHTML = comments.map((c) => {
    const isAdmin = c.authorType === 'admin';
    const authorBadgeClass = isAdmin ? 'author-admin badge-admin' : 'author-customer badge-customer';
    const bubbleClass = isAdmin ? 'admin-comment comment-from-admin' : 'customer-comment comment-from-customer';
    const authorLabel = isAdmin ? 'Admin' : (c.authorName || 'Customer');
    const timeStr = c.createdAt
      ? new Date(c.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Vancouver' })
      : '';
    return `
      <div class="comment-bubble ${bubbleClass}">
        <div class="comment-bubble-header comment-bubble-meta">
          <span class="comment-author-badge comment-author ${authorBadgeClass}">${escHtml(authorLabel)}</span>
          <span class="comment-timestamp comment-time">${escHtml(timeStr)}</span>
        </div>
        <div class="comment-bubble-text comment-text">${escHtml(c.text)}</div>
      </div>
    `;
  }).join('');

  listEl.scrollTop = listEl.scrollHeight;
}

function closeOrderCommentsModal() {
  const modal = document.getElementById('orderCommentsModal');
  if (modal) modal.hidden = true;
  currentCommentOrderId = null;
  currentCommentComponentType = null;
  const inputEl = document.getElementById('orderCommentInput');
  if (inputEl) inputEl.value = '';
  const msgEl = document.getElementById('orderCommentsMessage');
  if (msgEl) { msgEl.textContent = ''; msgEl.className = 'form-message'; }
}

function openBreakDateModal(orderId, previousStatus, selectElement) {
  const modal = document.getElementById('breakDateModal');
  const orderIdInput = document.getElementById('breakDateOrderId');
  const startInput = document.getElementById('breakStartDateInput');
  const endInput = document.getElementById('breakEndDateInput');
  const errorEl = document.getElementById('breakDateModalError');

  if (!modal || !orderIdInput || !startInput || !endInput) return;

  orderIdInput.value = orderId;
  if (errorEl) errorEl.textContent = '';

  const order = (state.orders || []).find((o) => String(o._id) === String(orderId));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(new Date());
  startInput.value = order?.breakStartDate ? getDateInputValue(order.breakStartDate) : today;
  endInput.value = order?.breakEndDate ? getDateInputValue(order.breakEndDate) : today;

  modal.dataset.previousStatus = previousStatus || '';
  modal._selectElement = selectElement;
  modal.hidden = false;
  startInput.focus();
}

function closeBreakDateModal(revert = false) {
  const modal = document.getElementById('breakDateModal');
  if (!modal) return;
  if (revert && modal._selectElement && modal.dataset.previousStatus) {
    modal._selectElement.value = modal.dataset.previousStatus;
  }
  modal.hidden = true;
  modal._selectElement = null;
  const errorEl = document.getElementById('breakDateModalError');
  if (errorEl) errorEl.textContent = '';
}

async function openEditCustomerModal(customerId) {
  if (!customerId) return;
  currentEditCustomerId = customerId;

  const modal = document.getElementById('customerEditModal');
  const formMessage = document.getElementById('customerEditMessage');

  if (formMessage) formMessage.textContent = '';

  try {
    const data = await api(`/customers/${customerId}`);
    const customer = data.customer || {};

    const idInput = document.getElementById('editCustomerId');
    if (idInput) idInput.value = customer._id || '';

    const fullName = [customer.firstName, customer.lastName].filter(Boolean).join(' ');
    const nameInput = document.getElementById('editCustomerName');
    if (nameInput) nameInput.value = fullName;

    const firstNameInput = document.getElementById('editCustomerFirstName');
    if (firstNameInput) firstNameInput.value = customer.firstName || '';

    const lastNameInput = document.getElementById('editCustomerLastName');
    if (lastNameInput) lastNameInput.value = customer.lastName || '';

    const phoneInput = document.getElementById('editCustomerPhone');
    if (phoneInput) phoneInput.value = customer.phone || '';

    const emailInput = document.getElementById('editCustomerEmail');
    if (emailInput) emailInput.value = customer.email || '';

    const areaInput = document.getElementById('editCustomerArea');
    if (areaInput) areaInput.value = customer.area || '';

    const addressInput = document.getElementById('editCustomerAddress');
    if (addressInput) addressInput.value = customer.address || '';

    if (modal) modal.hidden = false;
  } catch (error) {
    showAdminToast(error.message || 'Could not load customer details.');
  }
}

function openAddCustomerModal() {
  const modal = document.getElementById('customerAddModal');
  const form = document.getElementById('customerAddForm');
  if (form) form.reset();
  const formMessage = document.getElementById('customerAddMessage');
  if (formMessage) formMessage.textContent = '';
  const fieldsSection = document.getElementById('customerAddFormFields');
  if (fieldsSection) fieldsSection.hidden = false;
  const successSection = document.getElementById('customerAddSuccessSection');
  if (successSection) successSection.hidden = true;
  const tempPassInput = document.getElementById('addCustomerTempPassword');
  if (tempPassInput) tempPassInput.value = '';
  const copyFeedback = document.getElementById('copyPasswordFeedback');
  if (copyFeedback) copyFeedback.textContent = '';
  if (modal) modal.hidden = false;
}

function closeAddCustomerModal() {
  const modal = document.getElementById('customerAddModal');
  if (modal) modal.hidden = true;
  const form = document.getElementById('customerAddForm');
  if (form) form.reset();
  const formMessage = document.getElementById('customerAddMessage');
  if (formMessage) formMessage.textContent = '';
  const fieldsSection = document.getElementById('customerAddFormFields');
  if (fieldsSection) fieldsSection.hidden = false;
  const successSection = document.getElementById('customerAddSuccessSection');
  if (successSection) successSection.hidden = true;
  const tempPassInput = document.getElementById('addCustomerTempPassword');
  if (tempPassInput) tempPassInput.value = '';
  const copyFeedback = document.getElementById('copyPasswordFeedback');
  if (copyFeedback) copyFeedback.textContent = '';
}

function closeEditCustomerModal() {
  const modal = document.getElementById('customerEditModal');
  if (modal) modal.hidden = true;
  currentEditCustomerId = null;
  const form = document.getElementById('customerEditForm');
  if (form) form.reset();
  const formMessage = document.getElementById('customerEditMessage');
  if (formMessage) formMessage.textContent = '';
}

if (window.location.pathname.endsWith('/dashboard.html')) {
  document.getElementById('paymentHistoryCloseBtn')?.addEventListener('click', closePaymentHistoryModal);
  document.getElementById('cancelPaymentBtn')?.addEventListener('click', closePaymentHistoryModal);

  document.getElementById('orderCommentsCloseBtn')?.addEventListener('click', closeOrderCommentsModal);
  document.getElementById('orderCommentsModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeOrderCommentsModal();
  });
  document.getElementById('orderCommentInput')?.addEventListener('input', (e) => {
    const charEl = document.getElementById('orderCommentCharCount');
    if (charEl) charEl.textContent = e.target.value.length;
  });

  document.getElementById('orderCommentsForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const orderId = document.getElementById('orderCommentOrderId')?.value;
    const componentType = document.getElementById('orderCommentComponentType')?.value || 'delivery';
    const inputEl = document.getElementById('orderCommentInput');
    const msgEl = document.getElementById('orderCommentsMessage');
    const submitBtn = document.getElementById('orderCommentSubmitBtn');

    if (!orderId || !inputEl) return;
    const text = inputEl.value.trim();
    if (msgEl) { msgEl.textContent = ''; msgEl.className = 'form-message'; }

    if (!text) {
      if (msgEl) { msgEl.textContent = 'Comment text cannot be empty.'; msgEl.className = 'form-message error'; }
      return;
    }
    if (text.length > 2000) {
      if (msgEl) { msgEl.textContent = 'Comment must be 2,000 characters or fewer.'; msgEl.className = 'form-message error'; }
      return;
    }

    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Sending…'; }

    try {
      const data = await api(`/orders/${encodeURIComponent(orderId)}/comments`, {
        method: 'POST',
        body: JSON.stringify({ fulfillment: componentType, text })
      });

      inputEl.value = '';
      const charEl = document.getElementById('orderCommentCharCount');
      if (charEl) charEl.textContent = '0';

      // Update in-memory order
      let order = (state.orders || []).find((o) => String(o._id) === String(orderId));
      if (order) {
        if (!order.comments) order.comments = [];
        if (data.comment) order.comments.push(data.comment);
      }

      renderOrderCommentsConversation(order || { _id: orderId, comments: data.comments || [] }, componentType);

      // Update the table cell without full reload
      const table = document.getElementById('ordersTable');
      if (table) {
        const cell = table.querySelector(`.order-comments-cell [data-order-id="${orderId}"][data-component-type="${componentType}"]`)?.closest('.order-comments-cell')
          || table.querySelector(`.order-feedback-cell [data-order-id="${orderId}"][data-component-type="${componentType}"]`)?.closest('.order-feedback-cell');
        if (cell && order) {
          cell.innerHTML = renderAdminFeedbackCell(order, componentType);
        }
      }

      if (msgEl) {
        msgEl.textContent = 'Comment sent!';
        msgEl.className = 'form-message success';
        setTimeout(() => { if (msgEl.textContent === 'Comment sent!') msgEl.textContent = ''; }, 3000);
      }
    } catch (err) {
      if (msgEl) {
        msgEl.textContent = err.message || 'Could not send comment.';
        msgEl.className = 'form-message error';
      }
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Send Comment'; }
    }
  });

  document.getElementById('breakDateModalCloseBtn')?.addEventListener('click', () => closeBreakDateModal(true));
  document.getElementById('breakDateModalCancelBtn')?.addEventListener('click', () => closeBreakDateModal(true));
  document.getElementById('breakDateModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeBreakDateModal(true);
  });
  document.getElementById('breakDateForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const orderId = document.getElementById('breakDateOrderId')?.value;
    const startInput = document.getElementById('breakStartDateInput');
    const endInput = document.getElementById('breakEndDateInput');
    const errorEl = document.getElementById('breakDateModalError');
    const saveBtn = document.getElementById('breakDateModalSaveBtn');

    const startDate = startInput?.value?.trim();
    const endDate = endInput?.value?.trim();

    if (!startDate || !endDate) {
      if (errorEl) errorEl.textContent = 'Both Break From Date and Break To Date are required.';
      return;
    }
    if (endDate < startDate) {
      if (errorEl) errorEl.textContent = 'Break To Date cannot be earlier than Break From Date.';
      return;
    }

    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
    if (errorEl) errorEl.textContent = '';

    try {
      await api(`/orders/${encodeURIComponent(orderId)}/break`, {
        method: 'PUT',
        body: JSON.stringify({
          status: 'BREAK',
          breakStartDate: startDate,
          breakEndDate: endDate
        })
      });
      closeBreakDateModal(false);
      await loadDashboardData();
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message || 'Failed to save break period.';
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Break'; }
    }
  });

  document.getElementById('customerEditCloseBtn')?.addEventListener('click', closeEditCustomerModal);
  document.getElementById('cancelCustomerBtn')?.addEventListener('click', closeEditCustomerModal);

  // Close modal when backdrop is clicked
  document.getElementById('customerEditModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeEditCustomerModal();
  });

  // Add Customer Modal handlers
  document.getElementById('addCustomerBtn')?.addEventListener('click', openAddCustomerModal);
  document.getElementById('customerAddCloseBtn')?.addEventListener('click', closeAddCustomerModal);
  document.getElementById('cancelAddCustomerBtn')?.addEventListener('click', closeAddCustomerModal);
  document.getElementById('doneAddCustomerBtn')?.addEventListener('click', closeAddCustomerModal);
  document.getElementById('customerAddModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeAddCustomerModal();
  });

  document.getElementById('copyCustomerTempPasswordBtn')?.addEventListener('click', async () => {
    const tempPassInput = document.getElementById('addCustomerTempPassword');
    const feedback = document.getElementById('copyPasswordFeedback');
    const val = tempPassInput ? tempPassInput.value : '';
    if (!val) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
      } else {
        tempPassInput.select();
        document.execCommand('copy');
      }
      if (feedback) feedback.textContent = 'Password copied to clipboard!';
    } catch (_err) {
      if (feedback) feedback.textContent = 'Failed to copy. Please select and copy manually.';
    }
  });

  document.getElementById('customerAddForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();

    const nameInput = document.getElementById('addCustomerName');
    const emailInput = document.getElementById('addCustomerEmail');
    const phoneInput = document.getElementById('addCustomerPhone');
    const areaInput = document.getElementById('addCustomerArea');
    const addressInput = document.getElementById('addCustomerAddress');
    const formMessage = document.getElementById('customerAddMessage');
    const createBtn = document.getElementById('createCustomerBtn');

    const name = nameInput ? nameInput.value.trim() : '';
    const email = emailInput ? emailInput.value.trim() : '';
    const phone = phoneInput ? phoneInput.value.trim() : '';
    const area = areaInput ? areaInput.value.trim() : '';
    const address = addressInput ? addressInput.value.trim() : '';

    if (!name) {
      if (formMessage) formMessage.textContent = 'Name is required.';
      return;
    }
    if (!email) {
      if (formMessage) formMessage.textContent = 'Email is required.';
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (formMessage) formMessage.textContent = 'Please enter a valid email address.';
      return;
    }
    if (!phone) {
      if (formMessage) formMessage.textContent = 'Phone number is required.';
      return;
    }
    if (!/^[\d+\-()\s]{7,40}$/.test(phone) || !/\d/.test(phone)) {
      if (formMessage) formMessage.textContent = 'Please enter a valid phone number.';
      return;
    }
    if (!area) {
      if (formMessage) formMessage.textContent = 'Area is required.';
      return;
    }
    if (!address) {
      if (formMessage) formMessage.textContent = 'Address is required.';
      return;
    }

    if (createBtn && createBtn.disabled) return;
    if (createBtn) {
      createBtn.disabled = true;
      createBtn.textContent = 'Creating...';
    }
    if (formMessage) formMessage.textContent = '';

    try {
      const response = await api('/customers', {
        method: 'POST',
        body: JSON.stringify({ name, email, phone, area, address })
      });

      const tempPassword = response.temporaryPassword || 'hello@123';
      const tempPassInput = document.getElementById('addCustomerTempPassword');
      if (tempPassInput) tempPassInput.value = tempPassword;

      const fieldsSection = document.getElementById('customerAddFormFields');
      if (fieldsSection) fieldsSection.hidden = true;
      const successSection = document.getElementById('customerAddSuccessSection');
      if (successSection) successSection.hidden = false;

      showAdminToast('Customer created successfully.');
      await renderCustomersTable();
    } catch (error) {
      if (formMessage) formMessage.textContent = error.message || 'Could not create customer.';
    } finally {
      if (createBtn) {
        createBtn.disabled = false;
        createBtn.textContent = 'Create Customer';
      }
    }
  });

  // Keep name and hidden firstName/lastName in sync
  document.getElementById('editCustomerName')?.addEventListener('input', (e) => {
    const parts = e.target.value.trim().split(/\s+/).filter(Boolean);
    const fnEl = document.getElementById('editCustomerFirstName');
    const lnEl = document.getElementById('editCustomerLastName');
    if (fnEl) fnEl.value = parts[0] || '';
    if (lnEl) lnEl.value = parts.slice(1).join(' ');
  });

  document.getElementById('customerEditForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentEditCustomerId) return;

    const nameInput = document.getElementById('editCustomerName');
    const firstNameInput = document.getElementById('editCustomerFirstName');
    const lastNameInput = document.getElementById('editCustomerLastName');
    const phoneInput = document.getElementById('editCustomerPhone');
    const emailInput = document.getElementById('editCustomerEmail');
    const areaInput = document.getElementById('editCustomerArea');
    const addressInput = document.getElementById('editCustomerAddress');
    const formMessage = document.getElementById('customerEditMessage');
    const saveBtn = document.getElementById('saveCustomerBtn');

    let name = nameInput ? nameInput.value.trim() : '';
    let firstName = firstNameInput ? firstNameInput.value.trim() : '';
    let lastName = lastNameInput ? lastNameInput.value.trim() : '';
    const phone = phoneInput ? phoneInput.value.trim() : '';
    const email = emailInput ? emailInput.value.trim() : '';
    const area = areaInput ? areaInput.value.trim() : '';
    const address = addressInput ? addressInput.value.trim() : '';

    if (name) {
      const parts = name.split(/\s+/).filter(Boolean);
      firstName = parts[0] || '';
      lastName = parts.slice(1).join(' ') || parts[0] || 'Customer';
    } else if (firstName || lastName) {
      name = [firstName, lastName].filter(Boolean).join(' ');
    }

    if (!name && !firstName) {
      if (formMessage) formMessage.textContent = 'Name is required.';
      return;
    }

    if (!phone) {
      if (formMessage) formMessage.textContent = 'Phone number is required.';
      return;
    }

    if (!/^[\d+\-()\s]{7,40}$/.test(phone) || !/\d/.test(phone)) {
      if (formMessage) formMessage.textContent = 'Please enter a valid phone number.';
      return;
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (formMessage) formMessage.textContent = 'Please enter a valid email address.';
      return;
    }

    if (saveBtn && saveBtn.disabled) {
      if (formMessage) formMessage.textContent = 'Saving is already in progress. Please wait.';
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
    }
    if (formMessage) formMessage.textContent = '';

    try {
      await api(`/customers/${currentEditCustomerId}`, {
        method: 'PUT',
        body: JSON.stringify({ name, firstName, lastName, phone, email, area, address })
      });

      showAdminToast('Customer details updated successfully.');
      closeEditCustomerModal();
      await renderCustomersTable();
    } catch (error) {
      if (formMessage) formMessage.textContent = error.message || 'Could not save customer details.';
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Changes';
      }
    }
  });

  document.getElementById('addPaymentForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentPaymentOrderId) return;

    const amountInput = document.getElementById('paymentAmount');
    const dateInput = document.getElementById('paymentDate');
    const methodInput = document.getElementById('paymentMethod');
    const notesInput = document.getElementById('paymentNotes');
    const formMessage = document.getElementById('paymentFormMessage');
    const submitBtn = document.getElementById('addPaymentBtn');

    const amount = Number(amountInput?.value);
    const paymentDate = dateInput?.value;
    const method = methodInput?.value;
    const notes = notesInput?.value;

    if (!amount || amount <= 0) {
      formMessage.textContent = 'Please enter a valid payment amount greater than 0.';
      return;
    }

    if (!paymentDate) {
      formMessage.textContent = 'Please select a payment date.';
      return;
    }

    if (!method) {
      formMessage.textContent = 'Please select a payment method.';
      return;
    }

    if (submitBtn.disabled) {
      formMessage.textContent = 'Payment is already being saved. Please wait.';
      return;
    }

    submitBtn.disabled = true;
    formMessage.textContent = 'Saving payment...';

    try {
      await api(`/orders/${currentPaymentOrderId}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount, paymentDate, method, notes, fulfillment: currentPaymentFulfillment })
      });

      showAdminToast('Payment recorded successfully.');
      await openPaymentHistoryModal(currentPaymentOrderId, currentPaymentFulfillment);
      await loadDashboardData();
    } catch (error) {
      formMessage.textContent = error.message || 'Could not save payment.';
    } finally {
      submitBtn.disabled = false;
    }
  });
}

const TIFFIN_SIZE_ALIASES = {
  small: 'small',
  '8 oz': 'small',
  '8oz': 'small',
  medium: 'medium',
  '12 oz': 'medium',
  '12oz': 'medium',
  large: 'large',
  big: 'large',
  '16 oz': 'large',
  '16oz': 'large'
};
const TIFFIN_SIZE_LABELS = { small: 'Small', medium: 'Medium', large: 'Large' };
const TIFFIN_ITEM_ORDER = ['dal', 'curry', 'chapati', 'rice', 'curd'];
const TIFFIN_PREP_FROM_ITEM = {
  dal: (size) => `${size}Dal`,
  curry: (size) => `${size}Curry`,
  curd: (size) => (size === 'large' ? 'bigCurd' : size === 'small' ? 'smallCurd' : null),
  chapati: () => 'chapathi',
  rice: () => 'riceBox'
};
const TIFFIN_PREP_TO_ROW = {
  smallDal: { itemKey: 'dal', size: 'small' },
  mediumDal: { itemKey: 'dal', size: 'medium' },
  largeDal: { itemKey: 'dal', size: 'large' },
  smallCurry: { itemKey: 'curry', size: 'small' },
  mediumCurry: { itemKey: 'curry', size: 'medium' },
  largeCurry: { itemKey: 'curry', size: 'large' },
  smallCurd: { itemKey: 'curd', size: 'small' },
  bigCurd: { itemKey: 'curd', size: 'large' },
  chapathi: { itemKey: 'chapati', size: '' },
  riceBox: { itemKey: 'rice', size: '' }
};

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

const CANONICAL_DELIVERY_ITEM_NAMES = {
  dal: 'Dal',
  curry: 'Curry',
  chapati: 'Chapati',
  rice: 'Rice',
  curd: 'Curd'
};

function normalizeDeliveryItemKey(name) {
  let value = String(name || '').trim().toLowerCase();
  if (!value) return '';
  value = value.replace(/^(small|medium|large|big)\s+/, '');
  if (/\bchapath?i\b|\bchapatti\b/.test(value) || value === 'chapati') return 'chapati';
  if (value === 'dal' || /\bdal\b/.test(value)) return 'dal';
  if (value === 'curry' || /\bcurr(?:y|ies)\b/.test(value)) return 'curry';
  if (value === 'curd' || /\bcurd\b/.test(value)) return 'curd';
  if (value === 'rice' || /\brice\b/.test(value)) return 'rice';
  return value;
}

function parseDeliverySizeToken(quantity) {
  const value = String(quantity || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return TIFFIN_SIZE_ALIASES[value] || '';
}

function collectDeliveryPlanRows(plan) {
  const items = plan?.items || {};
  const rows = [];
  const dynamicItems = Array.isArray(items.dynamicItems) ? items.dynamicItems : [];
  for (const item of dynamicItems) {
    const name = String(item?.name || '').trim();
    if (!name) continue;
    rows.push({ name, quantity: item.quantity });
  }

  if (items.dal) rows.push({ name: 'Dal', quantity: items.dal });
  if (items.curry) rows.push({ name: 'Curry', quantity: items.curry });
  const chapatiCount = items.chapati ?? items.chapathi;
  if (Number(chapatiCount) > 0) rows.push({ name: 'Chapati', quantity: chapatiCount });
  if (Number(items.rice) > 0) rows.push({ name: 'Rice', quantity: items.rice });
  if (items.curd) rows.push({ name: 'Curd', quantity: items.curd });
  return rows;
}

function extractDeliveryCatalogItems(plans = []) {
  const byKey = new Map();
  for (const plan of plans) {
    for (const row of collectDeliveryPlanRows(plan)) {
      const key = normalizeDeliveryItemKey(row.name);
      if (!key) continue;
      const size = parseDeliverySizeToken(row.quantity);
      const displayName = CANONICAL_DELIVERY_ITEM_NAMES[key] || (row.name ? row.name[0].toUpperCase() + row.name.slice(1) : row.name);
      const existing = byKey.get(key) || { key, name: displayName, sizes: [] };
      if (!byKey.has(key)) byKey.set(key, existing);
      if (size && !existing.sizes.includes(size)) existing.sizes.push(size);
    }
  }
  const sizeOrder = ['small', 'medium', 'large'];
  const catalog = [...byKey.values()].map((item) => {
    const sizes = item.key === 'chapati' ? [] : item.sizes.slice().sort((a, b) => sizeOrder.indexOf(a) - sizeOrder.indexOf(b));
    return { key: item.key, name: item.name, sizes, supportsSize: item.key !== 'chapati' && sizes.length > 0 };
  });
  catalog.sort((a, b) => {
    const aIndex = TIFFIN_ITEM_ORDER.indexOf(a.key);
    const bIndex = TIFFIN_ITEM_ORDER.indexOf(b.key);
    if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? 99 : aIndex) - (bIndex === -1 ? 99 : bIndex);
    return a.name.localeCompare(b.name);
  });
  return catalog;
}

function unwrapDeliveryPlansResponse(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.plans)) return data.plans;
  return [];
}

function summarizeDeliveryPlansPayload(data) {
  const plans = unwrapDeliveryPlansResponse(data);
  return {
    topLevelType: Array.isArray(data) ? 'array' : (data && typeof data === 'object' ? `object:${Object.keys(data).join(',')}` : typeof data),
    planCount: plans.length,
    plans: plans.map((plan) => ({
      displayName: plan.displayName,
      packageType: plan.packageType,
      size: plan.size,
      active: plan.active,
      itemShape: plan.items == null
        ? 'missing'
        : (Array.isArray(plan.items) ? 'array' : `object:${Object.keys(plan.items).join(',')}`),
      dal: plan.items?.dal ?? null,
      curry: plan.items?.curry ?? null,
      chapati: plan.items?.chapati ?? plan.items?.chapathi ?? null,
      rice: plan.items?.rice ?? null,
      curd: plan.items?.curd ?? null,
      dynamicItems: Array.isArray(plan.items?.dynamicItems)
        ? plan.items.dynamicItems.map((item) => ({ name: item?.name, quantity: item?.quantity }))
        : []
    }))
  };
}

function getCanonicalIdentity(item) {
  if (!item) return '';
  if (item.productId) return `product:${String(item.productId)}`;

  if (item.preparationType && TIFFIN_PREP_TO_ROW[item.preparationType]) {
    return item.preparationType;
  }

  const name = String(item.productName || '').toLowerCase();
  const size = /\b(big|large)\b/.test(name)
    ? 'large'
    : /\b(medium|med)\b/.test(name)
      ? 'medium'
      : 'small';
  if (/\b(dal)\b/.test(name)) return `${size}Dal`;
  if (/\b(curry|curries)\b/.test(name)) return `${size}Curry`;
  if (/\b(curd)\b/.test(name)) return size === 'large' ? 'bigCurd' : 'smallCurd';
  if (/\b(chapathi|chapati|chapatti)\b/.test(name)) return 'chapathi';
  if (/\b(rice)\b/.test(name)) return 'riceBox';

  const rawKey = normalizeDeliveryItemKey(item.itemKey || item.productName);
  const normalizedSize = parseDeliverySizeToken(item.size) || (item.size ? String(item.size).toLowerCase() : '');

  const prepFactory = TIFFIN_PREP_FROM_ITEM[rawKey];
  if (prepFactory) {
    const resolvedType = normalizedSize ? prepFactory(normalizedSize) : prepFactory();
    if (resolvedType && TIFFIN_PREP_TO_ROW[resolvedType]) {
      return resolvedType;
    }
  }

  return normalizedSize ? `${rawKey}:${normalizedSize}` : rawKey;
}

function createEmptyAddItemRow() {
  return { id: ++tiffinEditorRowSeq, itemKey: '', customName: '', size: '', quantity: '1', isCustom: false };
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

function getOrderPackageDefaults(order) {
  if (!order) return { baseQuantities: new Map(), hasPackage: false };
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
        const ident = getCanonicalIdentity(item);
        if (ident) {
          baseQuantities.set(ident, (baseQuantities.get(ident) || 0) + (Number(item.quantity) || 0));
        }
      }
    }
  }

  return { baseQuantities, hasPackage, pkgType, pkgSize };
}

function extractAdditionalTiffinItems(order) {
  if (!order || !Array.isArray(order.tiffinItems) || !order.tiffinItems.length) {
    return [];
  }

  const { baseQuantities, hasPackage } = getOrderPackageDefaults(order);
  const additional = [];

  for (const item of order.tiffinItems) {
    const ident = getCanonicalIdentity(item);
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

function renderAdditionalTiffinItems(order) {
  const additional = extractAdditionalTiffinItems(order);
  if (!additional.length) return '';
  const entries = additional.map((item) => {
    const rawName = item.productName || 'Additional Item';
    const compact = formatCompactItemName(rawName);
    const qty = Number(item.quantity) || 1;
    return `<div class="additional-item-entry" title="${escHtml(rawName)} × ${qty}">- ${escHtml(compact)} × ${qty}</div>`;
  }).join('');
  return `
    <div class="order-additional-items">
      <div class="additional-items-heading">Additional Items:</div>
      ${entries}
    </div>
  `;
}

async function openTiffinItemsEditor(orderId) {
  const [orderResponse, deliveryPlansResponse] = await Promise.all([
    api(`/orders/${orderId}`),
    api('/delivery-plans')
  ]);
  const order = orderResponse.order;
  const isDeliveryTiffin = isDeliveryTiffinOrder(order);
  if (!isDeliveryTiffin) throw new Error('Only delivery tiffin orders can edit preparation items.');

  tiffinEditorOrder = order;
  tiffinEditorCatalog = extractDeliveryCatalogItems(deliveryPlansResponse.plans || []);
  let savedItems = (order.tiffinItems || []).map((item) => ({ ...item }));
  const { baseQuantities, hasPackage } = getOrderPackageDefaults(order);
  if (!savedItems.length && hasPackage && baseQuantities.size > 0) {
    savedItems = [...baseQuantities.entries()].map(([prepType, qty]) => {
      const row = TIFFIN_PREP_TO_ROW[prepType];
      const rawName = {
        smallDal: 'Small Dal',
        mediumDal: 'Medium Dal',
        largeDal: 'Large Dal',
        smallCurry: 'Small Curry',
        mediumCurry: 'Medium Curry',
        largeCurry: 'Large Curry',
        smallCurd: 'Small Curd',
        bigCurd: 'Big Curd',
        chapathi: 'Chapathi',
        riceBox: 'Rice Box'
      }[prepType] || prepType;
      return {
        productId: null,
        productName: rawName,
        category: 'Tiffin Preparation',
        preparationType: prepType,
        quantity: qty,
        originalQuantity: qty,
        additionalQuantity: 0,
        isAdditional: false,
        itemKey: row?.itemKey || null,
        size: row?.size || null
      };
    });
  }
  tiffinEditorItems = savedItems.map((item) => {
    const ident = getCanonicalIdentity(item);
    const defaultQty = baseQuantities.get(ident) || 0;
    const originalQuantity = defaultQty > 0
      ? defaultQty
      : (Number.isInteger(item.originalQuantity) ? item.originalQuantity : (!item.isAdditional ? (Number(item.quantity) || 1) : 0));
    const additionalQuantity = defaultQty > 0
      ? Math.max(0, (Number(item.quantity) || 1) - defaultQty)
      : (Number.isInteger(item.additionalQuantity) ? item.additionalQuantity : (item.isAdditional ? (Number(item.quantity) || 1) : 0));
    return {
      ...item,
      quantity: Number(item.quantity) || 1,
      originalQuantity,
      additionalQuantity,
      isAdditional: Boolean(additionalQuantity > 0 || (defaultQty === 0 && item.isAdditional))
    };
  });
  tiffinEditorAdditionalRows = [createEmptyAddItemRow()];

  const customer = (order.customer && typeof order.customer === 'object' ? order.customer : order.customerDoc) || {};
  const customerName = [customer.firstName, customer.lastName].filter(Boolean).join(' ') || '—';
  const planItems = (order.items || []).filter((item) => (item.fulfillment || order.fulfillment) === 'delivery' && (
    item.category === 'Tiffin Plans' ||
    ['full meal', 'curry-only'].includes(String(item.category || '').toLowerCase()) ||
    /^(?:Tiffin Plan\s*[-—–:]\s*)?(?:Full Meal Package|Curry(?:-|\s+)Only Package)\s*\(/i.test(item.productName) ||
    /^(?:Full Meal|Curry(?:-|\s+)Only|Trial Pack|Trial Curry)\b/i.test(item.productName)
  ));
  const displayPlanItems = planItems.length ? planItems : (order.items || []).filter((item) => (item.fulfillment || order.fulfillment) === 'delivery');
  const packageSummary = displayPlanItems.length
    ? displayPlanItems.map((item) => `${item.productName} × ${Number(item.quantity) || 0}`).join(', ')
    : order.tiffinPlan?.displayName
      ? `${order.tiffinPlan.displayName} × 1`
      : order.tiffinPlan?.packageType
        ? `${order.tiffinPlan.packageType === 'curry-only' ? 'Curry-Only' : 'Full Meal'} Package${order.tiffinPlan.size ? ` — ${order.tiffinPlan.size[0].toUpperCase()}${order.tiffinPlan.size.slice(1)}` : ''}`
        : 'Tiffin Package';
  document.getElementById('tiffinItemsOrderSummary').innerHTML = `
    <div><strong>Order ID:</strong> ${escHtml(order.orderId || '—')}</div>
    <div><strong>Customer:</strong> ${escHtml(customerName)}</div>
    <div><strong>Packages:</strong> ${escHtml(packageSummary)}</div>
    <div><strong>Start Date:</strong> ${escHtml(order.subscriptionStartDate || '—')}</div>
    <div><strong>End Date:</strong> ${escHtml(order.subscriptionEndDate || '—')}</div>
  `;
  document.getElementById('tiffinItemsMessage').textContent = '';
  renderTiffinEditorItems();
  renderTiffinAddItemRows();
  const modal = document.getElementById('tiffinItemsModal');
  modal.hidden = false;
  modal.setAttribute('aria-hidden', 'false');
}

function renderTiffinEditorItems() {
  const list = document.getElementById('tiffinItemsList');
  list.innerHTML = tiffinEditorItems.length
    ? tiffinEditorItems.map((item, index) => `
      <div class="tiffin-item-row">
        <strong>${escHtml(item.productName)}</strong>
        <button type="button" class="tiffin-item-step" data-item-index="${index}" data-step="-1" aria-label="Decrease ${escHtml(item.productName)} quantity">−</button>
        <input class="tiffin-item-quantity" type="number" min="1" step="1" value="${Number(item.quantity)}" data-item-index="${index}" aria-label="${escHtml(item.productName)} quantity" />
        <button type="button" class="tiffin-item-step" data-item-index="${index}" data-step="1" aria-label="Increase ${escHtml(item.productName)} quantity">+</button>
        <button type="button" class="tiffin-item-remove" data-item-index="${index}">Remove</button>
      </div>
    `).join('')
    : '<p class="muted">No preparation items in this order.</p>';
}

function catalogItemForRow(row) {
  return tiffinEditorCatalog.find((item) => item.key === row.itemKey) || null;
}

function renderTiffinAddItemRows() {
  const container = document.getElementById('tiffinAddItemRows');
  if (!container) return;
  container.innerHTML = tiffinEditorAdditionalRows.map((row) => {
    const catalogItem = catalogItemForRow(row);
    const sizeDisabled = !row.isCustom && !catalogItem?.supportsSize;
    const selectedItemOptions = tiffinEditorCatalog.map((item) => (
      `<option value="${escHtml(item.key)}" ${!row.isCustom && item.key === row.itemKey ? 'selected' : ''}>${escHtml(item.name)}</option>`
    )).join('');

    let sizeOptions = '<option value="">—</option>';
    if (row.isCustom) {
      sizeOptions = `
        <option value="">— (No size)</option>
        <option value="small" ${row.size === 'small' ? 'selected' : ''}>Small</option>
        <option value="medium" ${row.size === 'medium' ? 'selected' : ''}>Medium</option>
        <option value="large" ${row.size === 'large' ? 'selected' : ''}>Large</option>
      `;
    } else if (catalogItem?.supportsSize) {
      const validSize = catalogItem.sizes.includes(row.size) ? row.size : '';
      sizeOptions = `<option value="">Select size</option>${catalogItem.sizes.map((s) => (
        `<option value="${s}" ${validSize === s ? 'selected' : ''}>${TIFFIN_SIZE_LABELS[s] || s}</option>`
      )).join('')}`;
    }

    return `
      <div class="tiffin-add-item-row" data-row-id="${row.id}" role="row">
        <label class="tiffin-add-item-select-col">
          <span class="visually-hidden">Select Item</span>
          <select class="tiffin-add-item-select" data-row-id="${row.id}" aria-label="Select item">
            <option value="">Select item</option>
            ${selectedItemOptions}
            <option value="__custom__" ${row.isCustom ? 'selected' : ''}>+ Add</option>
          </select>
          ${row.isCustom ? `
            <input class="tiffin-add-item-custom-name" type="text" data-row-id="${row.id}" placeholder="Custom item name" value="${escHtml(row.customName || '')}" aria-label="Custom item name" style="margin-top:4px;" />
          ` : ''}
        </label>
        <label>
          <span class="visually-hidden">Size</span>
          <select class="tiffin-add-item-size" data-row-id="${row.id}" aria-label="Size" ${sizeDisabled ? 'disabled' : ''}>
            ${sizeOptions}
          </select>
        </label>
        <label>
          <span class="visually-hidden">Quantity</span>
          <input class="tiffin-add-item-quantity" type="number" min="1" step="1" value="${escHtml(row.quantity)}" data-row-id="${row.id}" aria-label="Quantity" />
        </label>
        <div class="tiffin-add-item-actions">
          <button type="button" class="btn btn-secondary btn-sm tiffin-add-item-add" data-row-id="${row.id}">Add</button>
          <button type="button" class="tiffin-item-remove tiffin-add-item-remove" data-row-id="${row.id}">Remove</button>
        </div>
      </div>
    `;
  }).join('');
}

function mergeAddItemRow(rowId) {
  const row = tiffinEditorAdditionalRows.find((r) => r.id === rowId);
  if (!row) return false;
  const message = document.getElementById('tiffinItemsMessage');

  let resolved = null;
  const quantity = Number(row.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    message.textContent = 'Quantity must be a positive whole number.';
    return false;
  }

  if (row.isCustom) {
    const rawName = String(row.customName || '').trim();
    if (!rawName || rawName === '+ Add' || rawName === '+Add' || rawName === '__custom__') {
      message.textContent = 'Enter a valid custom item name.';
      return false;
    }
    const size = parseDeliverySizeToken(row.size);
    const sizeLabel = size ? (TIFFIN_SIZE_LABELS[size] || (size[0].toUpperCase() + size.slice(1))) : '';
    const alreadyHasSize = sizeLabel && new RegExp(`^${sizeLabel}\\b`, 'i').test(rawName);
    const productName = sizeLabel && !alreadyHasSize ? `${sizeLabel} ${rawName}` : rawName;
    const key = normalizeDeliveryItemKey(rawName);
    const prepFactory = TIFFIN_PREP_FROM_ITEM[key];
    const prepType = prepFactory ? (size ? prepFactory(size) : prepFactory()) : null;

    resolved = {
      productId: null,
      productName,
      category: 'Tiffin Preparation',
      preparationType: prepType || key,
      itemKey: key,
      size: size || null,
      quantity,
      isAdditional: true
    };
  } else {
    if (!row.itemKey) {
      message.textContent = 'Choose a delivery item from the Delivery catalog.';
      return false;
    }
    const catalogItem = catalogItemForRow(row);
    if (!catalogItem) {
      message.textContent = 'Choose a delivery item from the Delivery catalog.';
      return false;
    }
    const size = catalogItem.supportsSize ? row.size : '';
    if (catalogItem.supportsSize && !catalogItem.sizes.includes(size)) {
      message.textContent = `Choose a valid size for ${catalogItem.name}.`;
      return false;
    }
    const prepFactory = TIFFIN_PREP_FROM_ITEM[catalogItem.key];
    const preparationType = prepFactory
      ? (catalogItem.supportsSize ? prepFactory(size) : prepFactory())
      : catalogItem.key;
    const component = preparationType && TIFFIN_PREP_TO_ROW[preparationType]
      ? {
          smallDal: 'Small Dal',
          mediumDal: 'Medium Dal',
          largeDal: 'Large Dal',
          smallCurry: 'Small Curry',
          mediumCurry: 'Medium Curry',
          largeCurry: 'Large Curry',
          smallCurd: 'Small Curd',
          bigCurd: 'Big Curd',
          chapathi: 'Chapathi',
          riceBox: 'Rice Box'
        }[preparationType]
      : null;
    const productName = component || (catalogItem.supportsSize && size ? `${TIFFIN_SIZE_LABELS[size] || size} ${catalogItem.name}` : catalogItem.name);

    resolved = {
      productId: null,
      productName,
      category: 'Tiffin Preparation',
      preparationType: preparationType || undefined,
      itemKey: catalogItem.key,
      size: size || null,
      quantity,
      isAdditional: true
    };
  }

  const identity = getCanonicalIdentity(resolved);
  const existing = tiffinEditorItems.find((item) => getCanonicalIdentity(item) === identity);
  if (existing) {
    existing.quantity = Number(existing.quantity) + quantity;
    existing.additionalQuantity = (Number(existing.additionalQuantity) || 0) + quantity;
    existing.isAdditional = true;
  } else {
    tiffinEditorItems.push({
      ...resolved,
      originalQuantity: 0,
      additionalQuantity: quantity
    });
  }

  row.itemKey = '';
  row.customName = '';
  row.size = '';
  row.quantity = '1';
  row.isCustom = false;
  message.textContent = '';
  renderTiffinEditorItems();
  renderTiffinAddItemRows();
  return true;
}

function closeTiffinItemsEditor() {
  const modal = document.getElementById('tiffinItemsModal');
  if (!modal) return;
  modal.hidden = true;
  modal.setAttribute('aria-hidden', 'true');
  tiffinEditorOrder = null;
  tiffinEditorItems = [];
  tiffinEditorCatalog = [];
  tiffinEditorAdditionalRows = [];
}

document.getElementById('tiffinItemsCloseBtn')?.addEventListener('click', closeTiffinItemsEditor);
document.getElementById('tiffinItemsCancelBtn')?.addEventListener('click', closeTiffinItemsEditor);
document.getElementById('tiffinItemsModal')?.addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeTiffinItemsEditor();
});

document.getElementById('tiffinAddAnotherItemBtn')?.addEventListener('click', () => {
  tiffinEditorAdditionalRows.push(createEmptyAddItemRow());
  renderTiffinAddItemRows();
});

document.getElementById('tiffinAddItemRows')?.addEventListener('click', (event) => {
  const removeButton = event.target.closest('.tiffin-add-item-remove');
  const addButton = event.target.closest('.tiffin-add-item-add');
  if (removeButton) {
    const rowId = Number(removeButton.dataset.rowId);
    tiffinEditorAdditionalRows = tiffinEditorAdditionalRows.filter((row) => row.id !== rowId);
    if (!tiffinEditorAdditionalRows.length) tiffinEditorAdditionalRows = [createEmptyAddItemRow()];
    renderTiffinAddItemRows();
    return;
  }
  if (addButton) {
    const rowId = Number(addButton.dataset.rowId);
    mergeAddItemRow(rowId);
  }
});

document.getElementById('tiffinAddItemRows')?.addEventListener('change', (event) => {
  const rowId = Number(event.target.dataset.rowId);
  const row = tiffinEditorAdditionalRows.find((entry) => entry.id === rowId);
  if (!row) return;
  if (event.target.matches('.tiffin-add-item-select')) {
    if (event.target.value === '__custom__') {
      row.itemKey = '__custom__';
      row.isCustom = true;
      row.size = '';
    } else {
      row.itemKey = event.target.value;
      row.isCustom = false;
      row.customName = '';
      const catalogItem = catalogItemForRow(row);
      row.size = catalogItem?.supportsSize && catalogItem.sizes.includes(row.size) ? row.size : '';
    }
    renderTiffinAddItemRows();
    return;
  }
  if (event.target.matches('.tiffin-add-item-size')) {
    row.size = event.target.value;
    return;
  }
  if (event.target.matches('.tiffin-add-item-quantity')) {
    row.quantity = event.target.value;
    const quantity = Number(event.target.value);
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      document.getElementById('tiffinItemsMessage').textContent = 'Quantity must be a positive whole number.';
    } else {
      document.getElementById('tiffinItemsMessage').textContent = '';
    }
  }
});

document.getElementById('tiffinAddItemRows')?.addEventListener('input', (event) => {
  const rowId = Number(event.target.dataset.rowId);
  const row = tiffinEditorAdditionalRows.find((entry) => entry.id === rowId);
  if (!row) return;
  if (event.target.matches('.tiffin-add-item-custom-name')) {
    row.customName = event.target.value;
    return;
  }
  if (event.target.matches('.tiffin-add-item-quantity')) {
    row.quantity = event.target.value;
    const quantity = Number(event.target.value);
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      document.getElementById('tiffinItemsMessage').textContent = 'Quantity must be a positive whole number.';
    } else {
      document.getElementById('tiffinItemsMessage').textContent = '';
    }
  }
});

document.getElementById('tiffinItemsList')?.addEventListener('click', (event) => {
  const stepButton = event.target.closest('.tiffin-item-step');
  const removeButton = event.target.closest('.tiffin-item-remove');
  if (!stepButton && !removeButton) return;
  const index = Number((stepButton || removeButton).dataset.itemIndex);
  if (!Number.isInteger(index) || !tiffinEditorItems[index]) return;
  const item = tiffinEditorItems[index];
  if (removeButton) {
    if (item.originalQuantity > 0 && item.additionalQuantity > 0) {
      item.quantity = item.originalQuantity;
      item.additionalQuantity = 0;
      item.isAdditional = false;
    } else {
      tiffinEditorItems.splice(index, 1);
    }
  } else {
    const nextQuantity = Number(item.quantity) + Number(stepButton.dataset.step);
    const validQty = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, nextQuantity));
    item.quantity = validQty;
    if (item.originalQuantity > 0) {
      item.additionalQuantity = Math.max(0, validQty - item.originalQuantity);
      item.isAdditional = item.additionalQuantity > 0;
    } else {
      item.additionalQuantity = validQty;
      item.isAdditional = true;
    }
  }
  renderTiffinEditorItems();
});

document.getElementById('tiffinItemsList')?.addEventListener('change', (event) => {
  if (!event.target.matches('.tiffin-item-quantity')) return;
  const index = Number(event.target.dataset.itemIndex);
  const quantity = Number(event.target.value);
  if (!Number.isInteger(index) || !tiffinEditorItems[index]) return;
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    document.getElementById('tiffinItemsMessage').textContent = 'Quantity must be a positive whole number.';
    renderTiffinEditorItems();
    return;
  }
  const item = tiffinEditorItems[index];
  item.quantity = quantity;
  if (item.originalQuantity > 0) {
    item.additionalQuantity = Math.max(0, quantity - item.originalQuantity);
    item.isAdditional = item.additionalQuantity > 0;
  } else {
    item.additionalQuantity = quantity;
    item.isAdditional = true;
  }
  document.getElementById('tiffinItemsMessage').textContent = '';
});

document.getElementById('tiffinItemsSaveBtn')?.addEventListener('click', async (event) => {
  if (!tiffinEditorOrder) return;
  const button = event.currentTarget;
  const message = document.getElementById('tiffinItemsMessage');

  for (const row of tiffinEditorAdditionalRows) {
    const hasInput = row.isCustom ? row.customName.trim() : row.itemKey;
    if (hasInput) {
      const ok = mergeAddItemRow(row.id);
      if (!ok) return;
    }
  }

  for (const item of tiffinEditorItems) {
    if (!Number.isSafeInteger(Number(item.quantity)) || Number(item.quantity) < 1) {
      message.textContent = 'Quantity must be a positive whole number.';
      return;
    }
  }

  if (tiffinEditorItems.length > 50) {
    message.textContent = 'An order can contain at most 50 preparation items.';
    return;
  }

  const items = tiffinEditorItems.map((item) => ({
    productId: item.productId && /^[a-fA-F0-9]{24}$/.test(String(item.productId)) ? item.productId : null,
    preparationType: item.preparationType || null,
    productName: item.productName,
    category: item.category || 'Tiffin Preparation',
    itemKey: item.itemKey || null,
    size: item.size || null,
    quantity: Number(item.quantity),
    originalQuantity: Number(item.originalQuantity) || 0,
    additionalQuantity: Number(item.additionalQuantity) || 0,
    isAdditional: Boolean(item.isAdditional || (item.additionalQuantity > 0))
  }));

  button.disabled = true;
  message.textContent = '';
  try {
    await api(`/orders/${tiffinEditorOrder._id}/tiffin-items`, {
      method: 'PUT',
      body: JSON.stringify({ items })
    });
    closeTiffinItemsEditor();
    showAdminToast('Order items updated successfully.');
    try {
      if (!state.ordersFulfillment || state.ordersFulfillment === 'delivery') await renderOrdersTable();
      await loadTiffinPreparation(state.tiffinPreparationDate);
    } catch (error) {
      console.error('Order items were saved, but the dashboard refresh failed:', error);
      showAdminToast(`Items saved, but refresh failed: ${error.message || 'Could not refresh preparation data.'}`);
    }
  } catch (error) {
    message.textContent = error.message || 'Could not save order items.';
  } finally {
    button.disabled = false;
  }
});

// ─── Add Order modal DOM references ──────────────────────────────────────────
const manualOrderModal = document.getElementById('manualOrderModal');
const manualOrderForm = document.getElementById('manualOrderForm');
const manualPickupDateField = document.getElementById('manualPickupDateField');
const manualPickupDate = document.getElementById('manualPickupDate');

// ─── Add Order modal state (parallel to tiffinEditor, reusing same catalog helpers) ─
let manualOrderMode = 'delivery';    // 'delivery' | 'pickup' — set when modal opens
let manualOrderItemRowSeq = 0;
let manualOrderItems = [];       // confirmed item rows (like tiffinEditorItems)
let manualOrderItemRows = [];    // in-progress add rows (like tiffinEditorAdditionalRows)
let manualOrderCatalog = [];     // delivery catalog (loaded on open, same as tiffin editor)
let manualOrderProducts = [];    // pickup catalog products (for amount auto-calc)
let manualOrderPlans = [];       // confirmed subscription plans
let manualOrderDeliveryPlans = []; // delivery plans loaded from backend

// ─── Manual Order Customer Autocomplete state & helpers ──────────────────────
let manualSelectedCustomerId = '';
let manualCustomerSearchTimer = null;
let manualCustomerSearchSeq = 0;
let manualCustomerSearchResults = [];
let manualCustomerActiveIndex = -1;

function getManualCustomerElements() {
  return {
    wrapper: document.getElementById('manualFirstNameAutocomplete'),
    customerIdInput: document.getElementById('manualCustomerId'),
    firstNameInput: document.getElementById('manualFirstName'),
    lastNameInput: document.getElementById('manualLastName'),
    phoneInput: document.getElementById('manualPhone'),
    emailInput: document.getElementById('manualEmail'),
    areaInput: document.getElementById('manualArea'),
    addressInput: document.getElementById('manualAddress'),
    dropdown: document.getElementById('manualCustomerDropdown'),
    banner: document.getElementById('manualSelectedCustomerBanner'),
    summary: document.getElementById('manualSelectedCustomerSummary'),
    clearBtn: document.getElementById('manualClearCustomerBtn'),
    locationRow: document.getElementById('manualCustomerLocationRow'),
    addressLabel: document.getElementById('manualAddressLabel')
  };
}

function closeManualCustomerDropdown() {
  const { firstNameInput, dropdown } = getManualCustomerElements();
  if (dropdown) {
    dropdown.hidden = true;
    dropdown.innerHTML = '';
  }
  if (firstNameInput) {
    firstNameInput.setAttribute?.('aria-expanded', 'false');
  }
  manualCustomerActiveIndex = -1;
}

function renderManualCustomerDropdown({ status = 'idle', customers = [], query = '', errorMessage = '' } = {}) {
  const { firstNameInput, dropdown } = getManualCustomerElements();
  if (!dropdown) return;

  if (firstNameInput) {
    firstNameInput.setAttribute?.('aria-expanded', 'true');
  }

  if (status === 'loading') {
    dropdown.innerHTML = '<div class="customer-autocomplete-status">Searching customers...</div>';
    dropdown.hidden = false;
    return;
  }

  if (status === 'error') {
    dropdown.innerHTML = `<div class="customer-autocomplete-error">${escHtml(errorMessage || 'Could not load customers.')} Enter customer details manually below.</div>`;
    dropdown.hidden = false;
    return;
  }

  const list = Array.isArray(customers) ? customers : [];
  manualCustomerSearchResults = list;

  if (!list.length) {
    const trimmed = String(query || '').trim();
    dropdown.innerHTML = `<div class="customer-autocomplete-empty">${trimmed
      ? `No matching customers found for &ldquo;${escHtml(trimmed)}&rdquo;. Enter details below to create a new customer.`
      : 'No existing customers found. Enter details below to create a new customer.'}</div>`;
    dropdown.hidden = false;
    return;
  }

  dropdown.innerHTML = list.map((customer, index) => {
    const id = String(customer._id || customer.id || '');
    const fullName = `${customer.firstName || ''} ${customer.lastName || ''}`.trim() || customer.fullName || 'Customer';
    const isSelected = Boolean(manualSelectedCustomerId && id && manualSelectedCustomerId === id);
    const isActive = index === manualCustomerActiveIndex;
    return `
      <button
        type="button"
        class="customer-autocomplete-option${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}"
        role="option"
        aria-selected="${isSelected ? 'true' : 'false'}"
        data-customer-index="${index}"
        data-customer-id="${escHtml(id)}"
      >
        <span class="customer-option-name">${escHtml(fullName)}</span>
        <span class="customer-option-meta">
          <span>Phone: ${escHtml(customer.phone || '—')}</span>
          <span>Email: ${escHtml(customer.email || '—')}</span>
        </span>
      </button>
    `;
  }).join('');
  dropdown.hidden = false;
}

function selectManualCustomer(customer) {
  if (!customer || typeof customer !== 'object') return;
  const {
    customerIdInput,
    firstNameInput,
    lastNameInput,
    phoneInput,
    emailInput,
    areaInput,
    addressInput,
    banner,
    summary
  } = getManualCustomerElements();

  const id = String(customer._id || customer.id || '');
  manualSelectedCustomerId = id;
  if (customerIdInput) customerIdInput.value = id;

  if (firstNameInput) firstNameInput.value = customer.firstName || '';
  if (lastNameInput) lastNameInput.value = customer.lastName || '';
  if (phoneInput) phoneInput.value = customer.phone || '';
  if (emailInput) emailInput.value = customer.email || '';
  if (areaInput) areaInput.value = customer.area || '';
  if (addressInput) addressInput.value = customer.address || '';

  const fullName = `${customer.firstName || ''} ${customer.lastName || ''}`.trim() || 'Customer';
  const descriptor = customer.email || customer.phone || '';
  if (summary) {
    summary.textContent = descriptor
      ? `Existing customer selected: ${fullName} (${descriptor})`
      : `Existing customer selected: ${fullName}`;
  }
  if (banner) banner.hidden = false;

  const messageEl = document.getElementById('manualOrderMessage');
  if (messageEl) messageEl.textContent = '';

  closeManualCustomerDropdown();
}

function clearSelectedManualCustomer({ clearFields = true, focusFirstName = true, openDropdown = false } = {}) {
  clearTimeout(manualCustomerSearchTimer);
  manualSelectedCustomerId = '';
  const {
    customerIdInput,
    firstNameInput,
    lastNameInput,
    phoneInput,
    emailInput,
    areaInput,
    addressInput,
    banner,
    summary
  } = getManualCustomerElements();

  if (customerIdInput) customerIdInput.value = '';
  if (summary) summary.textContent = '';
  if (banner) banner.hidden = true;

  if (clearFields) {
    if (firstNameInput) firstNameInput.value = '';
    if (lastNameInput) lastNameInput.value = '';
    if (phoneInput) phoneInput.value = '';
    if (emailInput) emailInput.value = '';
    if (areaInput) areaInput.value = '';
    if (addressInput) addressInput.value = '';
  }

  closeManualCustomerDropdown();

  if (focusFirstName && firstNameInput) {
    firstNameInput.focus?.();
  }
  if (openDropdown) {
    searchManualCustomers(firstNameInput?.value || '', { immediate: true });
  }
}

function normalizeAutocompleteCustomer(customer) {
  if (!customer || typeof customer !== 'object') return null;
  const firstName = String(customer.firstName || '').trim();
  const lastName = String(customer.lastName || '').trim();
  const fullName = String(customer.fullName || `${firstName} ${lastName}`.trim() || '').trim();
  const id = String(customer._id || customer.id || '');
  return {
    _id: customer._id || id,
    id,
    firstName,
    lastName,
    fullName,
    phone: String(customer.phone || ''),
    email: String(customer.email || ''),
    area: String(customer.area || ''),
    address: String(customer.address || '')
  };
}

function rankAndFilterFallbackCustomers(rawCustomers, query, limit = 30) {
  const trimmed = String(query || '').trim();
  const lower = trimmed.toLowerCase();
  const normalized = (Array.isArray(rawCustomers) ? rawCustomers : [])
    .map(normalizeAutocompleteCustomer)
    .filter(Boolean);
  const filtered = lower
    ? normalized.filter((c) => c.firstName.toLowerCase().includes(lower))
    : normalized;
  filtered.sort((a, b) => {
    if (lower) {
      const aPrefix = a.firstName.toLowerCase().startsWith(lower) ? 0 : 1;
      const bPrefix = b.firstName.toLowerCase().startsWith(lower) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    }
    const firstCmp = a.firstName.localeCompare(b.firstName, undefined, { sensitivity: 'base' });
    if (firstCmp !== 0) return firstCmp;
    return a.lastName.localeCompare(b.lastName, undefined, { sensitivity: 'base' });
  });
  return filtered.slice(0, limit);
}

async function runManualCustomerSearch(query) {
  const seq = ++manualCustomerSearchSeq;
  renderManualCustomerDropdown({ status: 'loading', query });
  try {
    const trimmed = String(query || '').trim();
    let customers = [];
    try {
      const data = await api(`/customers/search?q=${encodeURIComponent(trimmed)}&limit=30`);
      const list = Array.isArray(data?.customers) ? data.customers : (Array.isArray(data) ? data : []);
      customers = list.map(normalizeAutocompleteCustomer).filter(Boolean);
    } catch (primaryError) {
      // Reuse existing GET /api/customers?search=... endpoint if /customers/search returns 404
      if (primaryError?.status === 404) {
        const fallbackData = await api(`/customers?search=${encodeURIComponent(trimmed)}&limit=100`);
        const rawList = Array.isArray(fallbackData?.customers) ? fallbackData.customers : [];
        customers = rankAndFilterFallbackCustomers(rawList, trimmed, 30);
      } else {
        throw primaryError;
      }
    }
    if (seq !== manualCustomerSearchSeq) return;
    if (manualOrderModal && manualOrderModal.hidden) return;
    manualCustomerActiveIndex = -1;
    renderManualCustomerDropdown({
      status: 'results',
      customers,
      query: trimmed
    });
  } catch (error) {
    if (seq !== manualCustomerSearchSeq) return;
    if (manualOrderModal && manualOrderModal.hidden) return;
    renderManualCustomerDropdown({
      status: 'error',
      query,
      errorMessage: error?.message || 'Could not load customers.'
    });
  }
}

function searchManualCustomers(query = '', { immediate = false } = {}) {
  clearTimeout(manualCustomerSearchTimer);
  if (immediate) {
    return runManualCustomerSearch(query);
  }
  return new Promise((resolve) => {
    manualCustomerSearchTimer = setTimeout(async () => {
      await runManualCustomerSearch(query);
      resolve();
    }, 180);
  });
}

function bindManualCustomerAutocomplete() {
  const { firstNameInput, dropdown, clearBtn } = getManualCustomerElements();
  if (!firstNameInput || firstNameInput.dataset?.autocompleteBound === 'true') return;
  if (firstNameInput.dataset) firstNameInput.dataset.autocompleteBound = 'true';

  firstNameInput.addEventListener('focus', () => {
    searchManualCustomers(firstNameInput.value || '', { immediate: true });
  });

  firstNameInput.addEventListener('click', () => {
    if (dropdown?.hidden) {
      searchManualCustomers(firstNameInput.value || '', { immediate: true });
    }
  });

  firstNameInput.addEventListener('input', () => {
    searchManualCustomers(firstNameInput.value || '', { immediate: false });
  });

  firstNameInput.addEventListener('keydown', (event) => {
    if (!dropdown || dropdown.hidden || !manualCustomerSearchResults.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      manualCustomerActiveIndex = (manualCustomerActiveIndex + 1) % manualCustomerSearchResults.length;
      renderManualCustomerDropdown({
        status: 'results',
        customers: manualCustomerSearchResults,
        query: firstNameInput.value || ''
      });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      manualCustomerActiveIndex = manualCustomerActiveIndex <= 0
        ? manualCustomerSearchResults.length - 1
        : manualCustomerActiveIndex - 1;
      renderManualCustomerDropdown({
        status: 'results',
        customers: manualCustomerSearchResults,
        query: firstNameInput.value || ''
      });
    } else if (event.key === 'Enter' && manualCustomerActiveIndex >= 0) {
      const selected = manualCustomerSearchResults[manualCustomerActiveIndex];
      if (selected) {
        event.preventDefault();
        selectManualCustomer(selected);
      }
    }
  });

  dropdown?.addEventListener('mousedown', (event) => {
    // Keep input focused cleanly until click completes on the dropdown item
    if (event.target.closest('.customer-autocomplete-option')) {
      event.preventDefault();
    }
  });

  dropdown?.addEventListener('click', (event) => {
    const option = event.target.closest('.customer-autocomplete-option');
    if (!option) return;
    const index = Number(option.dataset.customerIndex);
    const selected = Number.isInteger(index) ? manualCustomerSearchResults[index] : null;
    if (selected) {
      selectManualCustomer(selected);
    }
  });

  clearBtn?.addEventListener('click', () => {
    clearSelectedManualCustomer({ clearFields: true, focusFirstName: true, openDropdown: true });
  });

  document.addEventListener('click', (event) => {
    if (dropdown?.hidden) return;
    const { wrapper: currentWrapper } = getManualCustomerElements();
    if (currentWrapper && !currentWrapper.contains(event.target)) {
      closeManualCustomerDropdown();
    }
  });
}

bindManualCustomerAutocomplete();

function createEmptyManualItemRow() {
  return { id: ++manualOrderItemRowSeq, itemKey: '', customName: '', size: '', quantity: '1', isCustom: false };
}

function closeManualOrderModal() {
  if (!manualOrderModal || !manualOrderForm) return;
  clearTimeout(manualCustomerSearchTimer);
  manualCustomerSearchSeq++;
  manualOrderModal.hidden = true;
  manualOrderModal.setAttribute('aria-hidden', 'true');
  manualOrderForm.reset();
  clearSelectedManualCustomer({ clearFields: true, focusFirstName: false, openDropdown: false });
  document.getElementById('manualOrderMessage').textContent = '';
  setManualCatalogStatus('', '');
  manualOrderItems = [];
  manualOrderItemRows = [];
  manualOrderCatalog = [];
  manualOrderProducts = [];
  manualOrderPlans = [];
  manualOrderDeliveryPlans = [];
}

// Render the confirmed item list (same pattern as renderTiffinEditorItems)
function renderManualOrderItems() {
  const list = document.getElementById('manualOrderItemsList');
  if (!list) return;
  list.innerHTML = manualOrderItems.length
    ? manualOrderItems.map((item, index) => `
      <div class="tiffin-item-row manual-order-item-row">
        <strong class="manual-item-name" title="${escHtml(item.productName)}">${escHtml(item.productName)}</strong>
        <button type="button" class="tiffin-item-step" data-manual-item-index="${index}" data-step="-1" aria-label="Decrease ${escHtml(item.productName)} quantity">−</button>
        <input class="tiffin-item-quantity" type="number" min="1" step="1" value="${Number(item.quantity)}" data-manual-item-index="${index}" aria-label="${escHtml(item.productName)} quantity" />
        <button type="button" class="tiffin-item-step" data-manual-item-index="${index}" data-step="1" aria-label="Increase ${escHtml(item.productName)} quantity">+</button>
        <button type="button" class="tiffin-item-remove" data-manual-item-index="${index}">Remove</button>
      </div>
    `).join('')
    : '<p class="muted">No items added yet.</p>';
  updateManualOrderAmount();
}

function setManualCatalogStatus(kind, text) {
  const status = document.getElementById('manualAddItemsStatus');
  const retry = document.getElementById('manualRetryCatalogBtn');
  if (status) status.textContent = text || '';
  if (retry) retry.hidden = kind !== 'error';
}

function logManualItemDropdownState(reason) {
  const container = document.getElementById('manualAddItemRows');
  const dropdown = container?.querySelector?.('.manual-add-item-select') || null;
  const optionMarkup = dropdown?.innerHTML || container?.innerHTML || '';
  const optionCount = (optionMarkup.match(/<option\b/gi) || []).length;
  console.log('[Add Delivery Order] Dropdown populate:', {
    reason,
    containerFound: Boolean(container),
    dropdownFound: Boolean(dropdown),
    dropdownId: dropdown?.id || '(no id; class=manual-add-item-select)',
    optionCount,
    catalogCount: manualOrderCatalog.length
  });
  return { container, dropdown, optionCount };
}

// Render the add-item rows (same pattern as renderTiffinAddItemRows)
function renderManualAddItemRows() {
  const container = document.getElementById('manualAddItemRows');
  if (!container) {
    console.error('[Add Delivery Order] #manualAddItemRows not found');
    return;
  }
  container.innerHTML = manualOrderItemRows.map((row) => {
    const catalogItem = manualOrderCatalog.find((c) => c.key === row.itemKey) || null;
    const sizeDisabled = !row.isCustom && !catalogItem?.supportsSize;

    let sizeOptions = '<option value="">—</option>';
    if (row.isCustom) {
      sizeOptions = `
        <option value="">— (No size)</option>
        <option value="small" ${row.size === 'small' ? 'selected' : ''}>Small</option>
        <option value="medium" ${row.size === 'medium' ? 'selected' : ''}>Medium</option>
        <option value="large" ${row.size === 'large' ? 'selected' : ''}>Large</option>
      `;
    } else if (catalogItem?.supportsSize) {
      const validSize = catalogItem.sizes.includes(row.size) ? row.size : '';
      sizeOptions = `<option value="">Select size</option>${catalogItem.sizes.map((s) => (
        `<option value="${s}" ${validSize === s ? 'selected' : ''}>${TIFFIN_SIZE_LABELS[s] || s}</option>`
      )).join('')}`;
    }

    // Build the item select differently per mode
    let itemSelectOptions;
    if (manualOrderMode === 'pickup') {
      // Pickup mode: only show pickup products — no delivery items, no custom
      const pickupOptions = manualOrderProducts.map((p) => (
        `<option value="product:${p._id}" ${row.itemKey === `product:${p._id}` ? 'selected' : ''} ${p.stock === 0 ? 'disabled' : ''}>${escHtml(p.name)} (${currency(p.price)}${p.stock === 0 ? ', out of stock' : ''})</option>`
      )).join('');
      itemSelectOptions = `
        <option value="">Select pickup product</option>
        ${pickupOptions}
      `;
    } else {
      // Delivery mode: only show delivery catalog items + custom item option
      const selectedItemOptions = manualOrderCatalog.map((item) => (
        `<option value="${escHtml(item.key)}" ${!row.isCustom && item.key === row.itemKey ? 'selected' : ''}>${escHtml(item.name)}</option>`
      )).join('');
      itemSelectOptions = `
        <option value="">Select delivery item</option>
        ${selectedItemOptions}
        <option value="__custom__" ${row.isCustom ? 'selected' : ''}>+ Add custom item</option>
      `;
    }

    return `
      <div class="tiffin-add-item-row" data-manual-row-id="${row.id}" role="row">
        <label class="tiffin-add-item-select-col">
          <span class="visually-hidden">Item</span>
          <select class="manual-add-item-select" data-manual-row-id="${row.id}" aria-label="Select item">
            ${itemSelectOptions}
          </select>
          ${row.isCustom ? `
            <input class="manual-add-item-custom-name" type="text" data-manual-row-id="${row.id}" placeholder="Custom item name" value="${escHtml(row.customName || '')}" aria-label="Custom item name" style="margin-top:4px;" />
          ` : ''}
        </label>
        <div class="manual-add-item-size-col">
          <label>
            <span class="visually-hidden">Size</span>
            <select class="manual-add-item-size" data-manual-row-id="${row.id}" aria-label="Size" ${sizeDisabled ? 'disabled' : ''}>
              ${sizeOptions}
            </select>
          </label>
        </div>
        <label>
          <span class="visually-hidden">Quantity</span>
          <input class="manual-add-item-quantity" type="number" min="1" step="1" value="${escHtml(row.quantity)}" data-manual-row-id="${row.id}" aria-label="Quantity" />
        </label>
        <div class="tiffin-add-item-actions">
          <button type="button" class="btn btn-secondary btn-sm tiffin-add-item-add manual-add-item-add" data-manual-row-id="${row.id}">Add</button>
          <button type="button" class="tiffin-item-remove manual-add-item-remove" data-manual-row-id="${row.id}">Remove</button>
        </div>
      </div>
    `;
  }).join('');
  logManualItemDropdownState('renderManualAddItemRows');
}

// Auto-calculate amount from confirmed items (reuses product prices + tiffin item subtotals)
function updateManualOrderAmount() {
  const fulfillment = state.ordersFulfillment || 'delivery';
  let total = 0;
  
  // Add subscription plan prices (delivery only)
  if (manualOrderMode !== 'pickup') {
    for (const plan of manualOrderPlans) {
      total += Number(plan.price) * Number(plan.quantity || 1);
    }
  }
  
  // Add individual item prices
  for (const item of manualOrderItems) {
    if (item.productId) {
      // Pickup product: use priceAtPurchase * quantity
      const price = Number(item.priceAtPurchase) || 0;
      total += price * Number(item.quantity || 1);
    } else if (item.catalogPrice) {
      total += Number(item.catalogPrice) * Number(item.quantity || 1);
    }
    // Tiffin preparation items have no direct price — admin sets the Amount field manually
  }
  
  const amountField = document.getElementById('manualAmount');
  // Only auto-populate if we have priced items; otherwise let admin fill it
  if (amountField && total > 0) {
    amountField.value = total.toFixed(2);
  }
}

// Merge an add-row into the confirmed list (same logic as mergeAddItemRow for tiffin editor,
// but also supports pickup products by productId)
function mergeManualAddItemRow(rowId) {
  const row = manualOrderItemRows.find((r) => r.id === rowId);
  if (!row) return false;
  const message = document.getElementById('manualOrderMessage');

  const quantity = Number(row.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    message.textContent = 'Quantity must be a positive whole number.';
    return false;
  }

  let resolved = null;

  // Pickup product selected via "product:<id>" key
  if (!row.isCustom && row.itemKey && row.itemKey.startsWith('product:')) {
    const productId = row.itemKey.slice('product:'.length);
    const product = manualOrderProducts.find((p) => String(p._id) === productId);
    if (!product) { message.textContent = 'Selected product not found.'; return false; }
    if (product.stock === 0) { message.textContent = `${product.name} is out of stock.`; return false; }
    resolved = {
      productId: product._id,
      productName: product.name,
      category: product.category || 'General',
      fulfillment: 'pickup',
      priceAtPurchase: Number(product.price),
      itemKey: `product:${product._id}`,
      size: null,
      quantity,
      isAdditional: false
    };
  } else if (row.isCustom) {
    // Custom item — same logic as tiffin editor
    const rawName = String(row.customName || '').trim();
    if (!rawName || rawName === '+ Add custom item' || rawName === '__custom__') {
      message.textContent = 'Enter a valid custom item name.';
      return false;
    }
    const size = parseDeliverySizeToken(row.size);
    const sizeLabel = size ? (TIFFIN_SIZE_LABELS[size] || (size[0].toUpperCase() + size.slice(1))) : '';
    const alreadyHasSize = sizeLabel && new RegExp(`^${sizeLabel}\\b`, 'i').test(rawName);
    const productName = sizeLabel && !alreadyHasSize ? `${sizeLabel} ${rawName}` : rawName;
    const key = normalizeDeliveryItemKey(rawName);
    const prepFactory = TIFFIN_PREP_FROM_ITEM[key];
    const prepType = prepFactory ? (size ? prepFactory(size) : prepFactory()) : null;
    resolved = {
      productId: null,
      productName,
      category: 'Tiffin Preparation',
      fulfillment: 'delivery',
      preparationType: prepType || key,
      itemKey: key,
      size: size || null,
      quantity,
      isAdditional: true
    };
  } else {
    // Delivery catalog item — same logic as tiffin editor
    if (!row.itemKey) { message.textContent = 'Choose an item from the list.'; return false; }
    const catalogItem = manualOrderCatalog.find((c) => c.key === row.itemKey);
    if (!catalogItem) { message.textContent = 'Choose an item from the list.'; return false; }
    const size = catalogItem.supportsSize ? row.size : '';
    if (catalogItem.supportsSize && !catalogItem.sizes.includes(size)) {
      message.textContent = `Choose a valid size for ${catalogItem.name}.`;
      return false;
    }
    const prepFactory = TIFFIN_PREP_FROM_ITEM[catalogItem.key];
    const preparationType = prepFactory
      ? (catalogItem.supportsSize ? prepFactory(size) : prepFactory())
      : catalogItem.key;
    const component = preparationType && TIFFIN_PREP_TO_ROW[preparationType]
      ? {
          smallDal: 'Small Dal', mediumDal: 'Medium Dal', largeDal: 'Large Dal',
          smallCurry: 'Small Curry', mediumCurry: 'Medium Curry', largeCurry: 'Large Curry',
          smallCurd: 'Small Curd', bigCurd: 'Big Curd', chapathi: 'Chapathi', riceBox: 'Rice Box'
        }[preparationType]
      : null;
    const productName = component || (catalogItem.supportsSize && size ? `${TIFFIN_SIZE_LABELS[size] || size} ${catalogItem.name}` : catalogItem.name);
    resolved = {
      productId: null,
      productName,
      category: 'Tiffin Preparation',
      fulfillment: 'delivery',
      preparationType: preparationType || undefined,
      itemKey: catalogItem.key,
      size: size || null,
      quantity,
      isAdditional: true
    };
  }

  // Merge or append — same identity logic as tiffin editor
  const identity = getCanonicalIdentity(resolved);
  const existing = manualOrderItems.find((item) => getCanonicalIdentity(item) === identity);
  if (existing) {
    existing.quantity = Number(existing.quantity) + quantity;
  } else {
    manualOrderItems.push({ ...resolved, originalQuantity: 0, additionalQuantity: quantity });
  }

  // Reset the row
  row.itemKey = '';
  row.customName = '';
  row.size = '';
  row.quantity = '1';
  row.isCustom = false;
  message.textContent = '';
  renderManualOrderItems();
  renderManualAddItemRows();
  return true;
}


// ── Render selected subscription plans ────────────────────────────────────────
function renderManualOrderPlans() {
  const container = document.getElementById('manualOrderPlansList');
  if (!container) return;
  
  if (manualOrderMode === 'pickup') {
    container.innerHTML = '';
    return;
  }
  
  if (!manualOrderPlans.length) {
    container.innerHTML = '<p class="empty-message">No subscription plans selected</p>';
    return;
  }
  
  container.innerHTML = manualOrderPlans.map((plan, index) => `
    <div class="tiffin-item-row">
      <div class="tiffin-item-main">
        <span class="tiffin-item-name">${escHtml(plan.displayName)}</span>
        <span class="tiffin-item-meta">${escHtml(plan.packageType)} - ${escHtml(plan.size)}</span>
      </div>
      <div class="tiffin-item-actions">
        <button type="button" class="tiffin-item-step" data-step="-1" data-manual-plan-index="${index}">−</button>
        <input type="number" class="tiffin-item-quantity" value="${escHtml(plan.quantity)}" min="1" data-manual-plan-index="${index}" />
        <button type="button" class="tiffin-item-step" data-step="1" data-manual-plan-index="${index}">+</button>
        <button type="button" class="tiffin-item-remove" data-manual-plan-index="${index}">Remove</button>
      </div>
    </div>
  `).join('');
}

// ── Populate plan dropdown ───────────────────────────────────────────────────
function populateManualPlanSelect() {
  const select = document.getElementById('manualPlanSelect');
  if (!select) return;
  
  const categoryOrder = { 'Full Meal': 0, 'Curry-Only': 1, 'full': 0, 'curry-only': 1 };
  const options = manualOrderDeliveryPlans
    .filter(plan => plan.active !== false)
    .map((plan, index) => ({
      _id: plan._id,
      displayName: plan.displayName,
      packageType: plan.packageType,
      category: plan.category,
      size: plan.size,
      price: plan.price,
      index
    }))
    .sort((a, b) => {
      const catA = categoryOrder[a.category] ?? categoryOrder[a.packageType] ?? 99;
      const catB = categoryOrder[b.category] ?? categoryOrder[b.packageType] ?? 99;
      if (catA !== catB) return catA - catB;
      return a.index - b.index;
    });
  
  if (options.length === 0) {
    select.innerHTML = '<option value="">No subscription plans available</option>';
    return;
  }
  
  select.innerHTML = `
    <option value="">Select a subscription plan</option>
    ${options.map(plan => `<option value="${escHtml(plan._id)}">${escHtml(plan.displayName)} - $${plan.price.toFixed(2)}</option>`).join('')}
  `;
}

// ── Add plan button handler ───────────────────────────────────────────────────
document.getElementById('manualAddPlanBtn')?.addEventListener('click', () => {
  const select = document.getElementById('manualPlanSelect');
  const quantityInput = document.getElementById('manualPlanQuantity');
  const message = document.getElementById('manualOrderMessage');
  
  const planId = select.value;
  const quantity = Number(quantityInput.value);
  
  if (!planId) {
    message.textContent = 'Select a subscription plan.';
    return;
  }
  
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    message.textContent = 'Quantity must be a positive whole number.';
    return;
  }
  
  const plan = manualOrderDeliveryPlans.find(p => String(p._id) === planId);
  if (!plan) {
    message.textContent = 'Selected plan not found.';
    return;
  }
  
  // Check for duplicate plan
  const existingIndex = manualOrderPlans.findIndex(p => 
    p.packageType === plan.packageType && p.size === plan.size
  );
  
  if (existingIndex >= 0) {
    manualOrderPlans[existingIndex].quantity += quantity;
  } else {
    manualOrderPlans.push({
      _id: plan._id,
      displayName: plan.displayName,
      packageType: plan.packageType,
      size: plan.size,
      price: plan.price,
      quantity
    });
  }
  
  select.value = '';
  quantityInput.value = '1';
  message.textContent = '';
  renderManualOrderPlans();
  updateManualOrderAmount();
});

// ── Plan list click handlers ──────────────────────────────────────────────────
document.getElementById('manualOrderPlansList')?.addEventListener('click', (event) => {
  const stepButton = event.target.closest('.tiffin-item-step');
  const removeButton = event.target.closest('.tiffin-item-remove');
  if (!stepButton && !removeButton) return;
  
  const index = Number((stepButton || removeButton).dataset.manualPlanIndex);
  if (!Number.isInteger(index) || !manualOrderPlans[index]) return;
  
  if (removeButton) {
    manualOrderPlans.splice(index, 1);
  } else {
    const nextQty = Number(manualOrderPlans[index].quantity) + Number(stepButton.dataset.step);
    manualOrderPlans[index].quantity = Math.max(1, nextQty);
  }
  
  renderManualOrderPlans();
  updateManualOrderAmount();
});

document.getElementById('manualOrderPlansList')?.addEventListener('change', (event) => {
  if (!event.target.matches('.tiffin-item-quantity')) return;
  const index = Number(event.target.dataset.manualPlanIndex);
  const qty = Number(event.target.value);
  if (!Number.isInteger(index) || !manualOrderPlans[index]) return;
  if (!Number.isSafeInteger(qty) || qty < 1) {
    document.getElementById('manualOrderMessage').textContent = 'Quantity must be a positive whole number.';
    renderManualOrderPlans();
    return;
  }
  manualOrderPlans[index].quantity = qty;
  document.getElementById('manualOrderMessage').textContent = '';
  updateManualOrderAmount();
});

// ── Shared helper: open the manual order modal in a given mode ────────────────
function openManualOrderModal(fulfillment) {
  manualOrderMode = fulfillment === 'pickup' ? 'pickup' : 'delivery';
  const isPickup = manualOrderMode === 'pickup';
  document.getElementById('manualOrderTitle').textContent = isPickup ? 'Add Pickup Order' : 'Add Delivery Order';
  document.getElementById('manualOrderFulfillment').textContent = isPickup ? 'Pickup order' : 'Delivery order';
  const addressLabel = document.getElementById('manualAddressLabel');
  if (addressLabel) addressLabel.hidden = isPickup;
  const locationRow = document.getElementById('manualCustomerLocationRow');
  if (locationRow) locationRow.classList.toggle('pickup-mode', isPickup);
  clearSelectedManualCustomer({ clearFields: true, focusFirstName: false, openDropdown: false });
  bindManualCustomerAutocomplete();
  manualPickupDateField.hidden = false;
  manualPickupDate.required = true;
  manualPickupDate.min = getLocalDateString();

  // Apply / remove pickup-mode class so CSS toggles the Size column
  const addItemsTable = document.getElementById('manualAddItemsTable');
  if (addItemsTable) addItemsTable.classList.toggle('pickup-mode', isPickup);
  
  // Show/hide subscription plan section
  const plansSection = document.getElementById('manualSubscriptionPlansSection');
  if (plansSection) {
    plansSection.hidden = isPickup;
    if (plansSection.style) plansSection.style.display = isPickup ? 'none' : '';
  }
  const planSection = document.getElementById('manualPlanSelectSection') || document.querySelector('.manual-plan-select-section');
  const plansList = document.getElementById('manualOrderPlansList');
  const plansTitle = document.getElementById('manualOrderPlansTitle') || plansList?.previousElementSibling;
  const addPlanTitle = document.getElementById('manualAddPlanTitle');
  if (planSection) {
    planSection.hidden = isPickup;
    if (planSection.style) planSection.style.display = isPickup ? 'none' : '';
  }
  if (plansTitle) {
    plansTitle.hidden = isPickup;
    if (plansTitle.style) plansTitle.style.display = isPickup ? 'none' : '';
  }
  if (addPlanTitle) {
    addPlanTitle.hidden = isPickup;
    if (addPlanTitle.style) addPlanTitle.style.display = isPickup ? 'none' : '';
  }
  if (plansList) {
    plansList.hidden = isPickup;
    if (plansList.style) plansList.style.display = isPickup ? 'none' : '';
    if (isPickup) plansList.innerHTML = '';
  }
  const planSelect = document.getElementById('manualPlanSelect');
  if (planSelect) {
    planSelect.disabled = isPickup;
    if (isPickup) planSelect.value = '';
  }
  const planQty = document.getElementById('manualPlanQuantity');
  if (planQty) {
    planQty.disabled = isPickup;
    if (isPickup) planQty.value = '1';
  }
  const addPlanBtn = document.getElementById('manualAddPlanBtn');
  if (addPlanBtn) {
    addPlanBtn.disabled = isPickup;
  }

  // Reset state. Catalog and delivery plans must be applied AFTER this reset —
  // loading them first was wiping the Add Items dropdown.
  manualOrderItems = [];
  manualOrderItemRows = [createEmptyManualItemRow()];
  manualOrderCatalog = [];
  manualOrderProducts = [];
  manualOrderPlans = [];
  manualOrderDeliveryPlans = [];
  document.getElementById('manualAmount').value = '';
  document.getElementById('manualOrderMessage').textContent = '';
  setManualCatalogStatus('', '');
}

function applyLoadedDeliveryPlans(payload) {
  const plans = unwrapDeliveryPlansResponse(payload);
  manualOrderDeliveryPlans = plans;
  manualOrderCatalog = extractDeliveryCatalogItems(plans);
  console.log('[Add Delivery Order] Extracted catalog items:', {
    count: manualOrderCatalog.length,
    items: manualOrderCatalog.map((item) => ({ key: item.key, name: item.name, sizes: item.sizes }))
  });
  populateManualPlanSelect();
  if (!manualOrderCatalog.length) {
    const message = plans.length
      ? 'No preparation items are configured on the saved delivery plans. Add items to a delivery plan, then retry.'
      : 'No delivery plans found. Create a delivery plan first, then retry.';
    setManualCatalogStatus('error', message);
  } else {
    setManualCatalogStatus('', '');
  }
  return { plans, catalog: manualOrderCatalog };
}

async function fetchDeliveryPlansForManualOrder() {
  console.log('[Add Delivery Order] Fetch starting: GET /api/delivery-plans');
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API_PREFIX}/delivery-plans`, {
    headers,
    credentials: 'include'
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text || 'Request failed' }; }
  const summary = summarizeDeliveryPlansPayload(data);
  console.log('[Add Delivery Order] HTTP status:', response.status, 'ok:', response.ok);
  console.log('[Add Delivery Order] Response structure:', summary);
  if (!response.ok) {
    throw new Error(data.message || `Could not load delivery plans (HTTP ${response.status}).`);
  }
  return data;
}

async function loadAddDeliveryOrderForm() {
  console.log('[Add Delivery Order] Button clicked; resetting modal then loading catalog');
  openManualOrderModal('delivery');
  setManualCatalogStatus('', 'Loading delivery items...');
  try {
    const data = await fetchDeliveryPlansForManualOrder();
    applyLoadedDeliveryPlans(data);
  } catch (error) {
    console.error('[Add Delivery Order] Catalog load failed:', error?.message || error);
    manualOrderCatalog = [];
    manualOrderDeliveryPlans = [];
    populateManualPlanSelect();
    setManualCatalogStatus('error', `${error.message || 'Could not load delivery plans.'} You can retry loading items.`);
  }
  renderManualOrderPlans();
  renderManualOrderItems();
  renderManualAddItemRows();
  if (manualOrderModal) {
    manualOrderModal.hidden = false;
    manualOrderModal.setAttribute('aria-hidden', 'false');
  }
  document.getElementById('manualFirstName')?.focus();
}

async function retryManualDeliveryCatalog() {
  setManualCatalogStatus('', 'Loading delivery items...');
  try {
    const data = await fetchDeliveryPlansForManualOrder();
    applyLoadedDeliveryPlans(data);
  } catch (error) {
    console.error('[Add Delivery Order] Retry failed:', error?.message || error);
    setManualCatalogStatus('error', `${error.message || 'Could not load delivery plans.'} You can retry loading items.`);
  }
  renderManualAddItemRows();
  populateManualPlanSelect();
}

// ── Add Delivery Order ────────────────────────────────────────────────────────
document.getElementById('addDeliveryOrderBtn')?.addEventListener('click', () => {
  loadAddDeliveryOrderForm();
});

document.getElementById('manualRetryCatalogBtn')?.addEventListener('click', () => {
  retryManualDeliveryCatalog();
});

// ── Add Pickup Order ──────────────────────────────────────────────────────────
document.getElementById('addPickupOrderBtn')?.addEventListener('click', async () => {
  openManualOrderModal('pickup');
  try {
    // Pickup: load pickup products only — no delivery catalog items
    const productsData = await api('/products/all').catch(() => ({ products: [] }));
    manualOrderProducts = (productsData.products || []).filter((p) => p.active !== false);
    // manualOrderCatalog stays empty — pickup form shows no delivery items
    renderManualOrderItems();
    renderManualAddItemRows();
    manualOrderModal.hidden = false;
    manualOrderModal.setAttribute('aria-hidden', 'false');
    document.getElementById('manualFirstName').focus();
  } catch (error) {
    alert(error.message || 'Could not load pickup catalog.');
  }
});

// ── Add Another Item button ───────────────────────────────────────────────────
document.getElementById('manualAddAnotherItemBtn')?.addEventListener('click', () => {
  manualOrderItemRows.push(createEmptyManualItemRow());
  renderManualAddItemRows();
});

// ── Add-row click (Add / Remove row buttons) ──────────────────────────────────
document.getElementById('manualAddItemRows')?.addEventListener('click', (event) => {
  const removeButton = event.target.closest('.manual-add-item-remove');
  const addButton = event.target.closest('.manual-add-item-add');
  if (removeButton) {
    const rowId = Number(removeButton.dataset.manualRowId);
    manualOrderItemRows = manualOrderItemRows.filter((r) => r.id !== rowId);
    if (!manualOrderItemRows.length) manualOrderItemRows = [createEmptyManualItemRow()];
    renderManualAddItemRows();
    return;
  }
  if (addButton) {
    const rowId = Number(addButton.dataset.manualRowId);
    mergeManualAddItemRow(rowId);
  }
});

// ── Add-row change (item select / size select / quantity) ─────────────────────
document.getElementById('manualAddItemRows')?.addEventListener('change', (event) => {
  const rowId = Number(event.target.dataset.manualRowId);
  const row = manualOrderItemRows.find((r) => r.id === rowId);
  if (!row) return;
  if (event.target.matches('.manual-add-item-select')) {
    if (event.target.value === '__custom__') {
      row.itemKey = '__custom__';
      row.isCustom = true;
      row.size = '';
    } else {
      row.itemKey = event.target.value;
      row.isCustom = false;
      row.customName = '';
      const catalogItem = manualOrderCatalog.find((c) => c.key === row.itemKey);
      row.size = catalogItem?.supportsSize && catalogItem.sizes.includes(row.size) ? row.size : '';
    }
    renderManualAddItemRows();
    return;
  }
  if (event.target.matches('.manual-add-item-size')) {
    row.size = event.target.value;
    return;
  }
  if (event.target.matches('.manual-add-item-quantity')) {
    row.quantity = event.target.value;
    const qty = Number(event.target.value);
    document.getElementById('manualOrderMessage').textContent =
      (!Number.isSafeInteger(qty) || qty < 1) ? 'Quantity must be a positive whole number.' : '';
  }
});

// ── Add-row input (custom name / quantity live) ───────────────────────────────
document.getElementById('manualAddItemRows')?.addEventListener('input', (event) => {
  const rowId = Number(event.target.dataset.manualRowId);
  const row = manualOrderItemRows.find((r) => r.id === rowId);
  if (!row) return;
  if (event.target.matches('.manual-add-item-custom-name')) {
    row.customName = event.target.value;
    return;
  }
  if (event.target.matches('.manual-add-item-quantity')) {
    row.quantity = event.target.value;
  }
});

// ── Confirmed-item-list step / remove / quantity-change ───────────────────────
document.getElementById('manualOrderItemsList')?.addEventListener('click', (event) => {
  const stepButton = event.target.closest('.tiffin-item-step');
  const removeButton = event.target.closest('.tiffin-item-remove');
  if (!stepButton && !removeButton) return;
  const index = Number((stepButton || removeButton).dataset.manualItemIndex);
  if (!Number.isInteger(index) || !manualOrderItems[index]) return;
  if (removeButton) {
    manualOrderItems.splice(index, 1);
  } else {
    const nextQty = Number(manualOrderItems[index].quantity) + Number(stepButton.dataset.step);
    manualOrderItems[index].quantity = Math.max(1, nextQty);
  }
  renderManualOrderItems();
});

document.getElementById('manualOrderItemsList')?.addEventListener('change', (event) => {
  if (!event.target.matches('.tiffin-item-quantity')) return;
  const index = Number(event.target.dataset.manualItemIndex);
  const qty = Number(event.target.value);
  if (!Number.isInteger(index) || !manualOrderItems[index]) return;
  if (!Number.isSafeInteger(qty) || qty < 1) {
    document.getElementById('manualOrderMessage').textContent = 'Quantity must be a positive whole number.';
    renderManualOrderItems();
    return;
  }
  manualOrderItems[index].quantity = qty;
  document.getElementById('manualOrderMessage').textContent = '';
  updateManualOrderAmount();
});

document.getElementById('manualOrderCloseBtn')?.addEventListener('click', closeManualOrderModal);
document.getElementById('manualOrderCancelBtn')?.addEventListener('click', closeManualOrderModal);
manualOrderModal?.addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeManualOrderModal();
});

manualOrderForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submitButton = document.getElementById('manualOrderSubmit');
  const message = document.getElementById('manualOrderMessage');
  // Use the mode the modal was opened in (not state.ordersFulfillment which can change)
  const fulfillment = manualOrderMode || 'delivery';

  // Merge any pending rows that have partial input
  for (const row of manualOrderItemRows) {
    const hasInput = row.isCustom ? row.customName.trim() : row.itemKey;
    if (hasInput) {
      const ok = mergeManualAddItemRow(row.id);
      if (!ok) return;
    }
  }

  // Validate: need at least one item for pickup, or at least one item or plan for delivery
  if (fulfillment === 'pickup') {
    if (!manualOrderItems.length) {
      message.textContent = 'Add at least one item before creating the order.';
      return;
    }
  } else {
    if (!manualOrderItems.length && !manualOrderPlans.length) {
      message.textContent = 'Add at least one item or subscription plan before creating the order.';
      return;
    }
  }
  if (manualOrderItems.length > 50) {
    message.textContent = 'An order can contain at most 50 items.';
    return;
  }
  for (const item of manualOrderItems) {
    if (!Number.isSafeInteger(Number(item.quantity)) || Number(item.quantity) < 1) {
      message.textContent = 'Quantity must be a positive whole number.';
      return;
    }
  }

  const amount = Number(document.getElementById('manualAmount').value);
  if (!Number.isFinite(amount) || amount < 0) {
    message.textContent = 'Enter a valid non-negative amount.';
    return;
  }

  if (!manualPickupDate.value) {
    message.textContent = 'Order date is required.';
    manualPickupDate.reportValidity();
    return;
  }
  if (!manualPickupDate.checkValidity()) {
    message.textContent = 'Order date must be today or a future date.';
    manualPickupDate.reportValidity();
    return;
  }

  const firstNameInput = document.getElementById('manualFirstName');
  const lastNameInput = document.getElementById('manualLastName');
  const phoneInput = document.getElementById('manualPhone');
  const emailInput = document.getElementById('manualEmail');
  const areaInput = document.getElementById('manualArea');
  const addressInput = document.getElementById('manualAddress');

  const firstName = String(firstNameInput?.value || '').trim();
  const lastName = String(lastNameInput?.value || '').trim();
  const phone = String(phoneInput?.value || '').trim();
  const email = String(emailInput?.value || '').trim().toLowerCase();
  const area = String(areaInput?.value || '').trim();
  const address = String(addressInput?.value || '').trim();

  if (!firstName) {
    message.textContent = 'Customer first name is required.';
    firstNameInput?.focus();
    return;
  }
  if (!lastName) {
    message.textContent = 'Customer last name is required.';
    lastNameInput?.focus();
    return;
  }
  if (!phone || !/^[\d+\-()\s]{7,40}$/.test(phone) || !/\d/.test(phone)) {
    message.textContent = 'Please enter a valid customer phone number.';
    phoneInput?.focus();
    return;
  }
  if (!email || !EMAIL_PATTERN.test(email)) {
    message.textContent = 'Please enter a valid customer email address.';
    emailInput?.focus();
    return;
  }

  // Build items payload — strip internal bookkeeping fields
  const itemsPayload = manualOrderItems.map((item) => ({
    productId: item.productId && /^[a-fA-F0-9]{24}$/.test(String(item.productId)) ? item.productId : null,
    productName: item.productName,
    category: item.category || 'General',
    fulfillment: item.fulfillment || (fulfillment === 'pickup' ? 'pickup' : 'delivery'),
    priceAtPurchase: Number(item.priceAtPurchase) || 0,
    quantity: Number(item.quantity),
    subtotal: Math.round((Number(item.priceAtPurchase) || 0) * Number(item.quantity) * 100) / 100,
    preparationType: item.preparationType || null,
    itemKey: item.itemKey || null,
    size: item.size || null
  }));

  // Build plans payload - Pickup orders never include subscription plans
  const plansPayload = fulfillment === 'pickup'
    ? []
    : manualOrderPlans.map((plan) => ({
        planId: plan._id,
        packageType: plan.packageType,
        size: plan.size,
        displayName: plan.displayName,
        quantity: Number(plan.quantity),
        price: Number(plan.price)
      }));

  submitButton.disabled = true;
  message.textContent = 'Creating order...';
  try {
    const orderPayload = {
      firstName,
      lastName,
      phone,
      email,
      area,
      items: itemsPayload,
      plans: plansPayload,
      amount,
      fulfillment,
      address,
      pickupDate: manualPickupDate.value
    };
    if (manualSelectedCustomerId) {
      orderPayload.customerId = manualSelectedCustomerId;
    }

    await api('/orders/manual', {
      method: 'POST',
      body: JSON.stringify(orderPayload)
    });
    closeManualOrderModal();
    await loadDashboardData();
  } catch (error) {
    message.textContent = error.message || 'Could not create order.';
  } finally {
    submitButton.disabled = false;
  }
});


function displayProductCategory(category) {
  const value = String(category || '').trim();
  return /^tiffin$/i.test(value) || /^breakfast$/i.test(value) ? 'Breakfast' : value;
}

function getPickupProductSearchQuery() {
  const input = document.getElementById('pickupProductSearch');
  return (input ? input.value : '').trim().toLowerCase();
}

function matchesPickupSearch(product, rawQuery) {
  const query = String(rawQuery || '').trim().toLowerCase();
  if (!query) return true;
  if (!product) return false;

  const name = String(product.name || '').toLowerCase();
  const description = String(product.description || '').toLowerCase();
  const rawCategory = String(product.category || '').toLowerCase();
  const displayedCategory = String(displayProductCategory(product.category) || '').toLowerCase();

  return name.includes(query) ||
    description.includes(query) ||
    rawCategory.includes(query) ||
    displayedCategory.includes(query);
}

function filterPickupProducts(products, query) {
  if (!Array.isArray(products)) return [];
  const trimmed = String(query || '').trim();
  if (!trimmed) return [...products];
  return products.filter((p) => matchesPickupSearch(p, trimmed));
}

async function renderProductsTable() {
  const data = await api('/products/all');
  const products = data.products || [];
  state.products = products;

  // Populate the categories datalist in the edit modal with all unique categories
  // so the admin gets autocomplete suggestions when editing.
  const datalist = document.getElementById('existingCategoriesList');
  if (datalist) {
    const cats = [...new Set(products.map((p) => displayProductCategory(p.category)).filter(Boolean))].sort();
    datalist.innerHTML = cats.map((c) => `<option value="${c}"></option>`).join('');
  }

  renderFilteredProductsTable();
}

function renderFilteredProductsTable() {
  const table = document.getElementById('productsTable');
  if (!table) return;

  const allProducts = state.products || [];
  const query = getPickupProductSearchQuery();
  const products = filterPickupProducts(allProducts, query);

  const emptyMessage = query
    ? 'No matching pickup products found'
    : 'No products found';

  table.innerHTML = `
    <table>
      <thead><tr>
        <th>Name</th><th>Category</th><th>Price</th><th>Stock</th><th>Active</th><th>Actions</th>
      </tr></thead>
      <tbody>
        ${products.map((product) => `
          <tr data-product-id="${product._id}">
            <td>${escHtml(product.name)}</td>
            <td>${escHtml(displayProductCategory(product.category))}</td>
            <td>${currency(product.price)}</td>
            <td>
              <input class="stock-input" data-product-id="${product._id}"
                     type="number" min="0" step="1" value="${product.stock}" />
              <button class="stock-save" data-product-id="${product._id}">Save</button>
            </td>
            <td>${product.active ? 'Yes' : 'No'}</td>
            <td>
              <button class="product-action-btn edit-btn"
                      data-product-id="${product._id}">Edit</button>
              <button class="product-action-btn delete-btn"
                      data-product-id="${product._id}">Delete</button>
            </td>
          </tr>
        `).join('') || `<tr><td colspan="6" class="table-empty-message">${escHtml(emptyMessage)}</td></tr>`}
      </tbody>
    </table>
  `;

  // Stock-save (existing behaviour — unchanged)
  table.querySelectorAll('.stock-save').forEach((button) => button.addEventListener('click', async () => {
    const input = table.querySelector(`.stock-input[data-product-id="${button.dataset.productId}"]`);
    const stock = Number(input.value);
    if (!Number.isInteger(stock) || stock < 0) return alert('Stock must be a non-negative integer.');
    try {
      await api(`/products/${button.dataset.productId}/stock`, { method: 'PATCH', body: JSON.stringify({ stock }) });
      await renderProductsTable();
    } catch (error) { alert(error.message || 'Could not update stock'); }
  }));

  // Edit — open modal pre-filled with product data
  table.querySelectorAll('.edit-btn').forEach((button) => button.addEventListener('click', () => {
    const id = button.dataset.productId;
    const product = allProducts.find((p) => String(p._id) === id);
    if (!product) return;
    openEditModal(product);
  }));

  // Delete — confirm then call DELETE /api/products/:id
  table.querySelectorAll('.delete-btn').forEach((button) => button.addEventListener('click', async () => {
    const id = button.dataset.productId;
    const product = allProducts.find((p) => String(p._id) === id);
    if (!product) return;
    if (!confirm(`Delete "${product.name}"?\n\nThis cannot be undone.`)) return;
    try {
      await api(`/products/${id}`, { method: 'DELETE' });
      await renderProductsTable();
    } catch (error) {
      alert(error.message || 'Could not delete product');
    }
  }));
}

// Simple HTML-escape to prevent XSS when injecting product names into the table
// Note: Aliased to escapeHtml defined at top of file

// ===============================
// DELIVERY MEMBER MANAGEMENT
// ===============================
async function renderDeliveryMembersTable() {
  const data = await api('/delivery-members');
  const members = data.members || [];
  const table = document.getElementById('deliveryMembersTable');
  table.innerHTML = `
    <table>
      <thead><tr>
        <th>Name</th><th>Email</th><th>Phone</th><th>Active</th><th>Created</th><th>Actions</th>
      </tr></thead>
      <tbody>
        ${members.map((member) => `
          <tr>
            <td>${escHtml(member.name)}</td>
            <td>${escHtml(member.email)}</td>
            <td>${escHtml(member.phone)}</td>
            <td><span class="badge ${member.active ? 'active' : 'inactive'}">${member.active ? 'Active' : 'Inactive'}</span></td>
            <td>${dateLabel(member.createdAt)}</td>
            <td>
              <button class="table-action-btn view-details-btn" data-member-id="${member.id}">View Details</button>
            </td>
          </tr>
        `).join('') || '<tr><td colspan="6">No delivery members found</td></tr>'}
      </tbody>
    </table>
  `;
  
  // Add click handlers for View Details buttons
  table.querySelectorAll('.view-details-btn').forEach((btn) => {
    btn.addEventListener('click', () => openMemberDetailsModal(btn.dataset.memberId));
  });
}

document.getElementById('addDeliveryMemberForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = document.getElementById('addDeliveryMessage');
  msgEl.textContent = '';

  const name = document.getElementById('newDeliveryName').value.trim();
  const email = document.getElementById('newDeliveryEmail').value.trim();
  const phone = document.getElementById('newDeliveryPhone').value.trim();
  const password = document.getElementById('newDeliveryPassword').value;
  const confirmPassword = document.getElementById('newDeliveryConfirmPassword').value;

  if (!name) { msgEl.textContent = 'Name is required.'; return; }
  if (!email) { msgEl.textContent = 'Email is required.'; return; }
  if (!phone) { msgEl.textContent = 'Phone is required.'; return; }
  if (!password || !confirmPassword) { msgEl.textContent = 'Password and confirm password are required.'; return; }
  if (password.length < 8) { msgEl.textContent = 'Password must be at least 8 characters.'; return; }
  if (password !== confirmPassword) { msgEl.textContent = 'Passwords do not match.'; return; }

  const submitBtn = document.getElementById('addDeliveryMemberForm').querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Creating…';

  try {
    await api('/delivery-members', {
      method: 'POST',
      body: JSON.stringify({ name, email, phone, password, confirmPassword })
    });
    setMessage(msgEl, 'Delivery member created successfully!', true);
    document.getElementById('addDeliveryMemberForm').reset();
    await renderDeliveryMembersTable();
  } catch (error) {
    msgEl.textContent = error.message || 'Could not create delivery member';
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Create delivery member';
  }
});

// -----------------------------------------------------------------------
// Delivery member details modal logic
// -----------------------------------------------------------------------

let currentMemberId = null;
let currentMember = null;
let memberHistoryPage = 0;
const memberHistoryPageSize = 50;

async function openMemberDetailsModal(memberId) {
  currentMemberId = memberId;
  memberHistoryPage = 0;
  
  try {
    const data = await api(`/delivery-members/${encodeURIComponent(memberId)}`);
    currentMember = data.member;
    const member = currentMember;
    
    // Populate member info
    document.getElementById('memberDetailName').textContent = member.name;
    document.getElementById('memberDetailEmail').textContent = member.email;
    document.getElementById('memberDetailPhone').textContent = member.phone;
    document.getElementById('memberDetailTotalCount').textContent = data.totalCount || 0;
    updateDeliveryMemberStatusUI(member.active);

    // Reset edit form mode to view mode
    const editForm = document.getElementById('editDeliveryMemberForm');
    const infoGrid = document.getElementById('memberInfoViewGrid');
    const editBtn = document.getElementById('memberEditBtn');
    const statusBtn = document.getElementById('memberStatusToggleBtn');
    if (editForm) editForm.hidden = true;
    if (infoGrid) infoGrid.hidden = false;
    if (editBtn) editBtn.hidden = false;
    if (statusBtn) statusBtn.hidden = false;
    const editMsg = document.getElementById('editDeliveryMemberMessage');
    if (editMsg) {
      editMsg.textContent = '';
      editMsg.className = 'form-message';
    }
    
    // Set current month as default for month filter
    const now = new Date();
    document.getElementById('memberMonthFilter').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    
    // Load initial history (all time)
    await loadMemberHistory(memberId);
    
    // Show modal
    document.getElementById('memberDetailsModal').hidden = false;
    document.getElementById('memberDetailsModal').setAttribute('aria-hidden', 'false');
  } catch (error) {
    alert(error.message || 'Could not load member details');
  }
}

function closeMemberDetailsModal() {
  document.getElementById('memberDetailsModal').hidden = true;
  document.getElementById('memberDetailsModal').setAttribute('aria-hidden', 'true');
  currentMemberId = null;
  currentMember = null;
  const editForm = document.getElementById('editDeliveryMemberForm');
  const infoGrid = document.getElementById('memberInfoViewGrid');
  const editBtn = document.getElementById('memberEditBtn');
  const statusBtn = document.getElementById('memberStatusToggleBtn');
  if (editForm) editForm.hidden = true;
  if (infoGrid) infoGrid.hidden = false;
  if (editBtn) editBtn.hidden = false;
  if (statusBtn) statusBtn.hidden = false;
  const editMsg = document.getElementById('editDeliveryMemberMessage');
  if (editMsg) {
    editMsg.textContent = '';
    editMsg.className = 'form-message';
  }
  memberHistoryPage = 0;
  const filterMsg = document.getElementById('memberFilterMessage');
  if (filterMsg) filterMsg.textContent = '';
}

async function loadMemberHistory(memberId, filters = {}) {
  try {
    const { period, month, fromDate, toDate } = filters;
    const queryParams = {};
    
    if (period === 'month' && month) {
      const [year, monthNum] = month.split('-');
      queryParams.year = parseInt(year);
      queryParams.month = parseInt(monthNum);
    } else if (period === 'custom') {
      if (fromDate) queryParams.fromDate = fromDate;
      if (toDate) queryParams.toDate = toDate;
    }
    
    queryParams.skip = memberHistoryPage * memberHistoryPageSize;
    queryParams.limit = memberHistoryPageSize;
    
    const data = await api(`/delivery-members/${encodeURIComponent(memberId)}?${new URLSearchParams(queryParams)}`);
    
    // Update filtered count
    document.getElementById('memberFilteredCount').textContent = data.periodCount || 0;
    
    // Render history table
    renderMemberHistoryTable(data.history);
    
    // Update pagination
    const historyTotal = data.historyTotal || 0;
    const totalPages = Math.ceil(historyTotal / memberHistoryPageSize);
    document.getElementById('memberHistoryPagination').hidden = totalPages <= 1;
    document.getElementById('memberHistoryPageInfo').textContent = `Page ${memberHistoryPage + 1} of ${totalPages || 1}`;
    document.getElementById('memberHistoryPrev').disabled = memberHistoryPage === 0;
    document.getElementById('memberHistoryNext').disabled = memberHistoryPage >= totalPages - 1;
    
  } catch (error) {
    console.error('Failed to load member history:', error);
    document.getElementById('memberHistoryTable').innerHTML = '<p>Could not load delivery history</p>';
  }
}

function renderMemberHistoryTable(history) {
  const table = document.getElementById('memberHistoryTable');
  
  if (!history || history.length === 0) {
    table.innerHTML = '<p>No deliveries found for the selected period.</p>';
    return;
  }
  
  table.innerHTML = `
    <table>
      <thead><tr>
        <th>Delivery Date</th>
        <th>Order ID</th>
        <th>Customer</th>
        <th>Contact</th>
        <th>Item/Plan</th>
        <th>Amount</th>
      </tr></thead>
      <tbody>
        ${history.map((record) => {
          const customer = record.customerSnapshot || {};
          const delivery = record.deliverySnapshot || {};
          const deliveryDate = new Date(record.deliveryDate);
          const dateStr = deliveryDate.toLocaleDateString('en-US', { 
            timeZone: 'America/Vancouver',
            year: 'numeric',
            month: 'short',
            day: 'numeric'
          });
          
          let itemDisplay = delivery.orderType || 'Product';
          if (delivery.orderType === 'tiffin' && delivery.tiffinPlan) {
            const size = delivery.tiffinPlan.size ? delivery.tiffinPlan.size.charAt(0).toUpperCase() + delivery.tiffinPlan.size.slice(1) : '';
            const type = delivery.tiffinPlan.packageType === 'curry-only' ? 'Curry-Only' : 'Full Meal';
            itemDisplay = `${type} (${size})`;
          }
          
          return `
            <tr>
              <td>${dateStr}</td>
              <td>${escHtml(record.orderId)}</td>
              <td>${escHtml(`${customer.firstName || ''} ${customer.lastName || ''}`.trim())}</td>
              <td>${escHtml(customer.phone || '')}</td>
              <td>${escHtml(itemDisplay)}</td>
              <td>$${(record.orderAmount || 0).toFixed(2)}</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

// Filter controls
document.getElementById('memberPeriodFilter')?.addEventListener('change', (e) => {
  const period = e.target.value;
  const monthLabel = document.getElementById('monthFilterLabel');
  const customLabel = document.getElementById('customDateFilterLabel');
  const customLabel2 = document.getElementById('customDateFilterLabel2');
  
  monthLabel.hidden = period !== 'month';
  customLabel.hidden = period !== 'custom';
  customLabel2.hidden = period !== 'custom';
  
  if (period === 'all') {
    loadMemberHistory(currentMemberId, { period: 'all' });
  }
});

document.getElementById('memberApplyFilter')?.addEventListener('click', () => {
  const period = document.getElementById('memberPeriodFilter').value;
  const month = document.getElementById('memberMonthFilter').value;
  const fromDate = document.getElementById('memberFromDate').value;
  const toDate = document.getElementById('memberToDate').value;
  const msgEl = document.getElementById('memberFilterMessage');
  
  msgEl.textContent = '';
  
  if (period === 'custom' && fromDate && toDate && new Date(fromDate) > new Date(toDate)) {
    msgEl.textContent = 'From date must be before or equal to To date.';
    return;
  }
  
  loadMemberHistory(currentMemberId, { period, month, fromDate, toDate });
});

document.getElementById('memberClearFilter')?.addEventListener('click', () => {
  document.getElementById('memberPeriodFilter').value = 'all';
  document.getElementById('monthFilterLabel').hidden = true;
  document.getElementById('customDateFilterLabel').hidden = true;
  document.getElementById('customDateFilterLabel2').hidden = true;
  document.getElementById('memberFromDate').value = '';
  document.getElementById('memberToDate').value = '';
  document.getElementById('memberFilterMessage').textContent = '';
  memberHistoryPage = 0;
  loadMemberHistory(currentMemberId, { period: 'all' });
});

// Pagination
document.getElementById('memberHistoryPrev')?.addEventListener('click', () => {
  if (memberHistoryPage > 0) {
    memberHistoryPage--;
    loadMemberHistory(currentMemberId);
  }
});

document.getElementById('memberHistoryNext')?.addEventListener('click', () => {
  memberHistoryPage++;
  loadMemberHistory(currentMemberId);
});

// Helper to keep status badge and toggle buttons in sync
function updateDeliveryMemberStatusUI(isActive) {
  const statusEl = document.getElementById('memberDetailStatus');
  if (statusEl) {
    statusEl.innerHTML = `<span class="badge ${isActive ? 'active' : 'inactive'}">${isActive ? 'Active' : 'Inactive'}</span>`;
  }
  const buttons = [
    document.getElementById('memberStatusToggleBtn'),
    document.getElementById('memberDeleteBtn')
  ];
  buttons.forEach((btn) => {
    if (!btn) return;
    if (isActive) {
      btn.textContent = 'Deactivate Member';
      btn.className = 'btn btn-danger';
    } else {
      btn.textContent = 'Activate Member';
      btn.className = 'btn btn-success';
    }
  });
}

// Edit member details toggle and form submission (profile info only: name, email, phone)
document.getElementById('memberEditBtn')?.addEventListener('click', () => {
  if (!currentMember) return;
  document.getElementById('editDeliveryMemberName').value = currentMember.name || '';
  document.getElementById('editDeliveryMemberEmail').value = currentMember.email || '';
  document.getElementById('editDeliveryMemberPhone').value = currentMember.phone || '';
  const msgEl = document.getElementById('editDeliveryMemberMessage');
  if (msgEl) {
    msgEl.textContent = '';
    msgEl.className = 'form-message';
  }
  document.getElementById('memberInfoViewGrid').hidden = true;
  document.getElementById('memberEditBtn').hidden = true;
  const statusToggleBtn = document.getElementById('memberStatusToggleBtn');
  if (statusToggleBtn) statusToggleBtn.hidden = true;
  document.getElementById('editDeliveryMemberForm').hidden = false;
});

document.getElementById('cancelDeliveryMemberEditBtn')?.addEventListener('click', () => {
  document.getElementById('editDeliveryMemberForm').hidden = true;
  document.getElementById('memberInfoViewGrid').hidden = false;
  document.getElementById('memberEditBtn').hidden = false;
  const statusToggleBtn = document.getElementById('memberStatusToggleBtn');
  if (statusToggleBtn) statusToggleBtn.hidden = false;
  const msgEl = document.getElementById('editDeliveryMemberMessage');
  if (msgEl) {
    msgEl.textContent = '';
    msgEl.className = 'form-message';
  }
});

document.getElementById('editDeliveryMemberForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentMemberId) return;

  const msgEl = document.getElementById('editDeliveryMemberMessage');
  msgEl.textContent = '';
  msgEl.className = 'form-message';

  const name = document.getElementById('editDeliveryMemberName').value.trim();
  const email = document.getElementById('editDeliveryMemberEmail').value.trim().toLowerCase();
  const phone = document.getElementById('editDeliveryMemberPhone').value.trim();

  if (!name) {
    msgEl.textContent = 'Name is required.';
    msgEl.className = 'form-message error';
    return;
  }
  if (!email || !email.includes('@')) {
    msgEl.textContent = 'Enter a valid email address.';
    msgEl.className = 'form-message error';
    return;
  }
  if (!phone) {
    msgEl.textContent = 'Phone number is required.';
    msgEl.className = 'form-message error';
    return;
  }

  const submitBtn = document.getElementById('saveDeliveryMemberEditBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving…';

  try {
    const res = await api(`/delivery-members/${encodeURIComponent(currentMemberId)}`, {
      method: 'PUT',
      body: JSON.stringify({ name, email, phone })
    });
    currentMember = res.member;

    document.getElementById('memberDetailName').textContent = currentMember.name;
    document.getElementById('memberDetailEmail').textContent = currentMember.email;
    document.getElementById('memberDetailPhone').textContent = currentMember.phone;
    updateDeliveryMemberStatusUI(currentMember.active);

    document.getElementById('editDeliveryMemberForm').hidden = true;
    document.getElementById('memberInfoViewGrid').hidden = false;
    document.getElementById('memberEditBtn').hidden = false;
    const statusToggleBtn = document.getElementById('memberStatusToggleBtn');
    if (statusToggleBtn) statusToggleBtn.hidden = false;

    await renderDeliveryMembersTable();
    await loadDashboardData();
    showAdminToast('Delivery member details updated successfully');
  } catch (error) {
    msgEl.textContent = error.message || 'Could not update delivery member details';
    msgEl.className = 'form-message error';
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Save Changes';
  }
});

// Deactivate / Activate member (Soft Delete) - confirmation dialog without profile fields
function openMemberStatusConfirmModal() {
  if (!currentMember) return;
  const isCurrentlyActive = currentMember.active;
  const titleEl = document.getElementById('deleteMemberTitle');
  const message = document.getElementById('deleteMemberMessage');
  const confirmBtn = document.getElementById('confirmDeleteMemberBtn');
  
  if (isCurrentlyActive) {
    if (titleEl) titleEl.textContent = 'Deactivate Delivery Member';
    message.textContent = `Are you sure you want to deactivate ${currentMember.name}? They will be marked as Inactive and excluded from new delivery assignments. All historical orders and assignments will be preserved.`;
    if (confirmBtn) {
      confirmBtn.textContent = 'Deactivate Member';
      confirmBtn.className = 'btn btn-danger';
    }
  } else {
    if (titleEl) titleEl.textContent = 'Activate Delivery Member';
    message.textContent = `Activate ${currentMember.name}? They will be marked as Active and become eligible for new delivery assignments.`;
    if (confirmBtn) {
      confirmBtn.textContent = 'Activate Member';
      confirmBtn.className = 'btn btn-success';
    }
  }
  
  document.getElementById('deleteMemberModal').hidden = false;
  document.getElementById('deleteMemberModal').setAttribute('aria-hidden', 'false');
}

document.getElementById('memberStatusToggleBtn')?.addEventListener('click', openMemberStatusConfirmModal);
document.getElementById('memberDeleteBtn')?.addEventListener('click', openMemberStatusConfirmModal);

document.getElementById('cancelDeleteMemberBtn')?.addEventListener('click', () => {
  document.getElementById('deleteMemberModal').hidden = true;
  document.getElementById('deleteMemberModal').setAttribute('aria-hidden', 'true');
});

document.getElementById('deleteMemberCloseBtn')?.addEventListener('click', () => {
  document.getElementById('deleteMemberModal').hidden = true;
  document.getElementById('deleteMemberModal').setAttribute('aria-hidden', 'true');
});

document.getElementById('confirmDeleteMemberBtn')?.addEventListener('click', async () => {
  if (!currentMemberId || !currentMember) return;
  const newActiveState = !currentMember.active;
  const confirmBtn = document.getElementById('confirmDeleteMemberBtn');
  confirmBtn.disabled = true;
  
  try {
    const res = await api(`/delivery-members/${encodeURIComponent(currentMemberId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ active: newActiveState })
    });
    currentMember = res.member;

    updateDeliveryMemberStatusUI(currentMember.active);

    document.getElementById('deleteMemberModal').hidden = true;
    document.getElementById('deleteMemberModal').setAttribute('aria-hidden', 'true');
    showAdminToast(`Delivery member ${newActiveState ? 'activated' : 'deactivated'} successfully`);

    await renderDeliveryMembersTable();
    await loadDashboardData();
  } catch (error) {
    alert(error.message || 'Could not update delivery member status');
  } finally {
    confirmBtn.disabled = false;
  }
});

// Close modals reliably from top close icon or bottom close button
document.getElementById('memberDetailsCloseBtn')?.addEventListener('click', closeMemberDetailsModal);
document.getElementById('memberDetailsCloseFooterBtn')?.addEventListener('click', closeMemberDetailsModal);
document.querySelectorAll('.member-details-close-btn').forEach((btn) => btn.addEventListener('click', closeMemberDetailsModal));
document.getElementById('memberDetailsModal')?.addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeMemberDetailsModal();
});

// -----------------------------------------------------------------------
// Product edit modal logic
// -----------------------------------------------------------------------

function openEditModal(product) {
  document.getElementById('editProductId').value = product._id;
  document.getElementById('editName').value = product.name || '';
  document.getElementById('editPrice').value = product.price ?? '';
  document.getElementById('editStock').value = product.stock ?? 0;
  document.getElementById('editDescription').value = product.description || '';
  document.getElementById('editImage').value =
    product.image === 'assets/product-placeholder.svg' ? '' : (product.image || '');
  document.getElementById('editActive').checked = product.active !== false;
  document.getElementById('editFormMessage').textContent = '';

  // Load categories and set current category
  loadCategoriesForEditModal(product.category);

  document.getElementById('productEditModal').hidden = false;
  document.getElementById('productEditModal').setAttribute('aria-hidden', 'false');
  document.getElementById('editName').focus();
}

async function loadCategoriesForEditModal(currentCategory) {
  try {
    const data = await api('/products/all');
    const products = data.products || [];
    
    // Extract unique categories (case-insensitive)
    const categoryMap = new Map([['breakfast', 'Breakfast']]);
    products.forEach((product) => {
      const category = displayProductCategory(product.category);
      const normalized = category.toLowerCase();
      if (!categoryMap.has(normalized)) {
        categoryMap.set(normalized, category);
      }
    });
    
    const uniqueCategories = Array.from(categoryMap.values()).sort();
    
    // Populate category dropdown
    const select = document.getElementById('editCategorySelect');
    if (select) {
      // Keep the first two options
      select.innerHTML = '<option value="">Select category...</option><option value="+new">+ New Category</option>';
      
      // Add existing categories
      uniqueCategories.forEach((category) => {
        const option = document.createElement('option');
        option.value = category;
        option.textContent = category;
        if (category === displayProductCategory(currentCategory)) {
          option.selected = true;
        }
        select.appendChild(option);
      });
    }
  } catch (error) {
    console.error('Failed to load categories:', error);
  }
}

function closeEditModal() {
  document.getElementById('productEditModal').hidden = true;
  document.getElementById('productEditModal').setAttribute('aria-hidden', 'true');
  document.getElementById('productEditForm').reset();
  document.getElementById('editNewCategoryInput').style.display = 'none';
  document.getElementById('editFormMessage').textContent = '';
}

// Close via ×, Cancel button, or Escape key
document.getElementById('modalCloseBtn')?.addEventListener('click', closeEditModal);
document.getElementById('editCancelBtn')?.addEventListener('click', closeEditModal);
document.getElementById('productEditModal')?.addEventListener('click', (e) => {
  // Close if backdrop itself (not inner shell) is clicked
  if (e.target === e.currentTarget) closeEditModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const customerDropdown = document.getElementById('manualCustomerDropdown');
    if (customerDropdown && !customerDropdown.hidden) {
      closeManualCustomerDropdown();
      return;
    }
    closeEditModal();
    closeAddModal();
    closeManualOrderModal();
    closeEditCustomerModal();
    closeOrderCommentsModal();
    closeAllStatusFilterPopovers();
  }
});

document.getElementById('editCategorySelect')?.addEventListener('change', (e) => {
  const newCategoryInput = document.getElementById('editNewCategoryInput');
  if (e.target.value === '+new') {
    newCategoryInput.style.display = 'block';
    newCategoryInput.required = true;
    newCategoryInput.focus();
  } else {
    newCategoryInput.style.display = 'none';
    newCategoryInput.required = false;
    newCategoryInput.value = '';
  }
});

// Save changes via PUT /api/products/:id
document.getElementById('productEditForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = document.getElementById('editFormMessage');
  msgEl.textContent = '';

  const id = document.getElementById('editProductId').value;
  const name = document.getElementById('editName').value.trim();
  const categorySelect = document.getElementById('editCategorySelect').value;
  const newCategoryInput = document.getElementById('editNewCategoryInput').value.trim();
  const price = parseFloat(document.getElementById('editPrice').value);
  const stock = parseInt(document.getElementById('editStock').value, 10);
  const description = document.getElementById('editDescription').value.trim();
  const imageRaw = document.getElementById('editImage').value.trim();
  const image = imageRaw || 'assets/product-placeholder.svg';
  const active = document.getElementById('editActive').checked;

  // Determine category
  let category;
  if (categorySelect === '+new') {
    category = newCategoryInput;
  } else {
    category = categorySelect;
  }
  category = displayProductCategory(category);

  // Client-side validation
  if (!name) { msgEl.textContent = 'Product name is required.'; return; }
  if (!category) { msgEl.textContent = 'Category is required.'; return; }
  if (!description) { msgEl.textContent = 'Description is required.'; return; }
  if (!Number.isFinite(price) || price < 0) { msgEl.textContent = 'Enter a valid non-negative price.'; return; }
  if (!Number.isInteger(stock) || stock < 0) { msgEl.textContent = 'Stock must be a non-negative whole number.'; return; }

  const saveBtn = document.getElementById('editSaveBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';

  try {
    await api(`/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name, category, price, stock, description, image, active })
    });
    setMessage(msgEl, 'Saved successfully!', true);
    // Refresh the products table so changes are immediately visible
    await renderProductsTable();
    // Close the modal after a short delay so the admin can see the success message
    setTimeout(closeEditModal, 900);
  } catch (error) {
    msgEl.textContent = error.message || 'Could not save changes.';
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save changes';
  }
});

async function renderCustomersTable() {
  const data = await api('/customers?limit=100');
  const rows = data.customers || [];
  document.getElementById('customersTable').innerHTML = `
    <table>
      <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Area</th><th>Address</th><th>Registered</th><th>Orders</th><th>Actions</th></tr></thead>
      <tbody>
        ${rows.map((row) => `
          <tr>
            <td>${escHtml([row.firstName, row.lastName].filter(Boolean).join(' '))}</td>
            <td>${escHtml(row.email || '—')}</td>
            <td>${escHtml(row.phone || '—')}</td>
            <td>${escHtml(row.area || '—')}</td>
            <td>${escHtml(row.address || '—')}</td>
            <td>${dateLabel(row.createdAt)}</td>
            <td>${row.orders}</td>
            <td><button type="button" class="btn btn-secondary edit-customer-btn" data-customer-id="${row._id}">Edit</button></td>
          </tr>
        `).join('') || '<tr><td colspan="8">No customer data</td></tr>'}
      </tbody>
    </table>
  `;

  document.querySelectorAll('.edit-customer-btn').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await openEditCustomerModal(button.dataset.customerId);
      } catch (error) {
        showAdminToast(error.message || 'Could not open customer edit modal.');
      }
    });
  });
}

function renderCustomTable(custom) {
  const rows = (custom.recent || []).slice(0, 10);
  const table = document.getElementById('customTable');
  const totalAmount = Number(custom.totalAmount || 0);
  table.innerHTML = `
    <table>
      <thead><tr><th>Type</th><th>Customer</th><th>Request</th><th>Status</th><th>Total</th></tr></thead>
      <tbody>
        ${rows.map((row) => `
          <tr>
            <td>${row.type}</td>
            <td>${row.customer ? `${row.customer.firstName} ${row.customer.lastName}` : '—'}</td>
            <td>${row.customRequest || '—'}</td>
            <td><span class="badge ${row.status}">${row.status}</span></td>
            <td>${currency(row.totalAmount)}</td>
          </tr>
        `).join('') || '<tr><td colspan="5">No custom orders</td></tr>'}
      </tbody>
      ${rows.length ? `<tfoot><tr><td colspan="4"><strong>Total</strong></td><td><strong>${currency(totalAmount)}</strong></td></tr></tfoot>` : ''}
    </table>
  `;
}

function renderExports() {
  // Placeholder; CSV export handled by browser download.
}

async function exportData(kind) {
  try {
    if (kind === 'demo-clear') {
      const result = await api('/clear-demo', { method: 'POST' });
      alert(result.message || 'Demo records cleared.');
      await loadDashboardData();
      return;
    }

    const params = parseFilters();
    const endpoint = kind === 'orders' ? 'orders.csv' : 'products.csv';
    const response = await fetch(`${API_PREFIX}/export/${endpoint}?${params.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || 'Export failed');
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${kind}-export.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (error) {
    alert(error.message || 'Export failed');
  }
}

// ===============================
// PRODUCT ADD MODAL
// ===============================
if (document.getElementById('newPickupProductBtn')) {
  document.getElementById('newPickupProductBtn').addEventListener('click', async () => {
    await loadCategoriesForAddModal();
    document.getElementById('productAddModal').hidden = false;
    document.getElementById('productAddModal').setAttribute('aria-hidden', 'false');
  });
}

// ===============================
// PRODUCT TYPE TAB SWITCHING
// ===============================
const productTypeBtns = document.querySelectorAll('.product-type-btn');
productTypeBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const productType = btn.dataset.productType;

    console.log('[Product Type] Switching to:', productType);

    // Update active state
    productTypeBtns.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');

    // Switch sections
    const pickupSection = document.getElementById('pickupProductsSection');
    const deliverySection = document.getElementById('deliveryProductsSection');

    console.log('[Product Type] Pickup section:', pickupSection);
    console.log('[Product Type] Delivery section:', deliverySection);

    if (productType === 'pickup') {
      pickupSection.classList.add('active');
      deliverySection.classList.remove('active');
    } else if (productType === 'delivery') {
      pickupSection.classList.remove('active');
      deliverySection.classList.add('active');
      console.log('[Product Type] Loading delivery plans...');
      loadDeliveryPlans();
    }
  });
});

// ===============================
// DELIVERY PLANS
// ===============================
async function loadDeliveryPlans() {
  try {
    console.log('[Delivery Plans] Loading plans...');
    const data = await api('/delivery-plans');
    console.log('[Delivery Plans] Received data:', data);
    renderDeliveryPlans(data.plans);
  } catch (error) {
    console.error('[Delivery Plans] Failed to load delivery plans:', error);
    document.getElementById('deliveryPlansContent').innerHTML = `<p class="error">Could not load delivery plans: ${error.message}</p>`;
  }
}

function renderDeliveryPlans(plans) {
  const container = document.getElementById('deliveryPlansContent');
  if (!container) return;
  
  if (!plans || plans.length === 0) {
    container.innerHTML = '<p>No delivery plans found. Click "Add Delivery Plan" to create one.</p>';
    return;
  }
  
  // Group by category
  const categories = {};
  plans.forEach(plan => {
    if (!categories[plan.category]) {
      categories[plan.category] = {
        description: plan.categoryDescription,
        plans: []
      };
    }
    categories[plan.category].plans.push(plan);
  });
  
  let html = '';
  for (const [categoryName, categoryData] of Object.entries(categories)) {
    html += `
      <div class="delivery-category">
        <h4>${categoryName}</h4>
        ${categoryData.description ? `<p class="category-description">${categoryData.description}</p>` : ''}
        <div class="delivery-plans-list">
    `;
    
    categoryData.plans.forEach(plan => {
      const statusClass = plan.active ? 'active' : 'inactive';
      
      // Handle both old fixed items and new dynamic items
      let itemsHtml = '';
      const sizeToOz = { small: '8 oz', medium: '12 oz', large: '16 oz' };
      if (plan.items && plan.items.dynamicItems && plan.items.dynamicItems.length > 0) {
        // New dynamic items structure
        plan.items.dynamicItems.forEach(item => {
          // Convert quantity names to ounces if they match size names
          let quantity = item.quantity;
          if (sizeToOz[quantity]) {
            quantity = sizeToOz[quantity];
          }
          itemsHtml += `<small>${item.name}: ${quantity}</small>`;
        });
      } else if (plan.items) {
        // Old fixed structure (backward compatibility)
        if (plan.items.dal) itemsHtml += `<small>Dal: ${sizeToOz[plan.items.dal] || plan.items.dal}</small>`;
        if (plan.items.curry) itemsHtml += `<small>Curry: ${sizeToOz[plan.items.curry] || plan.items.curry}</small>`;
        if (plan.items.chapati > 0) itemsHtml += `<small>Chapathi: ${plan.items.chapati}</small>`;
        if (plan.items.rice > 0) itemsHtml += `<small>Rice: ${plan.items.rice}</small>`;
        if (plan.items.curd) itemsHtml += `<small>Curd: ${plan.items.curd}</small>`;
      }
      
      html += `
        <div class="delivery-plan-card ${statusClass}">
          <div class="plan-header">
            <strong>${plan.displayName}</strong>
            <span class="plan-price">$${plan.price.toFixed(2)}</span>
          </div>
          <p class="plan-description">${plan.description || 'No description'}</p>
          <div class="plan-items">
            ${itemsHtml || '<small>No items specified</small>'}
          </div>
          <div class="plan-actions">
            <button class="btn btn-sm btn-secondary" id="edit-btn-${plan._id}" onclick="editDeliveryPlan('${plan._id}', 'edit-btn-${plan._id}')">Edit</button>
            <button class="btn btn-sm btn-danger" id="delete-btn-${plan._id}" onclick="confirmDeleteDeliveryPlan('${plan._id}', '${plan.displayName.replace(/'/g, "\\'")}', 'delete-btn-${plan._id}')">Delete</button>
          </div>
        </div>
      `;
    });
    
    html += `
        </div>
      </div>
    `;
  }
  
  container.innerHTML = html;
}

// ===============================
// DELIVERY PLAN ADD MODAL
// ===============================
document.getElementById('deliveryPlanAddModalCloseBtn')?.addEventListener('click', closeDeliveryPlanAddModal);
document.getElementById('deliveryPlanAddCancelBtn')?.addEventListener('click', closeDeliveryPlanAddModal);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.getElementById('deliveryPlanAddModal').hidden) {
    closeDeliveryPlanAddModal();
  }
});

// Show/hide new category fields based on selection
document.getElementById('deliveryPlanCategory')?.addEventListener('change', (e) => {
  const isNewCategory = e.target.value === '__new__';
  document.getElementById('newCategoryLabel').style.display = isNewCategory ? 'block' : 'none';
  document.getElementById('categoryDescriptionLabel').style.display = isNewCategory ? 'block' : 'none';
  
  if (isNewCategory) {
    document.getElementById('deliveryPlanNewCategory').required = true;
  } else {
    document.getElementById('deliveryPlanNewCategory').required = false;
  }
});

// Show/hide new size field based on selection
document.getElementById('deliveryPlanSize')?.addEventListener('change', (e) => {
  const isNewSize = e.target.value === '__new__';
  document.getElementById('newSizeLabel').style.display = isNewSize ? 'block' : 'none';
  
  if (isNewSize) {
    document.getElementById('deliveryPlanNewSize').required = true;
  } else {
    document.getElementById('deliveryPlanNewSize').required = false;
  }
});

// Dynamic items management
let deliveryPlanItems = [];

function addDeliveryPlanItemRow(item = { name: '', quantity: '' }) {
  const container = document.getElementById('deliveryPlanItemsContainer');
  const row = document.createElement('div');
  row.className = 'delivery-plan-item-row';
  row.style.display = 'flex';
  row.style.gap = '8px';
  row.style.marginBottom = '8px';
  row.style.alignItems = 'center';
  
  row.innerHTML = `
    <input type="text" class="delivery-plan-item-name" placeholder="Item name (e.g., Dal)" value="${item.name}" style="flex: 1; padding: 8px; border: 1px solid var(--border); border-radius: 6px;" required />
    <input type="text" class="delivery-plan-item-quantity" placeholder="Quantity (e.g., 8 oz)" value="${item.quantity}" style="flex: 1; padding: 8px; border: 1px solid var(--border); border-radius: 6px;" required />
    <button type="button" class="btn btn-secondary delivery-plan-item-remove" style="padding: 8px 12px; font-size: 12px;">Remove</button>
  `;
  
  container.appendChild(row);
  
  // Add remove button handler
  row.querySelector('.delivery-plan-item-remove').addEventListener('click', () => {
    row.remove();
  });
}

document.getElementById('deliveryPlanAddItemBtn')?.addEventListener('click', () => {
  addDeliveryPlanItemRow();
});

// Add initial item row when modal opens
if (document.getElementById('newDeliveryPlanBtn')) {
  document.getElementById('newDeliveryPlanBtn').addEventListener('click', (e) => {
    openDeliveryPlanModal(null, e.target.id);
  });
}

// Edit delivery plan
window.editDeliveryPlan = async function(planId, buttonId) {
  try {
    console.log('[Delivery Plans] Loading plan for edit:', planId);
    const data = await api(`/delivery-plans/${planId}`);
    openDeliveryPlanModal(data.plan, buttonId);
  } catch (error) {
    console.error('[Delivery Plans] Failed to load plan for edit:', error);
    alert('Failed to load plan: ' + error.message);
  }
};

// Confirm delete delivery plan
window.confirmDeleteDeliveryPlan = function(planId, planName, buttonId) {
  const modal = document.getElementById('deletePlanConfirmModal');
  const planNameEl = document.getElementById('deletePlanName');
  const deleteBtn = document.getElementById('deletePlanConfirmBtn');
  
  planNameEl.textContent = planName;
  deleteBtn.dataset.planId = planId;
  deleteBtn.dataset.buttonId = buttonId;
  
  modal.hidden = false;
  modal.setAttribute('aria-hidden', 'false');
  
  // Store opener for focus restoration
  modal.dataset.opener = buttonId;
  
  // Focus delete button
  setTimeout(() => deleteBtn.focus(), 100);
};

function openDeliveryPlanModal(plan = null, openerId = null) {
  const modal = document.getElementById('deliveryPlanAddModal');
  const form = document.getElementById('deliveryPlanAddForm');
  
  // Store the opener ID for focus restoration
  if (openerId) {
    modal.dataset.opener = openerId;
  }
  
  modal.hidden = false;
  modal.setAttribute('aria-hidden', 'false');
  
  // Clear and reset form
  form.reset();
  document.getElementById('deliveryPlanItemsContainer').innerHTML = '';
  document.getElementById('newCategoryLabel').style.display = 'none';
  document.getElementById('categoryDescriptionLabel').style.display = 'none';
  document.getElementById('newSizeLabel').style.display = 'none';
  document.getElementById('deliveryPlanAddFormMessage').textContent = '';
  document.getElementById('deliveryPlanAddFormMessage').className = 'form-message';
  
  // Move focus into the modal
  setTimeout(() => {
    document.getElementById('deliveryPlanCategory')?.focus();
  }, 100);
  
  // Change save button text if editing
  const saveBtn = document.getElementById('deliveryPlanAddSaveBtn');
  if (plan) {
    saveBtn.textContent = 'Update Delivery Plan';
    saveBtn.dataset.mode = 'edit';
    saveBtn.dataset.planId = plan._id;
    
    // Populate form with existing data
    document.getElementById('deliveryPlanCategory').value = plan.category || '';
    document.getElementById('deliveryPlanSize').value = plan.size || '';
    document.getElementById('deliveryPlanDisplayName').value = plan.displayName || '';
    document.getElementById('deliveryPlanDescription').value = plan.description || '';
    document.getElementById('deliveryPlanPrice').value = plan.price || '';
    
    // Populate dynamic items
    if (plan.items && plan.items.dynamicItems && plan.items.dynamicItems.length > 0) {
      plan.items.dynamicItems.forEach(item => {
        addDeliveryPlanItemRow(item);
      });
    } else {
      // For old fixed structure, convert to dynamic items
      if (plan.items) {
        if (plan.items.dal) addDeliveryPlanItemRow({ name: 'Dal', quantity: plan.items.dal });
        if (plan.items.curry) addDeliveryPlanItemRow({ name: 'Curry', quantity: plan.items.curry });
        if (plan.items.chapati > 0) addDeliveryPlanItemRow({ name: 'Chapathi', quantity: plan.items.chapati });
        if (plan.items.rice > 0) addDeliveryPlanItemRow({ name: 'Rice', quantity: plan.items.rice });
        if (plan.items.curd) addDeliveryPlanItemRow({ name: 'Curd', quantity: plan.items.curd });
      }
    }
  } else {
    saveBtn.textContent = 'Add Delivery Plan';
    saveBtn.dataset.mode = 'add';
    delete saveBtn.dataset.planId;
    
    // Add initial empty item row
    addDeliveryPlanItemRow();
  }
}

// Handle form submission
document.getElementById('deliveryPlanAddForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const saveBtn = document.getElementById('deliveryPlanAddSaveBtn');
  const mode = saveBtn.dataset.mode || 'add';
  const planId = saveBtn.dataset.planId;
  
  const categorySelect = document.getElementById('deliveryPlanCategory').value;
  let category = categorySelect;
  let categoryDescription = '';
  
  // If creating new category
  if (categorySelect === '__new__') {
    category = document.getElementById('deliveryPlanNewCategory').value.trim();
    categoryDescription = document.getElementById('deliveryPlanCategoryDescription').value.trim();
  }
  
  const sizeSelect = document.getElementById('deliveryPlanSize').value;
  let size = sizeSelect;
  
  // If creating new size
  if (sizeSelect === '__new__') {
    size = document.getElementById('deliveryPlanNewSize').value.trim();
  }
  
  const displayName = document.getElementById('deliveryPlanDisplayName').value.trim();
  const description = document.getElementById('deliveryPlanDescription').value.trim();
  const price = parseFloat(document.getElementById('deliveryPlanPrice').value);
  
  // Collect dynamic items
  const itemRows = document.querySelectorAll('.delivery-plan-item-row');
  const dynamicItems = [];
  
  for (const row of itemRows) {
    const name = row.querySelector('.delivery-plan-item-name').value.trim();
    const quantity = row.querySelector('.delivery-plan-item-quantity').value.trim();
    
    if (name && quantity) {
      dynamicItems.push({ name, quantity });
    }
  }
  
  const messageEl = document.getElementById('deliveryPlanAddFormMessage');
  messageEl.textContent = mode === 'edit' ? 'Updating...' : 'Saving...';
  messageEl.className = 'form-message';
  
  try {
    let data;
    if (mode === 'edit') {
      // Update existing plan
      data = await api(`/delivery-plans/${planId}`, {
        method: 'PUT',
        body: JSON.stringify({
          category,
          categoryDescription,
          size,
          displayName,
          description,
          price,
          items: {
            dynamicItems
          }
        })
      });
      messageEl.textContent = 'Delivery plan updated successfully!';
    } else {
      // Create new plan
      data = await api('/delivery-plans', {
        method: 'POST',
        body: JSON.stringify({
          category,
          categoryDescription,
          size,
          displayName,
          description,
          price,
          items: {
            dynamicItems
          }
        })
      });
      messageEl.textContent = 'Delivery plan added successfully!';
    }
    
    messageEl.classList.add('success');
    
    // Refresh delivery plans list
    await loadDeliveryPlans();
    
    // Close modal after a short delay
    setTimeout(() => {
      closeDeliveryPlanAddModal();
    }, 1000);
    
  } catch (error) {
    messageEl.textContent = error.message || (mode === 'edit' ? 'Failed to update delivery plan' : 'Failed to add delivery plan');
    messageEl.classList.add('error');
  }
});

function closeDeliveryPlanAddModal() {
  const modal = document.getElementById('deliveryPlanAddModal');
  const saveBtn = document.getElementById('deliveryPlanAddSaveBtn');
  
  // Move focus away from modal before hiding it to avoid aria-hidden warning
  if (document.activeElement === saveBtn || modal.contains(document.activeElement)) {
    // Try to focus the button that opened the modal, or fallback to main content
    const opener = modal.dataset.opener;
    if (opener && document.getElementById(opener)) {
      document.getElementById(opener).focus();
    } else {
      document.getElementById('newDeliveryPlanBtn')?.focus();
    }
  }
  
  modal.hidden = true;
  modal.setAttribute('aria-hidden', 'true');
  document.getElementById('deliveryPlanAddForm').reset();
  document.getElementById('newCategoryLabel').style.display = 'none';
  document.getElementById('categoryDescriptionLabel').style.display = 'none';
  document.getElementById('newSizeLabel').style.display = 'none';
  document.getElementById('deliveryPlanItemsContainer').innerHTML = '';
  document.getElementById('deliveryPlanAddFormMessage').textContent = '';
  document.getElementById('deliveryPlanAddFormMessage').className = 'form-message';
}

// Delete plan confirmation modal handlers
document.getElementById('deletePlanCloseBtn')?.addEventListener('click', closeDeletePlanConfirmModal);
document.getElementById('deletePlanCancelBtn')?.addEventListener('click', closeDeletePlanConfirmModal);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.getElementById('deletePlanConfirmModal').hidden) {
    closeDeletePlanConfirmModal();
  }
});

function closeDeletePlanConfirmModal() {
  const modal = document.getElementById('deletePlanConfirmModal');
  const opener = modal.dataset.opener;
  
  if (document.activeElement === document.getElementById('deletePlanConfirmBtn') || modal.contains(document.activeElement)) {
    if (opener && document.getElementById(opener)) {
      document.getElementById(opener).focus();
    }
  }
  
  modal.hidden = true;
  modal.setAttribute('aria-hidden', 'true');
  document.getElementById('deletePlanMessage').textContent = '';
  document.getElementById('deletePlanMessage').className = 'form-message';
}

document.getElementById('deletePlanConfirmBtn')?.addEventListener('click', async function() {
  const planId = this.dataset.planId;
  const buttonId = this.dataset.buttonId;
  const messageEl = document.getElementById('deletePlanMessage');
  
  this.disabled = true;
  this.textContent = 'Deleting...';
  messageEl.textContent = 'Deleting...';
  messageEl.className = 'form-message';
  
  try {
    await api(`/delivery-plans/${planId}`, { method: 'DELETE' });
    messageEl.textContent = 'Delivery plan deleted successfully!';
    messageEl.classList.add('success');
    
    // Refresh delivery plans list
    await loadDeliveryPlans();
    
    // Close modal after a short delay
    setTimeout(() => {
      closeDeletePlanConfirmModal();
    }, 1000);
  } catch (error) {
    messageEl.textContent = error.message || 'Failed to delete delivery plan';
    messageEl.classList.add('error');
  } finally {
    this.disabled = false;
    this.textContent = 'Delete Plan';
  }
});

document.getElementById('addModalCloseBtn')?.addEventListener('click', closeAddModal);
document.getElementById('addCancelBtn')?.addEventListener('click', closeAddModal);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAddModal();
});

function closeAddModal() {
  document.getElementById('productAddModal').hidden = true;
  document.getElementById('productAddModal').setAttribute('aria-hidden', 'true');
  document.getElementById('productAddForm').reset();
  document.getElementById('addNewCategoryInput').style.display = 'none';
  document.getElementById('addFormMessage').textContent = '';
}

async function loadCategoriesForAddModal() {
  try {
    const data = await api('/products/all');
    const products = data.products || [];
    
    // Extract unique categories (case-insensitive)
    const categoryMap = new Map([['breakfast', 'Breakfast']]);
    products.forEach((product) => {
      const category = displayProductCategory(product.category);
      const normalized = category.toLowerCase();
      if (!categoryMap.has(normalized)) {
        categoryMap.set(normalized, category);
      }
    });
    
    const uniqueCategories = Array.from(categoryMap.values()).sort();
    
    // Populate category dropdown
    const select = document.getElementById('addCategorySelect');
    if (select) {
      // Keep the first two options
      select.innerHTML = '<option value="">Select category...</option><option value="+new">+ New Category</option>';
      
      // Add existing categories
      uniqueCategories.forEach((category) => {
        const option = document.createElement('option');
        option.value = category;
        option.textContent = category;
        select.appendChild(option);
      });
    }
  } catch (error) {
    console.error('Failed to load categories:', error);
  }
}

document.getElementById('addCategorySelect')?.addEventListener('change', (e) => {
  const newCategoryInput = document.getElementById('addNewCategoryInput');
  if (e.target.value === '+new') {
    newCategoryInput.style.display = 'block';
    newCategoryInput.required = true;
    newCategoryInput.focus();
  } else {
    newCategoryInput.style.display = 'none';
    newCategoryInput.required = false;
    newCategoryInput.value = '';
  }
});

document.getElementById('productAddForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = document.getElementById('addFormMessage');
  msgEl.textContent = '';

  const name = document.getElementById('addName').value.trim();
  const categorySelect = document.getElementById('addCategorySelect').value;
  const newCategoryInput = document.getElementById('addNewCategoryInput').value.trim();
  const price = parseFloat(document.getElementById('addPrice').value);
  const stock = parseInt(document.getElementById('addStock').value, 10);
  const description = document.getElementById('addDescription').value.trim();
  const imageRaw = document.getElementById('addImage').value.trim();
  const image = imageRaw || 'assets/product-placeholder.svg';
  const active = document.getElementById('addActive').checked;

  // Determine category
  let category;
  if (categorySelect === '+new') {
    category = newCategoryInput;
  } else {
    category = categorySelect;
  }
  category = displayProductCategory(category);

  // Client-side validation
  if (!name) { msgEl.textContent = 'Product name is required.'; return; }
  if (!category) { msgEl.textContent = 'Category is required.'; return; }
  if (!description) { msgEl.textContent = 'Description is required.'; return; }
  if (!Number.isFinite(price) || price < 0) { msgEl.textContent = 'Enter a valid non-negative price.'; return; }
  if (!Number.isInteger(stock) || stock < 0) { msgEl.textContent = 'Stock must be a non-negative whole number.'; return; }

  const saveBtn = document.getElementById('addSaveBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Adding…';

  try {
    await api('/products', {
      method: 'POST',
      body: JSON.stringify({ name, category, price, stock, description, image, active, lowStockThreshold: 5 })
    });
    setMessage(msgEl, 'Product added successfully!', true);
    // Refresh the products table so changes are immediately visible
    await renderProductsTable();
    // Close the modal after a short delay so the admin can see the success message
    setTimeout(closeAddModal, 900);
  } catch (error) {
    msgEl.textContent = error.message || 'Could not add product.';
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Add Product';
  }
});


// ===============================
// ADMIN MANAGEMENT
// ===============================

const addAdminForm = document.getElementById('addAdminForm');
const addAdminMessage = document.getElementById('addAdminMessage');

if (addAdminForm) {
  addAdminForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const name = document.getElementById('newAdminName').value.trim();
    const email = document.getElementById('newAdminEmail').value.trim();
    const password = document.getElementById('newAdminPassword').value;
    const confirmPassword = document.getElementById('newAdminConfirmPassword').value;

    setMessage(addAdminMessage, 'Creating admin...');

    if (!name || !email || !password || !confirmPassword) {
      setMessage(addAdminMessage, 'Please fill in all fields.');
      return;
    }

    if (!EMAIL_PATTERN.test(email)) {
      setMessage(addAdminMessage, 'Enter a valid email address.');
      return;
    }

    if (password.length < MIN_PASSWORD_LENGTH) {
      setMessage(
        addAdminMessage,
        `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
      );
      return;
    }

    if (password !== confirmPassword) {
      setMessage(addAdminMessage, 'Passwords do not match.');
      return;
    }

    try {
      const result = await api('/auth/admins', {
        method: 'POST',
        body: JSON.stringify({
          name,
          email,
          password,
          confirmPassword
        })
      });

      setMessage(
        addAdminMessage,
        result.message || 'Admin created successfully.',
        true
      );

      addAdminForm.reset();

      await loadAdmins();
    } catch (error) {
      console.error('Add admin failed:', error);
      setMessage(
        addAdminMessage,
        error.message || 'Could not create admin.'
      );
    }
  });
}


// ===============================
// LOAD EXISTING ADMINS
// ===============================

async function loadAdmins() {
  const table = document.getElementById('adminsTable');
  if (!table) return;

  try {
    const data = await api('/auth/admins');
    const admins = data.admins || [];

    table.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          ${
            admins.map((admin) => `
              <tr>
                <td>${admin.name || '—'}</td>
                <td>${admin.email || '—'}</td>
                <td>${admin.role || 'admin'}</td>
                <td>${dateLabel(admin.createdAt)}</td>
              </tr>
            `).join('')
            || '<tr><td colspan="4">No admins found</td></tr>'
          }
        </tbody>
      </table>
    `;
  } catch (error) {
    console.error('Could not load admins:', error);
    table.innerHTML = `
      <p class="form-message">
        ${error.message || 'Could not load admins.'}
      </p>
    `;
  }
}


// ===============================
// CHANGE PASSWORD
// ===============================

const changePasswordForm = document.getElementById('changePasswordForm');
const changePasswordMessage = document.getElementById('changePasswordMessage');

if (changePasswordForm) {
  changePasswordForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const currentPassword =
      document.getElementById('currentPassword').value;

    const newPassword =
      document.getElementById('newPassword').value;

    const confirmPassword =
      document.getElementById('confirmNewPassword').value;

    setMessage(changePasswordMessage, 'Updating password...');

    if (!currentPassword || !newPassword || !confirmPassword) {
      setMessage(changePasswordMessage, 'Please fill in all fields.');
      return;
    }

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setMessage(
        changePasswordMessage,
        `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setMessage(changePasswordMessage, 'New passwords do not match.');
      return;
    }

    try {
      const result = await api('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword
        })
      });

      setMessage(
        changePasswordMessage,
        result.message || 'Password updated successfully.',
        true
      );

      changePasswordForm.reset();

      if (result.reauthRequired) {
        setTimeout(() => {
          localStorage.removeItem('sattwikToken');
          token = '';
          window.location.href = '/admin/login.html';
        }, 1500);
      }

    } catch (error) {
      console.error('Change password failed:', error);
      setMessage(
        changePasswordMessage,
        error.message || 'Could not update password.'
      );
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    formatCompactItemName,
    matchesPickupSearch,
    filterPickupProducts,
    displayProductCategory,
    state,
    renderOrdersTable,
    renderOrdersStatusFilters,
    renderOrdersStatusDropdown,
    normalizeSelectedStatuses,
    formatStatusFilterSummary,
    getActiveOrderStatuses,
    closeAllStatusFilterPopovers,
    loadPromotions,
    renderPromotionsTable,
    openPromotionEditModal,
    closePromotionEditModal,
    openDeletePromotionModal,
    closeDeletePromotionModal,
    handleCreatePromotion,
    handleSavePromotionEdit,
    handleTogglePromotionStatus,
    handleConfirmDeletePromotion,
    DELIVERY_STATUS_FILTERS,
    PICKUP_STATUS_FILTERS,
    renderOrderRankingEditor,
    renderOrderAmountEditor,
    isDeliveryTiffinOrder,
    openTiffinItemsEditor,
    extractAdditionalTiffinItems,
    renderAdditionalTiffinItems,
    getOrderPackageDefaults,
    resolvePackageMeta,
    // Manual order multi-item selector
    openManualOrderModal,
    createEmptyManualItemRow,
    mergeManualAddItemRow,
    renderManualOrderItems,
    renderManualAddItemRows,
    extractDeliveryCatalogItems,
    unwrapDeliveryPlansResponse,
    applyLoadedDeliveryPlans,
    loadAddDeliveryOrderForm,
    retryManualDeliveryCatalog,
    get manualOrderMode() { return manualOrderMode; },
    set manualOrderMode(v) { manualOrderMode = v; },
    get manualOrderItems() { return manualOrderItems; },
    set manualOrderItems(v) { manualOrderItems = v; },
    get manualOrderItemRows() { return manualOrderItemRows; },
    set manualOrderItemRows(v) { manualOrderItemRows = v; },
    get manualOrderCatalog() { return manualOrderCatalog; },
    set manualOrderCatalog(v) { manualOrderCatalog = v; },
    get manualOrderProducts() { return manualOrderProducts; },
    set manualOrderProducts(v) { manualOrderProducts = v; },
    get manualOrderDeliveryPlans() { return manualOrderDeliveryPlans; },
    set manualOrderDeliveryPlans(v) { manualOrderDeliveryPlans = v; },
    get manualOrderPlans() { return manualOrderPlans; },
    set manualOrderPlans(v) { manualOrderPlans = v; },
    renderManualOrderPlans,
    populateManualPlanSelect,
    updateManualOrderAmount,
    shiftDateKey,
    escapeHtml,
    escHtml,
    groupOrdersByCustomer,
    showCustomerGrid,
    showCustomerDetails,
    renderCustomerPrepGrid,
    loadTiffinPreparation,
    loadCustomerPreparation,
    renderCustomerPrepList,
    renderCustomerPrepDetails,
    bindCustomerPreparationControls,
    SATTWIK_LOGO_URL,
    getOrderPreparationPdfItems,
    generateStandaloneOrderPdf,
    downloadOrderPdf,
    openOrderCommentsModal,
    closeOrderCommentsModal,
    renderOrderCommentsConversation,
    getOrderComments,
    renderAdminFeedbackCell,
    openEditCustomerModal,
    closeEditCustomerModal,
    openAddCustomerModal,
    closeAddCustomerModal,
    renderCustomersTable,
    searchManualCustomers,
    renderManualCustomerDropdown,
    selectManualCustomer,
    clearSelectedManualCustomer,
    closeManualCustomerDropdown,
    bindManualCustomerAutocomplete,
    get manualSelectedCustomerId() { return manualSelectedCustomerId; },
    set manualSelectedCustomerId(v) { manualSelectedCustomerId = v; },
    get manualCustomerSearchResults() { return manualCustomerSearchResults; },
    set manualCustomerSearchResults(v) { manualCustomerSearchResults = v; },
    get currentEditCustomerId() { return currentEditCustomerId; },
    set currentEditCustomerId(v) { currentEditCustomerId = v; }
  };
}