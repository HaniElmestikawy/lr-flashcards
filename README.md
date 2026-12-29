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
- **Right-click** any German word in the dual transcript to open the pre-filled save popup (intercepts LR's right-click in the capture phase).
- **Or** hover a word / open the dictionary drawer and click the **`+ Flashcard`** button.
- Edit any field if needed (word, lemma/article, translation, German sentence, English sentence, part of speech, deck, notes) and click **Save card**.
- If you're offline or not signed in yet, cards are saved to a local queue and can be synced later from the extension popup.

---

## 3. Host the web app for your phone (free, zero build step)

`webapp/` is plain static HTML/CSS/JS (with PWA manifest + service worker). Drop it onto any free static host:

- **Cloudflare Pages** (recommended): Create a Pages project → upload the `webapp/` folder.
- **Netlify Drop**: Drag the `webapp/` folder onto [app.netlify.com/drop](https://app.netlify.com/drop).
- **GitHub Pages**: Push `webapp/` to a repo and enable Pages.

Once hosted:
1. Open the URL on your phone (tip: you can append `?url=YOUR_SUPABASE_URL&key=YOUR_ANON_KEY` to pre-fill the config fields once).
2. Sign in with your email and password.
3. Tap **Add to Home Screen** (iOS Safari / Android Chrome) to install it like a native app.
4. Paste the hosted URL into the extension's **Web App URL** setting for one-click access.

### Web app features
- **Study**: tap-to-flip flashcards with SM-2 spaced repetition (`Again` / `Hard` / `Good` / `Easy`), target word highlighting, and clickable link back to the video.
  - Desktop shortcuts: `Space` to flip, `1`–`4` to rate.
- **Cards**: search, filter by deck, manually add/edit/delete cards, and **Export Anki `.tsv`** anytime.
- **Settings**: dark/light theme toggle, manual refresh, and sign out.
