const authMessage = document.getElementById('authMessage');
const returnUrl = new URLSearchParams(window.location.search).get('return') || '/';
let pendingAuthData = null;

function finishAuth(data) {
  localStorage.setItem('sattwikCustomerToken', data.token);
  localStorage.setItem('sattwikCustomer', JSON.stringify(data.customer));
  window.location.href = returnUrl;
}

function promptPasswordChange(data, enteredPassword = '') {
  pendingAuthData = data;
  localStorage.setItem('sattwikCustomerToken', data.token);
  localStorage.setItem('sattwikCustomer', JSON.stringify(data.customer));

  const tabs = document.getElementById('customerAuthTabs');
  if (tabs) tabs.classList.add('hidden');

  document.querySelectorAll('[data-auth-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.authPanel !== 'forcePasswordChange');
  });

  const curPassInput = document.getElementById('forceCurrentPassword');
  if (curPassInput && enteredPassword) {
    curPassInput.value = enteredPassword;
  }
  if (authMessage) authMessage.textContent = '';
}

async function submitAuth(url, body, token = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Authentication failed');
  return data;
}

document.querySelectorAll('[data-auth-tab]').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('[data-auth-tab]').forEach((tab) => tab.classList.toggle('active', tab === button));
  document.querySelectorAll('[data-auth-panel]').forEach((panel) => panel.classList.toggle('hidden', panel.dataset.authPanel !== button.dataset.authTab));
  authMessage.textContent = '';
}));

document.getElementById('signinForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  authMessage.textContent = 'Signing in...';
  try {
    const enteredPassword = document.getElementById('signinPassword').value;
    const data = await submitAuth('/api/customer-auth/login', {
      email: document.getElementById('signinEmail').value.trim(),
      password: enteredPassword
    });

    if (data.customer && data.customer.mustChangePassword) {
      promptPasswordChange(data, enteredPassword);
    } else {
      finishAuth(data);
    }
  } catch (error) { authMessage.textContent = error.message; }
});

document.getElementById('signupForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  authMessage.textContent = 'Creating your account...';
  try {
    finishAuth(await submitAuth('/api/customer-auth/signup', {
      name: document.getElementById('signupName').value.trim(),
      email: document.getElementById('signupEmail').value.trim(),
      phone: document.getElementById('signupPhone').value.trim(),
      password: document.getElementById('signupPassword').value,
    }));
  } catch (error) { authMessage.textContent = error.message; }
});

document.getElementById('forcePasswordChangeForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  authMessage.textContent = 'Updating password...';
  const currentPassword = document.getElementById('forceCurrentPassword')?.value || '';
  const newPassword = document.getElementById('forceNewPassword')?.value || '';
  const confirmPassword = document.getElementById('forceConfirmPassword')?.value || '';

  if (!currentPassword) {
    authMessage.textContent = 'Current temporary password is required.';
    return;
  }
  if (newPassword.length < 8) {
    authMessage.textContent = 'New password must be at least 8 characters long.';
    return;
  }
  if (newPassword !== confirmPassword) {
    authMessage.textContent = 'New passwords do not match.';
    return;
  }
  if (newPassword === currentPassword) {
    authMessage.textContent = 'New password must be different from temporary password.';
    return;
  }

  const token = (pendingAuthData && pendingAuthData.token) || localStorage.getItem('sattwikCustomerToken');

  try {
    const result = await submitAuth('/api/customer-auth/change-password', {
      currentPassword,
      newPassword,
      confirmPassword
    }, token);

    finishAuth(result);
  } catch (error) {
    authMessage.textContent = error.message || 'Failed to update password.';
  }
});

// Resume mandatory password change if returning with a pending temporary-password session
(async function restorePendingForcePasswordChange() {
  const token = localStorage.getItem('sattwikCustomerToken') || '';
  if (!token) return;
  let storedCustomer = null;
  try {
    const raw = localStorage.getItem('sattwikCustomer');
    if (raw) storedCustomer = JSON.parse(raw);
  } catch (_e) {
    storedCustomer = null;
  }
  const wantsForce = new URLSearchParams(window.location.search).get('forcePasswordChange') === '1';
  if (!wantsForce && !storedCustomer?.mustChangePassword) return;

  try {
    const res = await fetch('/api/customer-auth/me', {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      localStorage.removeItem('sattwikCustomerToken');
      localStorage.removeItem('sattwikCustomer');
      return;
    }
    const meData = await res.json();
    if (meData?.customer?.mustChangePassword) {
      promptPasswordChange({ token, customer: meData.customer });
    } else if (meData?.customer) {
      localStorage.setItem('sattwikCustomer', JSON.stringify(meData.customer));
      if (wantsForce) finishAuth({ token, customer: meData.customer });
    }
  } catch (_e) {
    if (storedCustomer?.mustChangePassword) {
      promptPasswordChange({ token, customer: storedCustomer });
    }
  }
})();
