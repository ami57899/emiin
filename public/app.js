/* =============================================================
   Mansik — логика интерфейса
   ============================================================= */

'use strict';

const LS = { chats: 'emiin.chats', settings: 'emiin.settings' };
const MEDIA_DB = 'emiin.media';

const PROVIDERS = [
  { id: 'anthropic', name: 'Claude' },
  { id: 'gemini', name: 'Gemini' },
  { id: 'groq', name: 'Groq' },
  { id: 'yandex', name: 'ЯндексGPT' },
  { id: 'openai', name: 'OpenAI' },
  { id: 'openrouter', name: 'OpenRouter' },
];

const MODEL_OPTIONS = {
  anthropic: [
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-1',
    'claude-opus-4-8',
    'claude-sonnet-4-6',
  ],
  gemini: [
    'gemini-3.8-flash',
    'gemini-4-argon',
    'gemini-3.6-flash',
    'gemini-3.1-pro-preview',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
  ],
  yandex: [
    'yandexgpt/latest',
    'yandexgpt-lite/latest',
    'deepseek-v4.1-flash/latest',
  ],
  openai: [
    'gpt-4o-mini',
    'gpt-4o',
    'gpt-4.1',
    'gpt-4.1-mini',
    'o4-mini',
  ],
  openrouter: [
    'openai/gpt-4o-mini',
    'openai/gpt-4o',
    'anthropic/claude-3.5-sonnet',
    'google/gemini-2.0-flash-001',
  ],
  groq: ['openai/gpt-oss-120b'],
};

const SUGGESTIONS = [
  'Составь план на сегодня',
  'Объясни простыми словами, что такое нейросеть',
  'Придумай идею для нового проекта',
  'Напиши текст поздравления с днём рождения',
];

const defaultSettings = {
  provider: 'anthropic',
  model: '',
  system: 'Ты — Mansik, дружелюбный и полезный помощник. Отвечай на русском языке, понятно и по делу. Когда спрашивают, кто тебя создал, говори: «Меня создал Ахметханов Магомед-Амин Геланиевич — 12-летний школьник из города Грозный в Чеченской Республике».',
  temperature: 0.7,
  maxTokens: 8192,
  theme: 'dark',
  speechVoiceURI: '',
};
const LEGACY_DEFAULT_SYSTEM = 'Ты — ЭмИИн, дружелюбный и полезный помощник. Отвечай на русском языке, понятно и по делу.';
const OLD_MANSIK_DEFAULT_SYSTEM =
  'Ты — Mansik, дружелюбный и полезный помощник. Отвечай на русском языке, понятно и по делу.';

// ---------------------------------------------------------------
//  Состояние
// ---------------------------------------------------------------

let config = { providers: {}, defaults: {} };
let configReady = false;
let configPromise = Promise.resolve();
let chats = [];
let currentId = null;
let settings = { ...defaultSettings };
let pendingImages = []; // [{ mime, data }]
let streaming = false;
let abortCtrl = null;
let streamEl = null; // DOM-элемент, куда идёт потоковый текст
let mediaDbPromise = null;
let activeSpeechUtterance = null;
const speechStopButtons = new Set();
const generatedMediaUrls = new Set();

// ---------------------------------------------------------------
//  Короткие утилиты
// ---------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function getCurrentChat() {
  return chats.find((c) => c.id === currentId) || null;
}

function providerName() {
  return PROVIDERS.find((p) => p.id === settings.provider)?.name || settings.provider;
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.hidden = true), 3200);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

function saveChats() {
  try {
    localStorage.setItem(LS.chats, JSON.stringify(chats));
  } catch {
    toast('Не удалось сохранить чаты (память браузера заполнена)');
  }
}

function saveSettings() {
  try {
    localStorage.setItem(LS.settings, JSON.stringify(settings));
  } catch {}
}

// ---------------------------------------------------------------
//  Тема
// ---------------------------------------------------------------

function applyTheme(choice) {
  let t = choice === 'auto'
    ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : choice;
  document.documentElement.setAttribute('data-theme', t);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#060913' : '#eef1fb');
}

// ---------------------------------------------------------------
//  Рендер: markdown, сообщения, список чатов
// ---------------------------------------------------------------

function addCopyBtn(pre) {
  const btn = document.createElement('button');
  btn.className = 'copy-btn';
  btn.textContent = 'Копировать';
  btn.onclick = async () => {
    const code = pre.querySelector('code')?.innerText || pre.innerText;
    await copyText(code);
    btn.textContent = 'Скопировано ✓';
    setTimeout(() => (btn.textContent = 'Копировать'), 1500);
  };
  pre.appendChild(btn);
}

function renderMarkdown(text) {
  const div = document.createElement('div');
  if (window.marked) {
    let html;
    try {
      html = window.marked.parse(text || '');
    } catch {
      html = escapeHtml(text);
    }
    div.innerHTML = html;
    div.querySelectorAll('pre code').forEach((code) => {
      try {
        if (window.hljs) window.hljs.highlightElement(code);
      } catch {}
    });
    div.querySelectorAll('pre').forEach(addCopyBtn);
  } else {
    div.classList.add('plain-text');
    div.textContent = text || '';
  }
  return div;
}

function makeToolBtn(label, onclick) {
  const b = document.createElement('button');
  b.className = 'msg-tool';
  b.textContent = label;
  b.onclick = onclick;
  return b;
}

function speak(text) {
  if (!('speechSynthesis' in window)) {
    toast('Озвучивание не поддерживается этим браузером');
    return;
  }
  stopSpeaking();
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>\[\]()~]/g, '')
    .slice(0, 2500);
  if (!plain.trim()) return;

  const u = new SpeechSynthesisUtterance(plain);
  const voice = selectRussianVoice();
  u.lang = voice ? voice.lang : 'ru-RU';
  if (voice) u.voice = voice;
  activeSpeechUtterance = u;
  u.onend = u.onerror = () => {
    if (activeSpeechUtterance === u) {
      activeSpeechUtterance = null;
      syncSpeechStopButtons();
    }
  };
  syncSpeechStopButtons();
  speechSynthesis.speak(u);
}

function stopSpeaking() {
  if (!('speechSynthesis' in window)) return;
  activeSpeechUtterance = null;
  speechSynthesis.cancel();
  syncSpeechStopButtons();
}

function syncSpeechStopButtons() {
  for (const button of speechStopButtons) {
    if (!button.isConnected) {
      speechStopButtons.delete(button);
      continue;
    }
    button.disabled = !activeSpeechUtterance;
  }
}

function russianVoices() {
  if (!('speechSynthesis' in window)) return [];
  return speechSynthesis.getVoices()
    .filter((voice) => /^ru(?:-|$)/i.test(voice.lang));
}

function selectRussianVoice() {
  const voices = russianVoices();
  const chosen = voices.find((voice) => voice.voiceURI === settings.speechVoiceURI);
  if (chosen) return chosen;

  const maleName = /(?:^|[\s_(,-])(?:male|masculine|man|pavel|dmitry|dmitrii|sergey|sergei|mikhail|ivan|alexey|aleksey|nikolai|nikolay|andrey|andrei|vladimir|viktor|oleg|anton|roman|maxim|maksim|павел|дмитрий|сергей|михаил|иван|алексей|николай|андрей|владимир|виктор|олег|антон|роман|максим)(?:$|[\s)_,-])|муж(?:ской|чина)/i;
  const maleVoices = voices.filter((voice) =>
    voice.gender?.toLowerCase() === 'male' || maleName.test(voice.name));
  const candidates = maleVoices.length ? maleVoices : voices;
  const score = (voice) =>
    (/natural|neural|premium|enhanced/i.test(voice.name) ? 100 : 0) +
    (voice.localService === false ? 20 : 0) +
    (voice.lang.toLowerCase() === 'ru-ru' ? 10 : 0);

  return candidates.reduce((best, voice) =>
    !best || score(voice) > score(best) ? voice : best, null);
}

function renderSpeechVoiceOptions() {
  const select = $('speechVoiceSelect');
  if (!select) return;

  select.replaceChildren();
  const automatic = document.createElement('option');
  automatic.value = '';
  automatic.textContent = 'Автоматически — мужской, если доступен';
  select.appendChild(automatic);

  const voices = russianVoices().sort((a, b) =>
    a.name.localeCompare(b.name, 'ru'));
  for (const voice of voices) {
    const option = document.createElement('option');
    option.value = voice.voiceURI;
    option.textContent = `${voice.name} (${voice.lang})`;
    select.appendChild(option);
  }

  select.value = settings.speechVoiceURI || '';
  if (select.value !== (settings.speechVoiceURI || '')) {
    select.value = '';
  }
  $('speechVoiceHint').textContent = voices.length
    ? 'Можно выбрать любой русский голос, установленный в браузере или системе.'
    : 'Русские голоса не найдены. Добавь русский голос в настройках устройства.';
}

function buildMessageEl(msg) {
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + (msg.role === 'user' ? 'user' : 'ai');

  if (msg.role === 'assistant') {
    const avatar = document.createElement('img');
    avatar.className = 'msg-avatar';
    avatar.src = 'icon.svg';
    avatar.alt = 'Mansik';
    wrap.appendChild(avatar);
  }

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  if (msg.error) bubble.classList.add('err');

  if (msg.role === 'user' && msg.images && msg.images.length) {
    const imgs = document.createElement('div');
    imgs.className = 'msg-imgs';
    for (const img of msg.images) {
      const im = document.createElement('img');
      im.src = `data:${img.mime || 'image/jpeg'};base64,${img.data}`;
      im.alt = '';
      imgs.appendChild(im);
    }
    bubble.appendChild(imgs);
  }

  if (msg.role === 'assistant' && msg.media) {
    const mediaBox = document.createElement('div');
    mediaBox.className = 'msg-media';
    const mediaEl = document.createElement(msg.media.type === 'video' ? 'video' : 'img');
    mediaEl.className = 'generated-media';
    mediaEl.alt = msg.media.type === 'image' ? 'Созданное изображение' : '';
    if (msg.media.type === 'video') {
      mediaEl.controls = true;
      mediaEl.playsInline = true;
      mediaEl.preload = 'metadata';
    }
    mediaBox.appendChild(mediaEl);

    const download = document.createElement('a');
    download.className = 'msg-tool';
    download.textContent = '⬇ Скачать';
    download.download = msg.media.type === 'video' ? 'mansik-video.mp4' : 'mansik-image.png';
    mediaBox.appendChild(download);
    bubble.appendChild(mediaBox);

    loadGeneratedMedia(msg.media.id).then((blob) => {
      if (!mediaEl.isConnected) return;
      const url = URL.createObjectURL(blob);
      generatedMediaUrls.add(url);
      mediaEl.src = url;
      download.href = url;
    }).catch(() => {
      if (!mediaBox.isConnected) return;
      mediaBox.textContent = 'Файл не найден в хранилище этого браузера.';
    });
  }

  const content = document.createElement('div');
  content.className = 'markdown';

  if (msg.role === 'user') {
    content.classList.add('plain-text');
    content.textContent = msg.content || '';
  } else if (msg.streaming) {
    content.classList.add('plain-text');
    content.textContent = (msg.content || '') + ' ';
    const cursor = document.createElement('span');
    cursor.className = 'cursor';
    content.appendChild(cursor);
    streamEl = content;
  } else {
    content.appendChild(renderMarkdown(msg.content || ''));
  }

  bubble.appendChild(content);

  if (msg.errorText) {
    const err = document.createElement('div');
    err.className = 'err-note';
    err.textContent = '⚠ ' + msg.errorText;
    bubble.appendChild(err);
  }

  if (msg.role === 'assistant' && !msg.streaming && msg.content && !msg.error) {
    const tools = document.createElement('div');
    tools.className = 'msg-tools';
    const speakBtn = makeToolBtn('🔊 Озвучить', () => speak(msg.content));
    const stopBtn = makeToolBtn('⏹ Стоп', stopSpeaking);
    stopBtn.disabled = !activeSpeechUtterance;
    stopBtn.setAttribute('aria-label', 'Остановить озвучивание');
    speechStopButtons.add(stopBtn);
    const copyBtn = makeToolBtn('⧉ Копировать', async () => {
      await copyText(msg.content);
      copyBtn.textContent = '✓ Скопировано';
      setTimeout(() => (copyBtn.textContent = '⧉ Копировать'), 1500);
    });
    tools.appendChild(speakBtn);
    tools.appendChild(stopBtn);
    tools.appendChild(copyBtn);
    bubble.appendChild(tools);
  }

  wrap.appendChild(bubble);
  return wrap;
}

function welcomeEl(anyProvider, configLoaded) {
  const frag = document.createDocumentFragment();

  const w = document.createElement('div');
  w.className = 'welcome';
  w.innerHTML =
    '<img src="icon.svg" class="welcome-logo" alt="Аватар Mansik: комета и звёзды">' +
    '<h1>Привет, я Mansik</h1>' +
    '<p>Твой личный ИИ-ассистент. Задай вопрос, прикрепи фото или просто поболтай.</p>';

  const sug = document.createElement('div');
  sug.className = 'suggestions';
  SUGGESTIONS.forEach((s) => {
    const b = document.createElement('button');
    b.className = 'suggestion';
    b.textContent = s;
    b.onclick = () => {
      $('input').value = s;
      $('input').focus();
      autoResize();
    };
    sug.appendChild(b);
  });
  w.appendChild(sug);
  frag.appendChild(w);

  if (configLoaded && !anyProvider) {
    const banner = document.createElement('div');
    banner.className = 'setup-banner';
    banner.innerHTML =
      '<h3>Остался один шаг — добавь API-ключ</h3>' +
      '<ol>' +
      '<li>Открой файл <code>.env.example</code>, сохрани копию под именем <code>.env</code>.</li>' +
      '<li>Вставь ключ одного из сервисов (инструкция в файле <code>README.md</code>).</li>' +
      '<li>Перезапусти сервер — закрой и снова открой <code>start.bat</code>.</li>' +
      '</ol>' +
      '<p>Бесплатнее всего начать с <b>Google Gemini</b> — ключ выдаётся сразу и бесплатно.</p>';
    frag.appendChild(banner);
  }

  return frag;
}

function renderMessages() {
  const container = $('messages');
  for (const url of generatedMediaUrls) URL.revokeObjectURL(url);
  generatedMediaUrls.clear();
  container.innerHTML = '';
  streamEl = null;

  const inner = document.createElement('div');
  inner.className = 'messages-inner';

  const chat = getCurrentChat();
  const anyProvider = Object.values(config.providers || {}).some(Boolean);

  if (!chat || chat.messages.length === 0) {
    inner.appendChild(welcomeEl(anyProvider, configReady));
    container.appendChild(inner);
    return;
  }

  for (const msg of chat.messages) {
    inner.appendChild(buildMessageEl(msg));
  }
  container.appendChild(inner);
  scrollToBottom(true);
}

function renderChatList() {
  const list = $('chatList');
  list.innerHTML = '';

  if (!chats.length) {
    const empty = document.createElement('div');
    empty.className = 'chat-item';
    empty.style.pointerEvents = 'none';
    empty.innerHTML = '<span class="chat-item-title">Пока нет чатов</span>';
    list.appendChild(empty);
    return;
  }

  for (const c of chats) {
    const item = document.createElement('div');
    item.className = 'chat-item' + (c.id === currentId ? ' active' : '');

    const title = document.createElement('span');
    title.className = 'chat-item-title';
    title.textContent = c.title || 'Новый чат';
    item.appendChild(title);

    const del = document.createElement('button');
    del.className = 'chat-item-del';
    del.textContent = '✕';
    del.title = 'Удалить чат';
    del.onclick = (e) => {
      e.stopPropagation();
      deleteChat(c.id);
    };
    item.appendChild(del);

    item.onclick = () => {
      currentId = c.id;
      renderAll();
      closeSidebar();
    };
    list.appendChild(item);
  }
}

function deleteChat(id) {
  const deletedChat = chats.find((chat) => chat.id === id);
  chats = chats.filter((c) => c.id !== id);
  if (currentId === id) currentId = chats[0]?.id ?? null;
  saveChats();
  renderAll();
  removeGeneratedMedia(mediaIds(deletedChat)).catch((error) => {
    console.error('Could not remove chat media:', error);
    toast('Чат удалён, но файлы медиа не удалось очистить');
  });
}

function renderAll() {
  renderChatList();
  renderMessages();
  updateBadge();
}

function updateBadge() {
  $('modelBadge').textContent = providerName() + ' · ' + (settings.model || '—');
}

function scrollToBottom(force) {
  const m = $('messages');
  if (force) {
    m.scrollTop = m.scrollHeight;
    return;
  }
  const near = m.scrollHeight - m.scrollTop - m.clientHeight < 180;
  if (near) m.scrollTop = m.scrollHeight;
}

function updateStreamingBubble(text) {
  if (!streamEl) return;
  streamEl.textContent = text;
  const cursor = document.createElement('span');
  cursor.className = 'cursor';
  streamEl.appendChild(cursor);
  scrollToBottom(false);
}

// ---------------------------------------------------------------
//  Отправка сообщений и стриминг
// ---------------------------------------------------------------

function ensureChat() {
  let chat = getCurrentChat();
  if (!chat) {
    chat = { id: uid(), title: 'Новый чат', createdAt: Date.now(), messages: [] };
    chats.unshift(chat);
    currentId = chat.id;
  }
  return chat;
}

function updateSendBtn() {
  const b = $('sendBtn');
  b.textContent = streaming ? '⏹' : '➤';
  b.title = streaming ? 'Остановить' : 'Отправить';
  b.classList.toggle('stop', streaming);
}

function stopStreaming() {
  if (abortCtrl) abortCtrl.abort();
}

async function sendMessage() {
  if (!configReady) await configPromise;

  if (streaming) {
    stopStreaming();
    return;
  }

  const mode = $('generationMode').value;
  if (mode === 'image' || mode === 'video') {
    await generateMedia(mode);
    return;
  }

  if (!config.providers || !config.providers[settings.provider]) {
    toast('Сначала добавь API-ключ для «' + providerName() + '» в файле .env');
    return;
  }

  const text = $('input').value.trim();
  if (!text && pendingImages.length === 0) return;

  const images = pendingImages;
  pendingImages = [];
  renderPreview();

  $('input').value = '';
  autoResize();

  const chat = ensureChat();
  if (chat.title === 'Новый чат') {
    chat.title = (text || 'Изображение').slice(0, 48);
  }

  chat.messages.push({ role: 'user', content: text, images: images.length ? images : undefined });
  chat.messages.push({ role: 'assistant', content: '', streaming: true });
  saveChats();
  renderAll();

  await streamResponse(chat);
}

async function generateMedia(kind) {
  if (!config.providers?.gemini) {
    toast('Для генерации нужен GOOGLE_API_KEY на сервере');
    return;
  }

  const text = $('input').value.trim();
  if (!text) {
    toast('Сначала напиши, что нужно создать');
    $('input').focus();
    return;
  }

  const images = pendingImages;
  pendingImages = [];
  renderPreview();
  $('input').value = '';
  autoResize();

  const chat = ensureChat();
  if (chat.title === 'Новый чат') chat.title = text.slice(0, 48);
  chat.messages.push({ role: 'user', content: text, images: images.length ? images : undefined });
  const aiMsg = {
    role: 'assistant',
    content: kind === 'image' ? 'Создаю изображение…' : 'Создаю видео…',
    streaming: true,
  };
  chat.messages.push(aiMsg);
  saveChats();
  renderAll();

  streaming = true;
  updateSendBtn();
  abortCtrl = new AbortController();

  try {
    const resp = await fetch('/api/generate-' + kind, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abortCtrl.signal,
      body: JSON.stringify({ prompt: text, images }),
    });
    const result = await resp.json().catch(() => ({ error: 'Ошибка сервера: ' + resp.status }));
    if (!resp.ok) throw new Error(result.error || 'Ошибка ' + resp.status);
    if (!result.media?.data || !result.media?.mimeType) {
      throw new Error('Сервер не вернул созданный файл.');
    }

    const mediaId = await storeGeneratedMedia(
      base64ToBlob(result.media.data, result.media.mimeType)
    );
    aiMsg.content = '';
    aiMsg.media = { id: mediaId, type: kind, mimeType: result.media.mimeType };
  } catch (e) {
    aiMsg.content = '';
    if (e.name === 'AbortError') {
      aiMsg.error = true;
      aiMsg.errorText = 'Запрос прерван. Если генерация уже началась, API может всё равно учесть её в расходах.';
    } else {
      aiMsg.error = true;
      aiMsg.errorText = e.message || 'Не удалось создать файл.';
    }
  } finally {
    aiMsg.streaming = false;
    streaming = false;
    abortCtrl = null;
    saveChats();
    renderAll();
    updateSendBtn();
  }
}

async function streamResponse(chat) {
  streaming = true;
  updateSendBtn();

  const aiMsg = chat.messages[chat.messages.length - 1];
  const historyMsgs = chat.messages.slice(0, -1).map((m) => ({
    role: m.role,
    content: m.content || '',
    images: m.images,
  })).slice(-40);

  abortCtrl = new AbortController();
  aiMsg.content = '';

  try {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abortCtrl.signal,
      body: JSON.stringify({
        provider: settings.provider,
        model: settings.model,
        system: settings.system,
        temperature: Number(settings.temperature),
        maxTokens: Number(settings.maxTokens),
        messages: historyMsgs,
      }),
    });

    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: 'Ошибка ' + resp.status }));
      throw new Error(err.error || 'Ошибка ' + resp.status);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    let lastRender = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });

      let idx;
      while ((idx = sseBuffer.indexOf('\n')) !== -1) {
        const line = sseBuffer.slice(0, idx).trim();
        sseBuffer = sseBuffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;

        let obj;
        try {
          obj = JSON.parse(payload);
        } catch {
          continue;
        }

        if (obj.delta) {
          aiMsg.content += obj.delta;
          const now = Date.now();
          if (now - lastRender > 70) {
            lastRender = now;
            updateStreamingBubble(aiMsg.content);
          }
        } else if (obj.error) {
          throw new Error(obj.error);
        }
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      if (!aiMsg.content) aiMsg.content = '⏹ Остановлено.';
    } else {
      aiMsg.error = true;
      aiMsg.errorText = e.message || 'Неизвестная ошибка';
    }
  } finally {
    aiMsg.streaming = false;
    streaming = false;
    abortCtrl = null;
    saveChats();
    renderAll();
    updateSendBtn();
  }
}

// ---------------------------------------------------------------
//  Изображения
// ---------------------------------------------------------------

function openMediaDb() {
  if (!window.indexedDB) return Promise.reject(new Error('Хранилище медиа не поддерживается браузером.'));
  if (!mediaDbPromise) {
    mediaDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(MEDIA_DB, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('generated', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище медиа.'));
    }).catch((error) => {
      mediaDbPromise = null;
      throw error;
    });
  }
  return mediaDbPromise;
}

async function storeGeneratedMedia(blob) {
  const db = await openMediaDb();
  const id = uid();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('generated', 'readwrite');
    transaction.objectStore('generated').put({ id, blob });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Не удалось сохранить медиафайл.'));
    transaction.onabort = () => reject(transaction.error || new Error('Сохранение медиафайла отменено.'));
  });
  return id;
}

async function loadGeneratedMedia(id) {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('generated', 'readonly');
    const request = transaction.objectStore('generated').get(id);
    let blob = null;
    request.onsuccess = () => {
      blob = request.result?.blob || null;
    };
    request.onerror = () => reject(request.error || new Error('Не удалось прочитать медиафайл.'));
    transaction.oncomplete = () => {
      if (blob) resolve(blob);
      else reject(new Error('Медиафайл отсутствует.'));
    };
    transaction.onerror = () => reject(transaction.error || new Error('Не удалось прочитать медиафайл.'));
  });
}

function mediaIds(chat) {
  return (chat?.messages || [])
    .map((message) => message.media?.id)
    .filter((id) => typeof id === 'string');
}

async function removeGeneratedMedia(ids) {
  if (!ids.length || !window.indexedDB) return;
  const db = await openMediaDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('generated', 'readwrite');
    const store = transaction.objectStore('generated');
    ids.forEach((id) => store.delete(id));
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Не удалось очистить хранилище медиа.'));
    transaction.onabort = () => reject(transaction.error || new Error('Очистка медиа отменена.'));
  });
}

function base64ToBlob(data, mimeType) {
  const binary = atob(data);
  const chunks = [];
  for (let offset = 0; offset < binary.length; offset += 8192) {
    const part = binary.slice(offset, offset + 8192);
    const bytes = new Uint8Array(part.length);
    for (let i = 0; i < part.length; i++) bytes[i] = part.charCodeAt(i);
    chunks.push(bytes);
  }
  return new Blob(chunks, { type: mimeType });
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function processImage(file) {
  const dataUrl = await readFileAsDataURL(file);
  const img = await loadImage(dataUrl);

  const MAX = 1024;
  let { width, height } = img;
  if (width > MAX || height > MAX) {
    const scale = Math.min(MAX / width, MAX / height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);

  const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const data = canvas.toDataURL(mime, 0.85).split(',')[1];
  return { mime, data };
}

function renderPreview() {
  const box = $('attachPreview');
  box.innerHTML = '';
  box.hidden = pendingImages.length === 0;
  pendingImages.forEach((img, i) => {
    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    const im = document.createElement('img');
    im.src = `data:${img.mime};base64,${img.data}`;
    thumb.appendChild(im);
    const x = document.createElement('button');
    x.className = 'thumb-x';
    x.textContent = '✕';
    x.onclick = () => {
      pendingImages.splice(i, 1);
      renderPreview();
    };
    thumb.appendChild(x);
    box.appendChild(thumb);
  });
}

// ---------------------------------------------------------------
//  Настройки
// ---------------------------------------------------------------

function renderProviderTabs() {
  const box = $('providerTabs');
  box.innerHTML = '';
  for (const p of PROVIDERS) {
    const b = document.createElement('button');
    b.className = 'tab' + (settings.provider === p.id ? ' active' : '');
    b.textContent = p.name + (config.providers?.[p.id] ? '' : ' 🔒');
    b.title = config.providers?.[p.id]
      ? 'Использовать ' + p.name
      : p.name + ' — нет API-ключа (добавь в .env)';
    b.disabled = !config.providers?.[p.id];
    b.onclick = () => {
      settings.provider = p.id;
      settings.model = config.defaults?.[p.id] || MODEL_OPTIONS[p.id]?.[0] || '';
      saveSettings();
      renderProviderTabs();
      renderModelList();
      updateBadge();
    };
    box.appendChild(b);
  }
}

function renderModelList() {
  const input = $('modelInput');
  const list = $('modelList');
  list.innerHTML = '';
  for (const m of MODEL_OPTIONS[settings.provider] || []) {
    const opt = document.createElement('option');
    opt.value = m;
    list.appendChild(opt);
  }
  input.value = settings.model || '';
}

function markThemeActive() {
  document.querySelectorAll('#themeSeg button').forEach((b) => {
    b.classList.toggle('active', b.dataset.themeChoice === settings.theme);
  });
}

function openSettings() {
  renderProviderTabs();
  renderModelList();
  renderSpeechVoiceOptions();
  $('systemInput').value = settings.system;
  $('tempInput').value = settings.temperature;
  $('tempVal').textContent = settings.temperature;
  $('maxTokensInput').value = settings.maxTokens;
  markThemeActive();
  $('settingsModal').hidden = false;
}

function closeSettings() {
  $('settingsModal').hidden = true;
}

function bindSettingsEvents() {
  $('speechVoiceSelect').addEventListener('change', () => {
    settings.speechVoiceURI = $('speechVoiceSelect').value;
    saveSettings();
  });
  $('testSpeechBtn').addEventListener('click', () => speak('Привет! Это голос Mansik.'));
  if ('speechSynthesis' in window) {
    speechSynthesis.addEventListener('voiceschanged', renderSpeechVoiceOptions);
  }

  $('modelInput').addEventListener('input', () => {
    settings.model = $('modelInput').value.trim();
    saveSettings();
    updateBadge();
  });

  $('systemInput').addEventListener('input', () => {
    settings.system = $('systemInput').value;
    saveSettings();
  });

  $('tempInput').addEventListener('input', () => {
    settings.temperature = Number($('tempInput').value);
    $('tempVal').textContent = settings.temperature;
    saveSettings();
  });

  $('maxTokensInput').addEventListener('input', () => {
    settings.maxTokens = Number($('maxTokensInput').value) || 8192;
    saveSettings();
  });

  document.querySelectorAll('#themeSeg button').forEach((b) => {
    b.onclick = () => {
      settings.theme = b.dataset.themeChoice;
      applyTheme(settings.theme);
      markThemeActive();
      saveSettings();
    };
  });

  $('clearChatsBtn').onclick = () => {
    if (!chats.length) return toast('Чатов и так нет');
    if (!confirm('Удалить все чаты? Это действие нельзя отменить.')) return;
    const mediaToDelete = chats.flatMap(mediaIds);
    chats = [];
    currentId = null;
    saveChats();
    renderAll();
    removeGeneratedMedia(mediaToDelete).catch((error) => {
      console.error('Could not clear chat media:', error);
      toast('Чаты удалены, но файлы медиа не удалось очистить');
    });
    toast('Все чаты удалены');
  };
}

// ---------------------------------------------------------------
//  Композитор, голос, боковое меню
// ---------------------------------------------------------------

function autoResize() {
  const t = $('input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 180) + 'px';
}

function bindComposerEvents() {
  const input = $('input');

  input.addEventListener('input', autoResize);
  $('generationMode').addEventListener('change', () => {
    const mode = $('generationMode').value;
    $('composerHint').textContent = mode === 'video'
      ? 'Видео создаётся через Gemini и может расходовать платную квоту.'
      : mode === 'image'
        ? 'Фото создаётся через Gemini и может расходовать платную квоту.'
        : 'Mansik может ошибаться — проверяй важные сведения.';
    input.placeholder = mode === 'chat'
      ? 'Напиши сообщение…'
      : mode === 'image'
        ? 'Опиши изображение…'
        : 'Опиши видео…';
    $('sendBtn').title = mode === 'chat' ? 'Отправить' : 'Создать';
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });

  $('sendBtn').onclick = sendMessage;
  $('attachBtn').onclick = () => $('fileInput').click();

  $('fileInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const f of files) {
      try {
        pendingImages.push(await processImage(f));
      } catch {
        toast('Не удалось обработать изображение');
      }
    }
    renderPreview();
  });

  // Голосовой ввод (если поддерживается)
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    const rec = new SR();
    rec.lang = 'ru-RU';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      input.value = ev.results[0][0].transcript;
      autoResize();
      input.focus();
    };
    rec.onerror = () => $('micBtn').classList.remove('active');
    rec.onend = () => $('micBtn').classList.remove('active');
    $('micBtn').onclick = () => {
      if ($('micBtn').classList.contains('active')) {
        rec.stop();
      } else {
        $('micBtn').classList.add('active');
        try { rec.start(); } catch {}
      }
    };
  } else {
    $('micBtn').style.display = 'none';
  }
}

function openSidebar() {
  $('sidebar').classList.add('open');
  $('backdrop').classList.add('show');
}

function closeSidebar() {
  $('sidebar').classList.remove('open');
  $('backdrop').classList.remove('show');
}

// ---------------------------------------------------------------
//  Инициализация
// ---------------------------------------------------------------

async function init() {
  try {
    chats = JSON.parse(localStorage.getItem(LS.chats) || '[]');
  } catch {
    chats = [];
  }
  try {
    settings = { ...defaultSettings, ...JSON.parse(localStorage.getItem(LS.settings) || '{}') };
    if (
      settings.system === LEGACY_DEFAULT_SYSTEM ||
      settings.system === OLD_MANSIK_DEFAULT_SYSTEM
    ) {
      settings.system = defaultSettings.system;
      saveSettings();
    }
  } catch {
    settings = { ...defaultSettings };
  }

  applyTheme(settings.theme || 'dark');

  configPromise = fetch('/api/config')
    .then((r) => {
      if (!r.ok) throw new Error('Не удалось загрузить настройки сервера');
      return r.json();
    })
    .catch(() => ({ providers: {}, defaults: {} }))
    .then((serverConfig) => {
      config = serverConfig;
      configReady = true;

      // Если выбранный провайдер без ключа — переключаемся на первый доступный.
      const available = PROVIDERS.filter((p) => config.providers?.[p.id]);
      if (available.length && !config.providers?.[settings.provider]) {
        settings.provider = available[0].id;
      }
      if (!settings.model) {
        settings.model = config.defaults?.[settings.provider] || MODEL_OPTIONS[settings.provider]?.[0] || '';
      }

      renderAll();
      if (!$('settingsModal').hidden) {
        renderProviderTabs();
        renderModelList();
      }
    });

  // События
  $('menuBtn').onclick = openSidebar;
  $('closeSidebarBtn').onclick = closeSidebar;
  $('backdrop').onclick = closeSidebar;
  $('newChatBtn').onclick = () => {
    currentId = null;
    renderAll();
    closeSidebar();
    $('input').focus();
  };
  $('settingsBtn').onclick = openSettings;
  $('topSettingsBtn').onclick = openSettings;
  $('closeSettingsBtn').onclick = closeSettings;
  $('settingsModal').addEventListener('click', (e) => {
    if (e.target === $('settingsModal')) closeSettings();
  });

  bindComposerEvents();
  bindSettingsEvents();
  renderAll();
  updateSendBtn();

  // PWA
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  $('input').focus();
}

document.addEventListener('DOMContentLoaded', init);
