const deliveryToken = localStorage.getItem('sattwikDeliveryToken');
const isDeliveryLogin = Boolean(document.getElementById('deliveryLoginForm'));
const deliveryMessage = document.getElementById('deliveryMessage');
let currentDeliveryMember = null;
try {
  const cached = localStorage.getItem('sattwikDeliveryMember');
  if (cached) currentDeliveryMember = JSON.parse(cached);
} catch (e) {}

async function deliveryApi(path, options = {}) {
  const response = await fetch(`/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deliveryToken}`, ...(options.headers || {}) } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Request failed');
  return data;
}

if (!isDeliveryLogin && !deliveryToken) window.location.href = '/delivery/login.html';

document.getElementById('deliveryLoginForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  deliveryMessage.textContent = 'Signing in...';
  try {
    const response = await fetch('/api/delivery-auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: document.getElementById('deliveryEmail').value.trim(), password: document.getElementById('deliveryPassword').value }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Login failed');
    localStorage.setItem('sattwikDeliveryToken', data.token);
    localStorage.setItem('sattwikDeliveryMember', JSON.stringify(data.member));
    window.location.href = '/delivery/dashboard.html';
  } catch (error) { deliveryMessage.textContent = error.message; }
});

function money(value) { return `$${Number(value || 0).toFixed(2)}`; }
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function formatWhatsAppPhone(phone) {
  if (!phone || typeof phone !== 'string') return null;
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 10) return '1' + digits;
  if (digits.length >= 11) return digits;
  return null;
}

function buildDeliveryNotifyMessage(order) {
  const customer = order.customer || {};
  const customerName = [customer.firstName, customer.lastName].filter(Boolean).join(' ').trim() || 'Valued Customer';
  const orderId = order.orderId ? ('#' + order.orderId) : 'your order';
  const address = customer.address || customer.area || order.deliveryAddress || 'your address';

  return [
    'Hello ' + customerName + ',',
    '',
    'Your Sattwik Kitchen order ' + orderId + ' has been delivered at your address:',
    address,
    '',
    'Thank you for choosing Sattwik Kitchen! We hope you enjoy your meal.',
    '',
    'Warm regards,',
    'Sattwik Kitchen Delivery'
  ].join('\n');
}

function deliveryStatusLabel(status) {
  return ({
    PENDING: 'Pending',
    ACCEPTED: 'Accepted',
    PACKED: 'Packed',
    OUT_FOR_DELIVERY: 'Out for Delivery',
    DELIVERED: 'Delivered'
  })[status] || status;
}
function orderCard(order) {
  const next = { PACKED: 'OUT_FOR_DELIVERY', OUT_FOR_DELIVERY: 'DELIVERED' }[order.status];
  const actionText = { OUT_FOR_DELIVERY: 'Start Delivery', DELIVERED: 'Mark as Delivered' }[next];
  const customer = order.customer || order.customerSnapshot || {};
  const customerName = [customer.firstName, customer.lastName].filter(Boolean).join(' ').trim() || customer.name || 'Customer';
  const customerPhone = customer.phone ? escapeHtml(customer.phone) : '';
  const customerEmail = customer.email ? escapeHtml(customer.email) : '';
  const orderId = order.orderId ? escapeHtml(order.orderId) : escapeHtml(order._id || '');
  const activeLabel = ['OUT_FOR_DELIVERY'].includes(order.status) ? '<strong class="active-delivery-label">MY ACTIVE DELIVERY</strong>' : '';
  const acceptedTime = order.acceptedAt ? `<div><strong>Accepted</strong><br>${new Date(order.acceptedAt).toLocaleString('en-US', { timeZone: 'America/Vancouver' })}</div>` : '';
  const terminal = ['DELIVERED', 'CANCELLED'].includes(order.status) || Boolean(order.firstDeliveredAt || order.deliveredAt);
  const isDelivered = String(order.status || '').toUpperCase() === 'DELIVERED';
  const hasValidPhone = Boolean(formatWhatsAppPhone(customer.phone));
  const canNotify = isDelivered && hasValidPhone;
  const notifyTooltip = !isDelivered
    ? 'Notify button is enabled once the order is marked as Delivered'
    : (!hasValidPhone ? 'Customer phone number is missing or invalid' : 'Send WhatsApp delivery confirmation to customer');
  const notifiedText = order.lastNotifiedAt ? ('Notified ' + new Date(order.lastNotifiedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Vancouver' })) : '';
  const notifiedBadge = notifiedText ? ('<span class="notified-badge" title="' + escapeHtml(notifiedText) + '">✓ ' + escapeHtml(notifiedText) + '</span>') : '';
  const phoneHtml = customerPhone ? `<div class="delivery-customer-phone">${customerPhone}</div>` : '';
  const emailHtml = customerEmail ? `<div class="delivery-customer-email"><a href="mailto:${customerEmail}">${customerEmail}</a></div>` : '';
  return `<article class="delivery-order assigned-delivery" data-delivery-order="${escapeHtml(order._id)}">${activeLabel}<div class="delivery-order-head"><div class="delivery-customer-info"><h2 class="delivery-customer-name">${escapeHtml(customerName)}</h2>${phoneHtml}${emailHtml}<div class="delivery-order-id">Order ID: ${orderId}</div></div></div><div class="delivery-details"><div><strong>Address</strong><br>${escapeHtml(customer.address || customer.area || order.deliveryAddress || 'Not provided')}</div><div><strong>Current status</strong><br>${escapeHtml(deliveryStatusLabel(order.status))}</div>${acceptedTime}<div class="delivery-items"><strong>Delivery products</strong>${(order.items || []).filter((item) => item.fulfillment === 'delivery').map((item) => `<span>${escapeHtml(item.productName)} × ${Number(item.quantity) || 0}</span>`).join('')}</div></div><div class="delivery-action"><button data-order-id="${escapeHtml(order._id)}" data-next-status="${escapeHtml(next || '')}" ${next ? '' : 'disabled'}>${escapeHtml(actionText || 'Complete')}</button><button type="button" class="delivery-button notify-button" data-notify-order="${escapeHtml(order._id)}" ${canNotify ? '' : 'disabled'} title="${escapeHtml(notifyTooltip)}">Notify</button><button type="button" data-cancel-delivery="${escapeHtml(order._id)}" ${terminal ? 'disabled' : ''}>Cancel Order</button>${notifiedBadge}</div></article>`;
}

async function loadDeliveryOrders() {
  if (isDeliveryLogin) return;
  try {
    const data = await deliveryApi('/delivery-orders');
    document.getElementById('deliveryOrders').innerHTML = data.orders?.length ? data.orders.map(orderCard).join('') : '<div class="empty-delivery">You have no assigned orders right now.</div>';
    document.querySelectorAll('[data-next-status]').forEach((button) => button.addEventListener('click', async () => {
      button.disabled = true;
      try { await deliveryApi(`/delivery-orders/${button.dataset.orderId}/status`, { method: 'PUT', body: JSON.stringify({ status: button.dataset.nextStatus }) }); await loadDeliveryOrders(); }
      catch (error) { deliveryMessage.textContent = error.message; await loadDeliveryOrders(); }
    }));
    document.querySelectorAll('[data-notify-order]').forEach((button) => button.addEventListener('click', async () => {
      const orderId = button.dataset.notifyOrder;
      const order = (data.orders || []).find((o) => String(o._id) === String(orderId));
      if (!order) return;

      if (String(order.status || '').toUpperCase() !== 'DELIVERED') {
        alert('Notification can only be sent once the order is marked as Delivered.');
        return;
      }

      const customer = order.customer || {};
      const cleanPhone = formatWhatsAppPhone(customer.phone);
      if (!cleanPhone) {
        alert('Customer phone number is not available or valid for WhatsApp notification.');
        return;
      }

      const messageText = buildDeliveryNotifyMessage(order);
      const whatsappUrl = 'https://wa.me/' + cleanPhone + '?text=' + encodeURIComponent(messageText);

      // Open WhatsApp immediately in new tab
      window.open(whatsappUrl, '_blank', 'noopener');

      // Asynchronously log the notification to the server
      try {
        button.disabled = true;
        const res = await deliveryApi('/delivery-orders/' + orderId + '/notify', { method: 'POST' });
        if (res && res.lastNotifiedAt) {
          order.lastNotifiedAt = res.lastNotifiedAt;
        }
        const card = document.querySelector(`[data-delivery-order="${orderId}"]`);
        if (card && card.parentElement) {
          card.parentElement.appendChild(card);
        }
        await loadDeliveryOrders();
      } catch (err) {
        console.error('Failed to log delivery notification:', err);
        button.disabled = false;
      }
    }));
    document.querySelectorAll('[data-cancel-delivery]').forEach((button) => button.addEventListener('click', async () => {
      if (button.disabled || !window.confirm('Are you sure you want to cancel this order?')) return;
      button.disabled = true;
      try {
        await deliveryApi(`/delivery-orders/${button.dataset.cancelDelivery}/status`, {
          method: 'PUT',
          body: JSON.stringify({ status: 'CANCELLED' })
        });
        await loadDeliveryOrders();
      } catch (error) {
        deliveryMessage.textContent = error.message;
        await loadDeliveryOrders();
      }
    }));
  } catch (error) { deliveryMessage.textContent = error.message; }
}

if (!isDeliveryLogin) loadDeliveryOrders();

document.getElementById('deliveryLogout')?.addEventListener('click', () => { localStorage.removeItem('sattwikDeliveryToken'); localStorage.removeItem('sattwikDeliveryMember'); window.location.href = '/delivery/login.html'; });

// Edit Profile & Unified Password Change Functionality
const editProfileModal = document.getElementById('editProfileModal');
const editProfileBtn = document.getElementById('editProfileBtn');
const closeProfileModal = document.getElementById('closeProfileModal');
const cancelProfileBtn = document.getElementById('cancelProfileBtn');
const editProfileForm = document.getElementById('editProfileForm');
const editProfileMessage = document.getElementById('editProfileMessage');
const editProfileName = document.getElementById('editProfileName');
const editProfileEmail = document.getElementById('editProfileEmail');
const editProfilePhone = document.getElementById('editProfilePhone');
const editCurrentPassword = document.getElementById('editCurrentPassword');
const editNewPassword = document.getElementById('editNewPassword');
const editConfirmPassword = document.getElementById('editConfirmPassword');
const saveProfileBtn = document.getElementById('saveProfileBtn');

function openEditProfileModal(focusPassword = false) {
  if (!editProfileModal) return;
  editProfileModal.style.display = 'block';
  if (editProfileMessage) {
    editProfileMessage.textContent = '';
    editProfileMessage.className = 'message';
  }
  if (saveProfileBtn) {
    saveProfileBtn.disabled = false;
    saveProfileBtn.textContent = 'Save Changes';
  }

  // Prepopulate with latest known details
  const member = currentDeliveryMember || {};
  if (editProfileName) editProfileName.value = member.name || '';
  if (editProfileEmail) editProfileEmail.value = member.email || '';
  if (editProfilePhone) editProfilePhone.value = member.phone || '';

  // Clear password inputs
  if (editCurrentPassword) editCurrentPassword.value = '';
  if (editNewPassword) editNewPassword.value = '';
  if (editConfirmPassword) editConfirmPassword.value = '';

  // Fetch fresh details from server in background
  deliveryApi('/delivery-auth/me').then((data) => {
    if (data && data.member) {
      currentDeliveryMember = data.member;
      if (editProfileName && document.activeElement !== editProfileName) editProfileName.value = data.member.name || '';
      if (editProfileEmail && document.activeElement !== editProfileEmail) editProfileEmail.value = data.member.email || '';
      if (editProfilePhone && document.activeElement !== editProfilePhone) editProfilePhone.value = data.member.phone || '';
    }
  }).catch(() => {});

  if (focusPassword && editCurrentPassword) {
    setTimeout(() => editCurrentPassword.focus(), 80);
  } else if (editProfileName) {
    setTimeout(() => editProfileName.focus(), 80);
  }
}

function closeEditProfileModal() {
  if (!editProfileModal) return;
  editProfileModal.style.display = 'none';
  if (editProfileMessage) {
    editProfileMessage.textContent = '';
    editProfileMessage.className = 'message';
  }
  // Restore inputs to currently saved member data (discarding unsaved changes)
  const member = currentDeliveryMember || {};
  if (editProfileName) editProfileName.value = member.name || '';
  if (editProfileEmail) editProfileEmail.value = member.email || '';
  if (editProfilePhone) editProfilePhone.value = member.phone || '';
  if (editCurrentPassword) editCurrentPassword.value = '';
  if (editNewPassword) editNewPassword.value = '';
  if (editConfirmPassword) editConfirmPassword.value = '';
}

editProfileBtn?.addEventListener('click', () => openEditProfileModal(false));
closeProfileModal?.addEventListener('click', closeEditProfileModal);
cancelProfileBtn?.addEventListener('click', closeEditProfileModal);

// Close on backdrop click
editProfileModal?.addEventListener('click', (e) => {
  if (e.target === editProfileModal) closeEditProfileModal();
});

editProfileForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (editProfileMessage) {
    editProfileMessage.textContent = 'Saving changes...';
    editProfileMessage.className = 'message';
  }
  if (saveProfileBtn) {
    saveProfileBtn.disabled = true;
    saveProfileBtn.textContent = 'Saving...';
  }

  const name = editProfileName ? editProfileName.value.trim() : '';
  const email = editProfileEmail ? editProfileEmail.value.trim() : '';
  const phone = editProfilePhone ? editProfilePhone.value.trim() : '';
  const currentPassword = editCurrentPassword ? editCurrentPassword.value : '';
  const newPassword = editNewPassword ? editNewPassword.value : '';
  const confirmPassword = editConfirmPassword ? editConfirmPassword.value : '';

  // Client-side validations
  if (!name) {
    editProfileMessage.textContent = 'Name is required.';
    editProfileMessage.className = 'message error';
    saveProfileBtn.disabled = false;
    saveProfileBtn.textContent = 'Save Changes';
    return;
  }
  if (!email) {
    editProfileMessage.textContent = 'Email is required.';
    editProfileMessage.className = 'message error';
    saveProfileBtn.disabled = false;
    saveProfileBtn.textContent = 'Save Changes';
    return;
  }

  const hasPasswordInput = Boolean(currentPassword || newPassword || confirmPassword);
  if (hasPasswordInput) {
    if (!currentPassword) {
      editProfileMessage.textContent = 'Current password is required to change password.';
      editProfileMessage.className = 'message error';
      saveProfileBtn.disabled = false;
      saveProfileBtn.textContent = 'Save Changes';
      return;
    }
    if (newPassword.length < 8) {
      editProfileMessage.textContent = 'New password must be at least 8 characters.';
      editProfileMessage.className = 'message error';
      saveProfileBtn.disabled = false;
      saveProfileBtn.textContent = 'Save Changes';
      return;
    }
    if (newPassword !== confirmPassword) {
      editProfileMessage.textContent = 'New passwords do not match.';
      editProfileMessage.className = 'message error';
      saveProfileBtn.disabled = false;
      saveProfileBtn.textContent = 'Save Changes';
      return;
    }
  }

  try {
    const payload = {
      name,
      email,
      phone
    };
    if (hasPasswordInput) {
      payload.currentPassword = currentPassword;
      payload.newPassword = newPassword;
      payload.confirmPassword = confirmPassword;
    }

    const data = await deliveryApi('/delivery-auth/profile', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });

    // Update state and localStorage
    if (data.member) {
      currentDeliveryMember = data.member;
      localStorage.setItem('sattwikDeliveryMember', JSON.stringify(data.member));
      const nameEl = document.getElementById('memberName');
      if (nameEl) nameEl.textContent = data.member.name;

      const perfName = document.getElementById('perfMemberName');
      const perfEmail = document.getElementById('perfMemberEmail');
      const perfPhone = document.getElementById('perfMemberPhone');
      if (perfName) perfName.textContent = data.member.name;
      if (perfEmail) perfEmail.textContent = data.member.email;
      if (perfPhone) perfPhone.textContent = data.member.phone;
    }

    if (data.token) {
      localStorage.setItem('sattwikDeliveryToken', data.token);
    }

    // Clear password inputs
    if (editCurrentPassword) editCurrentPassword.value = '';
    if (editNewPassword) editNewPassword.value = '';
    if (editConfirmPassword) editConfirmPassword.value = '';

    editProfileMessage.textContent = data.message || 'Profile updated successfully!';
    editProfileMessage.className = 'message success';

    if (data.reauthRequired) {
      saveProfileBtn.disabled = true;
      setTimeout(() => {
        localStorage.removeItem('sattwikDeliveryToken');
        localStorage.removeItem('sattwikDeliveryMember');
        window.location.href = '/delivery/login.html';
      }, 1800);
    } else {
      saveProfileBtn.disabled = false;
      saveProfileBtn.textContent = 'Save Changes';
      setTimeout(() => {
        if (editProfileModal && editProfileModal.style.display === 'block') {
          closeEditProfileModal();
        }
      }, 1500);
    }
  } catch (error) {
    editProfileMessage.textContent = error.message || 'Could not update profile';
    editProfileMessage.className = 'message error';
    saveProfileBtn.disabled = false;
    saveProfileBtn.textContent = 'Save Changes';
  }
});

// Close modal on Escape key press
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && editProfileModal && editProfileModal.style.display === 'block') {
    closeEditProfileModal();
  }
});

if (!isDeliveryLogin) {
  deliveryApi('/delivery-auth/me').then((data) => { 
    currentDeliveryMember = data.member;
    if (data.member?.name) {
      document.getElementById('memberName').textContent = data.member.name;
    }
  }).catch((error) => {
    console.error('Auth failed:', error);
    localStorage.removeItem('sattwikDeliveryToken'); 
    window.location.href = '/delivery/login.html';
  });
  const socket = window.io ? io({ auth: { token: deliveryToken } }) : null;
  socket?.on('order:updated', () => {
    loadDeliveryOrders();
    // Refresh performance data if performance tab is active
    const perfTab = document.querySelector('.delivery-tab[data-tab="performance"]');
    if (perfTab && perfTab.classList.contains('active')) {
      loadPerformanceData();
    }
  });
}

// Tab switching
document.querySelectorAll('.delivery-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const tabName = tab.dataset.tab;
    
    // Update tab buttons
    document.querySelectorAll('.delivery-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    
    // Update tab content
    document.querySelectorAll('.delivery-tab-content').forEach((content) => content.classList.remove('active'));
    document.getElementById(`${tabName}Tab`).classList.add('active');
    
    // Load performance data when switching to performance tab
    if (tabName === 'performance') {
      loadPerformanceData();
    }
  });
});

// Performance section
let perfHistoryPage = 0;
const perfHistoryPageSize = 50;

async function loadPerformanceData() {
  try {
    const { year, month, fromDate, toDate } = getPerfFilters();
    
    // Build query parameters, omitting undefined values
    const queryParams = {};
    if (year !== undefined) queryParams.year = year;
    if (month !== undefined) queryParams.month = month;
    if (fromDate !== undefined) queryParams.fromDate = fromDate;
    if (toDate !== undefined) queryParams.toDate = toDate;
    queryParams.skip = perfHistoryPage * perfHistoryPageSize;
    queryParams.limit = perfHistoryPageSize;
    
    const data = await deliveryApi(`/delivery-members/me?${new URLSearchParams(queryParams)}`);
    
    // Populate member info
    document.getElementById('perfMemberName').textContent = data.member?.name || '';
    document.getElementById('perfMemberEmail').textContent = data.member?.email || '';
    document.getElementById('perfMemberPhone').textContent = data.member?.phone || '';
    document.getElementById('perfMemberStatus').textContent = data.member?.active ? 'Active' : 'Inactive';
    document.getElementById('perfTotalCount').textContent = data.totalCount || 0;
    
    // Update filtered count
    document.getElementById('perfFilteredCount').textContent = data.periodCount || 0;
    
    // Render history table
    renderPerfHistoryTable(data.history);
    
    // Update pagination
    const historyTotal = data.historyTotal || 0;
    const totalPages = Math.ceil(historyTotal / perfHistoryPageSize);
    document.getElementById('perfHistoryPagination').hidden = totalPages <= 1;
    document.getElementById('perfHistoryPageInfo').textContent = `Page ${perfHistoryPage + 1} of ${totalPages || 1}`;
    document.getElementById('perfHistoryPrev').disabled = perfHistoryPage === 0;
    document.getElementById('perfHistoryNext').disabled = perfHistoryPage >= totalPages - 1;
  } catch (error) {
    console.error('Failed to load performance data:', error);
    document.getElementById('perfHistoryTable').innerHTML = `<p>Could not load delivery history: ${error.message}</p>`;
  }
}

function getPerfFilters() {
  const period = document.getElementById('perfPeriodFilter').value;
  const month = document.getElementById('perfMonthFilter').value;
  const fromDate = document.getElementById('perfFromDate').value;
  const toDate = document.getElementById('perfToDate').value;
  
  if (period === 'month' && month) {
    const [year, monthNum] = month.split('-');
    return { year: parseInt(year), month: parseInt(monthNum) };
  } else if (period === 'custom') {
    return { fromDate, toDate };
  }
  // For "all time", return empty object - no date filters
  return {};
}

function renderPerfHistoryTable(history) {
  const table = document.getElementById('perfHistoryTable');
  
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
            itemDisplay = delivery.tiffinPlan.displayName || (delivery.items && delivery.items[0]?.productName) || (size ? `${type} (${size})` : type);
          }
          
          return `
            <tr>
              <td>${dateStr}</td>
              <td>${escapeHtml(record.orderId)}</td>
              <td>${escapeHtml(`${customer.firstName || ''} ${customer.lastName || ''}`.trim())}</td>
              <td>${escapeHtml(customer.phone || '')}</td>
              <td>${escapeHtml(itemDisplay)}</td>
              <td>${money(record.orderAmount)}</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

// Filter controls
document.getElementById('perfPeriodFilter')?.addEventListener('change', (e) => {
  const period = e.target.value;
  const monthLabel = document.getElementById('perfMonthFilterLabel');
  const customLabel = document.getElementById('perfCustomDateFilterLabel');
  const customLabel2 = document.getElementById('perfCustomDateFilterLabel2');
  
  monthLabel.hidden = period !== 'month';
  customLabel.hidden = period !== 'custom';
  customLabel2.hidden = period !== 'custom';
  
  if (period === 'all') {
    perfHistoryPage = 0;
    loadPerformanceData();
  }
});

document.getElementById('perfApplyFilter')?.addEventListener('click', () => {
  const period = document.getElementById('perfPeriodFilter').value;
  const month = document.getElementById('perfMonthFilter').value;
  const fromDate = document.getElementById('perfFromDate').value;
  const toDate = document.getElementById('perfToDate').value;
  const msgEl = document.getElementById('perfFilterMessage');
  
  msgEl.textContent = '';
  
  if (period === 'custom' && fromDate && toDate && new Date(fromDate) > new Date(toDate)) {
    msgEl.textContent = 'From date must be before or equal to To date.';
    return;
  }
  
  perfHistoryPage = 0;
  loadPerformanceData();
});

document.getElementById('perfClearFilter')?.addEventListener('click', () => {
  document.getElementById('perfPeriodFilter').value = 'all';
  document.getElementById('perfMonthFilterLabel').hidden = true;
  document.getElementById('perfCustomDateFilterLabel').hidden = true;
  document.getElementById('perfCustomDateFilterLabel2').hidden = true;
  document.getElementById('perfFromDate').value = '';
  document.getElementById('perfToDate').value = '';
  document.getElementById('perfFilterMessage').textContent = '';
  perfHistoryPage = 0;
  loadPerformanceData();
});

// Pagination
document.getElementById('perfHistoryPrev')?.addEventListener('click', () => {
  if (perfHistoryPage > 0) {
    perfHistoryPage--;
    loadPerformanceData();
  }
});

document.getElementById('perfHistoryNext')?.addEventListener('click', () => {
  perfHistoryPage++;
  loadPerformanceData();
});
