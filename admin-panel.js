/* Minimal Admin Panel — isolated Firebase Auth session, no hardcoded email/UID/auto-fill, Total Users count only */
(function () {
  'use strict';
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyAcB0chLg6bmwht-tbCReCONVbh-5aMlN4',
    authDomain: 'my-personal-chat-project.firebaseapp.com',
    databaseURL: 'https://my-personal-chat-project-default-rtdb.asia-southeast1.firebasedatabase.app',
    projectId: 'my-personal-chat-project',
    storageBucket: 'my-personal-chat-project.firebasestorage.app',
    messagingSenderId: '1045207978636',
    appId: '1:1045207978636:web:ff2a574a0640d596cea1a9',
    measurementId: 'G-R7W79040WN'
  };
  const $ = id => document.getElementById(id);
  const overlay = $('admin-panel-overlay');
  let adminApp = null, adminAuth = null, adminDb = null, currentAdmin = null;

  function setStatus(id, message, success) {
    const el = $(id); if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('success', !!success);
  }
  function getAdminServices() {
    if (!adminApp) {
      adminApp = firebase.apps.find(app => app.name === 'admin-panel-auth') ||
        firebase.initializeApp(FIREBASE_CONFIG, 'admin-panel-auth');
    }
    if (!adminAuth) adminAuth = adminApp.auth();
    if (!adminDb) adminDb = adminApp.database();
  }
  function openLogin() {
    if (!overlay) return;
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
    $('admin-login-view').hidden = false;
    $('admin-dashboard-view').hidden = true;
    $('admin-email').value = '';
    $('admin-password').value = '';
    setStatus('admin-login-status', '');
    setStatus('admin-dashboard-status', '');
    try { history.pushState({ cmUi: 'admin', cmScreen: window.currentScreen || 'home' }, '', location.href); } catch (_) {}
    setTimeout(() => $('admin-email').focus(), 80);
  }
  function closePanel() {
    if (!overlay) return;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    $('admin-password').value = '';
  }
  window.openAdminLoginPage = openLogin;
  window.closeAdminPanel = closePanel;

  function friendlyError(error) {
    const code = error && error.code;
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') return 'Email या Password गलत है।';
    if (code === 'auth/too-many-requests') return 'कई बार गलत प्रयास हुए हैं। कुछ देर बाद फिर कोशिश करें।';
    if (code === 'auth/operation-not-allowed') return 'Firebase Console में Email/Password Sign-in चालू करें।';
    if (code === 'PERMISSION_DENIED' || (error && /permission_denied/i.test(error.message || ''))) {
      return 'यह खाता Admin के रूप में अधिकृत नहीं है। Firebase Console में /admins/<UID>: true सेट करें।';
    }
    return (error && error.message) || 'Login/operation पूरा नहीं हो पाया।';
  }

  async function refreshTotalUsers() {
    if (!currentAdmin || !adminDb) return;
    setStatus('admin-dashboard-status', '');
    try {
      const snap = await adminDb.ref('stats/totalUsers').once('value');
      const count = Math.max(0, Number(snap.val()) || 0);
      $('admin-total-users').textContent = String(count);
    } catch (error) {
      $('admin-total-users').textContent = '—';
      throw error;
    }
  }

  async function login(event) {
    event.preventDefault();
    const email = $('admin-email').value.trim().toLowerCase();
    const password = $('admin-password').value;
    if (!email || !password) {
      setStatus('admin-login-status', 'Email और Password दोनों दर्ज करें।');
      return;
    }
    const button = $('admin-login-submit');
    button.disabled = true;
    button.textContent = 'Signing in…';
    setStatus('admin-login-status', '');
    try {
      getAdminServices();
      const credential = await adminAuth.signInWithEmailAndPassword(email, password);
      currentAdmin = credential.user;
      // Authorization is enforced strictly by Firebase RTDB rules (/admins/$uid === true)
      await refreshTotalUsers();
      $('admin-login-view').hidden = true;
      $('admin-dashboard-view').hidden = false;
      $('admin-password').value = '';
    } catch (error) {
      currentAdmin = null;
      try { if (adminAuth) await adminAuth.signOut(); } catch (_) {}
      setStatus('admin-login-status', friendlyError(error));
    } finally {
      button.disabled = false;
      button.textContent = 'Secure Login';
    }
  }

  async function logout() {
    try { if (adminAuth) await adminAuth.signOut(); } catch (_) {}
    currentAdmin = null;
    $('admin-dashboard-view').hidden = true;
    $('admin-login-view').hidden = false;
    $('admin-email').value = '';
    $('admin-password').value = '';
    $('admin-total-users').textContent = '0';
    setStatus('admin-login-status', 'आप Admin Panel से logout हो गए हैं।', true);
  }

  document.addEventListener('DOMContentLoaded', function () {
    const backBtn = $('admin-back-btn');
    const loginForm = $('admin-login-form');
    const refreshBtn = $('admin-refresh-btn');
    const logoutBtn = $('admin-logout-btn');
    if (backBtn) backBtn.addEventListener('click', closePanel);
    if (loginForm) loginForm.addEventListener('submit', login);
    if (refreshBtn) refreshBtn.addEventListener('click', async () => {
      try {
        await refreshTotalUsers();
        setStatus('admin-dashboard-status', 'संख्या अपडेट हो गई।', true);
      } catch (error) {
        setStatus('admin-dashboard-status', friendlyError(error));
      }
    });
    if (logoutBtn) logoutBtn.addEventListener('click', logout);
    if (overlay) overlay.addEventListener('click', event => { if (event.target === overlay) closePanel(); });
  });
})();
