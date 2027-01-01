// LR Flashcards — Extension Popup Script

let state = {
  settings: {},
  pendingCount: 0,
  recentCards: []
};

const statusPill = document.getElementById('status-pill');
const syncBtn = document.getElementById('sync-btn');
const exportBtn = document.getElementById('export-btn');
const openAppBtn = document.getElementById('open-app-btn');
const recentList = document.getElementById('recent-list');
const emptyState = document.getElementById('empty-state');

const supabaseUrlInput = document.getElementById('supabase-url');
const supabaseKeyInput = document.getElementById('supabase-key');
const defaultDeckInput = document.getElementById('default-deck');
const webAppUrlInput = document.getElementById('webapp-url');
const geminiKeyInput = document.getElementById('gemini-key');
const authEmailInput = document.getElementById('auth-email');
const authPasswordInput = document.getElementById('auth-password');
const authSignedOut = document.getElementById('auth-signed-out');
const authSignedIn = document.getElementById('auth-signed-in');
const userEmailEl = document.getElementById('user-email');
const settingsMsg = document.getElementById('settings-msg');

function showMsg(text, isError = false) {
  settingsMsg.hidden = false;
  settingsMsg.textContent = text;
  settingsMsg.className = `msg ${isError ? 'err' : ''}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render() {
  const { settings, pendingCount, recentCards } = state;

  if (settings.isSignedIn) {
    statusPill.textContent = pendingCount > 0 ? `${pendingCount} queued` : 'Cloud synced';
    statusPill.className = `pill ${pendingCount > 0 ? 'pill-warn' : 'pill-ok'}`;
  } else {
    statusPill.textContent = pendingCount > 0 ? `Offline (${pendingCount})` : 'Not connected';
    statusPill.className = 'pill pill-muted';
  }

  syncBtn.hidden = pendingCount === 0;
  syncBtn.textContent = `Sync queue (${pendingCount})`;

  openAppBtn.hidden = !settings.webAppUrl;

  supabaseUrlInput.value = settings.supabaseUrl || '';
  supabaseKeyInput.value = settings.supabaseAnonKey || '';
  defaultDeckInput.value = settings.defaultDeck || 'German';
  webAppUrlInput.value = settings.webAppUrl || '';
  geminiKeyInput.value = settings.geminiApiKey || '';

  authSignedIn.hidden = !settings.isSignedIn;
  authSignedOut.hidden = settings.isSignedIn;
  userEmailEl.textContent = settings.userEmail || '';

  recentList.innerHTML = '';
  emptyState.hidden = recentCards.length > 0;

  recentCards.forEach((card, idx) => {
    const el = document.createElement('div');
    el.className = 'card-item';
    const title = card.lemma && card.lemma !== card.word ? `${card.lemma} (${card.word})` : card.word;
    el.innerHTML = `
      <div class="card-top">
        <span class="card-word">${escapeHtml(title)}</span>
        <div style="display:flex;align-items:center;gap:4px;">
          <span class="card-status ${card.synced ? 'synced' : 'queued'}">${card.synced ? 'Synced' : 'Queued'}</span>
          <button type="button" class="del-btn" data-idx="${idx}" title="Remove from list">&times;</button>
        </div>
      </div>
      <div class="card-trans">${escapeHtml(card.translation)}</div>
      ${card.de_sentence ? `<div class="card-sent">${escapeHtml(card.de_sentence)}</div>` : ''}
    `;
    recentList.appendChild(el);
  });

  recentList.querySelectorAll('.del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const index = Number(btn.dataset.idx);
      chrome.runtime.sendMessage({ type: 'REMOVE_RECENT', index }, (resp) => {
        if (resp?.ok) {
          state.recentCards = resp.recentCards;
          state.pendingCount = resp.pendingCount;
          render();
        }
      });
    });
  });
}

function loadState() {
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, (resp) => {
    if (resp?.ok) {
      state = resp;
      render();
    }
  });
}

// Tabs
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
  });
});

// Sync queue
syncBtn.addEventListener('click', () => {
  syncBtn.disabled = true;
  syncBtn.textContent = 'Syncing...';
  chrome.runtime.sendMessage({ type: 'SYNC_QUEUE' }, (resp) => {
    syncBtn.disabled = false;
    loadState();
    if (!resp?.ok) {
      alert(resp?.error || 'Sync failed');
    }
  });
});

// Export TSV (Anki compatible)
exportBtn.addEventListener('click', () => {
  if (state.recentCards.length === 0) return;
  const clean = (s) => String(s || '').replace(/\t/g, ' ').replace(/\r?\n/g, ' ').trim();
  const lines = state.recentCards.map((c) =>
    [clean(c.lemma || c.word), clean(c.translation), clean(c.de_sentence), clean(c.en_sentence), clean(c.pos)].join('\t')
  );
  const blob = new Blob([lines.join('\n')], { type: 'text/tab-separated-values;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lr-flashcards-${new Date().toISOString().slice(0, 10)}.tsv`;
  a.click();
  URL.revokeObjectURL(url);
});

// Open web app
openAppBtn.addEventListener('click', () => {
  if (state.settings.webAppUrl) {
    chrome.tabs.create({ url: state.settings.webAppUrl });
  }
});

// Save settings
document.getElementById('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  chrome.runtime.sendMessage(
    {
      type: 'SAVE_SETTINGS',
      supabaseUrl: supabaseUrlInput.value,
      supabaseAnonKey: supabaseKeyInput.value,
      defaultDeck: defaultDeckInput.value,
      webAppUrl: webAppUrlInput.value,
      geminiApiKey: geminiKeyInput.value
    },
    (resp) => {
      if (resp?.ok) {
        showMsg('Settings saved.');
        loadState();
      } else {
        showMsg(resp?.error || 'Failed to save settings', true);
      }
    }
  );
});

// Sign in
document.getElementById('signin-form').addEventListener('submit', (e) => {
  e.preventDefault();
  showMsg('Signing in...');
  chrome.runtime.sendMessage(
    {
      type: 'SIGN_IN',
      supabaseUrl: supabaseUrlInput.value,
      supabaseAnonKey: supabaseKeyInput.value,
      email: authEmailInput.value,
      password: authPasswordInput.value
    },
    (resp) => {
      if (resp?.ok) {
        authPasswordInput.value = '';
        showMsg(`Signed in as ${resp.userEmail}`);
        loadState();
      } else {
        showMsg(resp?.error || 'Sign-in failed', true);
      }
    }
  );
});

// Sign out
document.getElementById('signout-btn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'SIGN_OUT' }, () => {
    showMsg('Signed out.');
    loadState();
  });
});

loadState();
