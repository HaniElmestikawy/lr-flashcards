// LR Flashcards — Standalone Right-Click Lookup Modal (injected only on demand via activeTab + scripting)
// Works on any webpage when the user highlights text -> right-click -> "Look up & save to LR Flashcards".

(() => {
  const existing = document.getElementById('lrf-ext-lookup-root');
  if (existing) existing.remove();

  const payload = window.__LRF_LOOKUP_PAYLOAD__ || {};
  delete window.__LRF_LOOKUP_PAYLOAD__;

  const word = (payload.word || '').trim();
  const deSentence = (payload.de_sentence || '').trim();
  if (!word) return;

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const root = document.createElement('div');
  root.id = 'lrf-ext-lookup-root';
  root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';

  const shadow = root.attachShadow({ mode: 'open' });
  const encoded = encodeURIComponent(word);

  shadow.innerHTML = `
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      .backdrop {
        position: fixed; inset: 0;
        background: rgba(15, 23, 42, 0.45);
        backdrop-filter: blur(2px);
        display: flex; align-items: center; justify-content: center;
        padding: 16px;
      }
      .modal {
        width: 420px; max-width: calc(100vw - 24px); max-height: calc(100vh - 24px);
        overflow-y: auto;
        background: #0f172a; color: #f8fafc;
        border: 1px solid #334155; border-radius: 14px;
        box-shadow: 0 24px 60px rgba(0,0,0,0.6);
        padding: 16px; font-size: 13px;
      }
      .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
      .title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #facc15; }
      .status { font-size: 11px; color: #a5b4fc; margin-bottom: 10px; min-height: 15px; }
      .status.warn { color: #fbbf24; }
      .close {
        background: transparent; border: none; color: #94a3b8;
        font-size: 20px; line-height: 1; padding: 2px 6px; border-radius: 6px; cursor: pointer;
      }
      .close:hover { background: #1e293b; color: #fff; }
      .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .field { margin-bottom: 9px; }
      label {
        display: block; font-size: 10px; font-weight: 600; color: #94a3b8;
        margin-bottom: 3px; text-transform: uppercase; letter-spacing: 0.03em;
      }
      input, textarea {
        width: 100%; background: #1e293b; color: #f8fafc;
        border: 1px solid #334155; border-radius: 8px;
        padding: 7px 9px; font-family: inherit; font-size: 13px; line-height: 1.35;
        outline: none; resize: vertical;
      }
      input:focus, textarea:focus { border-color: #818cf8; box-shadow: 0 0 0 2px rgba(129,140,248,0.25); }
      .dict-links { display: flex; gap: 6px; flex-wrap: wrap; margin: 2px 0 10px; }
      .dict-link {
        font-size: 11px; font-weight: 600; color: #a5b4fc; text-decoration: none;
        padding: 3px 8px; border-radius: 999px;
        background: #1e293b; border: 1px solid #334155;
      }
      .dict-link:hover { border-color: #818cf8; color: #fff; }
      .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
      .btn {
        border: none; border-radius: 8px; padding: 8px 14px;
        font-size: 13px; font-weight: 600; cursor: pointer;
      }
      .btn:disabled { opacity: 0.6; cursor: default; }
      .btn-ghost { background: #1e293b; color: #cbd5e1; border: 1px solid #334155; }
      .btn-primary { background: linear-gradient(135deg, #4f46e5, #7c3aed); color: #fff; }
    </style>
    <div class="backdrop">
      <div class="modal" role="dialog" aria-label="Look up and save flashcard">
        <div class="header">
          <div class="title"><span class="dot"></span> Look up &amp; Save</div>
          <button type="button" class="close" aria-label="Close">&times;</button>
        </div>
        <div id="lrf-status" class="status">Looking up "${escapeHtml(word)}"...</div>
        <form id="lrf-form">
          <div class="row">
            <div class="field">
              <label for="f-word">Word</label>
              <input id="f-word" name="word" type="text" value="${escapeHtml(word)}" required />
            </div>
            <div class="field">
              <label for="f-lemma">Lemma / Article</label>
              <input id="f-lemma" name="lemma" type="text" placeholder="e.g. das Ziel" />
            </div>
          </div>
          <div class="row">
            <div class="field">
              <label for="f-trans">Translation</label>
              <input id="f-trans" name="translation" type="text" placeholder="English meaning" required />
            </div>
            <div class="field">
              <label for="f-pos">Part of speech</label>
              <input id="f-pos" name="pos" type="text" placeholder="noun, verb..." />
            </div>
          </div>
          <div class="field">
            <label for="f-de">German sentence</label>
            <textarea id="f-de" name="de_sentence" rows="2">${escapeHtml(deSentence)}</textarea>
          </div>
          <div class="field">
            <label for="f-en">English sentence</label>
            <textarea id="f-en" name="en_sentence" rows="2"></textarea>
          </div>
          <div class="row">
            <div class="field">
              <label for="f-deck">Deck</label>
              <input id="f-deck" name="deck" type="text" value="German" />
            </div>
            <div class="field">
              <label for="f-notes">Grammar / Notes</label>
              <input id="f-notes" name="notes" type="text" placeholder="pattern or note" />
            </div>
          </div>
          <div class="dict-links">
            <a class="dict-link" href="https://www.dict.cc/?s=${encoded}" target="_blank" rel="noopener noreferrer">dict.cc ↗</a>
            <a class="dict-link" href="https://dict.leo.org/german-english/${encoded}" target="_blank" rel="noopener noreferrer">LEO ↗</a>
            <a class="dict-link" href="https://www.dwds.de/wb/${encoded}" target="_blank" rel="noopener noreferrer">DWDS ↗</a>
            <a class="dict-link" href="https://en.wiktionary.org/wiki/${encoded}#German" target="_blank" rel="noopener noreferrer">Wiktionary ↗</a>
          </div>
          <div class="actions">
            <button type="button" class="btn btn-ghost" id="lrf-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary" id="lrf-save">Save card</button>
          </div>
        </form>
      </div>
    </div>
  `;

  document.documentElement.appendChild(root);

  const $ = (id) => shadow.getElementById(id);
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    root.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);

  shadow.querySelector('.backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('backdrop')) close();
  });
  shadow.querySelector('.close').addEventListener('click', close);
  $('lrf-cancel').addEventListener('click', close);
  shadow.querySelector('.modal').addEventListener('keydown', (e) => e.stopPropagation());

  function showMiniToast(msg, ok = true) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = `position:fixed;right:18px;bottom:18px;z-index:2147483647;padding:10px 14px;border-radius:10px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:13px;font-weight:600;color:#fff;background:${ok ? '#065f46' : '#78350f'};border:1px solid ${ok ? '#10b981' : '#f59e0b'};box-shadow:0 12px 30px rgba(0,0,0,0.4);`;
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }

  // Load default deck
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, (resp) => {
    if (resp?.ok && resp.settings?.defaultDeck) {
      $('f-deck').value = resp.settings.defaultDeck;
    }
  });

  // Trigger Gemini lookup (with free MyMemory + Wiktionary fallback)
  chrome.runtime.sendMessage(
    { type: 'LOOKUP_WORD', word, de_sentence: deSentence },
    (resp) => {
      const status = $('lrf-status');
      if (chrome.runtime.lastError || !resp?.ok) {
        status.textContent = `Lookup failed (${resp?.error || chrome.runtime.lastError?.message || 'offline'}). Edit manually or use links below.`;
        status.className = 'status warn';
        $('f-trans').focus();
        return;
      }

      const d = resp.data || {};
      if (d.lemma && !$('f-lemma').value) $('f-lemma').value = d.lemma;
      if (d.translation && !$('f-trans').value) $('f-trans').value = d.translation;
      if (d.pos && !$('f-pos').value) $('f-pos').value = d.pos;
      if (d.de_sentence && !$('f-de').value) $('f-de').value = d.de_sentence;
      if (d.en_sentence && !$('f-en').value) $('f-en').value = d.en_sentence;
      if (d.notes && !$('f-notes').value) $('f-notes').value = d.notes;

      if (resp.provider === 'gemini') {
        status.textContent = `Filled via Gemini AI (${d.model || 'flash'}) — review & edit if needed`;
        status.className = 'status';
      } else {
        const reason = resp.geminiError ? ` — ${resp.geminiError}` : '';
        status.textContent = `Fallback (${resp.provider || 'dictionary'})${reason}`;
        status.className = 'status warn';
      }
    }
  );

  $('lrf-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const saveBtn = $('lrf-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    const fd = new FormData(e.target);
    const card = {
      word: fd.get('word'),
      lemma: fd.get('lemma'),
      translation: fd.get('translation'),
      pos: fd.get('pos'),
      de_sentence: fd.get('de_sentence'),
      en_sentence: fd.get('en_sentence'),
      deck: fd.get('deck'),
      notes: fd.get('notes')
    };

    chrome.runtime.sendMessage({ type: 'SAVE_CARD', card }, (resp) => {
      close();
      if (resp?.ok && resp.synced) {
        showMiniToast(`Saved "${card.lemma || card.word}" to cloud ✓`, true);
      } else if (resp?.ok && resp.queued) {
        showMiniToast(`Queued "${card.lemma || card.word}" offline`, false);
      } else {
        showMiniToast(`Save failed: ${resp?.error || 'Unknown error'}`, false);
      }
    });
  });
})();
