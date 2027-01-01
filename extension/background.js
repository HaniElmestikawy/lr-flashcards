// LR Flashcards — Background Service Worker
// Handles Supabase Auth (with automatic token refresh), cloud saves, and offline retry queue.

const DEFAULT_SETTINGS = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  accessToken: '',
  refreshToken: '',
  userEmail: '',
  defaultDeck: 'German',
  webAppUrl: '',
  geminiApiKey: ''
};

const MENU_LOOKUP_ID = 'lrf-lookup-selection';
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];

function ensureContextMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_LOOKUP_ID,
      title: 'Look up & save "%s" to LR Flashcards',
      contexts: ['selection']
    });
  });
}

chrome.runtime.onInstalled.addListener(ensureContextMenu);
chrome.runtime.onStartup.addListener(ensureContextMenu);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_LOOKUP_ID || !tab?.id) return;
  const word = (info.selectionText || '').trim();
  if (!word) return;

  try {
    // Grab surrounding sentence from the page selection (runs only on user click via activeTab)
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (selected) => {
        const clean = (s) => (s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        const needle = clean(selected).toLowerCase();
        const sel = window.getSelection();
        let sentence = '';
        if (sel && sel.rangeCount > 0 && needle) {
          let node = sel.anchorNode;
          if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;

          // Walk up until we find a block container that actually includes the selected word
          let block = node;
          for (let depth = 0; depth < 6 && block && block !== document.body; depth += 1) {
            const isInline = ['SPAN', 'A', 'EM', 'STRONG', 'B', 'I', 'MARK', 'SMALL'].includes(block.tagName);
            const text = clean(block.innerText || block.textContent || '');
            if (!isInline && text.length >= needle.length + 8 && text.toLowerCase().includes(needle)) {
              break;
            }
            block = block.parentElement;
          }

          const blockText = clean(block?.innerText || block?.textContent || '');
          if (blockText && blockText.toLowerCase().includes(needle)) {
            const parts = blockText.split(/(?<=[.!?])\s+/);
            const match = parts.find((p) => p.toLowerCase().includes(needle));
            if (match) {
              sentence = match;
            } else if (blockText.length <= 260) {
              sentence = blockText;
            } else {
              const idx = blockText.toLowerCase().indexOf(needle);
              const start = Math.max(0, idx - 80);
              const end = Math.min(blockText.length, idx + needle.length + 120);
              sentence = blockText.slice(start, end).trim();
            }
            // Strip obvious trailing UI button text if it got glued on
            sentence = sentence.replace(/\s*(Weiterlesen|Mehr anzeigen|Read more)\.?$/i, '').trim();
            if (sentence.toLowerCase() === needle) sentence = '';
          }
        }
        window.__LRF_LOOKUP_PAYLOAD__ = { word: clean(selected), de_sentence: sentence };
      },
      args: [word]
    });

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['lookup_modal.js']
    });
    void res;
  } catch (err) {
    console.warn('LR Flashcards lookup inject failed:', err);
  }
});

async function lookupWithGemini(apiKey, word, deSentence) {
  const prompt = [
    'You are a German-to-English dictionary assistant for flashcards.',
    `Target German word/phrase: "${word}"`,
    deSentence
      ? `Context sentence: "${deSentence}"`
      : 'No context sentence was provided — create one short, natural German example sentence using the target word and translate it.',
    'Return ONLY valid JSON with these exact string keys:',
    '{"lemma":"base form with article for nouns (e.g. das Ziel) or sich/zu if relevant","translation":"concise natural English meaning for this context (1-4 words or short comma list)","pos":"noun | verb | adj. | adv. | prep. | phrase | other","de_sentence":"the provided context sentence verbatim, or your short natural German example sentence if none was provided","en_sentence":"natural English translation of de_sentence","notes":"short German grammar pattern if helpful (e.g. sich als etw. (Nom.) erweisen) or empty string"}'
  ].filter(Boolean).join('\n');

  let lastErr = null;
  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json'
          }
        })
      });
    } catch (fetchErr) {
      clearTimeout(timeoutId);
      lastErr = new Error(`${model}: ${fetchErr.name === 'AbortError' ? 'timed out (8s)' : fetchErr.message}`);
      continue;
    }
    clearTimeout(timeoutId);

    if (res.ok) {
      const json = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      return {
        lemma: String(parsed.lemma || '').trim(),
        translation: String(parsed.translation || '').trim(),
        pos: String(parsed.pos || '').trim(),
        de_sentence: String(parsed.de_sentence || '').trim(),
        en_sentence: String(parsed.en_sentence || '').trim(),
        notes: String(parsed.notes || '').trim(),
        model
      };
    }

    const errJson = await res.json().catch(() => null);
    const errMsg = errJson?.error?.message || `HTTP ${res.status}`;
    lastErr = new Error(`${model}: ${errMsg}`);
    // Retry next model on 404 (retired/missing), 429 (rate limit), or 500/503 (high demand)
    if (res.status !== 404 && res.status !== 429 && res.status !== 500 && res.status !== 503) {
      throw lastErr;
    }
  }
  throw lastErr || new Error('Gemini request failed');
}

async function lookupFallbackMyMemoryAndWiktionary(word, deSentence) {
  const result = { lemma: '', translation: '', pos: '', en_sentence: '', notes: '' };
  const sources = [];

  // 1. MyMemory (official free API, no key) for word + optional sentence
  try {
    const wRes = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=de|en`
    );
    if (wRes.ok) {
      const wJson = await wRes.json();
      const t = wJson?.responseData?.translatedText;
      if (t && t.toLowerCase() !== word.toLowerCase()) {
        result.translation = String(t).trim();
        sources.push('MyMemory');
      }
    }
  } catch { /* ignore */ }

  if (deSentence) {
    try {
      const sRes = await fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(deSentence.slice(0, 450))}&langpair=de|en`
      );
      if (sRes.ok) {
        const sJson = await sRes.json();
        const st = sJson?.responseData?.translatedText;
        if (st) result.en_sentence = String(st).trim();
      }
    } catch { /* ignore */ }
  }

  // 2. Wiktionary REST API (free, no key) for German part of speech / definition snippet
  try {
    const wikiRes = await fetch(
      `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`
    );
    if (wikiRes.ok) {
      const wikiJson = await wikiRes.json();
      const deEntries = wikiJson?.de;
      if (Array.isArray(deEntries) && deEntries.length > 0) {
        const first = deEntries[0];
        if (first.partOfSpeech && !result.pos) {
          result.pos = String(first.partOfSpeech).toLowerCase().trim();
        }
        const defHtml = first.definitions?.[0]?.definition || '';
        const defText = defHtml.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        if (defText) {
          if (!result.translation) result.translation = defText.slice(0, 120);
          else result.notes = defText.slice(0, 160);
          sources.push('Wiktionary');
        }
      }
    }
  } catch { /* ignore */ }

  return { data: result, provider: sources.length ? sources.join(' + ') : 'manual' };
}

async function handleLookupWord(word, deSentence) {
  const settings = await getSettings();
  if (settings.geminiApiKey) {
    try {
      const data = await lookupWithGemini(settings.geminiApiKey, word, deSentence);
      return { ok: true, provider: 'gemini', data };
    } catch (err) {
      // Automatically fall back to MyMemory + Wiktionary if Gemini fails or rate-limits
      const fb = await lookupFallbackMyMemoryAndWiktionary(word, deSentence);
      return {
        ok: true,
        provider: `${fb.provider} (Gemini fallback)`,
        geminiError: String(err?.message || err),
        data: fb.data
      };
    }
  }

  const fb = await lookupFallbackMyMemoryAndWiktionary(word, deSentence);
  return { ok: true, provider: fb.provider, data: fb.data };
}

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
        case 'LOOKUP_WORD': {
          sendResponse(await handleLookupWord(message.word || '', message.de_sentence || ''));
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
              geminiApiKey: settings.geminiApiKey,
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
            webAppUrl: (message.webAppUrl ?? current.webAppUrl).trim(),
            geminiApiKey: (message.geminiApiKey ?? current.geminiApiKey).trim()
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
