// ------------------------------------------------------------------
// Personal Doubt System — 1-to-1 Chat Core (Unique User ID + Password)
// ------------------------------------------------------------------
const firebaseConfig = {
    apiKey: "AIzaSyAcB0chLg6bmwht-tbCReCONVbh-5aMlN4",
    authDomain: "my-personal-chat-project.firebaseapp.com",
    databaseURL: "https://my-personal-chat-project-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "my-personal-chat-project",
    storageBucket: "my-personal-chat-project.firebasestorage.app",
    messagingSenderId: "1045207978636",
    appId: "1:1045207978636:web:ff2a574a0640d596cea1a9",
    measurementId: "G-R7W79040WN"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.database();
const auth = firebase.auth();

// ------------------------------------------------------------------
// One-time cleanup of legacy room-code localStorage keys
// (Appearance, sound, PIN, biometric & gesture rc_chat_* keys stay intact)
// ------------------------------------------------------------------
(function migrateLegacyStorage() {
    const marker = 'pds_v2_migrated_v1';
    try {
        if (localStorage.getItem(marker) === '1') return;
        localStorage.removeItem('cm_hidden_chat_message_ids_v1');
        localStorage.removeItem('cm_last_pair_id_v1');
        localStorage.setItem(marker, '1');
    } catch (_) {}
})();

// ------------------------------------------------------------------
// Shared helpers: Handle normalization, Chat ID, Safe Image URL
// ------------------------------------------------------------------
const HANDLE_EMAIL_DOMAIN = 'chatapp.local';
const HANDLE_REGEX = /^[a-z0-9._]{3,24}$/;

function normalizeHandle(raw) {
    return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}
function isValidHandle(handle) {
    return HANDLE_REGEX.test(handle);
}
function handleToEmail(handle) {
    return normalizeHandle(handle) + '@' + HANDLE_EMAIL_DOMAIN;
}
function buildChatId(uidA, uidB) {
    return [String(uidA), String(uidB)].sort().join('_');
}
function isSafeImageSrc(src) {
    if (typeof src !== 'string') return false;
    const trimmed = src.trim();
    if (/^data:image\/(jpeg|jpg|png|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return true;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:';
    } catch (_) {
        return false;
    }
}
function escapeHTML(str) {
    return String(str == null ? '' : str).replace(/[&<>'"]/g,
        tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag)
    );
}
function formatShortTime(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay
        ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })
        : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
function setAvatarElement(el, name, photo) {
    if (!el) return;
    const label = String(name || 'U').trim() || 'U';
    if (photo && isSafeImageSrc(photo)) {
        el.textContent = '';
        el.style.backgroundImage = `url("${photo}")`;
    } else {
        el.style.backgroundImage = '';
        el.textContent = label.charAt(0).toUpperCase();
    }
}

function friendlyAuthError(error) {
    const code = error && error.code;
    if (code === 'auth/email-already-in-use') return 'यह User ID पहले से उपयोग में है। कृपया दूसरा User ID चुनें या Login करें।';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') return 'User ID या Password गलत है।';
    if (code === 'auth/weak-password') return 'Password कम से कम 6 अक्षरों का होना चाहिए।';
    if (code === 'auth/too-many-requests') return 'कई गलत प्रयास हुए हैं। कुछ देर बाद फिर कोशिश करें।';
    if (code === 'auth/operation-not-allowed') return 'Firebase Console में Email/Password Sign-in चालू करें।';
    if (code === 'auth/network-request-failed') return 'इंटरनेट कनेक्शन जाँचें और दोबारा कोशिश करें।';
    if (code === 'PERMISSION_DENIED' || (error && /permission_denied/i.test(error.message || ''))) {
        return 'Firebase Rules ने अनुमति नहीं दी। कृपया database.rules.json को Firebase Console में publish करें।';
    }
    return (error && error.message) || 'प्रक्रिया पूरी नहीं हो सकी।';
}

// Disable copying/selecting page content outside inputs and textareas.
document.addEventListener('copy', event => {
    if (!event.target.closest('input,textarea,[contenteditable="true"]')) event.preventDefault();
});
document.addEventListener('cut', event => {
    if (!event.target.closest('input,textarea,[contenteditable="true"]')) event.preventDefault();
});
document.addEventListener('dragstart', event => { event.preventDefault(); });
document.addEventListener('contextmenu', event => {
    if (!event.target.closest('input,textarea,.message-bubble')) event.preventDefault();
});

// ------------------------------------------------------------------
// Global Application State
// ------------------------------------------------------------------
let myUserId = '';
let myProfile = null; // { displayName, handle, photo, createdAt }
let activePairId = null; // sorted uidA_uidB
let activePeer = null;   // { uid, displayName, handle, photo }
let justAuthenticated = false;
let currentScreen = 'boot'; // 'boot' | 'entry' | 'local' | 'home' | 'real'
window.currentScreen = currentScreen;

let userChatsRef = null;
let receivedReqRef = null;
let sentReqRef = null;
let boundHomeUid = null;
let signupInProgress = false;
let messageRoomQuery = null;
let typingRoomRef = null;

let userChatsCache = {};
let receivedReqCache = {};
let sentReqCache = {};
let lastSearchTarget = null;

const messagesContainer = document.getElementById('messages-container');
const chatInput = document.getElementById('chat-input');
const chatApp = document.getElementById('chat-app');
const bootScreen = document.getElementById('auth-boot-screen');
const entryScreen = document.getElementById('entry-screen');
const localLayer = document.getElementById('local-layer');
const homeScreen = document.getElementById('home-screen');

const renderedMessages = {};
let hiddenMessageSet = new Set();
let activeReply = null;
const selectedMessageKeys = new Set();
let pendingDeleteKeys = null;
const selectionToolbar = document.getElementById('selection-toolbar');
const selectionCount = document.getElementById('selection-count');

let typingClearTimer = null;
let lastTypingWrite = 0;
const typingIndicator = document.getElementById('typing-indicator');

function currentMessagesPath() { return activePairId ? 'chats/' + activePairId + '/messages' : null; }
function currentTypingPath() { return activePairId ? 'chats/' + activePairId + '/typing_status' : null; }
function getCurrentMessagesRef() { return activePairId ? db.ref(currentMessagesPath()) : null; }
function getHiddenKeyForChat(chatId) { return 'pds_hidden_msgs_v2_' + String(chatId || 'none'); }

function loadHiddenMessagesForChat(chatId) {
    hiddenMessageSet = new Set();
    if (!chatId) return;
    try {
        const arr = JSON.parse(localStorage.getItem(getHiddenKeyForChat(chatId)) || '[]');
        if (Array.isArray(arr)) arr.forEach(id => hiddenMessageSet.add(String(id)));
    } catch (_) {}
}
function saveHiddenMessageIds() {
    if (!activePairId) return;
    try { localStorage.setItem(getHiddenKeyForChat(activePairId), JSON.stringify(Array.from(hiddenMessageSet))); } catch (_) {}
}
function isMessageHiddenOnThisDevice(key) {
    return hiddenMessageSet.has(key);
}

// ------------------------------------------------------------------
// Reusable Glass Dialog (no native alert/confirm/prompt)
// ------------------------------------------------------------------
let glassDialogResolve = null;
let glassConfirmResolve = null;
function showGlassDialog(options = {}) {
    const overlay = document.getElementById('glass-overlay');
    const title = document.getElementById('glass-title');
    const message = document.getElementById('glass-message');
    const input = document.getElementById('glass-input');
    const actions = document.getElementById('glass-actions');
    title.textContent = options.title || 'Notice';
    message.textContent = options.message || '';
    input.style.display = options.inputMode ? 'block' : 'none';
    input.type = options.inputType || 'text';
    input.value = options.inputValue || '';
    input.placeholder = options.inputPlaceholder || '';
    if (options.inputMode === 'textarea') {
        input.style.display = 'none';
        const area = document.createElement('textarea');
        area.id = 'glass-edit-area';
        area.rows = 4;
        area.value = options.inputValue || '';
        area.autocomplete = 'new-password';
        area.spellcheck = false;
        area.style.cssText = 'width:100%;border:1px solid rgba(148,163,184,.55);background:rgba(255,255,255,.8);border-radius:12px;padding:12px;font-size:1rem;outline:none;color:#0f172a;margin:4px 0 14px;resize:vertical';
        const old = document.getElementById('glass-edit-area');
        if (old) old.remove();
        input.after(area);
    } else {
        const old = document.getElementById('glass-edit-area');
        if (old) old.remove();
    }
    actions.innerHTML = '';
    const cancel = document.createElement('button');
    cancel.className = 'glass-cancel';
    cancel.textContent = options.cancelText || 'रद्द करें';
    const ok = document.createElement('button');
    ok.className = options.danger ? 'glass-danger' : 'glass-ok';
    ok.textContent = options.confirmText || 'ठीक है';
    if (options.showCancel) {
        cancel.addEventListener('click', () => closeGlassDialog(false));
        actions.appendChild(cancel);
    }
    ok.addEventListener('click', () => {
        const area = document.getElementById('glass-edit-area');
        const value = area ? area.value : input.value;
        closeGlassDialog(true);
        if (typeof options.onConfirm === 'function') options.onConfirm(value);
    });
    actions.appendChild(ok);
    overlay.classList.add('show');
    if (options.inputMode) setTimeout(() => (document.getElementById('glass-edit-area') || input).focus(), 80);
    return new Promise(resolve => { glassDialogResolve = resolve; });
}
window.showGlassDialog = showGlassDialog;

function closeGlassDialog(result) {
    const overlay = document.getElementById('glass-overlay');
    overlay.classList.remove('show');
    const dialogInput = document.getElementById('glass-input');
    if (dialogInput) dialogInput.type = 'text';
    if (glassDialogResolve) { glassDialogResolve(result); glassDialogResolve = null; }
    if (glassConfirmResolve) { glassConfirmResolve(result); glassConfirmResolve = null; }
    const area = document.getElementById('glass-edit-area');
    if (area) area.remove();
}
function showGlassConfirm(options = {}) {
    return new Promise(resolve => {
        glassConfirmResolve = resolve;
        showGlassDialog({
            ...options,
            showCancel: true,
            onConfirm: () => { if (glassConfirmResolve) { glassConfirmResolve(true); glassConfirmResolve = null; } }
        });
    });
}
window.showGlassConfirm = showGlassConfirm;

// ------------------------------------------------------------------
// Safe In-Page Image Preview Modal (replaces window.open + document.write)
// ------------------------------------------------------------------
const safeImageModal = document.getElementById('safe-image-modal');
const safeImageStage = document.getElementById('safe-image-stage');
const safeImageClose = document.getElementById('safe-image-close');

function openSafeImagePreview(src) {
    if (!safeImageModal || !safeImageStage) return;
    if (!isSafeImageSrc(src)) {
        showGlassDialog({ title: 'प्रीव्यू उपलब्ध नहीं', message: 'यह इमेज फ़ॉर्मैट सुरक्षित नहीं है।', confirmText: 'ठीक है' });
        return;
    }
    safeImageStage.textContent = '';
    const img = document.createElement('img');
    img.src = src;
    img.alt = 'Shared image preview';
    safeImageStage.appendChild(img);
    safeImageModal.hidden = false;
    try { history.pushState({ cmModal: 'image', cmScreen: currentScreen }, '', location.href); } catch (_) {}
}
function closeSafeImagePreview() {
    if (!safeImageModal || !safeImageStage) return;
    safeImageModal.hidden = true;
    safeImageStage.textContent = '';
}
window.openSafeImagePreview = openSafeImagePreview;
if (safeImageClose) safeImageClose.addEventListener('click', closeSafeImagePreview);
if (safeImageModal) safeImageModal.addEventListener('click', event => {
    if (event.target === safeImageModal || event.target === safeImageStage) closeSafeImagePreview();
});

// ------------------------------------------------------------------
// Screen Management & Android WebView Security / Lifecycle
// ------------------------------------------------------------------
let resetToNotesOnResume = false;
let resumeBioPending = false;
let resumeBioRunning = false;
let resumeBioOverlay = null;

function resumeBioEnabled() {
    try { return localStorage.getItem('rc_chat_resume_bio_lock_v1') === '1'; } catch (_) { return false; }
}
function homeReturnEnabled() {
    try { return localStorage.getItem('rc_chat_home_return_v1') !== '0'; } catch (_) { return true; }
}
function applyCapturePreference(forceOff = false) {
    try {
        const enabled = forceOff ? false : (() => {
            try { return localStorage.getItem('rc_chat_capture_protection_v1') !== '0'; }
            catch (_) { return true; }
        })();
        if (window.WebToApk && typeof window.WebToApk.setSecureScreen === 'function') {
            window.WebToApk.setSecureScreen(enabled);
        }
    } catch (_) {}
}

function detachChatRoomListeners() {
    if (activePairId) setMyTyping(false);
    if (typingClearTimer) { clearTimeout(typingClearTimer); typingClearTimer = null; }
    if (messageRoomQuery) { messageRoomQuery.off(); messageRoomQuery = null; }
    if (typingRoomRef) { typingRoomRef.off('value'); typingRoomRef = null; }
    activePairId = null;
    activePeer = null;
    if (typingIndicator) typingIndicator.classList.remove('show');
    clearRoomMessages();
    clearReply();
}

function detachHomeListeners() {
    if (userChatsRef) { userChatsRef.off(); userChatsRef = null; }
    if (receivedReqRef) { receivedReqRef.off(); receivedReqRef = null; }
    if (sentReqRef) { sentReqRef.off(); sentReqRef = null; }
    boundHomeUid = null;
    userChatsCache = {};
    receivedReqCache = {};
    sentReqCache = {};
}

function setScreen(screen, push = true) {
    currentScreen = screen;
    window.currentScreen = screen;

    if (bootScreen) bootScreen.hidden = true;
    if (entryScreen) entryScreen.hidden = (screen !== 'entry');
    if (homeScreen) homeScreen.hidden = (screen !== 'home');

    if (screen === 'local') {
        applyCapturePreference(true);
        localLayer.style.setProperty('display', 'flex', 'important');
        chatApp.classList.add('real-chat-hidden');
        chatApp.classList.remove('real-chat-reveal');
        detachChatRoomListeners();
    } else if (screen === 'real') {
        resetToNotesOnResume = false;
        applyCapturePreference(false);
        localLayer.style.setProperty('display', 'none', 'important');
        chatApp.classList.remove('real-chat-hidden');
        chatApp.classList.add('real-chat-reveal');
    } else if (screen === 'home') {
        resetToNotesOnResume = false;
        applyCapturePreference(false);
        localLayer.style.setProperty('display', 'none', 'important');
        chatApp.classList.add('real-chat-hidden');
        chatApp.classList.remove('real-chat-reveal');
        detachChatRoomListeners();
        renderHomeProfileHeader();
        if (typeof syncHomeDockIndicator === 'function') syncHomeDockIndicator();
    } else {
        // entry screen
        applyCapturePreference(true);
        localLayer.style.setProperty('display', 'none', 'important');
        chatApp.classList.add('real-chat-hidden');
        chatApp.classList.remove('real-chat-reveal');
        detachChatRoomListeners();
    }

    if (push) {
        try { history.pushState({ cmScreen: screen }, '', location.href); } catch (_) {}
    }
}

function ensureResumeBioOverlay() {
    if (resumeBioOverlay) return resumeBioOverlay;
    const overlay = document.createElement('div');
    overlay.id = 'resume-biometric-lock-screen';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = '<div class="resume-biometric-lock-card"><div class="resume-biometric-lock-mark">🔒</div><strong>Locked</strong><p>Verify your fingerprint or face</p><button type="button" id="resume-biometric-retry">Retry Fingerprint</button></div>';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#fff;color:#111827;display:flex;align-items:center;justify-content:center;padding:24px;';
    const card = overlay.firstElementChild;
    card.style.cssText = 'width:min(340px,100%);text-align:center;font-family:system-ui,-apple-system,sans-serif;';
    overlay.querySelector('.resume-biometric-lock-mark').style.cssText = 'font-size:42px;margin-bottom:14px;';
    overlay.querySelector('strong').style.cssText = 'display:block;font-size:20px;margin-bottom:8px;';
    overlay.querySelector('p').style.cssText = 'font-size:14px;color:#6b7280;margin:0 0 20px;';
    const btn = overlay.querySelector('button');
    btn.style.cssText = 'border:0;border-radius:10px;padding:12px 20px;background:#1f2937;color:white;font-size:14px;font-weight:600;cursor:pointer;';
    btn.addEventListener('click', attemptResumeBiometricUnlock);
    document.body.appendChild(overlay);
    resumeBioOverlay = overlay;
    return overlay;
}
async function attemptResumeBiometricUnlock() {
    if (!resumeBioPending || resumeBioRunning) return;
    resumeBioRunning = true;
    const btn = ensureResumeBioOverlay().querySelector('button');
    if (btn) { btn.disabled = true; btn.textContent = 'Waiting for Fingerprint…'; }
    let ok = false;
    try { ok = typeof window.authorizeResumeBiometric === 'function' && await window.authorizeResumeBiometric(); } catch (_) { ok = false; }
    resumeBioRunning = false;
    if (ok) {
        resumeBioPending = false;
        if (resumeBioOverlay) { resumeBioOverlay.remove(); resumeBioOverlay = null; }
        applyCapturePreference(false);
    } else if (btn) {
        btn.disabled = false;
        btn.textContent = 'Retry Fingerprint';
    }
}
function lockForResume() {
    if ((currentScreen !== 'real' && currentScreen !== 'home') || !resumeBioEnabled() || homeReturnEnabled()) return;
    resetToNotesOnResume = false;
    resumeBioPending = true;
    ensureResumeBioOverlay();
}
function unlockOnAppForeground() {
    if (resumeBioPending && !resumeBioRunning) Promise.resolve().then(attemptResumeBiometricUnlock);
}
function leavePrivateAreaForBackground() {
    if (currentScreen !== 'real' && currentScreen !== 'home') return;
    if (!myUserId) return;
    if (!homeReturnEnabled()) {
        resetToNotesOnResume = false;
        lockForResume();
        return;
    }
    resetToNotesOnResume = true;

    const profileOverlay = document.getElementById('profile-settings-overlay');
    if (profileOverlay) {
        profileOverlay.classList.remove('open');
        profileOverlay.querySelectorAll('.appearance-section').forEach(panel => panel.classList.remove('open'));
    }
    const headerMenu = document.getElementById('header-menu');
    if (headerMenu) {
        headerMenu.classList.remove('open');
        headerMenu.setAttribute('aria-hidden', 'true');
    }
    const glassOverlay = document.getElementById('glass-overlay');
    if (glassOverlay && glassOverlay.classList.contains('show')) closeGlassDialog(false);
    closeSafeImagePreview();
    if (typeof closeMessageActionPanel === 'function') closeMessageActionPanel();

    setScreen('local', false);
    try { history.replaceState({ cmScreen: 'local' }, '', location.href); } catch (_) {}
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leavePrivateAreaForBackground();
    else if (resetToNotesOnResume && myUserId && currentScreen !== 'local') {
        setScreen('local', false);
        try { history.replaceState({ cmScreen: 'local' }, '', location.href); } catch (_) {}
    } else { unlockOnAppForeground(); }
});
window.addEventListener('pagehide', leavePrivateAreaForBackground);
window.addEventListener('pageshow', () => {
    if (resetToNotesOnResume && myUserId && currentScreen !== 'local') {
        setScreen('local', false);
        try { history.replaceState({ cmScreen: 'local' }, '', location.href); } catch (_) {}
    } else { unlockOnAppForeground(); }
});

// Native Capacitor App lifecycle bridge for FreeWebToApk
(function bindNativeAppLifecycle() {
    let appPlugin = null;
    try { appPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; } catch (_) {}
    if (!appPlugin || typeof appPlugin.addListener !== 'function') return;
    const onPause = () => leavePrivateAreaForBackground();
    const onResume = () => unlockOnAppForeground();
    const onAppStateChange = state => {
        if (state && state.isActive === false) leavePrivateAreaForBackground();
        else if (state && state.isActive === true) unlockOnAppForeground();
    };
    ['pause', 'resume', 'appStateChange'].forEach(ev => {
        try {
            const handler = ev === 'pause' ? onPause : ev === 'resume' ? onResume : onAppStateChange;
            const reg = appPlugin.addListener(ev, handler);
            if (reg && typeof reg.catch === 'function') reg.catch(() => {});
        } catch (_) {}
    });
})();

// History stack / Android Back button handling (deepest layer first)
history.replaceState({ cmScreen: 'boot' }, '', location.href);
history.pushState({ cmScreen: 'boot' }, '', location.href);
window.addEventListener('popstate', () => {
    const glassOverlay = document.getElementById('glass-overlay');
    if (glassOverlay && glassOverlay.classList.contains('show')) {
        closeGlassDialog(false);
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    if (safeImageModal && !safeImageModal.hidden) {
        closeSafeImagePreview();
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    const adminOverlay = document.getElementById('admin-panel-overlay');
    if (adminOverlay && adminOverlay.classList.contains('is-open')) {
        if (typeof window.closeAdminPanel === 'function') window.closeAdminPanel();
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    const profileOverlay = document.getElementById('profile-settings-overlay');
    const openAppearance = profileOverlay && profileOverlay.querySelector('.appearance-section.open');
    if (openAppearance) {
        openAppearance.classList.remove('open');
        history.pushState({ cmUi: 'profile', cmScreen: currentScreen }, '', location.href);
        return;
    }
    if (profileOverlay && profileOverlay.classList.contains('open')) {
        profileOverlay.classList.remove('open');
        profileOverlay.querySelectorAll('.appearance-section').forEach(x => x.classList.remove('open'));
        history.pushState({ cmUi: 'home', cmScreen: currentScreen }, '', location.href);
        return;
    }
    const homeSearchSheetEl = document.getElementById('home-search-sheet');
    if (homeSearchSheetEl && !homeSearchSheetEl.hidden) {
        if (typeof closeHomeSheet === 'function') closeHomeSheet('search');
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    const homeMoreSheetEl = document.getElementById('home-more-sheet');
    if (homeMoreSheetEl && !homeMoreSheetEl.hidden) {
        if (typeof closeHomeSheet === 'function') closeHomeSheet('more');
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    const headerMenu = document.getElementById('header-menu');
    if (headerMenu && headerMenu.classList.contains('open')) {
        headerMenu.classList.remove('open');
        headerMenu.setAttribute('aria-hidden', 'true');
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    const messageActionPanel = document.querySelector('.message-action-pop');
    if (messageActionPanel) {
        if (typeof closeMessageActionPanel === 'function') closeMessageActionPanel();
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    const deleteChoice = document.getElementById('message-delete-choice');
    if (deleteChoice && deleteChoice.classList.contains('show')) {
        closeMessageDeleteChoice();
        pendingDeleteKeys = null;
        history.pushState({ cmScreen: currentScreen }, '', location.href);
        return;
    }
    if (currentScreen === 'real') {
        setScreen('home', false);
        history.pushState({ cmScreen: 'home' }, '', location.href);
        return;
    }
    if (currentScreen === 'home') {
        setScreen('local', false);
        history.pushState({ cmScreen: 'local' }, '', location.href);
        return;
    }
});

// ------------------------------------------------------------------
// Entry Screen (Create Account, Login, Incomplete Signup Recovery)
// ------------------------------------------------------------------
const entryTabLogin = document.getElementById('entry-tab-login');
const entryTabSignup = document.getElementById('entry-tab-signup');
const loginForm = document.getElementById('login-form');
const signupForm = document.getElementById('signup-form');
const completeProfileForm = document.getElementById('complete-profile-form');

function setEntryStatus(id, msg, ok = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('success', !!ok);
}

function showEntryMode(mode) {
    const isLogin = mode === 'login';
    const isSignup = mode === 'signup';
    const isComplete = mode === 'complete';
    entryTabLogin.classList.toggle('is-active', isLogin);
    entryTabSignup.classList.toggle('is-active', isSignup);
    entryTabLogin.setAttribute('aria-selected', String(isLogin));
    entryTabSignup.setAttribute('aria-selected', String(isSignup));
    entryTabLogin.parentElement.hidden = isComplete;
    loginForm.hidden = !isLogin;
    signupForm.hidden = !isSignup;
    completeProfileForm.hidden = !isComplete;
    setEntryStatus('login-status', '');
    setEntryStatus('signup-status', '');
    setEntryStatus('complete-status', '');
}

entryTabLogin.addEventListener('click', () => showEntryMode('login'));
entryTabSignup.addEventListener('click', () => showEntryMode('signup'));

document.querySelectorAll('[data-toggle-pw]').forEach(btn => {
    btn.addEventListener('click', () => {
        const input = document.getElementById(btn.dataset.togglePw);
        if (!input) return;
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    });
});

async function claimProfileAtomically(user, displayName, rawHandle) {
    const handle = normalizeHandle(rawHandle);
    const cleanName = String(displayName || '').trim().slice(0, 32);
    if (!cleanName) throw new Error('कृपया अपना Display Name दर्ज करें।');
    if (!isValidHandle(handle)) throw new Error('User ID 3–24 अक्षरों की हो (केवल a-z, 0-9, _ और .)।');

    const usernameSnap = await db.ref('usernames/' + handle).once('value');
    if (usernameSnap.exists()) {
        throw new Error('यह User ID पहले से किसी अन्य यूज़र ने ली हुई है। कृपया दूसरी चुनें।');
    }

    const existingUserSnap = await db.ref('users/' + user.uid).once('value');
    const updates = {};
    updates['usernames/' + handle] = user.uid;
    updates['users/' + user.uid] = {
        displayName: cleanName,
        handle: handle,
        photo: '',
        createdAt: firebase.database.ServerValue.TIMESTAMP
    };
    if (!existingUserSnap.exists()) {
        updates['stats/totalUsers'] = firebase.database.ServerValue.increment(1);
    }
    await db.ref().update(updates);
    return { displayName: cleanName, handle: handle, photo: '' };
}

loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const handle = normalizeHandle(document.getElementById('login-handle').value);
    const password = document.getElementById('login-password').value;
    if (!isValidHandle(handle)) { setEntryStatus('login-status', 'सही User ID दर्ज करें (जैसे @rahul_12)।'); return; }
    if (!password) { setEntryStatus('login-status', 'कृपया अपना Password दर्ज करें।'); return; }

    const btn = document.getElementById('login-submit-btn');
    btn.disabled = true; btn.textContent = 'Signing in…';
    setEntryStatus('login-status', '');
    try {
        justAuthenticated = true;
        await auth.signInWithEmailAndPassword(handleToEmail(handle), password);
        document.getElementById('login-password').value = '';
    } catch (error) {
        justAuthenticated = false;
        setEntryStatus('login-status', friendlyAuthError(error));
    } finally {
        btn.disabled = false; btn.textContent = 'Login';
    }
});

signupForm.addEventListener('submit', async event => {
    event.preventDefault();
    const displayName = document.getElementById('signup-name').value.trim();
    const handle = normalizeHandle(document.getElementById('signup-handle').value);
    const password = document.getElementById('signup-password').value;

    if (!displayName || displayName.length > 32) { setEntryStatus('signup-status', 'कृपया 1 से 32 अक्षरों का नाम दर्ज करें।'); return; }
    if (!isValidHandle(handle)) { setEntryStatus('signup-status', 'User ID 3–24 अक्षरों की हो (केवल a-z, 0-9, _ और .)।'); return; }
    if (!password || password.length < 6) { setEntryStatus('signup-status', 'Password कम से कम 6 अक्षरों का होना चाहिए।'); return; }

    const btn = document.getElementById('signup-submit-btn');
    btn.disabled = true; btn.textContent = 'Creating account…';
    setEntryStatus('signup-status', '');
    signupInProgress = true;
    try {
        justAuthenticated = true;
        const cred = await auth.createUserWithEmailAndPassword(handleToEmail(handle), password);
        const profile = await claimProfileAtomically(cred.user, displayName, handle);
        myUserId = cred.user.uid;
        myProfile = profile;
        justAuthenticated = false;
        document.getElementById('signup-password').value = '';
        bindHomeListeners();
        renderHomeProfileHeader();
        setScreen('home', true);
        showRoomNotice('अकाउंट बन गया!');
    } catch (error) {
        // If Auth account succeeded but DB profile claim failed (e.g., network drop),
        // stay signed in on complete-profile view so retry won't double-count totalUsers.
        if (auth.currentUser && !myProfile) {
            document.getElementById('complete-name').value = displayName;
            document.getElementById('complete-handle').value = handle;
            showEntryMode('complete');
            setEntryStatus('complete-status', friendlyAuthError(error));
        } else {
            justAuthenticated = false;
            setEntryStatus('signup-status', friendlyAuthError(error));
        }
    } finally {
        signupInProgress = false;
        btn.disabled = false; btn.textContent = 'Create Account';
    }
});

completeProfileForm.addEventListener('submit', async event => {
    event.preventDefault();
    const user = auth.currentUser;
    if (!user) { showEntryMode('login'); return; }
    const displayName = document.getElementById('complete-name').value.trim();
    const handle = normalizeHandle(document.getElementById('complete-handle').value);
    const btn = document.getElementById('complete-submit-btn');
    btn.disabled = true; btn.textContent = 'Saving…';
    setEntryStatus('complete-status', '');
    try {
        const profile = await claimProfileAtomically(user, displayName, handle);
        myUserId = user.uid;
        myProfile = profile;
        bindHomeListeners();
        setScreen('home', true);
        showRoomNotice('प्रोफ़ाइल तैयार हो गई!');
    } catch (error) {
        setEntryStatus('complete-status', friendlyAuthError(error));
    } finally {
        btn.disabled = false; btn.textContent = 'प्रोफ़ाइल पूरी करें';
    }
});

document.getElementById('complete-logout-btn').addEventListener('click', () => performAppLogout(true));

// ------------------------------------------------------------------
// Logout (available from Home Top Bar and Settings/Profile)
// ------------------------------------------------------------------
async function performAppLogout(skipConfirm = false) {
    if (!skipConfirm) {
        const ok = await showGlassConfirm({
            title: 'Logout करें?',
            message: 'लॉग-आउट होने पर अगली बार Login स्क्रीन खुलेगी। आपकी सभी 1-to-1 चैट्स सुरक्षित रहेंगी।',
            confirmText: 'Logout',
            cancelText: 'रद्द करें',
            danger: true
        });
        if (!ok) return;
    }
    const profileOverlay = document.getElementById('profile-settings-overlay');
    if (profileOverlay) {
        profileOverlay.classList.remove('open');
        profileOverlay.querySelectorAll('.appearance-section').forEach(x => x.classList.remove('open'));
    }
    closeSafeImagePreview();
    if (typeof closeMessageActionPanel === 'function') closeMessageActionPanel();
    if (typeof window.closeAdminPanel === 'function') window.closeAdminPanel();
    detachChatRoomListeners();
    detachHomeListeners();
    myUserId = '';
    myProfile = null;
    lastSearchTarget = null;
    justAuthenticated = false;
    resetToNotesOnResume = false;
    try { await auth.signOut(); } catch (_) {}
    showEntryMode('login');
    setScreen('entry', false);
    try { history.replaceState({ cmScreen: 'entry' }, '', location.href); } catch (_) {}
}
window.performAppLogout = performAppLogout;

// ------------------------------------------------------------------
// Firebase Auth Session Observer
// ------------------------------------------------------------------
auth.onAuthStateChanged(async user => {
    if (!user) {
        detachChatRoomListeners();
        detachHomeListeners();
        myUserId = '';
        myProfile = null;
        if (currentScreen !== 'entry') {
            showEntryMode('login');
            setScreen('entry', false);
        }
        return;
    }
    myUserId = user.uid;
    if (signupInProgress) return;
    try {
        const snap = await db.ref('users/' + user.uid).once('value');
        if (!snap.exists()) {
            // Auth succeeded earlier but profile setup wasn't finished
            const suggestedHandle = (user.email || '').split('@')[0] || '';
            if (isValidHandle(suggestedHandle)) {
                document.getElementById('complete-handle').value = suggestedHandle;
            }
            showEntryMode('complete');
            setScreen('entry', false);
            return;
        }
        myProfile = snap.val();
        bindHomeListeners();
        renderHomeProfileHeader();
        if (justAuthenticated) {
            justAuthenticated = false;
            setScreen('home', true);
            showRoomNotice('स्वागत है, ' + (myProfile.displayName || myProfile.handle));
        } else if (currentScreen === 'boot' || currentScreen === 'entry') {
            // Returning signed-in session opens the Badge / Notes Lock layer first
            setScreen('local', false);
            try { history.replaceState({ cmScreen: 'local' }, '', location.href); } catch (_) {}
        }
    } catch (error) {
        showEntryMode('login');
        setScreen('entry', false);
        setEntryStatus('login-status', friendlyAuthError(error));
    }
});

// ------------------------------------------------------------------
// Badge / Notes / Gesture Lock Layer (Unlocks Home Screen)
// ------------------------------------------------------------------
const localMessagesContainer = document.getElementById('local-messages');
const localChatInput = document.getElementById('local-chat-input');
const localSendButton = document.getElementById('local-send-btn');

function renderLocalMessages() {
    localMessagesContainer.innerHTML = '<div class="badge-empty-state" id="badge-empty-state">No Badge Available</div>';
}

function setupMultilineInput(el) {
    const resize = () => {
        el.style.height = 'auto';
        el.style.height = Math.min(el.scrollHeight, 118) + 'px';
        if (el.id === 'chat-input' && document.activeElement === el) scrollToBottom();
    };
    el.addEventListener('input', resize);
    el.addEventListener('focus', () => setTimeout(resize, 30));
    resize();
}

async function openHomeScreenAfterAuthGate() {
    if (!myUserId || !myProfile) {
        showEntryMode('login');
        setScreen('entry', false);
        return;
    }
    if (typeof window.authorizePairEntry === 'function') {
        const allowed = await window.authorizePairEntry();
        if (!allowed) return;
    }
    localChatInput.value = '';
    setScreen('home', true);
    showRoomNotice('Home unlocked');
}
window.openHomeScreen = () => {
    if (myUserId && myProfile) setScreen('home', true);
};
// Notes Gesture now opens the Home Screen directly (respecting Biometric/PIN gate if ON).
window.openLastPairFromNotesGesture = async function () {
    await openHomeScreenAfterAuthGate();
};

async function attemptBadgeUnlock() {
    if (!myUserId || !myProfile) {
        showEntryMode('login');
        setScreen('entry', false);
        return;
    }
    const raw = localChatInput.value.trim();
    if (!raw) {
        const pinConfigured = typeof window.isPersonalPinEnabled === 'function' && window.isPersonalPinEnabled();
        if (!pinConfigured) return;
        await openHomeScreenAfterAuthGate();
        return;
    }
    const enteredHandle = normalizeHandle(raw);
    const myHandle = normalizeHandle(myProfile.handle);
    if (enteredHandle !== myHandle) {
        showGlassDialog({
            title: 'Badge नहीं मिला',
            message: 'कृपया अपनी सही User ID दर्ज करके Search दबाएँ।',
            confirmText: 'फिर कोशिश करें'
        });
        return;
    }
    await openHomeScreenAfterAuthGate();
}

let plusTapTimes = [];
let plusHoldTimer = null;
let plusHoldTriggered = false;
let suppressNextPlusClick = false;
function hasEmptyLocalInput() { return !localChatInput.value.trim(); }
function triggerProtectedQuickEntry() {
    if (!hasEmptyLocalInput()) return;
    const pinConfigured = typeof window.isPersonalPinEnabled === 'function' && window.isPersonalPinEnabled();
    if (!pinConfigured) return;
    attemptBadgeUnlock();
}

localSendButton.addEventListener('pointerdown', event => {
    if (!hasEmptyLocalInput()) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    plusHoldTriggered = false;
    if (plusHoldTimer) clearTimeout(plusHoldTimer);
    plusHoldTimer = setTimeout(() => {
        plusHoldTriggered = true;
        suppressNextPlusClick = true;
        triggerProtectedQuickEntry();
    }, 650);
});
const cancelPlusHold = () => { if (plusHoldTimer) { clearTimeout(plusHoldTimer); plusHoldTimer = null; } };
localSendButton.addEventListener('pointerup', cancelPlusHold);
localSendButton.addEventListener('pointerleave', cancelPlusHold);
localSendButton.addEventListener('pointercancel', cancelPlusHold);
localSendButton.addEventListener('contextmenu', event => event.preventDefault());
localSendButton.addEventListener('click', event => {
    if (suppressNextPlusClick || plusHoldTriggered) {
        event.preventDefault();
        event.stopImmediatePropagation();
        suppressNextPlusClick = false;
        plusHoldTriggered = false;
        return;
    }
    if (hasEmptyLocalInput()) {
        event.preventDefault();
        const now = Date.now();
        plusTapTimes = plusTapTimes.filter(time => now - time <= 700);
        plusTapTimes.push(now);
        if (plusTapTimes.length >= 3) {
            plusTapTimes = [];
            triggerProtectedQuickEntry();
        }
        return;
    }
    attemptBadgeUnlock();
});
localChatInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        attemptBadgeUnlock();
    }
});
setupMultilineInput(localChatInput);
renderLocalMessages();

// Custom Notes Gesture capture on fixed Badge Search surface
if (localMessagesContainer) {
    let activeGesturePointer = null;
    let activeStroke = [];
    let gestureStrokes = [];
    let gestureStartedAt = 0;
    let gestureTimer = null;
    let gestureOpening = false;
    const tryOpenGesture = async () => {
        gestureTimer = null;
        const strokes = gestureStrokes;
        gestureStrokes = [];
        const all = strokes.flat();
        if (gestureOpening || !strokes.length || Date.now() - gestureStartedAt > 5000 || all.length < 12) return;
        const minX = Math.min(...all.map(p => p.x)), maxX = Math.max(...all.map(p => p.x));
        const minY = Math.min(...all.map(p => p.y)), maxY = Math.max(...all.map(p => p.y));
        if (Math.max(maxX - minX, maxY - minY) < 45) return;
        if (typeof window.matchNotesGesture === 'function' && window.matchNotesGesture(strokes)) {
            gestureOpening = true;
            try { await openHomeScreenAfterAuthGate(); }
            finally { gestureOpening = false; }
        }
    };
    localMessagesContainer.addEventListener('pointerdown', event => {
        if (typeof window.matchNotesGesture !== 'function' || typeof window.hasNotesGesture !== 'function' || !window.hasNotesGesture()) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (event.target.closest('button,a,input,textarea,select,[contenteditable="true"]')) return;
        if (gestureTimer) { clearTimeout(gestureTimer); gestureTimer = null; }
        if (!gestureStrokes.length) gestureStartedAt = Date.now();
        activeGesturePointer = event.pointerId;
        activeStroke = [{ x: event.clientX, y: event.clientY }];
        event.preventDefault();
        try { localMessagesContainer.setPointerCapture(event.pointerId); } catch (_) {}
    }, { passive: false });
    localMessagesContainer.addEventListener('pointermove', event => {
        if (activeGesturePointer !== event.pointerId) return;
        if (activeStroke.length <= 260) activeStroke.push({ x: event.clientX, y: event.clientY });
        event.preventDefault();
    }, { passive: false });
    localMessagesContainer.addEventListener('pointerup', event => {
        if (activeGesturePointer !== event.pointerId) return;
        if (activeStroke.length > 1) gestureStrokes.push(activeStroke);
        activeStroke = []; activeGesturePointer = null;
        gestureTimer = setTimeout(tryOpenGesture, 850);
    });
    localMessagesContainer.addEventListener('pointercancel', event => {
        if (activeGesturePointer === event.pointerId) {
            activeGesturePointer = null; activeStroke = [];
            if (gestureStrokes.length) gestureTimer = setTimeout(tryOpenGesture, 100);
        }
    });
}

// ------------------------------------------------------------------
// Home Screen (Top Bar, Tabs, Chats List, Exact Search, Requests)
// ------------------------------------------------------------------
function renderHomeProfileHeader() {
    if (!myProfile) return;
    document.getElementById('home-my-name').textContent = myProfile.displayName || 'User';
    document.getElementById('home-my-handle').textContent = '@' + (myProfile.handle || 'user');
    setAvatarElement(document.getElementById('home-my-avatar'), myProfile.displayName || myProfile.handle, myProfile.photo || '');
}

window.updateMyFirebaseProfile = async function (updates) {
    if (!myUserId || !myProfile) return;
    const payload = {};
    if (typeof updates.displayName === 'string') {
        const clean = updates.displayName.trim().slice(0, 32);
        if (clean) payload.displayName = clean;
    }
    if (typeof updates.photo === 'string') {
        if (updates.photo === '' || isSafeImageSrc(updates.photo)) payload.photo = updates.photo;
    }
    if (!Object.keys(payload).length) return;
    try {
        await db.ref('users/' + myUserId).update(payload);
        myProfile = { ...myProfile, ...payload };
        renderHomeProfileHeader();
    } catch (_) {}
};
window.getMyChatProfile = () => myProfile ? { ...myProfile, uid: myUserId } : null;

// Floating Bottom Dock, Gliding Pill, Tab Animations, Sheets & Private Toast
const HOME_DOCK_INDEX = { chats: 0, private: 1, requests: 2, profile: 3 };
let currentHomeTab = 'chats';
let privateToastTimer = null;
const sheetCloseTimers = { search: null, more: null };

function initDockIconFallbacks() {
    document.querySelectorAll('.dock-icon-img').forEach(img => {
        const markLoaded = () => {
            if (img.naturalWidth > 0) img.classList.add('is-loaded');
        };
        const markFailed = () => {
            img.classList.remove('is-loaded');
        };
        img.addEventListener('load', markLoaded);
        img.addEventListener('error', markFailed);
        if (img.complete) {
            if (img.naturalWidth > 0) markLoaded();
            else markFailed();
        }
    });
}
initDockIconFallbacks();

function syncHomeDockIndicator(tabName = currentHomeTab) {
    const indicator = document.getElementById('home-dock-indicator');
    if (!indicator) return;
    const idx = Object.prototype.hasOwnProperty.call(HOME_DOCK_INDEX, tabName) ? HOME_DOCK_INDEX[tabName] : 0;
    indicator.style.transform = `translate3d(${idx * 100}%, 0, 0)`;
}

function showPrivateComingSoonToast() {
    const toast = document.getElementById('private-coming-soon-toast');
    if (!toast) return;
    if (privateToastTimer) clearTimeout(privateToastTimer);
    toast.hidden = false;
    void toast.offsetWidth;
    toast.classList.add('is-open');
    privateToastTimer = setTimeout(() => {
        toast.classList.remove('is-open');
        privateToastTimer = setTimeout(() => {
            toast.hidden = true;
            privateToastTimer = null;
        }, 260);
    }, 2400);
}

function getHomeSheetEl(kind) {
    return document.getElementById(kind === 'search' ? 'home-search-sheet' : 'home-more-sheet');
}

function openHomeSheet(kind) {
    const other = kind === 'search' ? 'more' : 'search';
    closeHomeSheet(other);
    const sheet = getHomeSheetEl(kind);
    if (!sheet) return;
    if (sheetCloseTimers[kind]) {
        clearTimeout(sheetCloseTimers[kind]);
        sheetCloseTimers[kind] = null;
    }
    sheet.hidden = false;
    void sheet.offsetWidth;
    sheet.classList.add('is-open');
    if (kind === 'more') {
        const trigger = document.getElementById('home-more-open-btn');
        if (trigger) trigger.setAttribute('aria-expanded', 'true');
    }
    try { history.pushState({ cmUi: 'home-' + kind, cmScreen: currentScreen || 'home' }, '', location.href); } catch (_) {}
    if (kind === 'search') {
        setTimeout(() => {
            const input = document.getElementById('user-search-input');
            if (input && !sheet.hidden) input.focus();
        }, 180);
    }
}

function closeHomeSheet(kind) {
    const sheet = getHomeSheetEl(kind);
    if (!sheet || sheet.hidden) return;
    sheet.classList.remove('is-open');
    if (kind === 'more') {
        const trigger = document.getElementById('home-more-open-btn');
        if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }
    if (sheetCloseTimers[kind]) clearTimeout(sheetCloseTimers[kind]);
    sheetCloseTimers[kind] = setTimeout(() => {
        sheet.hidden = true;
        sheetCloseTimers[kind] = null;
    }, 260);
}

function switchHomeTab(tab, options = {}) {
    if (tab !== 'chats' && tab !== 'requests') return;
    const prevTab = currentHomeTab;
    const prevIdx = HOME_DOCK_INDEX[prevTab] ?? 0;
    const nextIdx = HOME_DOCK_INDEX[tab] ?? 0;
    const animate = options.animate !== false && prevTab !== tab;
    currentHomeTab = tab;

    // Close open sheets if navigation switches view (e.g. after accepting request from Search sheet)
    if (options.keepSheets !== true) {
        closeHomeSheet('search');
        closeHomeSheet('more');
    }

    document.querySelectorAll('.home-dock-btn[data-dock-tab]').forEach(btn => {
        const active = btn.dataset.dockTab === tab;
        btn.classList.toggle('is-active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    syncHomeDockIndicator(tab);

    ['chats', 'requests'].forEach(name => {
        const panel = document.getElementById('home-panel-' + name);
        if (!panel) return;
        panel.classList.remove('anim-from-right', 'anim-from-left');
        const isTarget = name === tab;
        panel.hidden = !isTarget;
        panel.classList.toggle('is-active', isTarget);
        if (isTarget && animate) {
            void panel.offsetWidth;
            panel.classList.add(nextIdx >= prevIdx ? 'anim-from-right' : 'anim-from-left');
        }
    });

    const homeBody = document.getElementById('home-body');
    if (homeBody && prevTab !== tab) homeBody.scrollTop = 0;
}

document.querySelectorAll('.home-dock-btn[data-dock-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchHomeTab(btn.dataset.dockTab));
});

const dockPrivateBtn = document.getElementById('dock-btn-private');
if (dockPrivateBtn) {
    dockPrivateBtn.addEventListener('click', () => showPrivateComingSoonToast());
}
const dockProfileBtn = document.getElementById('dock-btn-profile');
if (dockProfileBtn) {
    dockProfileBtn.addEventListener('click', () => {
        closeHomeSheet('search');
        closeHomeSheet('more');
        if (typeof window.openPersonalSettings === 'function') window.openPersonalSettings();
    });
}

// Top Header Buttons & Bottom Sheet Triggers
const homeSearchOpenBtn = document.getElementById('home-search-open-btn');
if (homeSearchOpenBtn) {
    homeSearchOpenBtn.addEventListener('click', () => openHomeSheet('search'));
}
const homeSearchCloseBtn = document.getElementById('home-search-close-btn');
if (homeSearchCloseBtn) {
    homeSearchCloseBtn.addEventListener('click', () => closeHomeSheet('search'));
}
const homeMoreOpenBtn = document.getElementById('home-more-open-btn');
if (homeMoreOpenBtn) {
    homeMoreOpenBtn.addEventListener('click', () => openHomeSheet('more'));
}
document.querySelectorAll('[data-close-sheet]').forEach(backdrop => {
    backdrop.addEventListener('click', () => closeHomeSheet(backdrop.dataset.closeSheet));
});
const homeSheetAdminBtn = document.getElementById('home-sheet-admin-btn');
if (homeSheetAdminBtn) {
    homeSheetAdminBtn.addEventListener('click', () => {
        closeHomeSheet('more');
        if (typeof window.openAdminLoginPage === 'function') window.openAdminLoginPage();
    });
}
const homeSheetLogoutBtn = document.getElementById('home-sheet-logout-btn');
if (homeSheetLogoutBtn) {
    homeSheetLogoutBtn.addEventListener('click', () => {
        closeHomeSheet('more');
        performAppLogout(false);
    });
}
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    closeHomeSheet('search');
    closeHomeSheet('more');
});
window.addEventListener('resize', () => syncHomeDockIndicator());
syncHomeDockIndicator('chats');

document.getElementById('chat-back-btn').addEventListener('click', () => {
    setScreen('home', false);
    try { history.pushState({ cmScreen: 'home' }, '', location.href); } catch (_) {}
});

function showHomeListenerError(hostId, label, error) {
    console.error('[Home Listener Error] ' + label + ':', error);
    const host = document.getElementById(hostId);
    if (host) {
        host.textContent = '';
        const box = document.createElement('div');
        box.className = 'home-empty';
        box.textContent = label + ' लोड नहीं हो सकी: ' + friendlyAuthError(error);
        host.appendChild(box);
    }
    showRoomNotice(label + ' लोड त्रुटि');
}

function bindHomeListeners() {
    if (!myUserId) return;
    if (boundHomeUid === myUserId && userChatsRef && receivedReqRef && sentReqRef) return;
    detachHomeListeners();
    boundHomeUid = myUserId;

    userChatsRef = db.ref('userChats/' + myUserId);
    userChatsRef.on('value', snap => {
        userChatsCache = snap.val() || {};
        renderChatsList();
        if (lastSearchTarget) renderSearchResult(lastSearchTarget);
    }, error => {
        userChatsCache = {};
        showHomeListenerError('home-chats-list', 'Chats', error);
    });

    receivedReqRef = db.ref('friendRequests/' + myUserId);
    receivedReqRef.on('value', snap => {
        receivedReqCache = snap.val() || {};
        renderRequestsLists();
        if (lastSearchTarget) renderSearchResult(lastSearchTarget);
    }, error => {
        receivedReqCache = {};
        showHomeListenerError('received-requests-list', 'Received Requests', error);
    });

    sentReqRef = db.ref('sentRequests/' + myUserId);
    sentReqRef.on('value', snap => {
        sentReqCache = snap.val() || {};
        renderRequestsLists();
        if (lastSearchTarget) renderSearchResult(lastSearchTarget);
    }, error => {
        sentReqCache = {};
        showHomeListenerError('sent-requests-list', 'Sent Requests', error);
    });
}

function renderChatsList() {
    const host = document.getElementById('home-chats-list');
    if (!host) return;
    host.textContent = '';
    const entries = Object.entries(userChatsCache || {})
        .filter(([, v]) => v && v.peerUid)
        .sort((a, b) => Number(b[1].lastTimestamp || b[1].updatedAt || 0) - Number(a[1].lastTimestamp || a[1].updatedAt || 0));

    if (!entries.length) {
        const empty = document.createElement('div');
        empty.className = 'home-empty';
        empty.textContent = 'अभी कोई 1-to-1 चैट नहीं है। ऊपर Search आइकन से किसी मित्र को Request भेजें।';
        host.appendChild(empty);
        return;
    }

    entries.forEach(([chatId, item]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'home-card';

        const main = document.createElement('div');
        main.className = 'home-card-main';
        const av = document.createElement('div');
        av.className = 'home-avatar';
        setAvatarElement(av, item.peerName || item.peerHandle, item.peerPhoto || '');

        const txt = document.createElement('div');
        txt.className = 'home-card-text';
        const name = document.createElement('strong');
        name.textContent = item.peerName || item.peerHandle || 'User';
        const handle = document.createElement('small');
        handle.textContent = '@' + (item.peerHandle || 'user');
        const preview = document.createElement('span');
        preview.className = 'home-card-preview';
        preview.textContent = item.lastMessage || 'बातचीत शुरू करें…';
        txt.append(name, handle, preview);
        main.append(av, txt);

        const time = document.createElement('span');
        time.className = 'home-card-time';
        time.textContent = formatShortTime(item.lastTimestamp || item.updatedAt);

        btn.append(main, time);
        btn.addEventListener('click', () => {
            openPrivateChat(chatId, {
                uid: item.peerUid,
                displayName: item.peerName || item.peerHandle || 'User',
                handle: item.peerHandle || 'user',
                photo: item.peerPhoto || ''
            });
        });
        host.appendChild(btn);
    });
}

function statusLabel(status) {
    if (status === 'accepted') return 'Accepted';
    if (status === 'rejected') return 'Rejected';
    return 'Pending';
}

function renderRequestsLists() {
    const recHost = document.getElementById('received-requests-list');
    const sentHost = document.getElementById('sent-requests-list');
    const badge = document.getElementById('home-req-badge');
    if (!recHost || !sentHost) return;

    const pendingReceived = Object.entries(receivedReqCache || {})
        .filter(([, r]) => r && r.status === 'pending')
        .sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));

    if (badge) {
        badge.textContent = String(pendingReceived.length);
        badge.hidden = pendingReceived.length === 0;
    }

    recHost.textContent = '';
    if (!pendingReceived.length) {
        const empty = document.createElement('div');
        empty.className = 'home-empty';
        empty.textContent = 'कोई नई Request नहीं है।';
        recHost.appendChild(empty);
    } else {
        pendingReceived.forEach(([senderUid, req]) => {
            const card = document.createElement('div');
            card.className = 'home-card';
            const main = document.createElement('div');
            main.className = 'home-card-main';
            const av = document.createElement('div');
            av.className = 'home-avatar';
            setAvatarElement(av, req.fromName || req.fromHandle, '');
            const txt = document.createElement('div');
            txt.className = 'home-card-text';
            const nm = document.createElement('strong');
            nm.textContent = req.fromName || req.fromHandle || 'User';
            const hd = document.createElement('small');
            hd.textContent = '@' + (req.fromHandle || 'user');
            txt.append(nm, hd);
            main.append(av, txt);

            const actions = document.createElement('div');
            actions.className = 'home-card-actions';
            const acceptBtn = document.createElement('button');
            acceptBtn.type = 'button';
            acceptBtn.className = 'home-btn home-btn-accept';
            acceptBtn.textContent = 'Accept';
            acceptBtn.addEventListener('click', () => acceptFriendRequest(senderUid, req, acceptBtn));

            const rejectBtn = document.createElement('button');
            rejectBtn.type = 'button';
            rejectBtn.className = 'home-btn home-btn-reject';
            rejectBtn.textContent = 'Reject';
            rejectBtn.addEventListener('click', () => rejectFriendRequest(senderUid, rejectBtn));

            actions.append(acceptBtn, rejectBtn);
            card.append(main, actions);
            recHost.appendChild(card);
        });
    }

    const sentEntries = Object.entries(sentReqCache || {})
        .filter(([, r]) => r && r.toUid)
        .sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));

    sentHost.textContent = '';
    if (!sentEntries.length) {
        const empty = document.createElement('div');
        empty.className = 'home-empty';
        empty.textContent = 'आपने अभी कोई Request नहीं भेजी है।';
        sentHost.appendChild(empty);
    } else {
        sentEntries.forEach(([, req]) => {
            const card = document.createElement('div');
            card.className = 'home-card';
            const main = document.createElement('div');
            main.className = 'home-card-main';
            const av = document.createElement('div');
            av.className = 'home-avatar';
            setAvatarElement(av, req.toName || req.toHandle, '');
            const txt = document.createElement('div');
            txt.className = 'home-card-text';
            const nm = document.createElement('strong');
            nm.textContent = req.toName || req.toHandle || 'User';
            const hd = document.createElement('small');
            hd.textContent = '@' + (req.toHandle || 'user');
            txt.append(nm, hd);
            main.append(av, txt);

            const tag = document.createElement('span');
            const st = req.status === 'accepted' ? 'accepted' : req.status === 'rejected' ? 'rejected' : 'pending';
            tag.className = 'home-status-tag ' + st;
            tag.textContent = statusLabel(st);
            card.append(main, tag);
            sentHost.appendChild(card);
        });
    }
}

// Exact User ID Search
document.getElementById('user-search-form').addEventListener('submit', async event => {
    event.preventDefault();
    const host = document.getElementById('user-search-result');
    const handle = normalizeHandle(document.getElementById('user-search-input').value);
    lastSearchTarget = null;
    host.textContent = '';

    if (!isValidHandle(handle)) {
        const err = document.createElement('div');
        err.className = 'home-empty';
        err.textContent = 'कृपया सही User ID लिखें (3–24 अक्षर: a-z, 0-9, _, .)।';
        host.appendChild(err);
        return;
    }
    const loading = document.createElement('div');
    loading.className = 'home-empty';
    loading.textContent = 'खोज रहे हैं…';
    host.appendChild(loading);

    try {
        const uidSnap = await db.ref('usernames/' + handle).once('value');
        if (!uidSnap.exists()) {
            host.textContent = '';
            const empty = document.createElement('div');
            empty.className = 'home-empty';
            empty.textContent = '@' + handle + ' नाम का कोई यूज़र नहीं मिला।';
            host.appendChild(empty);
            return;
        }
        const targetUid = String(uidSnap.val());
        if (targetUid === myUserId) {
            host.textContent = '';
            const self = document.createElement('div');
            self.className = 'home-empty';
            self.textContent = 'यह आपकी अपनी User ID है।';
            host.appendChild(self);
            return;
        }
        const userSnap = await db.ref('users/' + targetUid).once('value');
        const userData = userSnap.val() || { displayName: handle, handle: handle, photo: '' };
        lastSearchTarget = {
            uid: targetUid,
            displayName: userData.displayName || handle,
            handle: userData.handle || handle,
            photo: userData.photo || ''
        };
        renderSearchResult(lastSearchTarget);
    } catch (error) {
        host.textContent = '';
        const err = document.createElement('div');
        err.className = 'home-empty';
        err.textContent = friendlyAuthError(error);
        host.appendChild(err);
    }
});

function renderSearchResult(target) {
    const host = document.getElementById('user-search-result');
    if (!host || !target) return;
    host.textContent = '';

    const card = document.createElement('div');
    card.className = 'home-card';
    const main = document.createElement('div');
    main.className = 'home-card-main';
    const av = document.createElement('div');
    av.className = 'home-avatar';
    setAvatarElement(av, target.displayName, target.photo);
    const txt = document.createElement('div');
    txt.className = 'home-card-text';
    const nm = document.createElement('strong');
    nm.textContent = target.displayName;
    const hd = document.createElement('small');
    hd.textContent = '@' + target.handle;
    txt.append(nm, hd);
    main.append(av, txt);

    const actions = document.createElement('div');
    actions.className = 'home-card-actions';
    const chatId = buildChatId(myUserId, target.uid);
    const existingChat = userChatsCache[chatId];
    const incoming = receivedReqCache[target.uid];
    const outgoing = sentReqCache[target.uid];

    if (existingChat) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'home-btn home-btn-primary';
        b.textContent = 'Open Chat';
        b.addEventListener('click', () => openPrivateChat(chatId, target));
        actions.appendChild(b);
    } else if (incoming && incoming.status === 'pending') {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'home-btn home-btn-accept';
        b.textContent = 'Accept';
        b.addEventListener('click', () => acceptFriendRequest(target.uid, incoming, b));
        actions.appendChild(b);
    } else if (outgoing && outgoing.status === 'pending') {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'home-btn home-btn-muted';
        b.textContent = 'Pending';
        b.disabled = true;
        actions.appendChild(b);
    } else {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'home-btn home-btn-primary';
        b.textContent = (outgoing && outgoing.status === 'rejected') ? 'Send Again' : 'Send Request';
        b.addEventListener('click', () => sendFriendRequest(target, b));
        actions.appendChild(b);
    }

    card.append(main, actions);
    host.appendChild(card);
}

async function sendFriendRequest(target, button) {
    if (!myUserId || !myProfile || !target || target.uid === myUserId) return;
    if (button) { button.disabled = true; button.textContent = 'Sending…'; }
    try {
        const now = firebase.database.ServerValue.TIMESTAMP;
        const updates = {};
        updates['friendRequests/' + target.uid + '/' + myUserId] = {
            fromUid: myUserId,
            fromHandle: myProfile.handle,
            fromName: myProfile.displayName,
            status: 'pending',
            updatedAt: now
        };
        updates['sentRequests/' + myUserId + '/' + target.uid] = {
            toUid: target.uid,
            toHandle: target.handle,
            toName: target.displayName,
            status: 'pending',
            updatedAt: now
        };
        await db.ref().update(updates);
        showRoomNotice('Request भेज दी गई');
    } catch (error) {
        showGlassDialog({ title: 'Request नहीं भेजी गई', message: friendlyAuthError(error), confirmText: 'ठीक है' });
        if (button) { button.disabled = false; button.textContent = 'Send Request'; }
    }
}

async function acceptFriendRequest(senderUid, reqData, button) {
    if (!myUserId || !myProfile || !senderUid) return;
    if (button) { button.disabled = true; button.textContent = 'Accepting…'; }
    try {
        const chatId = buildChatId(myUserId, senderUid);
        const now = firebase.database.ServerValue.TIMESTAMP;
        const senderName = reqData.fromName || reqData.fromHandle || 'User';
        const senderHandle = reqData.fromHandle || 'user';
        const chatAlreadyExists = !!userChatsCache[chatId];
        const hasReversePending = !!(sentReqCache[senderUid] && sentReqCache[senderUid].status === 'pending');

        const updates = {};
        if (!chatAlreadyExists) {
            // Atomic 5-path update matching database.rules.json
            updates['chats/' + chatId + '/members/' + myUserId] = true;
            updates['chats/' + chatId + '/members/' + senderUid] = true;
            updates['chats/' + chatId + '/meta/createdAt'] = now;

            updates['userChats/' + myUserId + '/' + chatId] = {
                peerUid: senderUid,
                peerHandle: senderHandle,
                peerName: senderName,
                lastMessage: '',
                lastTimestamp: now,
                updatedAt: now
            };
            updates['userChats/' + senderUid + '/' + chatId] = {
                peerUid: myUserId,
                peerHandle: myProfile.handle,
                peerName: myProfile.displayName,
                lastMessage: '',
                lastTimestamp: now,
                updatedAt: now
            };
        }

        // Primary incoming request pair
        updates['friendRequests/' + myUserId + '/' + senderUid + '/status'] = 'accepted';
        updates['friendRequests/' + myUserId + '/' + senderUid + '/updatedAt'] = now;
        updates['sentRequests/' + senderUid + '/' + myUserId + '/status'] = 'accepted';
        updates['sentRequests/' + senderUid + '/' + myUserId + '/updatedAt'] = now;

        // If mutual pending exists, also resolve the reverse pair in the same atomic update
        if (hasReversePending) {
            updates['friendRequests/' + senderUid + '/' + myUserId + '/status'] = 'accepted';
            updates['friendRequests/' + senderUid + '/' + myUserId + '/updatedAt'] = now;
            updates['sentRequests/' + myUserId + '/' + senderUid + '/status'] = 'accepted';
            updates['sentRequests/' + myUserId + '/' + senderUid + '/updatedAt'] = now;
        }

        await db.ref().update(updates);
        showRoomNotice('Request स्वीकार कर ली गई');
        switchHomeTab('chats');
    } catch (error) {
        showGlassDialog({ title: 'Request स्वीकार नहीं हुई', message: friendlyAuthError(error), confirmText: 'ठीक है' });
        if (button) { button.disabled = false; button.textContent = 'Accept'; }
    }
}

async function rejectFriendRequest(senderUid, button) {
    if (!myUserId || !senderUid) return;
    if (button) { button.disabled = true; button.textContent = 'Rejecting…'; }
    try {
        const now = firebase.database.ServerValue.TIMESTAMP;
        const updates = {};
        updates['friendRequests/' + myUserId + '/' + senderUid + '/status'] = 'rejected';
        updates['friendRequests/' + myUserId + '/' + senderUid + '/updatedAt'] = now;
        updates['sentRequests/' + senderUid + '/' + myUserId + '/status'] = 'rejected';
        updates['sentRequests/' + senderUid + '/' + myUserId + '/updatedAt'] = now;
        await db.ref().update(updates);
        showRoomNotice('Request अस्वीकार कर दी गई');
    } catch (error) {
        showGlassDialog({ title: 'त्रुटि', message: friendlyAuthError(error), confirmText: 'ठीक है' });
        if (button) { button.disabled = false; button.textContent = 'Reject'; }
    }
}

// ------------------------------------------------------------------
// 1-to-1 Private Chat (Existing theme, effects, emoji & audio intact)
// ------------------------------------------------------------------
function openPrivateChat(chatId, peer) {
    if (!chatId || !peer || !myUserId) return;
    resetToNotesOnResume = false;
    if (typingClearTimer) clearTimeout(typingClearTimer);
    if (activePairId && activePairId !== chatId) setMyTyping(false);
    closeMessageActionPanel();

    activePairId = chatId;
    activePeer = peer;
    loadHiddenMessagesForChat(chatId);
    clearRoomMessages();

    // Load local appearance (background / bubble) per chatId while showing peer info
    if (typeof window.applyPairAppearance === 'function') {
        window.applyPairAppearance(chatId, peer);
    }

    const nameEl = document.getElementById('profile-name');
    const avatarEl = document.getElementById('profile-avatar');
    if (nameEl) nameEl.textContent = peer.displayName || ('@' + peer.handle);
    if (avatarEl) setAvatarElement(avatarEl, peer.displayName || peer.handle, peer.photo || '');

    chatInput.placeholder = 'Type a message…';
    setScreen('real', true);
    bindMessageRoom();
    bindTypingRoom();
    showRoomNotice('@' + (peer.handle || 'chat'));
    playChatTone('room');
    scrollToBottom();
}

// Typing Indicator
function setMyTyping(isTyping) {
    if (!activePairId || !myUserId) return;
    const typingRef = db.ref(currentTypingPath() + '/' + myUserId);
    if (isTyping) {
        const now = Date.now();
        if (now - lastTypingWrite > 900) {
            lastTypingWrite = now;
            typingRef.set({ typing: true, updatedAt: now }).catch(() => {});
        }
    } else {
        typingRef.remove().catch(() => {});
    }
}
function bindTypingRoom() {
    if (typingRoomRef) { typingRoomRef.off('value'); typingRoomRef = null; }
    if (!activePairId || !myUserId) return;
    const ownTypingRef = db.ref(currentTypingPath() + '/' + myUserId);
    try { ownTypingRef.onDisconnect().remove(); } catch (_) {}
    typingRoomRef = db.ref(currentTypingPath());
    typingRoomRef.on('value', snapshot => {
        let someoneTyping = false;
        snapshot.forEach(child => {
            const value = child.val() || {};
            if (child.key !== myUserId && value.typing && Date.now() - (value.updatedAt || 0) < 7000) {
                someoneTyping = true;
            }
        });
        if (typingIndicator) {
            const wasVisible = typingIndicator.classList.contains('show');
            typingIndicator.classList.toggle('show', someoneTyping);
            if (someoneTyping && !wasVisible) requestAnimationFrame(scrollToBottom);
        }
    });
}
function setupTypingIndicator() {
    chatInput.addEventListener('input', () => {
        const hasText = !!chatInput.value.trim();
        if (hasText) {
            setMyTyping(true);
            if (typingClearTimer) clearTimeout(typingClearTimer);
            typingClearTimer = setTimeout(() => setMyTyping(false), 2200);
        } else {
            if (typingClearTimer) clearTimeout(typingClearTimer);
            setMyTyping(false);
        }
    });
    window.addEventListener('pagehide', () => setMyTyping(false));
    window.addEventListener('beforeunload', () => setMyTyping(false));
}

// Selection Toolbar
function updateSelectionToolbar() {
    const count = selectedMessageKeys.size;
    selectionToolbar.classList.toggle('show', count > 0);
    selectionCount.textContent = count + ' selected';
    Object.entries(renderedMessages).forEach(([key, bubble]) => bubble.classList.toggle('is-selected', selectedMessageKeys.has(key)));
}
function toggleMessageSelection(key) {
    if (!renderedMessages[key]) return;
    if (selectedMessageKeys.has(key)) selectedMessageKeys.delete(key);
    else selectedMessageKeys.add(key);
    updateSelectionToolbar();
}
function clearMessageSelection() { selectedMessageKeys.clear(); updateSelectionToolbar(); }
document.getElementById('select-all-messages').addEventListener('click', () => {
    Object.keys(renderedMessages).forEach(key => selectedMessageKeys.add(key));
    updateSelectionToolbar();
});
document.getElementById('cancel-message-selection').addEventListener('click', clearMessageSelection);
document.getElementById('delete-selected-messages').addEventListener('click', () => openMessageDeleteChoice(Array.from(selectedMessageKeys)));

function scrollToBottom() {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
}
chatInput.addEventListener('focus', () => setTimeout(scrollToBottom, 180));
if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
        chatApp.style.height = `${window.visualViewport.height}px`;
        if (document.activeElement === chatInput) requestAnimationFrame(scrollToBottom);
    });
}
function keepComposerFocused() {
    if (document.activeElement === chatInput) {
        requestAnimationFrame(() => { chatInput.focus({ preventScroll: true }); scrollToBottom(); });
    }
}

// Secret Effects
const secretEffectCommands = {
    '/matrix': 'matrix', '/party': 'party', '/neon': 'neon',
    '/glitch': 'glitch', '/rainbow': 'rainbow', '/transform': 'transform'
};
function runChatEffect(effectName) {
    const allowed = ['matrix', 'party', 'neon', 'glitch', 'rainbow', 'transform'];
    if (!allowed.includes(effectName)) return;
    const oldOverlay = chatApp.querySelector('.chat-effect-overlay');
    if (oldOverlay) oldOverlay.remove();
    const overlay = document.createElement('div');
    overlay.className = 'chat-effect-overlay ' + effectName;
    if (effectName === 'party') {
        const bits = ['😂', '😘', '😄', '😎', '👍', '😎', '🫣'];
        for (let i = 0; i < 22; i++) {
            const bit = document.createElement('span');
            bit.className = 'party-bit';
            bit.textContent = bits[i % bits.length];
            bit.style.left = (Math.random() * 100) + '%';
            bit.style.animationDelay = (Math.random() * .65) + 's';
            overlay.appendChild(bit);
        }
    }
    chatApp.appendChild(overlay);
    if (['neon', 'glitch', 'rainbow', 'transform'].includes(effectName)) chatApp.classList.add('effect-' + effectName);
    setTimeout(() => {
        overlay.remove();
        chatApp.classList.remove('effect-neon', 'effect-glitch', 'effect-rainbow', 'effect-transform');
    }, 3600);
}
function sendSecretEffect(effectName) {
    const ref = getCurrentMessagesRef();
    if (!ref) return;
    ref.push({
        senderId: myUserId,
        text: null,
        image: null,
        effect: effectName,
        timestamp: Date.now(),
        isSeen: false
    }).catch(error => showGlassDialog({ title: 'इफेक्ट नहीं चला', message: friendlyAuthError(error), confirmText: 'ठीक है' }));
    chatInput.value = '';
    chatInput.style.height = 'auto';
    clearReply();
    setMyTyping(false);
}

function clearRoomMessages() {
    selectedMessageKeys.clear();
    updateSelectionToolbar();
    Object.keys(renderedMessages).forEach(key => {
        if (renderedMessages[key]) renderedMessages[key].remove();
        delete renderedMessages[key];
    });
    Array.from(messagesContainer.children).forEach(child => {
        if (child !== typingIndicator) child.remove();
    });
    clearReply();
}

// Per-device sound settings and soft chat tones
const CHAT_SOUND_KEYS = {
    room: 'rc_chat_sound_room_v1',
    sent: 'rc_chat_sound_sent_v1',
    received: 'rc_chat_sound_received_v1'
};
function isChatSoundEnabled(kind) {
    try { return localStorage.getItem(CHAT_SOUND_KEYS[kind]) !== '0'; }
    catch (_) { return true; }
}
function playChatTone(kind) {
    if (!isChatSoundEnabled(kind)) return;
    try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        const context = new AudioContextClass();
        const start = context.currentTime + 0.025;
        const master = context.createGain();
        const profiles = {
            room: { peak: 0.13, notes: [784, 988, 1175], spacing: 0.13, notePeak: 0.25, noteLength: 0.72, total: 1.05 },
            sent: { peak: 0.075, notes: [660, 880], spacing: 0.075, notePeak: 0.22, noteLength: 0.24, total: 0.42 },
            received: { peak: 0.065, notes: [880, 1175], spacing: 0.10, notePeak: 0.20, noteLength: 0.30, total: 0.50 }
        };
        const profile = profiles[kind];
        if (!profile) { context.close().catch(() => {}); return; }
        master.gain.setValueAtTime(0.0001, start);
        master.gain.exponentialRampToValueAtTime(profile.peak, start + 0.035);
        master.gain.setValueAtTime(profile.peak, start + profile.total * 0.35);
        master.gain.exponentialRampToValueAtTime(0.0001, start + profile.total);
        master.connect(context.destination);
        profile.notes.forEach((frequency, index) => {
            const oscillator = context.createOscillator();
            const noteGain = context.createGain();
            const noteStart = start + index * profile.spacing;
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(frequency, noteStart);
            noteGain.gain.setValueAtTime(0.0001, noteStart);
            noteGain.gain.exponentialRampToValueAtTime(profile.notePeak, noteStart + 0.025);
            noteGain.gain.exponentialRampToValueAtTime(0.0001, noteStart + profile.noteLength);
            oscillator.connect(noteGain);
            noteGain.connect(master);
            oscillator.start(noteStart);
            oscillator.stop(noteStart + profile.noteLength + 0.02);
        });
        window.setTimeout(() => {
            if (context.state !== 'closed') context.close().catch(() => {});
        }, Math.ceil((profile.total + 0.25) * 1000));
    } catch (_) {}
}
window.rcPlayChatSound = playChatTone;

function showRoomNotice(message) {
    const notice = document.getElementById('layer-notification');
    if (!notice) return;
    notice.textContent = message;
    notice.classList.add('show');
    window.setTimeout(() => notice.classList.remove('show'), 2400);
}

// Update both participants' userChats preview after send or delete
function updateChatListPreview(chatId, peerUid, textPreview, ts) {
    if (!chatId || !myUserId || !peerUid) return;
    const cleanPreview = String(textPreview || '').slice(0, 80);
    const stamp = ts || firebase.database.ServerValue.TIMESTAMP;
    const updates = {};
    updates['userChats/' + myUserId + '/' + chatId + '/lastMessage'] = cleanPreview;
    updates['userChats/' + myUserId + '/' + chatId + '/lastTimestamp'] = stamp;
    updates['userChats/' + myUserId + '/' + chatId + '/updatedAt'] = stamp;
    updates['userChats/' + peerUid + '/' + chatId + '/lastMessage'] = cleanPreview;
    updates['userChats/' + peerUid + '/' + chatId + '/lastTimestamp'] = stamp;
    updates['userChats/' + peerUid + '/' + chatId + '/updatedAt'] = stamp;
    db.ref().update(updates).catch(() => {});
}

// Send Message
function sendMessage(imageURL = null) {
    if (!activePairId || !myUserId) return;
    const rawText = chatInput.value.trim();
    if (!rawText && !imageURL) return;

    if (!imageURL && rawText.toLowerCase() === '/help') {
        showGlassDialog({
            title: 'Hidden Commands',
            message: '/matrix · /party · /neon · /glitch · /rainbow · /transform\n/secret आपका संदेश\n/shake आपका संदेश',
            confirmText: 'समझ गया'
        });
        chatInput.value = '';
        chatInput.style.height = 'auto';
        setMyTyping(false);
        return;
    }

    if (!imageURL && secretEffectCommands[rawText.toLowerCase()]) {
        sendSecretEffect(secretEffectCommands[rawText.toLowerCase()]);
        return;
    }

    let text = rawText;
    let isSecret = false;
    let isShake = false;
    if (!imageURL && /^\/secret\s+/i.test(text)) {
        text = text.replace(/^\/secret\s+/i, '').trim();
        isSecret = true;
    } else if (!imageURL && /^\/shake\s+/i.test(text)) {
        text = text.replace(/^\/shake\s+/i, '').trim();
        isShake = true;
    }
    if (!text && !imageURL) return;
    if (imageURL && !isSafeImageSrc(imageURL)) {
        showGlassDialog({ title: 'फोटो अमान्य है', message: 'कृपया सामान्य JPEG या PNG फोटो चुनें।', confirmText: 'ठीक है' });
        return;
    }

    const now = Date.now();
    const messageData = {
        senderId: myUserId,
        text: text || null,
        image: imageURL || null,
        timestamp: now,
        isSeen: false,
        isSecret: isSecret,
        isShake: isShake,
        replyTo: activeReply ? {
            key: activeReply.key,
            senderId: activeReply.senderId || '',
            text: activeReply.text || 'Photo'
        } : null
    };

    const ref = getCurrentMessagesRef();
    const currentChatId = activePairId;
    const currentPeerUid = activePeer && activePeer.uid;
    const messageRef = ref.push(messageData);
    messageRef.then(() => {
        const bubble = document.getElementById('msg-' + messageRef.key);
        const status = bubble && bubble.querySelector('.message-status');
        if (status) updateMessageTick(status, false);
        playChatTone('sent');
        const preview = imageURL ? '📷 Photo' : (isSecret ? '👁 Secret message' : text);
        updateChatListPreview(currentChatId, currentPeerUid, preview, now);
    }).catch(error => showGlassDialog({ title: 'मैसेज नहीं भेजा गया', message: friendlyAuthError(error), confirmText: 'ठीक है' }));

    chatInput.value = '';
    chatInput.style.height = 'auto';
    clearReply();
    setMyTyping(false);
    if (typingClearTimer) clearTimeout(typingClearTimer);
    keepComposerFocused();
}
document.getElementById('send-message-btn').addEventListener('pointerdown', e => e.preventDefault());
document.getElementById('send-message-btn').addEventListener('click', () => sendMessage());
document.getElementById('chat-attach-btn').addEventListener('click', () => document.getElementById('image-input').click());
document.getElementById('image-input').addEventListener('change', handleImageUpload);

function setReplyTarget(data, key) {
    activeReply = {
        key,
        senderId: data.senderId || '',
        text: data.text || (data.image ? 'Photo' : 'Message')
    };
    const preview = document.getElementById('reply-preview');
    document.getElementById('reply-preview-content').textContent = 'Replying to: ' + activeReply.text;
    preview.classList.add('show');
    chatInput.focus({ preventScroll: true });
}
function clearReply() {
    activeReply = null;
    const preview = document.getElementById('reply-preview');
    if (preview) preview.classList.remove('show');
}
document.getElementById('cancel-reply').addEventListener('click', clearReply);
setupMultilineInput(chatInput);

// ------------------------------------------------------------------
// Password-free Delete System (Delete for me / Delete for everyone)
// ------------------------------------------------------------------
function openMessageDeleteChoice(keys) {
    pendingDeleteKeys = Array.isArray(keys) ? keys.slice() : null;
    const choice = document.getElementById('message-delete-choice');
    const title = document.getElementById('message-delete-title');
    const description = document.getElementById('message-delete-description');
    const count = pendingDeleteKeys ? pendingDeleteKeys.length : Object.keys(renderedMessages).length;
    title.textContent = pendingDeleteKeys ? 'Delete selected messages?' : 'Delete chat messages?';
    description.textContent = pendingDeleteKeys
        ? count + ' message(s) selected. Delete for me या Delete for everyone चुनें।'
        : 'केवल अपनी डिवाइस से हटाएँ या दोनों के लिए पूरी चैट साफ़ करें।';
    choice.classList.add('show');
}
window.openMessageDeleteChoice = openMessageDeleteChoice;

function closeMessageDeleteChoice() {
    document.getElementById('message-delete-choice').classList.remove('show');
}

function hideMessagesForMe(keys) {
    const targets = Array.isArray(keys) ? keys : Object.keys(renderedMessages);
    targets.forEach(key => {
        hiddenMessageSet.add(key);
        if (renderedMessages[key]) { renderedMessages[key].remove(); delete renderedMessages[key]; }
        selectedMessageKeys.delete(key);
    });
    saveHiddenMessageIds();
    updateSelectionToolbar();
    closeMessageDeleteChoice();
    pendingDeleteKeys = null;
    showGlassDialog({ title: 'Deleted for me', message: 'चुने गए मैसेज केवल आपकी डिवाइस से हटा दिए गए हैं।', confirmText: 'ठीक है' });
}

async function deleteMessagesForEveryone(keys) {
    if (!activePairId) return;
    closeMessageDeleteChoice();
    const targetKeys = Array.isArray(keys) && keys.length ? keys.slice() : null;
    const confirmed = await showGlassConfirm({
        title: 'Delete for everyone?',
        message: targetKeys
            ? 'यह ' + targetKeys.length + ' मैसेज दोनों के लिए स्थायी रूप से डिलीट होगा। इसमें Undo या Recovery उपलब्ध नहीं है।'
            : 'पूरी 1-to-1 चैट के सभी मैसेज दोनों के लिए स्थायी रूप से डिलीट होंगे। इसमें Undo या Recovery उपलब्ध नहीं है।',
        confirmText: 'स्थायी रूप से डिलीट करें',
        cancelText: 'रद्द करें',
        danger: true
    });
    if (!confirmed) { pendingDeleteKeys = null; return; }

    const chatId = activePairId;
    const peerUid = activePeer && activePeer.uid;
    try {
        if (targetKeys) {
            const updates = {};
            targetKeys.forEach(key => { updates[currentMessagesPath() + '/' + key] = null; });
            await db.ref().update(updates);
            targetKeys.forEach(key => {
                hiddenMessageSet.delete(key);
                if (renderedMessages[key]) renderedMessages[key].remove();
                delete renderedMessages[key];
                selectedMessageKeys.delete(key);
            });
            saveHiddenMessageIds();
            updateSelectionToolbar();
        } else {
            await db.ref(currentMessagesPath()).remove();
            hiddenMessageSet.clear();
            saveHiddenMessageIds();
            clearRoomMessages();
            clearMessageSelection();
        }
        pendingDeleteKeys = null;
        // Refresh last message preview in both users' Chats List
        try {
            const latestSnap = await db.ref('chats/' + chatId + '/messages').limitToLast(1).once('value');
            if (!latestSnap.exists()) {
                updateChatListPreview(chatId, peerUid, 'मैसेज हटाया गया', Date.now());
            } else {
                latestSnap.forEach(child => {
                    const m = child.val() || {};
                    const preview = m.image ? '📷 Photo' : (m.isSecret ? '👁 Secret message' : (m.text || 'मैसेज हटाया गया'));
                    updateChatListPreview(chatId, peerUid, preview, Number(m.timestamp || Date.now()));
                });
            }
        } catch (_) {}
        showGlassDialog({ title: 'Deleted for everyone', message: 'मैसेज दोनों के लिए डेटाबेस से स्थायी रूप से हटा दिया गया है।', confirmText: 'ठीक है' });
    } catch (error) {
        pendingDeleteKeys = null;
        showGlassDialog({ title: 'डिलीट नहीं हुआ', message: friendlyAuthError(error), confirmText: 'ठीक है' });
    }
}

document.getElementById('delete-for-me-choice').addEventListener('click', () => hideMessagesForMe(pendingDeleteKeys));
document.getElementById('delete-for-everyone-choice').addEventListener('click', () => deleteMessagesForEveryone(pendingDeleteKeys));
document.getElementById('cancel-delete-choice').addEventListener('click', () => { closeMessageDeleteChoice(); pendingDeleteKeys = null; });
document.getElementById('message-delete-choice').addEventListener('click', event => {
    if (event.target.id === 'message-delete-choice') { closeMessageDeleteChoice(); pendingDeleteKeys = null; }
});

// ------------------------------------------------------------------
// Realtime Message Listeners (with child_removed sync)
// ------------------------------------------------------------------
function bindMessageRoom() {
    if (messageRoomQuery) { messageRoomQuery.off(); messageRoomQuery = null; }
    if (!activePairId) return;
    const roomPath = currentMessagesPath();
    messageRoomQuery = db.ref(roomPath).limitToLast(100);
    const roomListenStartedAt = Date.now();
    messageRoomQuery.on('child_added', snapshot => {
        const data = snapshot.val();
        const key = snapshot.key;
        if (!isMessageHiddenOnThisDevice(key)) renderSingleMessage(data, key);
        if (data && data.senderId !== myUserId && Number(data.timestamp || 0) >= roomListenStartedAt) {
            playChatTone('received');
        }
        if (data && data.senderId !== myUserId && !data.isSeen) {
            db.ref(roomPath + '/' + key).update({ isSeen: true }).catch(() => {});
        }
    });
    messageRoomQuery.on('child_changed', snapshot => {
        const data = snapshot.val() || {};
        const key = snapshot.key;
        const bubble = renderedMessages[key];
        if (!bubble) return;
        const status = bubble.querySelector('.message-status');
        if (status && data.senderId === myUserId) updateMessageTick(status, !!data.isSeen);
        const summary = bubble.querySelector('.message-reaction-summary');
        if (summary) updateReactionSummary(summary, data.reactions);
    });
    messageRoomQuery.on('child_removed', snapshot => {
        const key = snapshot.key;
        if (renderedMessages[key]) renderedMessages[key].remove();
        delete renderedMessages[key];
        if (hiddenMessageSet.delete(key)) saveHiddenMessageIds();
        selectedMessageKeys.delete(key);
        updateSelectionToolbar();
    });
}

function updateReactionSummary(element, reactions) {
    const counts = {};
    Object.values(reactions || {}).forEach(emoji => {
        if (typeof emoji === 'string') counts[emoji] = (counts[emoji] || 0) + 1;
    });
    element.textContent = Object.entries(counts).map(([emoji, count]) => emoji + (count > 1 ? ' ' + count : '')).join('  ');
}
function updateMessageTick(statusElement, isSeen) {
    statusElement.classList.toggle('double', isSeen);
    statusElement.innerHTML = isSeen ? '&#10003;&#10003;' : '&#10003;';
    statusElement.classList.remove('tick-animate');
    void statusElement.offsetWidth;
    statusElement.classList.add('tick-animate');
    statusElement.setAttribute('aria-label', isSeen ? 'Seen' : 'Sent');
}

setupTypingIndicator();

// ------------------------------------------------------------------
// Message Bubbles & Emoji Reactions
// ------------------------------------------------------------------
let activeMessageAction = null;
function closeMessageActionPanel() {
    if (!activeMessageAction) return;
    const a = activeMessageAction;
    if (a.bubble) a.bubble.classList.remove('message-focus');
    if (a.backdrop) a.backdrop.remove();
    if (a.panel) a.panel.remove();
    activeMessageAction = null;
}
function openMessageActionPanel(bubble, data, key, isMe) {
    closeMessageActionPanel();
    const backdrop = document.createElement('div');
    backdrop.id = 'message-action-backdrop';
    const panel = document.createElement('div');
    panel.className = 'message-action-pop';
    chatApp.appendChild(backdrop);
    document.body.appendChild(panel);
    bubble.classList.add('message-focus');
    activeMessageAction = { bubble, backdrop, panel };
    backdrop.addEventListener('click', closeMessageActionPanel);
    const addAction = (label, cls, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        if (cls) b.className = cls;
        b.addEventListener('click', e => { e.stopPropagation(); fn(); });
        panel.appendChild(b);
    };
    const place = () => {
        const r = bubble.getBoundingClientRect(), w = panel.offsetWidth || 142, h = panel.offsetHeight || 150;
        let left = isMe ? r.left - w - 9 : r.right + 9;
        if (left < 8) left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right + 9));
        if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 9);
        let top = Math.max(10, Math.min(window.innerHeight - h - 10, r.top + (r.height - h) / 2));
        panel.style.left = left + 'px'; panel.style.top = top + 'px';
    };
    addAction('↩  Reply', '', () => { closeMessageActionPanel(); setReplyTarget(data, key); });
    addAction('☺  Reaction', '', () => {
        panel.innerHTML = ''; panel.classList.add('reaction-picker');
        const popular = document.createElement('div'); popular.className = 'reaction-picker-title'; popular.textContent = 'TRENDING'; panel.appendChild(popular);
        const popularGrid = document.createElement('div'); popularGrid.className = 'reaction-emoji-grid'; panel.appendChild(popularGrid);
        const allTitle = document.createElement('div'); allTitle.className = 'reaction-picker-title'; allTitle.textContent = 'ALL EMOJI'; panel.appendChild(allTitle);
        const allGrid = document.createElement('div'); allGrid.className = 'reaction-emoji-grid'; panel.appendChild(allGrid);
        const top = ['❤️', '😂', '🔥', '👍', '😍', '🥰', '🙏', '😭', '🤣', '✨', '👏', '😎', '💯', '🥳'];
        const all = ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '🥲', '😊', '😇', '🙂', '🙃', '😉', '😍', '🥰', '😘', '😋', '😎', '🤩', '🥳', '😭', '😢', '😡', '🤔', '🤯', '😴', '🤗', '🤝', '🙏', '👏', '👍', '👎', '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '🔥', '✨', '🎉', '💯', '💪', '🌹', '⭐', '🙌', '👌', '🤌', '😮', '🥺', '😱', '🤫', '🤭', '🫡', '🫶', '💀', '👀', '🍀', '☀️', '🌈'];
        const choose = emoji => {
            db.ref(currentMessagesPath() + '/' + key + '/reactions/' + myUserId).set(emoji)
                .catch(error => showGlassDialog({ title: 'रिएक्शन नहीं भेजा गया', message: friendlyAuthError(error), confirmText: 'ठीक है' }));
            closeMessageActionPanel();
        };
        top.forEach(e => { const b = document.createElement('button'); b.type = 'button'; b.textContent = e; b.addEventListener('click', () => choose(e)); popularGrid.appendChild(b); });
        all.forEach(e => { const b = document.createElement('button'); b.type = 'button'; b.textContent = e; b.addEventListener('click', () => choose(e)); allGrid.appendChild(b); });
        place();
    });
    addAction('☑  Select', '', () => { closeMessageActionPanel(); toggleMessageSelection(key); });
    addAction('🗑  Delete', 'action-delete', () => { closeMessageActionPanel(); openMessageDeleteChoice([key]); });
    place();
    window.addEventListener('resize', closeMessageActionPanel, { once: true });
}

function renderSingleMessage(data, key) {
    if (!data || isMessageHiddenOnThisDevice(key)) return;
    if (data.effect) {
        runChatEffect(data.effect);
        return;
    }

    const isMe = data.senderId === myUserId;
    const bubble = document.createElement('div');
    bubble.className = `message-bubble ${isMe ? 'sent' : 'received'}`;
    if (data.isShake) bubble.classList.add('shake-message');
    bubble.id = `msg-${key}`;
    bubble.dataset.messageKey = key;

    let contentHtml = '';
    if (data.replyTo) {
        contentHtml += `<div class="reply-quote"><strong>Reply</strong><br>${escapeHTML(data.replyTo.text || 'Message')}</div>`;
    }
    if (data.image && isSafeImageSrc(data.image)) {
        contentHtml += `<img class="message-image" alt="Image">`;
    }
    if (data.text) {
        if (data.isSecret) {
            contentHtml += `<div class="secret-content">${escapeHTML(data.text)}</div><button type="button" class="secret-reveal-btn">👁 टैप करके संदेश खोलें</button>`;
        } else {
            contentHtml += `<div>${escapeHTML(data.text)}</div>`;
        }
    }

    const timeStr = new Date(data.timestamp).toLocaleTimeString([], {
        hour: 'numeric', minute: '2-digit', hour12: true
    });
    const tickHtml = isMe
        ? `<span class="message-status" aria-label="${data.isSeen ? 'Seen' : 'Sent'}">${data.isSeen ? '&#10003;&#10003;' : '&#10003;'}</span>`
        : '';
    contentHtml += `<div class="message-time">${timeStr}${tickHtml}</div>`;

    bubble.innerHTML = contentHtml;

    const messageImage = bubble.querySelector('.message-image');
    if (messageImage && data.image && isSafeImageSrc(data.image)) {
        messageImage.src = data.image;
        messageImage.alt = 'Shared image';
        messageImage.addEventListener('click', () => openSafeImagePreview(data.image));
    }

    const revealButton = bubble.querySelector('.secret-reveal-btn');
    if (revealButton) {
        revealButton.addEventListener('click', () => {
            const secretText = bubble.querySelector('.secret-content');
            if (secretText) secretText.classList.add('revealed');
            revealButton.remove();
        });
    }

    const reactionBar = document.createElement('div');
    reactionBar.className = 'message-reactions';
    const reactionSummary = document.createElement('span');
    reactionSummary.className = 'message-reaction-summary';
    reactionBar.appendChild(reactionSummary);
    bubble.appendChild(reactionBar);
    updateReactionSummary(reactionSummary, data.reactions);

    messagesContainer.appendChild(bubble);
    renderedMessages[key] = bubble;

    let pointerStartX = 0, pointerStartY = 0, longPressTimer = null, didLongPress = false;
    const clearLongPress = () => { if (longPressTimer) clearTimeout(longPressTimer); longPressTimer = null; };
    const showMessageActions = () => openMessageActionPanel(bubble, data, key, isMe);
    bubble.addEventListener('pointerdown', event => {
        if (selectedMessageKeys.size) return;
        if (event.target.closest('button')) return;
        pointerStartX = event.clientX; pointerStartY = event.clientY; didLongPress = false;
        clearLongPress();
        longPressTimer = setTimeout(() => { didLongPress = true; showMessageActions(); }, 520);
    });
    bubble.addEventListener('pointermove', event => {
        if (Math.abs(event.clientX - pointerStartX) > 12 || Math.abs(event.clientY - pointerStartY) > 12) clearLongPress();
    });
    bubble.addEventListener('pointerup', event => {
        clearLongPress();
        if (selectedMessageKeys.size) { toggleMessageSelection(key); return; }
        const dx = event.clientX - pointerStartX, dy = Math.abs(event.clientY - pointerStartY);
        if (!didLongPress && !isMe && dx > 42 && dy < 70) {
            bubble.classList.add('reply-hint'); setReplyTarget(data, key);
            setTimeout(() => bubble.classList.remove('reply-hint'), 350);
        }
    });
    bubble.addEventListener('pointercancel', clearLongPress);
    bubble.addEventListener('contextmenu', event => {
        event.preventDefault();
        if (selectedMessageKeys.size) toggleMessageSelection(key);
        else showMessageActions();
    });

    const ownStatus = bubble.querySelector('.message-status');
    if (ownStatus) updateMessageTick(ownStatus, !!data.isSeen);
    scrollToBottom();
}

// ------------------------------------------------------------------
// Still-photo upload (compressed JPEG / PNG)
// ------------------------------------------------------------------
const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
function handleImageUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    processChatMediaFile(file);
    event.target.value = '';
}
function processChatMediaFile(file) {
    if (file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif') || file.type === 'image/webp') {
        showGlassDialog({ title: 'GIF सपोर्ट बंद है', message: 'केवल सामान्य JPEG या PNG फोटो भेजें।', confirmText: 'ठीक है' });
        return;
    }
    if (!file.type || !file.type.startsWith('image/')) {
        showGlassDialog({ title: 'फाइल सपोर्ट नहीं है', message: 'कृपया सामान्य फोटो चुनें।', confirmText: 'ठीक है' });
        return;
    }
    if (file.size > MAX_CHAT_IMAGE_BYTES) {
        showGlassDialog({ title: 'फाइल बहुत बड़ी है', message: '5 MB तक की फोटो भेजी जा सकती है।', confirmText: 'ठीक है' });
        return;
    }
    if (file.type === 'image/png') {
        readFileAsDataURL(file).then(dataUrl => sendMessage(dataUrl)).catch(() => {
            showGlassDialog({ title: 'फाइल पढ़ी नहीं जा सकी', message: 'कृपया फिर कोशिश करें।', confirmText: 'ठीक है' });
        });
        return;
    }
    compressImage(file).then(dataUrl => sendMessage(dataUrl)).catch(() => {
        readFileAsDataURL(file).then(dataUrl => sendMessage(dataUrl)).catch(() => {
            showGlassDialog({ title: 'फोटो नहीं भेजी गई', message: 'कृपया दूसरी फोटो चुनें।', confirmText: 'ठीक है' });
        });
    });
}
function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('File read failed'));
        reader.readAsDataURL(file);
    });
}
function compressImage(file) {
    return readFileAsDataURL(file).then(source => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = function () {
            try {
                let width = img.naturalWidth || img.width;
                let height = img.naturalHeight || img.height;
                const maxResolution = 1200;
                const scale = Math.min(1, maxResolution / Math.max(width, height));
                width = Math.max(1, Math.round(width * scale));
                height = Math.max(1, Math.round(height * scale));
                const canvas = document.createElement('canvas');
                canvas.width = width; canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) return reject(new Error('Canvas unavailable'));
                ctx.drawImage(img, 0, 0, width, height);
                let quality = 0.82;
                let dataUrl = canvas.toDataURL('image/jpeg', quality);
                while (dataUrl.length > 950000 && quality > 0.25) {
                    quality -= 0.08;
                    dataUrl = canvas.toDataURL('image/jpeg', quality);
                }
                resolve(dataUrl);
            } catch (error) { reject(error); }
        };
        img.onerror = () => reject(new Error('Image decode failed'));
        img.src = source;
    }));
}
