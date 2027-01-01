# LR Flashcards (Cloud)

Save German words, lemmas/articles, translations, and full dual-language example sentences directly from **Language Reactor** to your own cloud flashcard deck — accessible online and on your phone with **nothing running on your desktop**.

## Project structure

```text
lr-flashcards/
├── supabase/schema.sql   # One-time SQL setup (table + RLS + SM-2 fields)
├── extension/            # Chrome / Edge / Brave Manifest V3 extension
└── webapp/               # Mobile-first flashcard PWA (host anywhere for free)
```

---

## 1. Set up Supabase (one-time, ~3 minutes)

1. Go to [supabase.com](https://supabase.com) and create a free project.
2. Open **SQL Editor → New query**, paste the contents of `supabase/schema.sql`, and click **Run**.
3. Open **Authentication → Users → Add user → Create new user** and create your email + password login.
   *(Tip: keep "Auto Confirm User" checked.)*
4. Open **Project Settings → API** and copy:
   - **Project URL** (looks like `https://abcdefgh.supabase.co`)
   - **anon public** key

---

## 2. Install the browser extension

1. Open Chrome / Edge / Brave and go to `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select:
   `f:\AiProjects\lr-flashcards\extension`
4. Click the **LR Flashcards** extension icon → **Settings** tab.
5. Paste your **Supabase Project URL** and **Anon Key**, click **Save settings**, then sign in with your email and password.

### Using it on Language Reactor
- **Right-click** any German word in the dual transcript (or the subtitle panel **below the video**) to open the pre-filled save popup.
- **Or** hover a word / open the dictionary drawer and click **`+ Flashcard`** on any meaning (works with both standard `li.lln-sense` entries and the plain fallback layout) or **`+ Card`** on any example sentence.
- Captures grammatical patterns (e.g., `sich als etw. (Nom.) / Adj. erweisen`) into **Notes**, and uses the full English definition/usage note when a drawer example has no English sentence translation.
- If you're offline or not signed in yet, cards are saved to a local queue and can be synced later from the extension popup.

### Using right-click lookup on any website (optional Gemini API)
Highlight any German word or phrase on any webpage → right-click → **`Look up & save "..." to LR Flashcards`**.

Lookup chain:
1. **Primary — Gemini AI (`gemini-3.5-flash-lite`)**: returns lemma/article, contextual English translation, part of speech, English sentence translation (or generates a matching German + English example if the page doesn't expose one), and grammatical pattern notes.
2. **Backup Gemini model (`gemini-3.8-flash`)**: tried automatically on `404`, `429`, `500`, `503`, or timeout (6s).
3. **Automatic fallback — MyMemory + Wiktionary** (free, no key required): used when no Gemini key is set or both Gemini models are unavailable.
4. Also includes one-click **`dict.cc`**, **`LEO`**, **`DWDS`**, and **`Wiktionary`** links right inside the popup.

#### Getting a free Gemini API key
1. Go to [aistudio.google.com/apikey](https://aistudio.google.com/apikey) (no billing/credit card needed for the free tier).
2. Click **Create API key** and copy it.
3. Paste it into the **LR Flashcards** extension → **Settings** → **Gemini API Key** → **Save settings**.
   *(Stored locally in `chrome.storage.local` only — never committed to GitHub.)*
4. Free-tier rate limits vary by account (check yours in Google AI Studio under **Rate limits / Usage** — e.g., ~500 req/day on `gemini-3.5-flash-lite` and ~20 req/day on `gemini-3.8-flash`).

---

## 3. Host the web app for your phone (free, zero build step)

`webapp/` is plain static HTML/CSS/JS (with PWA manifest + service worker). This repo includes `.github/workflows/pages.yml` to auto-deploy `webapp/` to **GitHub Pages** on every push to `main` (or drop `webapp/` onto Cloudflare Pages / Netlify Drop).

Once hosted:
1. Open the URL on your phone — cards load immediately in **read-only mode** (no login required to browse, flip, or quiz).
2. Tap **Add to Home Screen** (iOS Safari / Android Chrome) to install it like a native app.
3. Sign in under **Settings** only when you want to add, edit, delete cards, or save private spaced-repetition progress & review stats.
4. Paste the hosted URL into the extension's **Web App URL** setting for one-click access.

### Web app features
- **Study**:
  - **`Flip`** mode: tap-to-flip flashcards with SM-2 spaced repetition (`Again` / `Hard` / `Good` / `Easy`) and target word highlighting. Desktop shortcuts: `Space` to flip, `1`–`4` to rate.
  - **`Quiz`** mode: 10-question multiple-choice rounds (4 options) that prioritize distractors from the same part-of-speech category (`noun`, `verb`, `adj`, etc.).
  - **`DE → EN` / `EN → DE`** toggle works in both Flip and Quiz modes.
- **Cards**: search, filter by deck, manually add/edit/delete cards, and **Export Anki `.tsv`** anytime.
- **Stats**: private per-user activity (reviewed today, last 7 days, streak) behind login, plus deck overview (mastery split, words added 7-day chart, part of speech breakdown, hardest words).
- **Settings**: dark/light theme toggle, manual refresh, and sign in / sign out.
