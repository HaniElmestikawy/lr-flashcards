// LR Flashcards — Mobile-First Flashcard Web App (PWA)
// Public read-only mode works with zero login for viewing & practicing cards.
// Signing in unlocks adding, editing, deleting, and saving SM-2 review progress to Supabase.

const DEFAULT_SUPABASE_URL = 'https://sejnnrrztbtltjncrknl.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_EHWomsv25EmiRo6ljQMHkA_GHIod-89';

const USERNAME_ALIASES = {
  hani: 'hani@cards.local',
  assunta: 'assunta@cards.local'
};

function resolveLoginEmail(raw) {
  const value = (raw || '').trim().toLowerCase();
  return USERNAME_ALIASES[value] || value;
}

const STORAGE_KEY = 'lrf_session_v1';
const THEME_KEY = 'lrf_theme_v1';
const MODE_KEY = 'lrf_study_mode_v1';
const FORMAT_KEY = 'lrf_study_format_v1';

let session = loadSession();
let allCards = [];
let allReviews = [];
let reviewsAvailable = true;
let studyQueue = [];
let currentCard = null;
let isFlipped = false;
let practiceAllMode = false;
let studyMode = localStorage.getItem(MODE_KEY) === 'en-de' ? 'en-de' : 'de-en';
let studyFormat = localStorage.getItem(FORMAT_KEY) === 'quiz' ? 'quiz' : 'flip';
let quizDeck = [];
let quizIndex = 0;
let quizCorrect = 0;
let quizAnswered = false;

const el = (id) => document.getElementById(id);

function loadSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      supabaseUrl: saved.supabaseUrl || DEFAULT_SUPABASE_URL,
      supabaseAnonKey: saved.supabaseAnonKey || DEFAULT_SUPABASE_KEY,
      accessToken: saved.accessToken || '',
      refreshToken: saved.refreshToken || '',
      userEmail: saved.userEmail || ''
    };
  } catch {
    return {
      supabaseUrl: DEFAULT_SUPABASE_URL,
      supabaseAnonKey: DEFAULT_SUPABASE_KEY,
      accessToken: '',
      refreshToken: '',
      userEmail: ''
    };
  }
}

function saveSession(next) {
  session = { ...session, ...next };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

function clearAuth() {
  saveSession({ accessToken: '', refreshToken: '', userEmail: '' });
}

function isSignedIn() {
  return Boolean(session.accessToken || session.refreshToken);
}

function normalizeUrl(url) {
  return (url || '').trim().replace(/\/+$/, '');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightWord(sentence, word) {
  const safeSentence = escapeHtml(sentence || '');
  if (!word) return safeSentence;
  const target = escapeHtml(word.trim());
  if (!target) return safeSentence;
  const re = new RegExp(`(${escapeRegExp(target)})`, 'i');
  return safeSentence.replace(re, '<mark>$1</mark>');
}

let toastTimer = null;
function toast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- Supabase REST helpers ----------
async function authRequest(url, anonKey, endpoint, body) {
  const res = await fetch(`${normalizeUrl(url)}${endpoint}`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error_description || json.msg || json.message || `Auth error (${res.status})`);
  }
  return json;
}

async function refreshToken() {
  if (!session.refreshToken) throw new Error('Session expired');
  const data = await authRequest(
    session.supabaseUrl,
    session.supabaseAnonKey,
    '/auth/v1/token?grant_type=refresh_token',
    { refresh_token: session.refreshToken }
  );
  saveSession({
    accessToken: data.access_token,
    refreshToken: data.refresh_token || session.refreshToken,
    userEmail: data.user?.email || session.userEmail
  });
}

async function apiFetch(path, options = {}, requireAuth = false) {
  if (requireAuth && !isSignedIn()) {
    openAuthModal();
    throw new Error('Sign in required for changes');
  }

  const buildHeaders = () => {
    const headers = {
      apikey: session.supabaseAnonKey,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };
    if (session.accessToken) {
      headers.Authorization = `Bearer ${session.accessToken}`;
    }
    return headers;
  };

  let res = await fetch(`${normalizeUrl(session.supabaseUrl)}${path}`, {
    ...options,
    headers: buildHeaders()
  });

  if (res.status === 401 && session.refreshToken) {
    await refreshToken();
    res = await fetch(`${normalizeUrl(session.supabaseUrl)}${path}`, {
      ...options,
      headers: buildHeaders()
    });
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `HTTP ${res.status}`);
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

// ---------- SM-2 spaced repetition ----------
function computeSm2(card, grade) {
  let reps = card.reps || 0;
  let interval = card.interval_days || 0;
  let ef = typeof card.ease_factor === 'number' ? card.ease_factor : 2.5;
  let lapses = card.lapses || 0;
  let dueMs;

  if (grade === 1) {
    reps = 0;
    lapses += 1;
    interval = 0;
    ef = Math.max(1.3, ef - 0.2);
    dueMs = Date.now() + 10 * 60 * 1000;
  } else {
    if (reps === 0) {
      interval = grade === 2 ? 1 : grade === 3 ? 1 : 4;
    } else if (reps === 1) {
      interval = grade === 2 ? 2 : grade === 3 ? 6 : 10;
    } else {
      const mult = grade === 2 ? 1.2 : grade === 3 ? ef : ef * 1.3;
      interval = Math.max(1, Math.round(interval * mult));
    }
    reps += 1;
    if (grade === 2) ef = Math.max(1.3, ef - 0.15);
    if (grade === 4) ef = Math.min(3.5, ef + 0.15);
    dueMs = Date.now() + interval * 24 * 60 * 60 * 1000;
  }

  return {
    reps,
    lapses,
    interval_days: interval,
    ease_factor: Number(ef.toFixed(2)),
    due_at: new Date(dueMs).toISOString()
  };
}

function formatIntervalLabel(card, grade) {
  if (grade === 1) return '<10m';
  const next = computeSm2(card, grade);
  const d = next.interval_days;
  if (d >= 30) return `${Math.round(d / 30)}mo`;
  return `${d}d`;
}

// ---------- Data loading ----------
async function fetchCards() {
  try {
    allCards = (await apiFetch('/rest/v1/cards?select=*&order=created_at.desc')) || [];
    updateDeckFilter();
    rebuildStudyQueue();
    renderAuthUI();
    renderStudy();
    renderCardsList();
    renderStats();
  } catch (err) {
    toast(`Could not load cards: ${err.message}`);
  }
  await fetchReviews();
}

async function fetchReviews() {
  if (!isSignedIn()) {
    allReviews = [];
    reviewsAvailable = true;
    renderStats();
    return;
  }
  try {
    const sinceIso = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    allReviews =
      (await apiFetch(
        `/rest/v1/reviews?select=card_id,user_email,grade,reviewed_at&reviewed_at=gte.${encodeURIComponent(sinceIso)}&order=reviewed_at.desc`,
        {},
        true
      )) || [];
    reviewsAvailable = true;
  } catch {
    // Graceful fallback if public.reviews table hasn't been created yet
    reviewsAvailable = false;
    allReviews = [];
  }
  renderStats();
}

function getSelectedDeck() {
  return el('deck-filter').value;
}

function getFilteredCards() {
  const deck = getSelectedDeck();
  return deck ? allCards.filter((c) => c.deck === deck) : allCards;
}

function updateDeckFilter() {
  const select = el('deck-filter');
  const prev = select.value;
  const decks = [...new Set(allCards.map((c) => c.deck).filter(Boolean))].sort();
  select.innerHTML =
    `<option value="">All decks</option>` +
    decks.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');
  if (decks.includes(prev)) select.value = prev;
}

function rebuildStudyQueue() {
  const now = Date.now();
  const scoped = getFilteredCards();
  const due = scoped.filter((c) => new Date(c.due_at || 0).getTime() <= now);
  studyQueue = (practiceAllMode ? [...scoped] : due).sort(
    (a, b) => new Date(a.due_at || 0).getTime() - new Date(b.due_at || 0).getTime()
  );
  currentCard = studyQueue[0] || null;
  isFlipped = false;
}

// ---------- Auth UI ----------
function renderAuthUI() {
  const signedIn = isSignedIn();
  el('stat-mode').hidden = signedIn;
  el('settings-auth-title').textContent = signedIn ? 'Signed in' : 'Read-only mode';
  el('settings-email').textContent = signedIn
    ? session.userEmail || 'Connected'
    : 'Viewing & practicing works without login. Sign in to edit or save review progress.';
  el('open-login-btn').hidden = signedIn;
  el('signout-btn').hidden = !signedIn;
  el('settings-url').textContent = session.supabaseUrl || '';
}

function openAuthModal() {
  el('auth-error').hidden = true;
  el('auth-modal').hidden = false;
  setTimeout(() => el('cfg-email').focus(), 0);
}

function closeAuthModal() {
  el('auth-modal').hidden = true;
}

// ---------- Rendering ----------
function renderStudy() {
  const scoped = getFilteredCards();
  const now = Date.now();
  const dueCount = scoped.filter((c) => new Date(c.due_at || 0).getTime() <= now).length;

  el('stat-due').textContent = `${dueCount} due`;
  el('stat-total').textContent = `${scoped.length} total`;
  const badge = el('nav-due-badge');
  badge.textContent = dueCount > 99 ? '99+' : String(dueCount);
  badge.hidden = dueCount === 0;

  if (studyFormat === 'quiz') {
    el('flashcard-area').hidden = true;
    el('study-empty').hidden = true;
    el('quiz-area').hidden = false;
    if (quizDeck.length === 0) startQuizRound();
    else renderQuizQuestion();
    return;
  }

  el('quiz-area').hidden = true;

  if (!currentCard) {
    el('flashcard-area').hidden = true;
    el('study-empty').hidden = false;
    el('practice-all-btn').hidden = scoped.length === 0;
    el('study-empty-msg').textContent =
      scoped.length === 0
        ? 'No cards found yet. Save words from Language Reactor to get started.'
        : 'All due cards are reviewed. Great job!';
    return;
  }

  el('study-empty').hidden = true;
  el('flashcard-area').hidden = false;
  el('flashcard').classList.toggle('flipped', isFlipped);
  el('rate-bar').hidden = !isFlipped;
  el('show-answer-btn').hidden = isFlipped;

  const displayWord = currentCard.lemma || currentCard.word;
  const showSurface =
    currentCard.lemma &&
    currentCard.word &&
    currentCard.lemma.toLowerCase() !== currentCard.word.toLowerCase();

  el('fc-deck').textContent = currentCard.deck || 'German';
  el('fc-pos').textContent = currentCard.pos || '';
  el('fc-pos').hidden = !currentCard.pos;

  if (studyMode === 'en-de') {
    // Reverse mode: English on front, German on back
    el('fc-lemma').textContent = currentCard.translation || '';
    el('fc-surface').hidden = true;
    el('fc-de').textContent = currentCard.en_sentence || '';

    el('fc-back-word').textContent = currentCard.translation || '';
    el('fc-translation').textContent = displayWord;
    const deHighlighted = highlightWord(currentCard.de_sentence, currentCard.word);
    const surfaceLine = showSurface ? `<div class="fc-surface" style="margin-bottom:8px;">in sentence: "${escapeHtml(currentCard.word)}"</div>` : '';
    el('fc-en').innerHTML = surfaceLine + deHighlighted;
  } else {
    // Default mode: German on front, English on back
    el('fc-lemma').textContent = displayWord;
    el('fc-surface').textContent = showSurface ? `in sentence: "${currentCard.word}"` : '';
    el('fc-surface').hidden = !showSurface;
    el('fc-de').innerHTML = highlightWord(currentCard.de_sentence, currentCard.word);

    el('fc-back-word').textContent = displayWord;
    el('fc-translation').textContent = currentCard.translation;
    el('fc-en').textContent = currentCard.en_sentence || '';
  }

  el('fc-notes').textContent = currentCard.notes || '';
  el('fc-notes').hidden = !currentCard.notes;

  [1, 2, 3, 4].forEach((g) => {
    el(`int-${g}`).textContent = formatIntervalLabel(currentCard, g);
  });
}

function flipCard() {
  if (!currentCard) return;
  isFlipped = !isFlipped;
  el('flashcard').classList.toggle('flipped', isFlipped);
  el('rate-bar').hidden = !isFlipped;
  el('show-answer-btn').hidden = isFlipped;
}

async function gradeCurrentCard(grade) {
  if (!currentCard) return;
  const card = currentCard;
  const updates = computeSm2(card, grade);

  // Optimistic local progression (works even in read-only practice mode)
  Object.assign(card, updates);
  practiceAllMode = false;
  studyQueue.shift();
  if (grade === 1) {
    studyQueue.splice(Math.min(2, studyQueue.length), 0, card);
  }
  currentCard = studyQueue[0] || null;
  isFlipped = false;
  renderStudy();
  renderCardsList();

  if (!isSignedIn()) return;

  try {
    await apiFetch(
      `/rest/v1/cards?id=eq.${encodeURIComponent(card.id)}`,
      { method: 'PATCH', body: JSON.stringify(updates) },
      true
    );
    // Log review for per-user daily/weekly stats (best-effort)
    const revRow = {
      card_id: card.id,
      user_email: (session.userEmail || '').toLowerCase(),
      grade
    };
    apiFetch('/rest/v1/reviews', { method: 'POST', body: JSON.stringify(revRow) }, true)
      .then(() => {
        allReviews.unshift({ ...revRow, reviewed_at: new Date().toISOString() });
        reviewsAvailable = true;
        renderStats();
      })
      .catch(() => {});
  } catch (err) {
    toast(`Could not save review: ${err.message}`);
  }
}

function formatDueRelative(iso) {
  const diffMs = new Date(iso || 0).getTime() - Date.now();
  if (diffMs <= 0) return 'Due';
  const hrs = diffMs / 3600000;
  if (hrs < 24) return `${Math.max(1, Math.round(hrs))}h`;
  return `${Math.round(hrs / 24)}d`;
}

function renderCardsList() {
  const q = (el('search-input').value || '').trim().toLowerCase();
  const list = getFilteredCards().filter((c) => {
    if (!q) return true;
    return [c.word, c.lemma, c.translation, c.de_sentence, c.en_sentence, c.pos].some((v) =>
      String(v || '').toLowerCase().includes(q)
    );
  });

  el('cards-count').textContent = `${list.length} card${list.length === 1 ? '' : 's'}`;
  const container = el('cards-list');
  container.innerHTML = list
    .map((c) => {
      const title = c.lemma && c.lemma !== c.word ? `${c.lemma} (${c.word})` : c.word;
      return `
        <div class="list-card" data-id="${escapeHtml(c.id)}">
          <div class="list-card-top">
            <span class="list-word">${escapeHtml(title)}</span>
            <span class="list-due">${escapeHtml(formatDueRelative(c.due_at))}</span>
          </div>
          <div class="list-trans">${escapeHtml(c.translation)}</div>
          ${c.de_sentence ? `<div class="list-sent">${escapeHtml(c.de_sentence)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.list-card').forEach((item) => {
    item.addEventListener('click', () => {
      const card = allCards.find((c) => c.id === item.dataset.id);
      if (card) openCardModal(card);
    });
  });
}

// ---------- Quiz mode ----------
function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getCardAnswerText(card) {
  return studyMode === 'en-de'
    ? (card.lemma || card.word || '').trim()
    : (card.translation || '').trim();
}

function startQuizRound() {
  const pool = getFilteredCards().filter((c) => (c.lemma || c.word) && c.translation);
  quizIndex = 0;
  quizCorrect = 0;
  quizAnswered = false;

  if (pool.length < 4) {
    quizDeck = [];
    el('quiz-too-few').hidden = false;
    el('quiz-summary').hidden = true;
    el('quiz-card-wrap').hidden = true;
    return;
  }

  const roundSize = Math.min(10, pool.length);
  quizDeck = shuffle(pool).slice(0, roundSize);
  el('quiz-too-few').hidden = true;
  el('quiz-summary').hidden = true;
  el('quiz-card-wrap').hidden = false;
  renderQuizQuestion();
}

function normalizePos(pos) {
  const p = (pos || '').trim().toLowerCase().replace(/\./g, '');
  if (!p) return '';
  if (p.startsWith('n') && (p === 'n' || p.startsWith('noun') || p.startsWith('nomen') || p.startsWith('subst'))) return 'noun';
  if (p.startsWith('v') && (p === 'v' || p.startsWith('verb'))) return 'verb';
  if (p.startsWith('adj')) return 'adj';
  if (p.startsWith('adv')) return 'adv';
  if (p.startsWith('prep') || p.startsWith('präp')) return 'prep';
  if (p.startsWith('conj') || p.startsWith('konj')) return 'conj';
  if (p.startsWith('pron')) return 'pron';
  if (p.startsWith('phr') || p.startsWith('expr') || p.startsWith('idiom')) return 'phrase';
  return p.split(/[,\s/]+/)[0];
}

function renderQuizQuestion() {
  const pool = getFilteredCards().filter((c) => (c.lemma || c.word) && c.translation);
  if (pool.length < 4) {
    el('quiz-too-few').hidden = false;
    el('quiz-summary').hidden = true;
    el('quiz-card-wrap').hidden = true;
    return;
  }

  if (quizIndex >= quizDeck.length) {
    el('quiz-too-few').hidden = true;
    el('quiz-card-wrap').hidden = true;
    el('quiz-summary').hidden = false;
    const pct = Math.round((quizCorrect / Math.max(1, quizDeck.length)) * 100);
    el('quiz-summary-title').textContent = pct >= 80 ? 'Great job!' : pct >= 50 ? 'Nice practice!' : 'Keep going!';
    el('quiz-summary-score').textContent = `You scored ${quizCorrect} / ${quizDeck.length} (${pct}%)`;
    return;
  }

  const card = quizDeck[quizIndex];
  quizAnswered = false;

  el('quiz-too-few').hidden = true;
  el('quiz-summary').hidden = true;
  el('quiz-card-wrap').hidden = false;

  el('quiz-progress-text').textContent = `${quizIndex + 1} / ${quizDeck.length}`;
  el('quiz-score-text').textContent = `${quizCorrect} correct`;
  el('quiz-progress-fill').style.width = `${(quizIndex / quizDeck.length) * 100}%`;

  const displayWord = card.lemma || card.word;
  const showSurface = card.lemma && card.word && card.lemma.toLowerCase() !== card.word.toLowerCase();

  el('qz-deck').textContent = card.deck || 'German';
  el('qz-pos').textContent = card.pos || '';
  el('qz-pos').hidden = !card.pos;

  if (studyMode === 'en-de') {
    el('qz-prompt').textContent = card.translation || '';
    el('qz-sub').textContent = 'Pick the matching German word';
    el('qz-sub').hidden = false;
  } else {
    el('qz-prompt').textContent = displayWord;
    el('qz-sub').textContent = showSurface ? `in sentence: "${card.word}"` : 'Pick the matching English meaning';
    el('qz-sub').hidden = false;
  }

  // Pick 3 unique distractors, prioritizing the same normalized POS category (noun, verb, adj, etc.)
  const correctText = getCardAnswerText(card);
  const cardPos = normalizePos(card.pos);
  const samePos = cardPos
    ? pool.filter((c) => c.id !== card.id && normalizePos(c.pos) === cardPos)
    : [];
  const samePosIds = new Set(samePos.map((c) => c.id));
  const others = pool.filter((c) => c.id !== card.id && !samePosIds.has(c.id));
  const candidatePool = [...shuffle(samePos), ...shuffle(others)];

  const used = new Set([correctText.toLowerCase()]);
  const distractors = [];
  for (const cand of candidatePool) {
    const txt = getCardAnswerText(cand);
    if (!txt || used.has(txt.toLowerCase())) continue;
    used.add(txt.toLowerCase());
    distractors.push(txt);
    if (distractors.length === 3) break;
  }

  const options = shuffle([correctText, ...distractors]);
  const optBox = el('quiz-options');
  optBox.innerHTML = '';
  el('quiz-feedback').hidden = true;

  options.forEach((optText) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-opt';
    btn.textContent = optText;
    btn.addEventListener('click', () => handleQuizAnswer(btn, optText, correctText, card));
    optBox.appendChild(btn);
  });
}

function handleQuizAnswer(clickedBtn, picked, correct, card) {
  if (quizAnswered) return;
  quizAnswered = true;
  const isRight = picked.toLowerCase() === correct.toLowerCase();
  if (isRight) quizCorrect += 1;

  el('quiz-options').querySelectorAll('.quiz-opt').forEach((btn) => {
    btn.disabled = true;
    const isCorrectBtn = btn.textContent.toLowerCase() === correct.toLowerCase();
    if (isCorrectBtn) btn.classList.add('correct');
    else if (btn === clickedBtn && !isRight) btn.classList.add('wrong');
    else btn.classList.add('dim');
  });

  el('quiz-score-text').textContent = `${quizCorrect} correct`;
  el('quiz-progress-fill').style.width = `${((quizIndex + 1) / quizDeck.length) * 100}%`;

  el('quiz-fb-sentence').innerHTML = highlightWord(card.de_sentence, card.word);
  el('quiz-fb-en').textContent = card.en_sentence || '';
  el('quiz-fb-notes').textContent = card.notes || '';
  el('quiz-fb-notes').hidden = !card.notes;
  el('quiz-next-btn').textContent = quizIndex + 1 >= quizDeck.length ? 'See score →' : 'Next →';
  el('quiz-feedback').hidden = false;
}

// ---------- Stats rendering ----------
function localDayKey(dateInput) {
  const d = new Date(dateInput);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getLast7Days() {
  const days = [];
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const now = new Date();
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    days.push({
      key: localDayKey(d),
      label: i === 0 ? 'Today' : weekday[d.getDay()],
      isToday: i === 0
    });
  }
  return days;
}

function renderBarChart(containerId, countsByDay) {
  const days = getLast7Days();
  const max = Math.max(1, ...days.map((d) => countsByDay.get(d.key) || 0));
  el(containerId).innerHTML = days
    .map((d) => {
      const count = countsByDay.get(d.key) || 0;
      const pct = count === 0 ? 0 : Math.max(8, Math.round((count / max) * 100));
      return `
        <div class="bar-col ${d.isToday ? 'today' : ''}">
          <span class="bar-count">${count || ''}</span>
          <div class="bar-fill-wrap">
            <div class="bar-fill" style="height:${pct}%"></div>
          </div>
          <span class="bar-day">${escapeHtml(d.label)}</span>
        </div>
      `;
    })
    .join('');
}

function renderHbars(containerId, entries) {
  const max = Math.max(1, ...entries.map(([, v]) => v));
  el(containerId).innerHTML = entries
    .map(([name, val]) => `
      <div class="hbar-row">
        <span class="hbar-name">${escapeHtml(name)}</span>
        <div class="hbar-track"><div class="hbar-fill" style="width:${Math.round((val / max) * 100)}%"></div></div>
        <span class="hbar-val">${val}</span>
      </div>
    `)
    .join('');
}

function computeStreak(reviewRows) {
  const activeDays = new Set(reviewRows.map((r) => localDayKey(r.reviewed_at)));
  const now = new Date();
  let streak = 0;
  let offset = activeDays.has(localDayKey(now)) ? 0 : 1;
  while (true) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    if (!activeDays.has(localDayKey(d))) break;
    streak += 1;
    offset += 1;
  }
  return streak;
}

function renderStats() {
  if (!el('view-stats')) return;
  const scopedCards = getFilteredCards();
  const nowMs = Date.now();

  // Private per-user review stats (only shown when signed in; RLS enforces ownership)
  const signedIn = isSignedIn();
  el('stats-activity-locked').hidden = signedIn;
  el('stats-activity-content').hidden = !signedIn;

  if (signedIn) {
    const todayKey = localDayKey(new Date());
    const revCounts = new Map();
    let revToday = 0;
    let revWeek = 0;
    const weekKeys = new Set(getLast7Days().map((d) => d.key));

    allReviews.forEach((r) => {
      const k = localDayKey(r.reviewed_at);
      revCounts.set(k, (revCounts.get(k) || 0) + 1);
      if (k === todayKey) revToday += 1;
      if (weekKeys.has(k)) revWeek += 1;
    });

    el('kpi-rev-today').textContent = String(revToday);
    el('kpi-rev-week').textContent = String(revWeek);
    el('kpi-streak').textContent = `${computeStreak(allReviews)}d`;
    renderBarChart('chart-reviews-7d', revCounts);

    const revNote = el('reviews-note');
    if (!reviewsAvailable) {
      revNote.textContent = 'Run the reviews table SQL in Supabase to enable daily/weekly review tracking.';
      revNote.hidden = false;
    } else {
      revNote.hidden = true;
    }
  }

  // Card overview
  let due = 0;
  let fresh = 0;
  let learning = 0;
  let mastered = 0;
  const addedCounts = new Map();
  const posCounts = new Map();
  const deckCounts = new Map();

  scopedCards.forEach((c) => {
    if (new Date(c.due_at || 0).getTime() <= nowMs) due += 1;
    const reps = c.reps || 0;
    const interval = c.interval_days || 0;
    if (reps === 0 && (c.lapses || 0) === 0) fresh += 1;
    else if (interval >= 14) mastered += 1;
    else learning += 1;

    if (c.created_at) {
      const k = localDayKey(c.created_at);
      addedCounts.set(k, (addedCounts.get(k) || 0) + 1);
    }
    const pos = (c.pos || 'other').trim().toLowerCase() || 'other';
    posCounts.set(pos, (posCounts.get(pos) || 0) + 1);
    const deck = (c.deck || 'German').trim() || 'German';
    deckCounts.set(deck, (deckCounts.get(deck) || 0) + 1);
  });

  const total = scopedCards.length;
  el('kpi-total').textContent = String(total);
  el('kpi-due').textContent = String(due);
  el('kpi-learning').textContent = String(learning);
  el('kpi-mastered').textContent = String(mastered);

  const denom = Math.max(1, total);
  el('mb-new').style.width = `${(fresh / denom) * 100}%`;
  el('mb-learning').style.width = `${(learning / denom) * 100}%`;
  el('mb-mastered').style.width = `${(mastered / denom) * 100}%`;
  el('leg-new').textContent = String(fresh);
  el('leg-learning').textContent = String(learning);
  el('leg-mastered').textContent = String(mastered);

  renderBarChart('chart-added-7d', addedCounts);

  const posEntries = [...posCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  renderHbars('stats-pos-list', posEntries.length ? posEntries : [['none', 0]]);

  const deckEntries = [...deckCounts.entries()].sort((a, b) => b[1] - a[1]);
  el('stats-deck-panel').hidden = deckEntries.length <= 1;
  if (deckEntries.length > 1) renderHbars('stats-deck-list', deckEntries);

  const hardCards = scopedCards
    .filter((c) => (c.lapses || 0) > 0)
    .sort((a, b) => (b.lapses || 0) - (a.lapses || 0))
    .slice(0, 5);
  el('stats-hard-panel').hidden = hardCards.length === 0;
  el('stats-hard-list').innerHTML = hardCards
    .map((c) => `
      <div class="hard-item" data-id="${escapeHtml(c.id)}">
        <div>
          <div class="hard-word">${escapeHtml(c.lemma || c.word)}</div>
          <div class="hard-trans">${escapeHtml(c.translation)}</div>
        </div>
        <span class="hard-lapses">${c.lapses}× again</span>
      </div>
    `)
    .join('');

  el('stats-hard-list').querySelectorAll('.hard-item').forEach((item) => {
    item.addEventListener('click', () => {
      const card = allCards.find((c) => c.id === item.dataset.id);
      if (card) openCardModal(card);
    });
  });
}

// ---------- Add/Edit Modal ----------
function openCardModal(card = null) {
  if (!isSignedIn()) {
    toast('Sign in first to add or edit cards');
    openAuthModal();
    return;
  }
  el('modal-title').textContent = card ? 'Edit card' : 'Add card';
  el('edit-id').value = card?.id || '';
  el('edit-word').value = card?.word || '';
  el('edit-lemma').value = card?.lemma || '';
  el('edit-translation').value = card?.translation || '';
  el('edit-pos').value = card?.pos || '';
  el('edit-de').value = card?.de_sentence || '';
  el('edit-en').value = card?.en_sentence || '';
  el('edit-deck').value = card?.deck || getSelectedDeck() || 'German';
  el('edit-notes').value = card?.notes || '';
  el('delete-card-btn').hidden = !card;
  el('card-modal').hidden = false;
}

function closeCardModal() {
  el('card-modal').hidden = true;
}

// ---------- View switching ----------
function switchView(viewName) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  el(`view-${viewName}`).classList.add('active');
  document.querySelector(`.nav-btn[data-view="${viewName}"]`).classList.add('active');
}

// ---------- Init & Listeners ----------
function applyTheme() {
  const saved = localStorage.getItem(THEME_KEY) || 'dark';
  document.body.classList.toggle('light', saved === 'light');
}

applyTheme();

function renderModeToggle() {
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === studyMode);
  });
  document.querySelectorAll('.fmt-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.format === studyFormat);
  });
}

document.querySelectorAll('.fmt-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextFmt = btn.dataset.format === 'quiz' ? 'quiz' : 'flip';
    if (nextFmt === studyFormat) return;
    studyFormat = nextFmt;
    localStorage.setItem(FORMAT_KEY, studyFormat);
    isFlipped = false;
    renderModeToggle();
    if (studyFormat === 'quiz') startQuizRound();
    renderStudy();
  });
});

document.querySelectorAll('.mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.mode === 'en-de' ? 'en-de' : 'de-en';
    if (nextMode === studyMode) return;
    studyMode = nextMode;
    localStorage.setItem(MODE_KEY, studyMode);
    isFlipped = false;
    renderModeToggle();
    if (studyFormat === 'quiz') startQuizRound();
    renderStudy();
  });
});

el('quiz-next-btn').addEventListener('click', () => {
  quizIndex += 1;
  renderQuizQuestion();
});

el('quiz-restart-btn').addEventListener('click', startQuizRound);

renderModeToggle();

// Optional URL params override defaults
const params = new URLSearchParams(window.location.search);
if (params.get('url') || params.get('key')) {
  saveSession({
    supabaseUrl: normalizeUrl(params.get('url') || session.supabaseUrl),
    supabaseAnonKey: (params.get('key') || session.supabaseAnonKey || '').trim()
  });
}

el('open-login-btn').addEventListener('click', openAuthModal);
el('auth-modal-close').addEventListener('click', closeAuthModal);
el('auth-modal').addEventListener('click', (e) => {
  if (e.target === el('auth-modal')) closeAuthModal();
});

el('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = el('login-btn');
  const errEl = el('auth-error');
  errEl.hidden = true;
  btn.disabled = true;
  btn.textContent = 'Signing in...';

  const email = resolveLoginEmail(el('cfg-email').value);
  const password = el('cfg-password').value;

  try {
    const data = await authRequest(
      session.supabaseUrl,
      session.supabaseAnonKey,
      '/auth/v1/token?grant_type=password',
      { email, password }
    );
    saveSession({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      userEmail: data.user?.email || email
    });
    el('cfg-password').value = '';
    closeAuthModal();
    renderAuthUI();
    toast(`Signed in as ${data.user?.email || email}`);
    await fetchCards();
  } catch (err) {
    errEl.textContent = err.message || 'Sign-in failed';
    errEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

el('flashcard').addEventListener('click', (e) => {
  if (e.target.closest('a')) return;
  flipCard();
});
el('show-answer-btn').addEventListener('click', flipCard);

document.querySelectorAll('.rate-btn').forEach((btn) => {
  btn.addEventListener('click', () => gradeCurrentCard(Number(btn.dataset.grade)));
});

document.addEventListener('keydown', (e) => {
  if (!el('card-modal').hidden || !el('auth-modal').hidden) return;
  if (!el('view-study').classList.contains('active')) return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

  if (e.code === 'Space') {
    e.preventDefault();
    flipCard();
  } else if (isFlipped && ['1', '2', '3', '4'].includes(e.key)) {
    gradeCurrentCard(Number(e.key));
  }
});

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

el('deck-filter').addEventListener('change', () => {
  practiceAllMode = false;
  rebuildStudyQueue();
  if (studyFormat === 'quiz') startQuizRound();
  renderStudy();
  renderCardsList();
  renderStats();
});

el('stats-login-btn').addEventListener('click', openAuthModal);

el('search-input').addEventListener('input', renderCardsList);
el('refresh-btn').addEventListener('click', () => fetchCards().then(() => toast('Synced')));
el('sync-now-btn').addEventListener('click', () => fetchCards().then(() => toast('Synced')));
el('practice-all-btn').addEventListener('click', () => {
  practiceAllMode = true;
  rebuildStudyQueue();
  renderStudy();
});
el('goto-add-btn').addEventListener('click', () => openCardModal(null));
el('add-card-btn').addEventListener('click', () => openCardModal(null));
el('modal-close').addEventListener('click', closeCardModal);
el('cancel-card-btn').addEventListener('click', closeCardModal);
el('card-modal').addEventListener('click', (e) => {
  if (e.target === el('card-modal')) closeCardModal();
});

el('card-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = el('edit-id').value;
  const payload = {
    word: el('edit-word').value.trim(),
    lemma: el('edit-lemma').value.trim(),
    translation: el('edit-translation').value.trim(),
    pos: el('edit-pos').value.trim(),
    de_sentence: el('edit-de').value.trim(),
    en_sentence: el('edit-en').value.trim(),
    deck: el('edit-deck').value.trim() || 'German',
    notes: el('edit-notes').value.trim()
  };

  try {
    if (id) {
      await apiFetch(
        `/rest/v1/cards?id=eq.${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(payload) },
        true
      );
      toast('Card updated');
    } else {
      await apiFetch(
        '/rest/v1/cards',
        {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(payload)
        },
        true
      );
      toast('Card added');
    }
    closeCardModal();
    await fetchCards();
  } catch (err) {
    toast(`Save failed: ${err.message}`);
  }
});

el('delete-card-btn').addEventListener('click', async () => {
  const id = el('edit-id').value;
  if (!id || !confirm('Delete this card?')) return;
  try {
    await apiFetch(`/rest/v1/cards?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' }, true);
    closeCardModal();
    toast('Card deleted');
    await fetchCards();
  } catch (err) {
    toast(`Delete failed: ${err.message}`);
  }
});

el('export-tsv-btn').addEventListener('click', () => {
  const cards = getFilteredCards();
  if (cards.length === 0) return toast('No cards to export');
  const clean = (s) => String(s || '').replace(/\t/g, ' ').replace(/\r?\n/g, ' ').trim();
  const lines = cards.map((c) =>
    [clean(c.lemma || c.word), clean(c.translation), clean(c.de_sentence), clean(c.en_sentence), clean(c.pos)].join('\t')
  );
  const blob = new Blob([lines.join('\n')], { type: 'text/tab-separated-values;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lr-flashcards-${new Date().toISOString().slice(0, 10)}.tsv`;
  a.click();
  URL.revokeObjectURL(url);
  toast(`Exported ${cards.length} cards`);
});

el('theme-toggle-btn').addEventListener('click', () => {
  const next = document.body.classList.contains('light') ? 'dark' : 'light';
  localStorage.setItem(THEME_KEY, next);
  applyTheme();
});

el('signout-btn').addEventListener('click', () => {
  clearAuth();
  allReviews = [];
  renderAuthUI();
  renderStats();
  toast('Signed out (read-only mode)');
});

// Register service worker for PWA install
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Load cards immediately — no login required for viewing & practicing!
renderAuthUI();
fetchCards();
