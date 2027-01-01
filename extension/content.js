// LR Flashcards — Language Reactor Content Script
// 1. Intercepts right-click on transcript words (.sub-row-box .lln-word) in capture phase
// 2. Injects a compact "+ Flashcard" button into LR's hover tooltip & dictionary drawer
// 3. Opens a pre-filled editable popup and saves directly to Supabase (or offline queue)

(() => {
  if (window.__LR_FLASHCARDS_LOADED__) return;
  window.__LR_FLASHCARDS_LOADED__ = true;

  let lastHoveredWordEl = null;
  let lastHoveredWordText = '';
  let lastTooltipCache = new Map(); // wordLower -> { translation, lemma }
  let activeModal = null;
  let activeBackdrop = null;

  function cleanText(str) {
    return (str || '').replace(/\s+/g, ' ').trim();
  }

  function cleanElementText(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.lrf-inline-btn').forEach((n) => n.remove());
    return cleanText(clone.textContent || '');
  }

  function cleanTitle(title) {
    return cleanText((title || '').replace(/\s*[|\-–]\s*Language Reactor\s*$/i, ''));
  }

  function isTranscriptWord(el) {
    if (!el || !el.closest) return null;
    const wordEl = el.closest('.lln-word');
    if (!wordEl) return null;
    // Support both right-side transcript (.sub-row-box) and below-video subtitles (.bottom-panel)
    if (wordEl.closest('.sub-row-box') || wordEl.closest('.bottom-panel')) return wordEl;
    return null;
  }

  function extractRowContext(wordEl) {
    const word = cleanText(wordEl?.textContent || '');
    const row =
      wordEl?.closest('.sentence-row') ||
      wordEl?.closest('.sub-row-box') ||
      wordEl?.closest('.bottom-panel');

    let deSentence = '';
    let enSentence = '';

    if (row) {
      const deEl = row.querySelector('.sentence-view[lang="de"]') || row.querySelector('[lang="de"]');
      if (deEl) deSentence = cleanText(deEl.textContent);

      let enEl =
        row.querySelector('[lang="en"] .dc-orig.dc-lang-en') ||
        row.querySelector('.dc-orig.dc-lang-en') ||
        row.querySelector('.main-translation-wrap span[lang="en"]') ||
        row.querySelector('[lang="en"]');

      // On the below-video panel, .main-translation-wrap can sit outside .sentence-row inside .bottom-panel
      if (!enEl) {
        const bottomPanel = wordEl?.closest('.bottom-panel');
        if (bottomPanel) {
          enEl =
            bottomPanel.querySelector('.main-translation-wrap span[lang="en"]') ||
            bottomPanel.querySelector('[lang="en"]');
        }
      }

      if (enEl) enSentence = cleanText(enEl.textContent);
    }

    return {
      word,
      de_sentence: deSentence,
      en_sentence: enSentence
    };
  }

  function extractHoverTooltipData() {
    const popper =
      document.querySelector('div[data-hover-dict-popper]') ||
      document.querySelector('.MuiPopper-root[role="tooltip"]');
    if (!popper) return null;

    const translation = cleanText(popper.querySelector('.lln-hover-dict-translation')?.textContent || '');
    const lemma = cleanText(popper.querySelector('.lln-hover-dict-meta[lang="de"]')?.textContent || '');
    if (!translation && !lemma) return null;
    return { translation, lemma };
  }

  function extractSenseData(senseEl) {
    if (!senseEl) return { translation: '', pos: '', pattern: '', notes: '', de_sentence: '' };
    const translation = cleanElementText(senseEl.querySelector('.sense-translation'));
    const pos = cleanElementText(senseEl.querySelector('.sense-pos'));
    const pattern =
      cleanElementText(senseEl.querySelector('.sense-pattern')) ||
      cleanElementText(senseEl.querySelector('.sense-study-line .sense-phrase'));
    const definition = cleanElementText(senseEl.querySelector('.sense-definition'));
    const usage = cleanElementText(senseEl.querySelector('.sense-usage-note'));
    const notes = [definition, usage].filter(Boolean).join(' — ');
    const firstExample = senseEl.querySelector('.lln-word-examples.sense-examples .lln-word-example span[lang="de"]');
    const de_sentence = cleanElementText(firstExample);
    return { translation, pos, pattern, notes, de_sentence };
  }

  function findFallbackDict(drawer) {
    if (!drawer) return null;
    if (drawer.querySelector('li.lln-sense')) return null;

    const fullDict = drawer.querySelector('.lln-full-dict') || drawer;
    const ext = fullDict.querySelector('.lln-external-dicts-container');

    // Locate the plain unclassed container preceding .lln-external-dicts-container
    let block = null;
    if (ext) {
      let node = ext.previousElementSibling;
      while (node) {
        if (
          node.tagName === 'DIV' &&
          !node.classList.contains('MuiDivider-root') &&
          !node.classList.contains('MuiCollapse-root') &&
          !node.classList.contains('lln-dict-section-header') &&
          !node.classList.contains('lln-word-examples')
        ) {
          const innerDivs = node.querySelectorAll(':scope > div > div');
          if (innerDivs.length >= 2) {
            block = node;
            break;
          }
        }
        node = node.previousElementSibling;
      }
    }

    if (!block) return null;

    const innerDivs = [...block.querySelectorAll(':scope > div > div')];
    if (innerDivs.length < 2) return null;

    const headword = cleanElementText(innerDivs[0]);
    const entries = [];
    for (let i = 1; i < innerDivs.length; i += 1) {
      const row = innerDivs[i];
      const posSpan = row.querySelector('span:not(.lrf-inline-btn)');
      let pos = '';
      if (posSpan) {
        pos = cleanElementText(posSpan).replace(/^\(|\)$/g, '').trim();
      }
      const clone = row.cloneNode(true);
      clone.querySelectorAll('.lrf-inline-btn').forEach((n) => n.remove());
      if (posSpan) {
        const clonedPos = clone.querySelector('span');
        if (clonedPos) clonedPos.remove();
      }
      const translation = cleanText(clone.textContent || '');
      if (translation) {
        entries.push({ el: row, pos, translation });
      }
    }

    if (entries.length === 0) return null;
    return { container: block, headword, entries };
  }

  function extractDrawerData(specificSense = null, specificFallback = null) {
    const drawer = document.querySelector('.lri-Main-dict .MuiDrawer-paper') || document.querySelector('.MuiDrawer-paper');
    if (!drawer) return null;

    const wordInput = drawer.querySelector('textarea.MuiInputBase-inputMultiline');
    const word = cleanText(wordInput?.value || '');
    const sense =
      specificSense ||
      drawer.querySelector('li.lln-sense.current[aria-current="true"]') ||
      drawer.querySelector('li.lln-sense');

    if (sense) {
      const s = extractSenseData(sense);
      const headword = cleanElementText(drawer.querySelector('.lln-dict-headword'));
      return {
        word: word || headword,
        lemma: headword,
        translation: s.translation,
        pos: s.pos,
        pattern: s.pattern,
        notes: s.notes,
        de_sentence: s.de_sentence
      };
    }

    const fallback = findFallbackDict(drawer);
    if (fallback) {
      const picked = specificFallback || fallback.entries[0];
      return {
        word: word || fallback.headword,
        lemma: '',
        translation: picked.translation,
        pos: picked.pos,
        pattern: '',
        notes: '',
        de_sentence: ''
      };
    }

    if (!word) return null;
    return { word, lemma: '', translation: '', pos: '', pattern: '', notes: '', de_sentence: '' };
  }

  function findEnglishForSentence(deSentence) {
    if (!deSentence) return '';
    const needle = cleanText(deSentence).toLowerCase();
    const rows = document.querySelectorAll('.sub-row-box');
    for (const row of rows) {
      const deEl = row.querySelector('.sentence-view[lang="de"]') || row.querySelector('[lang="de"]');
      const rowDe = cleanText(deEl?.textContent || '').toLowerCase();
      if (rowDe && (rowDe === needle || rowDe.includes(needle) || needle.includes(rowDe))) {
        const enEl =
          row.querySelector('[lang="en"] .dc-orig.dc-lang-en') ||
          row.querySelector('.dc-orig.dc-lang-en') ||
          row.querySelector('[lang="en"]');
        return cleanText(enEl?.textContent || '');
      }
    }
    return '';
  }

  function buildCardFromDrawerSense(senseEl, exampleDeSentence = null, specificFallback = null) {
    const drawer = extractDrawerData(senseEl, specificFallback);
    if (!drawer) return buildCardData(lastHoveredWordEl, true);

    const openWordEl = document.querySelector(
      '.sub-row-box .lln-word.lln-is-open-in-full-dict, .bottom-panel .lln-word.lln-is-open-in-full-dict'
    );
    const ctx = openWordEl ? extractRowContext(openWordEl) : null;
    const cached = drawer.word ? lastTooltipCache.get(drawer.word.toLowerCase()) : null;

    const deSentence = exampleDeSentence || drawer.de_sentence || ctx?.de_sentence || '';
    const matchedEnSentence =
      exampleDeSentence
        ? findEnglishForSentence(exampleDeSentence)
        : ctx?.de_sentence && deSentence === ctx.de_sentence
          ? ctx.en_sentence
          : findEnglishForSentence(deSentence);

    // If the drawer example has no English sentence translation, put the full
    // English description (definition + usage note) in the English sentence slot,
    // and keep the grammatical pattern (e.g. "sich als etw. (Nom.) / Adj. erweisen") in Notes.
    const enSentence = matchedEnSentence || drawer.notes || '';
    const notes = matchedEnSentence
      ? [drawer.pattern, drawer.notes].filter(Boolean).join(' — ')
      : drawer.pattern || '';

    return {
      word: drawer.word,
      lemma: cached?.lemma || drawer.lemma || '',
      translation: drawer.translation || cached?.translation || '',
      de_sentence: deSentence,
      en_sentence: enSentence,
      pos: drawer.pos || '',
      notes
    };
  }

  function buildCardData(wordEl, preferDrawer = false) {
    const ctx = wordEl ? extractRowContext(wordEl) : {
      word: '',
      de_sentence: '',
      en_sentence: ''
    };

    const tooltip = extractHoverTooltipData();
    const cached = ctx.word ? lastTooltipCache.get(ctx.word.toLowerCase()) : null;
    const drawer = extractDrawerData();

    const drawerMatches =
      drawer &&
      (preferDrawer ||
        !ctx.word ||
        drawer.word.toLowerCase() === ctx.word.toLowerCase() ||
        wordEl?.classList.contains('lln-is-open-in-full-dict'));

    const card = {
      word: ctx.word || (drawer?.word || ''),
      lemma: tooltip?.lemma || cached?.lemma || '',
      translation: '',
      de_sentence: ctx.de_sentence,
      en_sentence: ctx.en_sentence,
      pos: '',
      notes: ''
    };

    if (preferDrawer && drawer) {
      card.word = drawer.word || card.word;
      card.translation = drawer.translation || tooltip?.translation || cached?.translation || '';
      card.pos = drawer.pos || '';
      card.notes = drawer.notes || '';
    } else {
      card.translation = tooltip?.translation || cached?.translation || (drawerMatches ? drawer.translation : '') || '';
      if (drawerMatches) {
        card.pos = drawer.pos || '';
        card.notes = drawer.notes || '';
      }
    }

    return card;
  }

  function showToast(text, variant = 'ok') {
    const existing = document.querySelector('.lrf-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = `lrf-toast ${variant === 'warn' ? 'lrf-toast-warn' : variant === 'err' ? 'lrf-toast-err' : ''}`;
    toast.textContent = text;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3200);
  }

  function closeModal() {
    if (activeModal) {
      activeModal.remove();
      activeModal = null;
    }
    if (activeBackdrop) {
      activeBackdrop.remove();
      activeBackdrop = null;
    }
  }

  function openSaveModal(initialCard, anchorX, anchorY) {
    closeModal();

    const backdrop = document.createElement('div');
    backdrop.className = 'lrf-modal-backdrop';
    backdrop.addEventListener('click', closeModal);

    const modal = document.createElement('div');
    modal.className = 'lrf-modal';
    modal.addEventListener('click', (e) => e.stopPropagation());
    modal.addEventListener('keydown', (e) => {
      // Prevent Language Reactor keyboard shortcuts (space/arrows/etc.) while typing
      e.stopPropagation();
      if (e.key === 'Escape') closeModal();
    });

    const escapeHtml = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    modal.innerHTML = `
      <div class="lrf-modal-header">
        <div class="lrf-modal-title"><span class="lrf-badge"></span> Save to Flashcards</div>
        <button type="button" class="lrf-close-btn" aria-label="Close">&times;</button>
      </div>
      <form class="lrf-form">
        <div class="lrf-row">
          <div class="lrf-field">
            <label for="lrf-word">Word</label>
            <input id="lrf-word" name="word" type="text" value="${escapeHtml(initialCard.word)}" required />
          </div>
          <div class="lrf-field">
            <label for="lrf-lemma">Lemma / Article</label>
            <input id="lrf-lemma" name="lemma" type="text" placeholder="e.g. das Ziel" value="${escapeHtml(initialCard.lemma)}" />
          </div>
        </div>
        <div class="lrf-row">
          <div class="lrf-field">
            <label for="lrf-translation">Translation</label>
            <input id="lrf-translation" name="translation" type="text" value="${escapeHtml(initialCard.translation)}" placeholder="English meaning" required />
          </div>
          <div class="lrf-field">
            <label for="lrf-pos">Part of speech</label>
            <input id="lrf-pos" name="pos" type="text" placeholder="noun, verb..." value="${escapeHtml(initialCard.pos)}" />
          </div>
        </div>
        <div class="lrf-field">
          <label for="lrf-de">German sentence</label>
          <textarea id="lrf-de" name="de_sentence" rows="2">${escapeHtml(initialCard.de_sentence)}</textarea>
        </div>
        <div class="lrf-field">
          <label for="lrf-en">English sentence</label>
          <textarea id="lrf-en" name="en_sentence" rows="2">${escapeHtml(initialCard.en_sentence)}</textarea>
        </div>
        <div class="lrf-row">
          <div class="lrf-field">
            <label for="lrf-deck">Deck</label>
            <input id="lrf-deck" name="deck" type="text" value="German" />
          </div>
          <div class="lrf-field">
            <label for="lrf-notes">Notes (optional)</label>
            <input id="lrf-notes" name="notes" type="text" value="${escapeHtml(initialCard.notes)}" />
          </div>
        </div>
        <div id="lrf-gemini-status" class="lrf-gemini-status" hidden></div>
        <div class="lrf-actions">
          <button type="button" class="lrf-btn lrf-btn-gemini lrf-gemini-btn" title="Optionally look up / enrich this word with Gemini AI">✨ Gemini</button>
          <span class="lrf-actions-spacer"></span>
          <button type="button" class="lrf-btn lrf-btn-ghost lrf-cancel">Cancel</button>
          <button type="submit" class="lrf-btn lrf-btn-primary lrf-submit">Save card</button>
        </div>
      </form>
    `;

    document.body.appendChild(backdrop);
    document.body.appendChild(modal);
    activeBackdrop = backdrop;
    activeModal = modal;

    // Position near click/anchor, clamped inside viewport
    const rect = modal.getBoundingClientRect();
    let left = typeof anchorX === 'number' ? anchorX + 10 : (window.innerWidth - rect.width) / 2;
    let top = typeof anchorY === 'number' ? anchorY + 10 : (window.innerHeight - rect.height) / 2;
    left = Math.max(12, Math.min(left, window.innerWidth - rect.width - 12));
    top = Math.max(12, Math.min(top, window.innerHeight - rect.height - 12));
    modal.style.left = `${left}px`;
    modal.style.top = `${top}px`;

    // Pre-fill default deck from saved settings
    chrome.runtime.sendMessage({ type: 'GET_STATE' }, (resp) => {
      if (resp?.ok && resp.settings?.defaultDeck) {
        const deckInput = modal.querySelector('#lrf-deck');
        if (deckInput) deckInput.value = resp.settings.defaultDeck;
      }
    });

    modal.querySelector('.lrf-close-btn').addEventListener('click', closeModal);
    modal.querySelector('.lrf-cancel').addEventListener('click', closeModal);

    // Optional on-demand Gemini lookup (never runs automatically on Language Reactor)
    const geminiBtn = modal.querySelector('.lrf-gemini-btn');
    const geminiStatus = modal.querySelector('#lrf-gemini-status');
    geminiBtn.addEventListener('click', () => {
      const wordVal = cleanText(modal.querySelector('#lrf-word').value);
      if (!wordVal) return;

      geminiBtn.disabled = true;
      geminiBtn.textContent = '✨ Looking up...';
      geminiStatus.hidden = false;
      geminiStatus.className = 'lrf-gemini-status';
      geminiStatus.textContent = `Asking Gemini about "${wordVal}"...`;

      // Pass empty de_sentence so Gemini also generates a clean German example + English translation
      chrome.runtime.sendMessage({ type: 'LOOKUP_WORD', word: wordVal, de_sentence: '' }, (resp) => {
        geminiBtn.disabled = false;
        geminiBtn.textContent = '✨ Gemini';

        if (chrome.runtime.lastError || !resp?.ok) {
          geminiStatus.className = 'lrf-gemini-status warn';
          geminiStatus.textContent = `Lookup failed: ${resp?.error || chrome.runtime.lastError?.message || 'offline'}`;
          return;
        }

        const d = resp.data || {};
        if (d.lemma) modal.querySelector('#lrf-lemma').value = d.lemma;
        if (d.translation) modal.querySelector('#lrf-translation').value = d.translation;
        if (d.pos) modal.querySelector('#lrf-pos').value = d.pos;
        if (d.de_sentence) modal.querySelector('#lrf-de').value = d.de_sentence;
        if (d.en_sentence) modal.querySelector('#lrf-en').value = d.en_sentence;
        if (d.notes) modal.querySelector('#lrf-notes').value = d.notes;

        if (resp.provider === 'gemini') {
          geminiStatus.className = 'lrf-gemini-status';
          geminiStatus.textContent = `Enhanced via ${d.model || 'Gemini'} — review & edit if needed`;
        } else {
          const reason = resp.geminiError ? ` — ${resp.geminiError}` : '';
          geminiStatus.className = 'lrf-gemini-status warn';
          geminiStatus.textContent = `Fallback (${resp.provider || 'dictionary'})${reason}`;
        }
      });
    });

    // Focus translation if missing, else word
    const focusTarget = initialCard.translation
      ? modal.querySelector('#lrf-lemma') || modal.querySelector('#lrf-word')
      : modal.querySelector('#lrf-translation');
    setTimeout(() => focusTarget?.focus(), 0);

    modal.querySelector('.lrf-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const submitBtn = modal.querySelector('.lrf-submit');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';

      const formData = new FormData(e.target);
      const card = {
        word: formData.get('word'),
        lemma: formData.get('lemma'),
        translation: formData.get('translation'),
        pos: formData.get('pos'),
        de_sentence: formData.get('de_sentence'),
        en_sentence: formData.get('en_sentence'),
        deck: formData.get('deck'),
        notes: formData.get('notes')
      };

      chrome.runtime.sendMessage({ type: 'SAVE_CARD', card }, (resp) => {
        if (chrome.runtime.lastError) {
          showToast(`Extension error: ${chrome.runtime.lastError.message}`, 'err');
          submitBtn.disabled = false;
          submitBtn.textContent = 'Save card';
          return;
        }
        closeModal();
        if (resp?.ok && resp.synced) {
          showToast(`Saved "${card.lemma || card.word}" to cloud ✓`);
        } else if (resp?.ok && resp.queued) {
          showToast(`Queued "${card.lemma || card.word}" offline (open popup to sync)`, 'warn');
        } else {
          showToast(`Failed to save: ${resp?.error || 'Unknown error'}`, 'err');
        }
      });
    });
  }

  // Track hovered word and cache tooltip data for instant right-click capture
  document.addEventListener(
    'mouseover',
    (e) => {
      const wordEl = isTranscriptWord(e.target);
      if (wordEl) {
        lastHoveredWordEl = wordEl;
        lastHoveredWordText = cleanText(wordEl.textContent || '');
      }
    },
    true
  );

  // Capture-phase contextmenu listener beats Language Reactor's preventDefault()
  document.addEventListener(
    'contextmenu',
    (e) => {
      const wordEl = isTranscriptWord(e.target);
      if (!wordEl) return;

      e.preventDefault();
      e.stopPropagation();

      const card = buildCardData(wordEl, false);
      openSaveModal(card, e.clientX, e.clientY);
    },
    true
  );

  // Close modal with Escape even if focus is outside modal
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && activeModal) {
        closeModal();
      }
    },
    true
  );

  // Observe DOM to cache hover tooltip data and inject "+ Flashcard" buttons
  function enhancePopups() {
    // 1. Hover tooltip
    const popper = document.querySelector('div[data-hover-dict-popper]');
    if (popper) {
      const translation = cleanText(popper.querySelector('.lln-hover-dict-translation')?.textContent || '');
      const lemma = cleanText(popper.querySelector('.lln-hover-dict-meta[lang="de"]')?.textContent || '');
      if (lastHoveredWordText && (translation || lemma)) {
        lastTooltipCache.set(lastHoveredWordText.toLowerCase(), { translation, lemma });
      }
      if (!popper.querySelector('.lrf-inline-btn')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lrf-inline-btn';
        btn.textContent = '+ Flashcard';
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const card = buildCardData(lastHoveredWordEl, false);
          openSaveModal(card, e.clientX, e.clientY);
        });
        popper.appendChild(btn);
      }
    }

    // 2. Full dictionary drawer: add "+ Flashcard" to every sense AND every example sentence
    const drawer = document.querySelector('.lri-Main-dict .MuiDrawer-paper');
    if (drawer) {
      // 2a. Per-sense button (placed as sibling, never inside .sense-translation)
      drawer.querySelectorAll('li.lln-sense').forEach((sense) => {
        if (sense.querySelector('.lrf-drawer-btn')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lrf-inline-btn lrf-drawer-btn';
        btn.textContent = '+ Flashcard';
        btn.title = 'Save this meaning (and its example) to flashcards';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const card = buildCardFromDrawerSense(sense, null);
          openSaveModal(card, e.clientX - 260, e.clientY);
        });
        const posEl = sense.querySelector('.sense-pos');
        const transEl = sense.querySelector('.sense-translation');
        const titleMain = sense.querySelector('.sense-title-main');
        if (posEl && posEl.parentNode) {
          posEl.parentNode.insertBefore(btn, posEl.nextSibling);
        } else if (transEl && transEl.parentNode) {
          transEl.parentNode.insertBefore(btn, transEl.nextSibling);
        } else if (titleMain) {
          titleMain.appendChild(btn);
        } else {
          sense.appendChild(btn);
        }
      });

      // 2a-fallback. Plain fallback dictionary format (e.g. words without li.lln-sense like "Bräuche")
      const fallback = findFallbackDict(drawer);
      if (fallback) {
        fallback.entries.forEach((entry) => {
          if (entry.el.querySelector('.lrf-drawer-btn')) return;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'lrf-inline-btn lrf-drawer-btn';
          btn.textContent = '+ Flashcard';
          btn.title = 'Save this translation to flashcards';
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const card = buildCardFromDrawerSense(null, null, entry);
            openSaveModal(card, e.clientX - 260, e.clientY);
          });
          entry.el.appendChild(btn);
        });
      }

      // 2b. Per-example button on sense examples & "Examples: Current text"
      drawer.querySelectorAll('.lln-word-example.sentence-row').forEach((row) => {
        if (row.querySelector('.lrf-example-btn')) return;
        const deEl = row.querySelector('span.sentence-view[lang="de"]') || row.querySelector('span[lang="de"]');
        if (!deEl) return;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lrf-inline-btn lrf-example-btn';
        btn.textContent = '+ Card';
        btn.title = 'Save word with this example sentence';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const owningSense = row.closest('li.lln-sense');
          const exSentence = cleanElementText(deEl);
          const card = buildCardFromDrawerSense(owningSense, exSentence);
          openSaveModal(card, e.clientX - 260, e.clientY);
        });

        const starWrap = row.querySelector('.star-and-menu-buttons');
        if (starWrap && starWrap.parentNode) {
          starWrap.parentNode.insertBefore(btn, starWrap);
        } else {
          row.appendChild(btn);
        }
      });
    }
  }

  let rafPending = false;
  const observer = new MutationObserver(() => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      enhancePopups();
    });
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });
})();
