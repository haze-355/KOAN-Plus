(() => {
  "use strict";

  const divider = /^[\s*\-=―─━_・~]{3,}$/;
  const leadIn = /^[*※・\s]*(?:English follows Japanese\.?|Japanese follows English\.?|英語版は下記.*|以下、?英語.*|日本語は下記.*)$/i;
  const address = /(?:https?:\/\/|www\.)[^\s<>()\[\]{}、。]+|(?:mailto:)?\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi;
  const bareUrlLine = /^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?:[/#?]\S*)?$/i;
  const contactLine = /^(?:e[-\s]?mail|mail|tel)\s*:/i;
  const englishLabel = /^(?:theme|apply|deadline|awards?|contact|date(?:\s*(?:&|and)\s*time)?|time|venue|title|registration|event overview|schedule|location|eligibility|how to apply|application|organizer|fee|speaker|program|call for participants)\s*:/i;
  const titleJoiner = /^(?:the|and|for|with|from|about|into|over|under)$/i;
  const calendarWords = /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|am|pm|noon|midnight|jst|utc|gmt|[ecmp][sd]t|at|to)\b/gi;

  const japaneseTitleLetter = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
  const japaneseTitlePair = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}].*?[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/su;
  const englishTitleWords = /\b(?:[A-Za-z]{2,}|[AaI])\b/g;
  const substantiveTitleWords = /\b(?:[A-Za-z]{3,}|[A-Z]{2})\b/g;
  const titleBrackets = new Map([
    ['(', ')'], ['（', '）'], ['[', ']'], ['［', '］'], ['【', '】'], ['「', '」'], ['『', '』'],
  ]);
  const titleSeparator = /[/／_]/;
  const compoundTitleSeparator = /[/／:：]/;
  const titleDigit = /[0-9０-９]/;

  function isJapaneseTitle(text) {
    // A category badge alone can precede a monolingual English title.
    const subject = text.replace(/^(?:【[^】]+】\s*)+(?=\S)/, '');
    return japaneseTitlePair.test(subject.normalize('NFKC'));
  }

  function isEnglishTitle(text, minimumWords = 2, words = englishTitleWords) {
    const normalized = text.normalize('NFKC');
    const hasNonLatinLetters = /[^\P{L}\p{Script=Latin}]/u.test(normalized);
    if (hasNonLatinLetters || bareUrlLine.test(normalized) || normalized.replace(address, ' ') !== normalized) return false;
    if (/\d/.test(normalized) && !/\p{L}/u.test(normalized.replace(calendarWords, ''))) return false;
    return (normalized.match(words)?.length ?? 0) >= minimumWords;
  }

  function isTrailingEnglishTitle(text) {
    const normalized = text.normalize('NFKC');
    // A token such as Zoom/Teams counts once, even when it contains multiple words.
    const wordCount = normalized.split(/\s+/).filter(token => token.match(englishTitleWords)).length;
    const slashPair = /^[^\s/]+\s*\/\s*[^\s/]+$/.test(normalized);
    return (wordCount >= 3 || wordCount === 2 && normalized.length >= 16 && !slashPair)
      && isEnglishTitle(normalized);
  }

  function splitBracketedTitle(title, start, end) {
    const opening = title[start];
    if (!/[（(\[［]/.test(opening)) return null;
    const ja = title.slice(0, start).trimEnd();
    if (!isJapaneseTitle(ja)) return null;
    const enclosed = title.slice(start + 1, end).trim();
    const continuation = title.slice(end + 1).trim();
    if (!continuation) return isTrailingEnglishTitle(enclosed) ? { ja, en: enclosed } : null;

    // In a continuation such as "(Update No. 4) Service Status", keep the parenthetical.
    const en = title.slice(start);
    if (/[（(]/.test(opening) && /^[A-Za-z0-9]/.test(continuation.normalize('NFKC'))
      && isEnglishTitle(enclosed, 1) && isEnglishTitle(continuation, 1) && isEnglishTitle(en, 3)) return { ja, en };
    return null;
  }

  function splitTitleAtBoundary(title, compound = false) {
    const separator = compound ? compoundTitleSeparator : titleSeparator;
    // Ignore separators inside addresses while keeping indexes into the original subject.
    const candidates = title.replace(address, match => ' '.repeat(match.length));
    const closingBrackets = [];
    let bracketStart = 0;
    for (let index = 0; index < candidates.length; index++) {
      const character = candidates[index];
      const closing = titleBrackets.get(character);
      if (closing) {
        if (!closingBrackets.length) bracketStart = index;
        closingBrackets.push(closing);
        continue;
      }
      if (character === closingBrackets[closingBrackets.length - 1]) {
        closingBrackets.pop();
        if (!closingBrackets.length && (!compound || index === candidates.length - 1)) {
          const split = splitBracketedTitle(title, bracketStart, index);
          if (split) return split;
        }
        continue;
      }
      if (closingBrackets.length || !separator.test(character)) continue;
      if (character !== '_' && titleDigit.test(title[index - 1] ?? '') && titleDigit.test(title[index + 1] ?? '')) continue;
      const ja = title.slice(0, index).trimEnd();
      const en = title.slice(index + 1).replace(/^_+/, '').trimStart();
      // The first valid boundary keeps any later slashes in the English subject.
      if (isJapaneseTitle(ja) && isEnglishTitle(en)) return { ja, en };
    }
    return null;
  }

  function splitKoanNoticeTitle(title) {
    const subject = title.trim();
    const prefix = subject.match(/^【([^:：】]+)[:：]([^】]+)】\s*/);
    if (prefix) {
      const [, rawJa, rawEn] = prefix;
      const ja = rawJa.trim();
      const en = rawEn.trim();
      if (japaneseTitleLetter.test(ja.normalize('NFKC')) && isEnglishTitle(en, 1, substantiveTitleWords)) {
        const body = splitTitleAtBoundary(subject.slice(prefix[0].length), true);
        return body ? { ja: `【${ja}】${body.ja}`, en: `[${en}] ${body.en}` } : null;
      }
    }
    return splitTitleAtBoundary(subject);
  }

  function classify(segment) {
    const normalized = segment.text.normalize('NFKC').trim();
    const plain = !segment.structured && !segment.linked;
    if (plain) {
      if (!normalized) return { ...segment, kind: 'blank' };
      if (divider.test(normalized)) return { ...segment, kind: 'divider' };
      if (normalized.length <= 80 && leadIn.test(normalized)) return { ...segment, kind: 'leadIn' };
      const label = normalized.replace(/\s*:$/, '')
        .replace(/^(?:【([^】]+)】|\[([^\]]+)\]|\(([^)]+)\))$/, '$1$2$3').trim().replace(/\s*:$/, '');
      if (/^english(?:\s+version)?$/i.test(label)) return { ...segment, kind: 'enLabel' };
      if (/^日本語(?:版)?$/.test(label)) return { ...segment, kind: 'jaLabel' };
    }
    const wordsOnly = normalized.replace(address, ' ').trim();
    if (!segment.structured && (contactLine.test(wordsOnly) || bareUrlLine.test(wordsOnly))) {
      return { ...segment, kind: 'neutral' };
    }
    const jaChars = wordsOnly.replace(/・/g, '').match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g)?.length ?? 0;
    const englishWords = wordsOnly.match(/\b[a-z]{3,}(?:['’][a-z]+)?\b/gi) ?? [];
    const heading = englishLabel.test(wordsOnly.replace(/^\[([^\]]+)\]$/, '$1:'));
    const dateOnly = !segment.structured && /\d/.test(wordsOnly) && !/\p{L}/u.test(wordsOnly.replace(calendarWords, ''));
    const letters = wordsOnly.match(/\p{L}/gu)?.length ?? 0;
    const asciiLetters = wordsOnly.match(/[a-z]/gi)?.length ?? 0;
    if ((heading || englishWords.length >= 2 && !dateOnly) && (!jaChars || jaChars <= 2 && asciiLetters >= letters * 0.85)) {
      const enProse = heading || englishWords.some(word => /^[a-z]/.test(word) && !titleJoiner.test(word))
        || englishWords.length >= 8 && /[.!?]$/.test(wordsOnly);
      return { ...segment, kind: 'en', enWords: englishWords.length, enProse };
    }
    return { ...segment, kind: jaChars ? 'ja' : 'neutral', jaChars };
  }

  const isLanguage = ({ kind }) => kind === 'ja' || kind === 'en';
  const isLabel = ({ kind }) => kind === 'jaLabel' || kind === 'enLabel';
  const isBlank = ({ kind }) => kind === 'blank';

  function footerBoundary(segments) {
    const dividerIndex = segments.findLastIndex(segment => segment.kind === 'divider');
    const bodyEnd = segments.findLastIndex(isLanguage) + 1;
    const candidates = [];
    if (dividerIndex > 0 && segments.slice(0, dividerIndex).findLast(segment => !isBlank(segment))?.kind === 'en') {
      candidates.push({ bodyEnd: dividerIndex, start: dividerIndex + 1, needsContact: false });
    }
    if (bodyEnd > 0) candidates.push({ bodyEnd, start: bodyEnd, needsContact: true });
    return candidates.find(({ start, needsContact }) => {
      const lines = segments.slice(start).filter(segment => !isBlank(segment));
      return lines.length >= 1 && lines.length <= 4 && lines.every(({ structured, kind }) =>
        !structured && (kind === 'neutral' || !needsContact && kind === 'ja'))
        && lines.reduce((length, line) => length + line.text.trim().length, 0) <= 200
        && (!needsContact || lines.some(({ text, linked }) => {
          const line = text.normalize('NFKC').trim();
          return linked || contactLine.test(line) || bareUrlLine.test(line) || line.replace(address, '') !== line;
        }));
    });
  }

  function addEvidence(evidence, segment, direction) {
    if (segment.kind === 'ja') {
      evidence.ja += direction;
      evidence.jaChars += segment.jaChars * direction;
    }
    if (segment.kind === 'en') {
      evidence.en += direction;
      evidence.enWords += segment.enWords * direction;
      if (segment.enProse) evidence.enProse += direction;
    }
  }

  const confidentlyJapanese = ({ ja, en, jaChars, enProse }) => jaChars >= 20 && ja >= en * 9 && enProse === 0;
  const confidentlyEnglish = ({ ja, en, jaChars, enWords, enProse }) =>
    (enWords >= 12 || en >= 2 && enWords >= 8) && en >= ja * 9 && jaChars <= 4 && enProse > 0;

  function findSplit(segments, footer) {
    const anchors = segments.flatMap((segment, index) => isLanguage(segment) ? [{ segment, index }] : []);
    const first = { ja: 0, en: 0, jaChars: 0, enWords: 0, enProse: 0 };
    const second = { ...first };
    for (const { segment } of anchors) addEvidence(second, segment, 1);
    let best;
    let tied = false;
    for (let i = 1; i < anchors.length; i++) {
      const previous = anchors[i - 1];
      const boundary = anchors[i].index;
      addEvidence(first, previous.segment, 1);
      addEvidence(second, previous.segment, -1);
      const jaFirst = confidentlyJapanese(first) && confidentlyEnglish(second);
      if (!jaFirst && !(confidentlyEnglish(first) && confidentlyJapanese(second))) continue;
      const gap = segments.slice(previous.index + 1, boundary);
      const dividerIndex = gap.findLastIndex(segment => segment.kind === 'divider');
      const hasLabel = gap.some(({ kind }) => kind === (jaFirst ? 'enLabel' : 'jaLabel'));
      const score = (dividerIndex >= 0 || hasLabel ? 0 : anchors.length)
        + (jaFirst ? first.en + second.ja : first.ja + second.en);
      if (!best || score < best.score) {
        best = { boundary, dividerIndex: dividerIndex < 0 ? -1 : previous.index + 1 + dividerIndex, jaFirst, score };
        tied = false;
      } else if (score === best.score) tied = true;
    }
    if (!best || tied) return null;
    const { boundary, dividerIndex, jaFirst } = best;
    const leading = segments.slice(0, boundary).map((segment, index) => index === dividerIndex ? null : segment);
    const trailing = segments.slice(boundary);
    return { ja: jaFirst ? leading : trailing, en: jaFirst ? trailing : leading, footer };
  }

  function splitBody(segments) {
    const start = segments.findIndex(segment => !isBlank(segment) && segment.kind !== 'leadIn');
    if (start < 0) return null;
    const body = segments.slice(start);
    const footer = footerBoundary(body);
    return (footer && findSplit(body.slice(0, footer.bodyEnd), body.slice(footer.start))) ?? findSplit(body, []);
  }

  const detailForm = '#keijiDeleteGakuseiForm, #keijiDetailForm, #keijiConfirmForm';
  const bodySelector = '[id*="keijiHonbun" i], [id*="keijiBody" i], [id*="keijiNaiyo" i], .keijiHonbun, .keijiBody, .keijiNaiyo, #noticeBody, #notice-body, .notice-body, #noticeContent, #notice-content, .notice-content, [data-notice-body]';
  const titleSelector = '#keijiTitle, #noticeTitle, .keijiTitle, .keiji-title, .notice-title, [data-notice-title]';
  const bodyLabel = /^(?:掲示内容|掲示本文|掲示文|内容|本文|記事|notice\s+(?:content|body)|body)$/i;
  const labelText = element => element.textContent.normalize('NFKC').trim().replace(/\s*:\s*$/, '');

  function noticeElements() {
    if (!/^\/campusweb\/campussquare\.do(?:;jsessionid=[^/]+)?$/i.test(location.pathname)) return null;
    const form = document.querySelector(detailForm);
    const event = new URL(location.href).searchParams.get('_eventId');
    if (!form && !['displayMidoku', 'confirm', 'detail'].includes(event)) return null;
    if (document.querySelector('#keijiSearchForm, #portal-body, input[type="password"], [data-koan-plus-language]')) return null;
    const bodies = Array.from(document.querySelectorAll(bodySelector));
    const explicit = bodies.filter(element => !bodies.some(outer => outer !== element && outer.contains(element)));
    const scope = form ?? document;
    const [body, extra] = explicit.length ? explicit : Array.from(scope.querySelectorAll('tr, dt')).flatMap(field => {
      const label = field.matches('dt') ? field : field.cells[0];
      const value = field.matches('dt') ? field.nextElementSibling : field.cells[1];
      return label && value && bodyLabel.test(labelText(label))
        && (value.matches('dd') || field.cells?.length === 2) ? [value] : [];
    });
    if (!body || extra || !body.isConnected || body.closest('[hidden], [aria-hidden="true"]')) return null;

    const titleElement = scope.querySelector(titleSelector) ?? document.querySelector(titleSelector)
      ?? Array.from(scope.querySelectorAll('tr')).find(row =>
        row.cells.length === 2 && /^(?:表題|件名|掲示タイトル|title|subject)$/i.test(labelText(row.cells[0])))?.cells[1]
      ?? (form && Array.from(form.querySelectorAll('h1, h2, h3')).find(heading => !body.contains(heading)
        && !/^(?:掲示参照|掲示板|掲示一覧|掲示詳細|notice detail)$/i.test(labelText(heading))));
    if (!form && !titleElement) return null;
    // A title cell may have separate genre and importance badges after its subject.
    const title = titleElement && Array.from(titleElement.childNodes).map(node =>
      node.nodeType === Node.ELEMENT_NODE && node.matches('span') && node.childNodes.length === 1 ? node.firstChild : node,
    ).find(node => node?.nodeType === Node.TEXT_NODE && node.data.trim());
    return { body, title };
  }

  const blockTags = new Set('ADDRESS ARTICLE ASIDE BLOCKQUOTE DIV DL DD DT H1 H2 H3 H4 H5 H6 P PRE SECTION'.split(' '));
  const structuredTags = new Set(['OL', 'UL', 'TABLE']);
  const excluded = 'script, style, template, noscript, [hidden], [aria-hidden="true"]';
  const sharedContent = 'button, input, select, textarea, iframe, object, audio, video, a[download]';
  const preservesLines = /^(?:pre|break-spaces)/;
  const DISPLAY_LANGUAGE_KEY = 'koan-plus-display-language';

  function isAttachment(element) {
    return element.matches('a') && /download|attach(?:ment|file)|keijifile/i.test(
      `${element.getAttribute('href') ?? ''} ${element.getAttribute('onclick') ?? ''}`,
    );
  }

  function readSegments(body) {
    const segments = [];
    const shared = new Set();
    let line;
    const endLine = () => {
      if (line) segments.push(classify(line));
      line = undefined;
    };
    const add = (text, part, linked = false, structured = false) => {
      line ??= { text: '', parts: [], linked: false, structured };
      line.text += text;
      line.parts.push(part);
      line.linked ||= linked;
    };

    function visit(parent, preformatted, linked) {
      for (const node of parent.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          let from = 0;
          if (preformatted) {
            for (const match of node.data.matchAll(/\r\n?|\n/g)) {
              const to = match.index + match[0].length;
              add(node.data.slice(from, match.index), { node, from, to }, linked);
              endLine();
              from = to;
            }
          }
          if (from < node.length) {
            add(node.data.slice(from).replace(/[\t\r\n\f ]+/g, ' '), { node, from, to: node.length }, linked);
          }
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE || node.matches(excluded)) continue;
        const tag = node.tagName;
        const structured = structuredTags.has(tag);
        const blockTag = blockTags.has(tag);
        const leaf = tag === 'BR' || tag === 'IMG' || tag === 'HR';
        // Bare separators need neither inherited whitespace nor block layout.
        const style = leaf && !node.hasAttributes() ? null : getComputedStyle(node);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
        if (node.matches(sharedContent) || isAttachment(node)) {
          shared.add(node);
        } else if (tag === 'BR') {
          add('', { node }, linked);
          endLine();
        } else if (tag === 'IMG') {
          add(node.alt, { node }, linked);
        } else if (tag === 'HR' || structured) {
          endLine();
          add(structured ? node.textContent : '---', { node }, Boolean(node.querySelector('a')), structured);
          endLine();
        } else {
          const block = blockTag || /^(?:block|flex|grid|list-item)$/.test(style.display);
          if (block) endLine();
          visit(node, preservesLines.test(style.whiteSpace), linked || node.matches('a'));
          if (block) endLine();
        }
      }
    }

    visit(body, preservesLines.test(getComputedStyle(body).whiteSpace), false);
    endLine();
    return { segments, shared };
  }

  const jaMask = 1;
  const enMask = 2;
  const bothLanguages = jaMask | enMask;
  const languageName = ['omit', 'ja', 'en', 'both'];

  function recordLanguageParts(body, segments, shared, split) {
    const ja = new Set(split.ja.filter(segment => segment && !isLabel(segment)));
    const en = new Set(split.en.filter(segment => segment && !isLabel(segment)));
    const footer = new Set(split.footer);
    const masks = new Map(Array.from(shared, node => [node, bothLanguages]));
    const textParts = new Map();
    for (const segment of segments) {
      const mask = footer.has(segment) ? bothLanguages : (ja.has(segment) ? jaMask : 0) | (en.has(segment) ? enMask : 0);
      for (const { node, from, to } of segment.parts) {
        masks.set(node, (masks.get(node) ?? 0) | mask);
        if (from === undefined) continue;
        const parts = textParts.get(node) ?? [];
        const last = parts[parts.length - 1];
        if (last?.mask === mask) last.to = to;
        else parts.push({ from, to, mask });
        textParts.set(node, parts);
      }
    }

    function collect(node) {
      if (masks.has(node)) return masks.get(node);
      let mask;
      for (const child of node.childNodes) {
        const childMask = collect(child);
        if (childMask !== undefined) mask = (mask ?? 0) | childMask;
      }
      if (mask !== undefined) masks.set(node, mask);
      return mask;
    }
    collect(body);

    // Mark the smallest native blocks that differ from their parent. Only text
    // crossing a language boundary needs a new element.
    const undo = [];
    function annotate(node, parentMask) {
      const mask = masks.get(node);
      if (mask === undefined) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const parts = textParts.get(node);
        if (parts.length === 1 && mask === parentMask) return;
        const fragment = document.createDocumentFragment();
        for (const { from, to, mask: partMask } of parts) {
          const text = node.data.slice(from, to);
          if (partMask === parentMask) fragment.append(text);
          else {
            const span = document.createElement('span');
            span.dataset.koanPlusLanguagePart = languageName[partMask];
            span.textContent = text;
            fragment.append(span);
          }
        }
        const replacements = Array.from(fragment.childNodes);
        node.replaceWith(fragment);
        undo.push(() => {
          replacements[0]?.replaceWith(node);
          for (const part of replacements.slice(1)) part.remove();
        });
      } else {
        if (mask !== parentMask) {
          node.dataset.koanPlusLanguagePart = languageName[mask];
          undo.push(() => { delete node.dataset.koanPlusLanguagePart; });
        }
        for (const child of Array.from(node.childNodes)) annotate(child, mask);
      }
    }

    for (const child of Array.from(body.childNodes)) annotate(child, bothLanguages);
    return () => undo.forEach(restore => restore());
  }

  function enhanceNotice() {
    const elements = noticeElements();
    if (!elements) return;
    const { body, title } = elements;
    const { segments, shared } = readSegments(body);
    const split = splitBody(segments);
    if (!split) return;

    let restoreBody;
    const originalTitle = title?.data;
    const originalLang = body.getAttribute('lang');
    const titles = title && splitKoanNoticeTitle(title.data);
    const select = value => {
      // Keep the content script's fallback in sync with src/i18n.
      const supported = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko'];
      const language = supported.includes(value) ? value :
        navigator.languages.map(tag => /^(ja|en|zh|ko)(?:-|$)/i.exec(tag)?.[1].toLowerCase())
          .find(Boolean) || 'ja';
      if (language !== 'ja' && language !== 'en') {
        if (!restoreBody) return;
        restoreBody();
        restoreBody = undefined;
        delete body.dataset.koanPlusLanguage;
        if (originalLang === null) body.removeAttribute('lang');
        else body.lang = originalLang;
        if (titles) title.data = originalTitle;
        return;
      }
      restoreBody ??= recordLanguageParts(body, segments, shared, split);
      body.dataset.koanPlusLanguage = language;
      body.lang = language;
      if (titles) title.data = titles[language];
    };

    const storage = globalThis.browser?.storage ?? globalThis.chrome?.storage;
    if (!storage) {
      select();
      return;
    }
    let changed = false;
    storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[DISPLAY_LANGUAGE_KEY]) return;
      changed = true;
      select(changes[DISPLAY_LANGUAGE_KEY].newValue);
    });
    void storage.local.get(DISPLAY_LANGUAGE_KEY).then(values => {
      if (!changed) select(values[DISPLAY_LANGUAGE_KEY]);
    }).catch(() => {
      if (!changed) select();
    });
  }

  enhanceNotice();
})();
