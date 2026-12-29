// LR Flashcards — Background Service Worker
// Handles Supabase Auth (with automatic token refresh), cloud saves, and offline retry queue.

const DEFAULT_SETTINGS = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  accessToken: '',
  refreshToken: '',
  userEmail: '',
  defaultDeck: 'German',
  webAppUrl: ''
};

async function getStorage(keys) {
  return chrome.storage.local.get(keys);
}

async function setStorage(obj) {
  return chrome.storage.local.set(obj);
}

function normalizeUrl(url) {
  return (url || '').trim().replace(/\/+$/, '');
}

async function getSettings() {
  const data = await getStorage(Object.keys(DEFAULT_SETTINGS));
  return { ...DEFAULT_SETTINGS, ...data };
}

async function supabaseAuthRequest(settings, endpoint, body) {
  const url = `${normalizeUrl(settings.supabaseUrl)}${endpoint}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: settings.supabaseAnonKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error_description || json.msg || json.message || `Auth error (${res.status})`);
  }
  return json;
}

async function refreshAccessToken(settings) {
  if (!settings.refreshToken || !settings.supabaseUrl || !settings.supabaseAnonKey) {
    throw new Error('Not signed in');
  }
  const data = await supabaseAuthRequest(settings, '/auth/v1/token?grant_type=refresh_token', {
    refresh_token: settings.refreshToken
  });
  const updated = {
    accessToken: data.access_token || '',
    refreshToken: data.refresh_token || settings.refreshToken,
    userEmail: data.user?.email || settings.userEmail
  };
  await setStorage(updated);
  return { ...settings, ...updated };
}

async function insertCardToSupabase(settings, card) {
  const payload = {
    word: (card.word || '').trim(),
    lemma: (card.lemma || '').trim(),
    translation: (card.translation || '').trim(),
    de_sentence: (card.de_sentence || '').trim(),
    en_sentence: (card.en_sentence || '').trim(),
    pos: (card.pos || '').trim(),
    notes: (card.notes || '').trim(),
    deck: (card.deck || settings.defaultDeck || 'German').trim()
  };

  const makeRequest = async (token) => {
    const res = await fetch(`${normalizeUrl(settings.supabaseUrl)}/rest/v1/cards`, {
      method: 'POST',
      headers: {
        apikey: settings.supabaseAnonKey,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify(payload)
    });
    return res;
  };

  let res = await makeRequest(settings.accessToken);
  if (res.status === 401 && settings.refreshToken) {
    const refreshed = await refreshAccessToken(settings);
    res = await makeRequest(refreshed.accessToken);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `HTTP ${res.status}`);
  }

  const rows = await res.json().catch(() => []);
  return rows[0] || payload;
}

async function pushRecentCard(entry) {
  const { recentCards = [] } = await getStorage(['recentCards']);
  const next = [entry, ...recentCards].slice(0, 25);
  await setStorage({ recentCards: next });
}

async function handleSaveCard(rawCard) {
  const settings = await getSettings();
  const card = {
    ...rawCard,
    deck: (rawCard.deck || settings.defaultDeck || 'German').trim(),
    saved_at: new Date().toISOString()
  };

  const canSync =
    Boolean(normalizeUrl(settings.supabaseUrl)) &&
    Boolean(settings.supabaseAnonKey) &&
    Boolean(settings.accessToken || settings.refreshToken);

  if (canSync) {
    try {
      const saved = await insertCardToSupabase(settings, card);
      await pushRecentCard({ ...card, id: saved.id || undefined, synced: true });
      return { ok: true, synced: true, card: saved };
    } catch (err) {
      const { pendingQueue = [] } = await getStorage(['pendingQueue']);
      const localId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const queued = { ...card, localId, lastError: String(err.message || err) };
      await setStorage({ pendingQueue: [queued, ...pendingQueue] });
      await pushRecentCard({ ...card, localId, synced: false });
      return {
        ok: true,
        synced: false,
        queued: true,
        error: String(err.message || err)
      };
    }
  }

  // Not configured/signed in yet -> queue locally so nothing is lost
  const { pendingQueue = [] } = await getStorage(['pendingQueue']);
  const localId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  await setStorage({ pendingQueue: [{ ...card, localId }, ...pendingQueue] });
  await pushRecentCard({ ...card, localId, synced: false });
  return {
    ok: true,
    synced: false,
    queued: true,
    error: 'Cloud not connected yet — saved locally in queue'
  };
}

async function handleSyncQueue() {
  let settings = await getSettings();
  if (!normalizeUrl(settings.supabaseUrl) || !settings.supabaseAnonKey || !(settings.accessToken || settings.refreshToken)) {
    return { ok: false, error: 'Please configure Supabase and sign in first.' };
  }

  const { pendingQueue = [], recentCards = [] } = await getStorage(['pendingQueue', 'recentCards']);
  if (pendingQueue.length === 0) {
    return { ok: true, syncedCount: 0, remaining: 0 };
  }

  const remaining = [];
  const syncedLocalIds = new Set();
  let syncedCount = 0;

  for (const item of [...pendingQueue].reverse()) {
    try {
      await insertCardToSupabase(settings, item);
      syncedCount += 1;
      if (item.localId) syncedLocalIds.add(item.localId);
    } catch (err) {
      remaining.unshift({ ...item, lastError: String(err.message || err) });
    }
  }

  const updatedRecent = recentCards.map((c) =>
    c.localId && syncedLocalIds.has(c.localId) ? { ...c, synced: true } : c
  );

  await setStorage({ pendingQueue: remaining, recentCards: updatedRecent });
  return {
    ok: true,
    syncedCount,
    remaining: remaining.length
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'SAVE_CARD': {
          sendResponse(await handleSaveCard(message.card || {}));
          break;
        }
        case 'SYNC_QUEUE': {
          sendResponse(await handleSyncQueue());
          break;
        }
        case 'GET_STATE': {
          const settings = await getSettings();
          const { pendingQueue = [], recentCards = [] } = await getStorage(['pendingQueue', 'recentCards']);
          sendResponse({
            ok: true,
            settings: {
              supabaseUrl: settings.supabaseUrl,
              supabaseAnonKey: settings.supabaseAnonKey,
              userEmail: settings.userEmail,
              defaultDeck: settings.defaultDeck,
              webAppUrl: settings.webAppUrl,
              isSignedIn: Boolean(settings.accessToken || settings.refreshToken)
            },
            pendingCount: pendingQueue.length,
            recentCards
          });
          break;
        }
        case 'SAVE_SETTINGS': {
          const current = await getSettings();
          await setStorage({
            supabaseUrl: normalizeUrl(message.supabaseUrl ?? current.supabaseUrl),
            supabaseAnonKey: (message.supabaseAnonKey ?? current.supabaseAnonKey).trim(),
            defaultDeck: (message.defaultDeck ?? current.defaultDeck).trim() || 'German',
            webAppUrl: (message.webAppUrl ?? current.webAppUrl).trim()
          });
          sendResponse({ ok: true });
          break;
        }
        case 'SIGN_IN': {
          const supabaseUrl = normalizeUrl(message.supabaseUrl);
          const supabaseAnonKey = (message.supabaseAnonKey || '').trim();
          const email = (message.email || '').trim();
          const password = message.password || '';
          if (!supabaseUrl || !supabaseAnonKey || !email || !password) {
            throw new Error('Supabase URL, anon key, email, and password are required.');
          }
          const data = await supabaseAuthRequest(
            { supabaseUrl, supabaseAnonKey },
            '/auth/v1/token?grant_type=password',
            { email, password }
          );
          await setStorage({
            supabaseUrl,
            supabaseAnonKey,
            accessToken: data.access_token || '',
            refreshToken: data.refresh_token || '',
            userEmail: data.user?.email || email
          });
          sendResponse({ ok: true, userEmail: data.user?.email || email });
          break;
        }
        case 'SIGN_OUT': {
          await setStorage({ accessToken: '', refreshToken: '', userEmail: '' });
          sendResponse({ ok: true });
          break;
        }
        case 'CLEAR_RECENT': {
          await setStorage({ recentCards: [] });
          sendResponse({ ok: true });
          break;
        }
        case 'REMOVE_RECENT': {
          const { recentCards = [], pendingQueue = [] } = await getStorage(['recentCards', 'pendingQueue']);
          const targetIdx = message.index;
          const removed = recentCards[targetIdx];
          const nextRecent = recentCards.filter((_, i) => i !== targetIdx);
          const nextQueue = removed?.localId
            ? pendingQueue.filter((q) => q.localId !== removed.localId)
            : pendingQueue;
          await setStorage({ recentCards: nextRecent, pendingQueue: nextQueue });
          sendResponse({ ok: true, pendingCount: nextQueue.length, recentCards: nextRecent });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err.message || err) });
    }
  })();
  return true;
});
