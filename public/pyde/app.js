'use strict';

/* =========================================================================
   Pyde Studio — логика приложения
   Редактор: Monaco · Python: Pyodide (в Web Worker)
   ИИ: Groq (облако, быстро) или Ollama (локально)
   ========================================================================= */

const LS_KEY = 'pyde.files.v1';
const SETTINGS_KEY = 'pyde.settings.v1';
const OLLAMA = 'http://localhost:11434';
const GROQ = 'https://api.groq.com/openai/v1';

const GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
  'llama-4-scout-17b-16e-instruct',
  'llama-4-maverick-17b-128e-instruct',
];

const SYSTEM_PROMPT =
  'Ты — ИИ-помощник во встроенной Python-IDE «Pyde Studio». ' +
  'Помогай писать, объяснять, исправлять и улучшать Python-код. ' +
  'Отвечай по-русски, кратко и по делу. ' +
  'Если показываешь код, оформляй его в блоке ```python.';

const SAMPLE = `# Добро пожаловать в Pyde Studio!
# Нажми ▶ Запустить (или Ctrl+Enter), чтобы выполнить код.

def greet(name):
    return f"Привет, {name}!"

name = input("Как тебя зовут? ")
print(greet(name or "мир"))

# Числа Фибоначчи
fib = [0, 1]
for _ in range(8):
    fib.append(fib[-1] + fib[-2])
print("Числа Фибоначчи:", fib)
`;

/* ============================== DOM ============================== */
const $ = (id) => document.getElementById(id);

const els = {
  app: $('app'),
  run: $('btn-run'), stop: $('btn-stop'), aiToggle: $('btn-ai'),
  newFile: $('btn-new-file'), openFile: $('btn-open-file'), saveFile: $('btn-save-file'),
  fileInput: $('py-file-input'), clearConsole: $('btn-clear-console'),
  closeAi: $('btn-close-ai'),
  fileList: $('file-list'), pyodideStatus: $('pyodide-status'),
  tabs: $('tabs'), editor: $('editor'),
  resizer: $('console-resizer'), console: $('console'), consoleBody: $('console-body'),
  consoleForm: $('console-input-form'), consoleInput: $('console-input'),
  aiPanel: $('ai-panel'), aiQuick: $('ai-quick'), aiChat: $('ai-chat'),
  aiForm: $('ai-form'), aiText: $('ai-text'), aiCtx: $('ai-ctx'),
  aiProvider: $('ai-provider'), groqKey: $('groq-key'), groqKeyField: $('groq-key-field'),
  aiModel: $('ai-model'), aiModelList: $('ai-model-list'),
  statusFile: $('status-file'), statusRuntime: $('status-runtime'),
};

/* ============================== Состояние ============================== */
let files = loadFiles();
let openTabs = files.length ? [files[0].name] : [];
let current = openTabs[0] || null;
let running = false;
const fileHandles = new Map();

function loadSettings() {
  const d = { provider: 'groq', groqKey: '', groqModel: 'openai/gpt-oss-120b', ollamaModel: '' };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) Object.assign(d, JSON.parse(raw));
  } catch (e) {}
  if (
    !d.groqModel ||
    d.groqModel === 'llama-3.3-70b-versatile' ||
    d.groqModel === 'llama-3.1-8b-instant'
  ) {
    d.groqModel = 'openai/gpt-oss-120b';
  }
  return d;
}
function persistSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
}
let settings = loadSettings();

/* ============================== Файлы ============================== */
function loadFiles() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr;
    }
  } catch (e) { /* повреждённые данные — начнём заново */ }
  return [{ name: 'main.py', content: SAMPLE }];
}
function persistFiles() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(files)); } catch (e) {}
}
function fileByName(name) { return files.find((f) => f.name === name); }
function currentFile() { return current ? fileByName(current) : null; }

async function importPythonFile(file, handle) {
  if (!/\.py$/i.test(file.name)) {
    alert('Можно открыть только файлы Python с расширением .py.');
    return;
  }

  const content = await file.text();
  const existing = fileByName(file.name);
  if (existing && !confirm('Файл «' + file.name + '» уже есть в проекте. Заменить его содержимое?')) {
    return;
  }

  if (existing) {
    existing.content = content;
    const model = models.get(file.name);
    if (model) model.setValue(content);
  } else {
    files.push({ name: file.name, content });
  }

  if (handle) fileHandles.set(file.name, handle);
  else fileHandles.delete(file.name);
  persistFiles();
  renderFileList();
  openFile(file.name);
  writeConsole('Открыт файл ' + file.name + '\n', 'sys');
}

async function openPythonFiles() {
  if (typeof window.showOpenFilePicker !== 'function') {
    els.fileInput.click();
    return;
  }

  let handles;
  try {
    handles = await window.showOpenFilePicker({
      multiple: true,
      types: [{ description: 'Файлы Python', accept: { 'text/x-python': ['.py'] } }],
      excludeAcceptAllOption: true,
    });
  } catch (error) {
    if (error.name !== 'AbortError') alert('Не удалось открыть файл: ' + error.message);
    return;
  }

  for (const handle of handles) {
    try {
      await importPythonFile(await handle.getFile(), handle);
    } catch (error) {
      alert('Не удалось прочитать файл «' + handle.name + '»: ' + error.message);
    }
  }
}

async function writePythonFile(handle, content) {
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
}

function downloadPythonFile(file) {
  const url = URL.createObjectURL(new Blob([file.content], { type: 'text/x-python;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function saveCurrentFile() {
  const file = currentFile();
  if (!file) {
    alert('Сначала открой файл Python.');
    return;
  }

  try {
    let handle = fileHandles.get(file.name);
    if (handle) {
      let permission = handle.queryPermission
        ? await handle.queryPermission({ mode: 'readwrite' })
        : 'granted';
      if (permission !== 'granted' && handle.requestPermission) {
        permission = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (permission === 'granted') {
        await writePythonFile(handle, file.content);
        writeConsole('Сохранён файл ' + file.name + '\n', 'sys');
        return;
      }
    }

    if (typeof window.showSaveFilePicker === 'function') {
      handle = await window.showSaveFilePicker({
        suggestedName: file.name,
        types: [{ description: 'Файлы Python', accept: { 'text/x-python': ['.py'] } }],
        excludeAcceptAllOption: true,
      });
      await writePythonFile(handle, file.content);
      fileHandles.set(file.name, handle);
    } else {
      downloadPythonFile(file);
    }
    writeConsole('Сохранён файл ' + file.name + '\n', 'sys');
  } catch (error) {
    if (error.name !== 'AbortError') alert('Не удалось сохранить файл: ' + error.message);
  }
}

function renderFileList() {
  els.fileList.innerHTML = '';
  for (const f of files) {
    const li = document.createElement('li');
    li.className = current === f.name ? 'active' : '';
    li.innerHTML =
      '<span class="file-ico">ƒ</span>' +
      '<span class="file-name"></span>' +
      '<button class="file-del" title="Удалить">🗑</button>';
    li.querySelector('.file-name').textContent = f.name;
    li.addEventListener('click', () => openFile(f.name));
    li.querySelector('.file-del').addEventListener('click', (e) => {
      e.stopPropagation();
      deleteFile(f.name);
    });
    els.fileList.appendChild(li);
  }
}

function openFile(name) {
  if (!fileByName(name)) return;
  if (!openTabs.includes(name)) openTabs.push(name);
  current = name;
  renderFileList();
  renderTabs();
  setEditorModel(name);
  updateStatus();
}

function newFile() {
  let name = prompt('Имя файла:', 'script.py');
  if (!name) return;
  if (!name.endsWith('.py')) name += '.py';
  if (fileByName(name)) { alert('Файл с таким именем уже есть.'); return; }
  files.push({ name, content: '# Новый файл\nprint("Привет из ' + name + '")\n' });
  persistFiles();
  renderFileList();
  openFile(name);
}

function deleteFile(name) {
  if (files.length <= 1) { alert('Нельзя удалить последний файл.'); return; }
  if (!confirm('Удалить файл «' + name + '»?')) return;
  files = files.filter((f) => f.name !== name);
  openTabs = openTabs.filter((n) => n !== name);
  disposeModel(name);
  if (current === name) current = openTabs[0] || files[0].name;
  if (!openTabs.length) openTabs.push(current);
  persistFiles();
  renderFileList();
  renderTabs();
  setEditorModel(current);
  updateStatus();
}

/* ============================== Вкладки ============================== */
function renderTabs() {
  els.tabs.innerHTML = '';
  for (const name of openTabs) {
    const tab = document.createElement('div');
    tab.className = 'tab' + (current === name ? ' active' : '');
    const label = document.createElement('span');
    label.textContent = name;
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = 'Закрыть вкладку';
    close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(name); });
    tab.appendChild(label);
    tab.appendChild(close);
    tab.addEventListener('click', () => openFile(name));
    els.tabs.appendChild(tab);
  }
}

function closeTab(name) {
  openTabs = openTabs.filter((n) => n !== name);
  if (current === name) {
    current = openTabs[0] || null;
    if (current) setEditorModel(current);
    else if (editor) editor.setModel(null);
  }
  renderFileList();
  renderTabs();
  updateStatus();
}

/* ============================== Monaco ============================== */
let editor = null;
const models = new Map();

function editorTheme() {
  return {
    base: 'vs-dark', inherit: true,
    rules: [
      { token: 'comment', foreground: '6a737d', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'ff7b72' },
      { token: 'string', foreground: 'a5d6ff' },
      { token: 'string.quote', foreground: 'a5d6ff' },
      { token: 'number', foreground: '79c0ff' },
      { token: 'delimiter', foreground: 'e6edf3' },
      { token: 'type', foreground: 'ffa657' },
      { token: 'type.identifier', foreground: 'ffa657' },
      { token: 'identifier', foreground: 'e6edf3' },
      { token: 'function', foreground: 'd2a8ff' },
      { token: 'operator', foreground: 'ff7b72' },
    ],
    colors: {
      'editor.background': '#0b0e14',
      'editor.foreground': '#e6edf3',
      'editor.lineHighlightBackground': '#161c26',
      'editorLineNumber.foreground': '#4b5563',
      'editorLineNumber.activeForeground': '#8b98a8',
      'editorCursor.foreground': '#58a6ff',
      'editor.selectionBackground': '#2b3a55',
      'editorIndentGuide.background': '#1c2330',
      'editorIndentGuide.activeBackground': '#3a4a66',
      'editorWidget.background': '#171c26',
      'editorWidget.border': '#242c3a',
      'editorSuggestWidget.background': '#171c26',
      'editorSuggestWidget.border': '#242c3a',
      'scrollbarSlider.background': '#2a3342',
      'scrollbarSlider.hoverBackground': '#3a475c',
    },
  };
}

function initEditor() {
  monaco.editor.defineTheme('pyde', editorTheme());
  editor = monaco.editor.create(els.editor, {
    theme: 'pyde',
    language: 'python',
    fontSize: 14,
    fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
    minimap: { enabled: false },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    tabSize: 4,
    insertSpaces: true,
    renderWhitespace: 'selection',
    padding: { top: 12, bottom: 12 },
    smoothScrolling: true,
  });
  editor.onDidChangeModelContent(() => {
    const f = currentFile();
    if (f) { f.content = editor.getValue(); persistFiles(); }
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runCurrent());

  if (current) setEditorModel(current);
  renderTabs();
  updateStatus();
}

function setEditorModel(name) {
  if (!editor) return;
  const f = fileByName(name);
  if (!f) return;
  let model = models.get(name);
  if (!model) {
    model = monaco.editor.createModel(f.content, 'python', monaco.Uri.parse('file:///' + name));
    models.set(name, model);
  }
  if (editor.getModel() !== model) editor.setModel(model);
  updateStatus();
}

function disposeModel(name) {
  const m = models.get(name);
  if (m) { if (editor && editor.getModel() === m) editor.setModel(null); m.dispose(); models.delete(name); }
}

/* ============================== Консоль ============================== */
let consoleQueue = [];
let consoleFlushFrame = 0;

function writeConsole(text, cls) {
  const type = cls || 'out';
  const previous = consoleQueue[consoleQueue.length - 1];
  if (previous && previous.cls === type) previous.text += text;
  else consoleQueue.push({ text, cls: type });
  if (!consoleFlushFrame) consoleFlushFrame = requestAnimationFrame(flushConsole);
}

function flushConsole() {
  consoleFlushFrame = 0;
  if (!consoleQueue.length) return;
  const fragment = document.createDocumentFragment();
  for (const entry of consoleQueue) {
    const span = document.createElement('span');
    span.className = entry.cls;
    span.textContent = entry.text;
    fragment.appendChild(span);
  }
  consoleQueue = [];
  els.consoleBody.appendChild(fragment);
  els.consoleBody.scrollTop = els.consoleBody.scrollHeight;
}

function clearConsole() {
  if (consoleFlushFrame) cancelAnimationFrame(consoleFlushFrame);
  consoleFlushFrame = 0;
  consoleQueue = [];
  els.consoleBody.replaceChildren();
}

function showInput(show) {
  els.consoleForm.hidden = !show;
  if (show) els.consoleInput.focus();
}

els.consoleForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = els.consoleInput.value;
  els.consoleInput.value = '';
  writeConsole(v + '\n', 'in');
  if (worker) worker.postMessage({ type: 'stdin', value: v + '\n' });
});

els.clearConsole.addEventListener('click', clearConsole);
els.openFile.addEventListener('click', openPythonFiles);
els.saveFile.addEventListener('click', saveCurrentFile);
els.fileInput.addEventListener('change', async () => {
  const selectedFiles = Array.from(els.fileInput.files || []);
  els.fileInput.value = '';
  for (const file of selectedFiles) {
    try {
      await importPythonFile(file);
    } catch (error) {
      alert('Не удалось прочитать файл «' + file.name + '»: ' + error.message);
    }
  }
});

/* Изменение высоты консоли перетаскиванием */
(function () {
  let dragging = false;
  els.resizer.addEventListener('mousedown', (e) => {
    dragging = true;
    e.preventDefault();
    document.body.style.userSelect = 'none';
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const mainRect = document.querySelector('.main').getBoundingClientRect();
    const h = Math.max(60, mainRect.bottom - e.clientY);
    els.console.style.height = h + 'px';
  });
  window.addEventListener('mouseup', () => {
    dragging = false;
    document.body.style.userSelect = '';
  });
})();

/* ============================== Pyodide (Worker) ============================== */
let worker = null;
let workerScriptUrl = null;
let workerReady = false;
const readyWaiters = [];

function releaseWorkerScriptUrl() {
  if (!workerScriptUrl) return;
  URL.revokeObjectURL(workerScriptUrl);
  workerScriptUrl = null;
}

function settleWorkerReady(ready) {
  workerReady = ready;
  for (const resolve of readyWaiters.splice(0)) resolve(ready);
}

function ensureWorker() {
  if (worker) return worker;
  const src = $('pyodide-worker-src').textContent;
  workerScriptUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  worker = new Worker(workerScriptUrl);
  workerReady = false;
  worker.onmessage = handleWorkerMessage;
  worker.onerror = (e) => {
    writeConsole('Ошибка воркера: ' + (e.message || 'неизвестно') + '\n', 'err');
    setRuntime('Pyodide: ошибка');
    releaseWorkerScriptUrl();
    settleWorkerReady(false);
    worker = null;
    running = false; updateRunButtons();
  };
  worker.postMessage({ type: 'init' });
  return worker;
}

function handleWorkerMessage(e) {
  const d = e.data;
  switch (d.type) {
    case 'status':
      els.pyodideStatus.textContent = 'Python: ' + d.text;
      setRuntime('Pyodide: ' + d.text);
      break;
    case 'ready':
      releaseWorkerScriptUrl();
      settleWorkerReady(true);
      els.pyodideStatus.textContent = 'Python: готов ✓';
      setRuntime('Pyodide готов');
      break;
    case 'stdout': writeConsole(d.text, 'out'); break;
    case 'stderr': writeConsole(d.text, 'err'); break;
    case 'input-request': showInput(true); break;
    case 'done':
      flushConsole();
      running = false; updateRunButtons(); showInput(false);
      writeConsole(d.code === 1 ? '\n— выполнение завершено с ошибкой —\n' : '\n— выполнение завершено —\n', d.code === 1 ? 'err' : 'sys');
      setRuntime('Pyodide готов');
      break;
    case 'error':
      writeConsole(d.text + '\n', 'err');
      els.pyodideStatus.textContent = 'Python: ошибка';
      releaseWorkerScriptUrl();
      if (worker) worker.terminate();
      worker = null;
      settleWorkerReady(false);
      running = false; updateRunButtons();
      break;
  }
}

async function runCurrent() {
  if (running) return;
  const f = currentFile();
  if (!f) { writeConsole('Нет открытого файла.\n', 'sys'); return; }
  running = true; updateRunButtons();
  clearConsole();
  writeConsole('▶ ' + f.name + '\n', 'sys');
  const w = ensureWorker();
  if (!workerReady) {
    const ready = await new Promise((resolve) => readyWaiters.push(resolve));
    if (!ready || worker !== w || !running) {
      running = false;
      updateRunButtons();
      return;
    }
  }
  w.postMessage({ type: 'run', files: files.map((x) => ({ name: x.name, content: x.content })), entry: f.name });
}

function stopRun() {
  if (worker) { worker.terminate(); worker = null; workerReady = false; }
  releaseWorkerScriptUrl();
  settleWorkerReady(false);
  running = false; updateRunButtons(); showInput(false);
  writeConsole('\n■ выполнение остановлено\n', 'sys');
  setRuntime('Pyodide: остановлен');
}

function updateRunButtons() {
  els.run.disabled = running;
  els.stop.disabled = !running;
}
els.run.addEventListener('click', runCurrent);
els.stop.addEventListener('click', stopRun);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCurrent(); }
});

/* ============================== Статус-бар ============================== */
function updateStatus() {
  els.statusFile.textContent = current || 'нет файла';
}
function setRuntime(t) { els.statusRuntime.textContent = t; }

/* ============================== ИИ: настройки ============================== */
let ollamaModels = [];

function applyProviderUI() {
  const isGroq = settings.provider === 'groq';
  els.aiProvider.value = settings.provider;
  els.groqKey.value = settings.groqKey;
  els.groqKeyField.style.display = isGroq ? '' : 'none';

  const dl = els.aiModelList;
  dl.innerHTML = '';
  const list = isGroq ? GROQ_MODELS : (ollamaModels.length ? ollamaModels : ['qwen2.5-coder:7b']);
  for (const m of list) {
    const o = document.createElement('option');
    o.value = m;
    dl.appendChild(o);
  }
  els.aiModel.value = isGroq ? settings.groqModel : (settings.ollamaModel || list[0]);
}

els.aiProvider.addEventListener('change', () => {
  settings.provider = els.aiProvider.value;
  persistSettings();
  applyProviderUI();
  if (settings.provider === 'ollama') loadOllamaModels();
});
els.groqKey.addEventListener('input', () => { settings.groqKey = els.groqKey.value; persistSettings(); });
els.aiModel.addEventListener('input', () => {
  if (settings.provider === 'groq') settings.groqModel = els.aiModel.value;
  else settings.ollamaModel = els.aiModel.value;
  persistSettings();
});

async function loadOllamaModels() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(OLLAMA + '/api/tags', { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    ollamaModels = (data.models || []).map((m) => m.name);
    if (!ollamaModels.length) {
      addHint('Ollama запущен, но модели нет. Скачай: <code>ollama pull qwen2.5-coder:7b</code>');
    } else if (!settings.ollamaModel) {
      settings.ollamaModel = ollamaModels.find((n) => /qwen|codellama|deepseek/i.test(n)) || ollamaModels[0];
      persistSettings();
    }
    applyProviderUI();
  } catch (e) {
    addHint('Ollama недоступен (<code>localhost:11434</code>). Запусти <code>ollama serve</code> или переключись на Groq.');
  }
}

/* ============================== ИИ: чат ============================== */
let aiAbort = null;
let streaming = false;
let chatHistory = [];

function renderMarkdown(src) {
  const blocks = [];
  const text = src.replace(/```([\w+-]*)\s*\n?([\s\S]*?)```/g, (m, lang, code) => {
    blocks.push(code.replace(/^\n/, ''));
    return '\u0000' + (blocks.length - 1) + '\u0000';
  });
  let html = escapeHtml(text);
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/^### (.*)$/gm, '<strong>$1</strong>');
  html = html.replace(/\u0000(\d+)\u0000/g, (m, i) => '<pre><code>' + escapeHtml(blocks[+i]) + '</code></pre>');
  return html;
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  div.innerHTML = '<div class="msg-meta">' + (role === 'assistant' ? 'ИИ' : 'Вы') + '</div><div class="body"></div>';
  div.querySelector('.body').innerHTML = renderMarkdown(text);
  els.aiChat.appendChild(div);
  els.aiChat.scrollTop = els.aiChat.scrollHeight;
  return div;
}

function addHint(html) {
  const div = document.createElement('div');
  div.className = 'msg assistant';
  div.innerHTML = '<div class="body">' + html + '</div>';
  els.aiChat.appendChild(div);
  els.aiChat.scrollTop = els.aiChat.scrollHeight;
}

function extractCode(text) {
  const m = text.match(/```(?:python|py)?\s*\n?([\s\S]*?)```/);
  return m ? m[1].replace(/^\n/, '').trimEnd() : null;
}

function addInsertButton(msgEl, fullText) {
  if (!extractCode(fullText)) return;
  const b = document.createElement('button');
  b.className = 'insert-btn';
  b.textContent = '⌕ Вставить код в редактор';
  b.addEventListener('click', () => insertCodeFrom(fullText));
  msgEl.appendChild(b);
}

function insertCodeFrom(text) {
  const code = extractCode(text);
  if (!code || !editor) { alert('В ответе нет блока кода.'); return; }
  const sel = editor.getSelection();
  const range = new monaco.Range(
    sel.startLineNumber, sel.startColumn,
    sel.endLineNumber, sel.endColumn
  );
  editor.executeEdits('insert', [{ range, text: code, forceMoveMarkers: true }]);
  editor.focus();
}

async function groqChat(model, key, messages, onToken) {
  if (!key) {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: aiAbort.signal,
      body: JSON.stringify({
        provider: 'groq',
        model,
        messages,
        temperature: 0.3,
      }),
    });
    if (!r.ok) {
      let detail = '';
      try { detail = (await r.json()).error || ''; } catch (e) {}
      throw new Error(detail || 'Groq: HTTP ' + r.status);
    }
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let acc = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith('data:')) continue;
        const data = s.slice(5).trim();
        if (!data) continue;
        try {
          const obj = JSON.parse(data);
          if (obj.delta) {
            acc += obj.delta;
            onToken(acc);
          }
          if (obj.error) throw new Error(obj.error);
          if (obj.done) return acc;
        } catch (e) {
          if (e.message !== 'Unexpected end of JSON input') throw e;
        }
      }
    }
    return acc;
  }

  const r = await fetch(GROQ + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
    signal: aiAbort.signal,
    body: JSON.stringify({ model, messages, stream: true, temperature: 0.3 }),
  });
  if (!r.ok) {
    let detail = '';
    try { detail = (await r.json()).error?.message || ''; } catch (e) {}
    throw new Error('Groq: ' + (detail || 'HTTP ' + r.status));
  }
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let acc = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('data:')) continue;
      const data = s.slice(5).trim();
      if (data === '[DONE]') return acc;
      try {
        const obj = JSON.parse(data);
        const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
        if (delta && delta.content) { acc += delta.content; onToken(acc); }
      } catch (e) { /* частичный чанк */ }
    }
  }
  return acc;
}

async function ollamaChat(model, messages, onToken) {
  const r = await fetch(OLLAMA + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: aiAbort.signal,
    body: JSON.stringify({ model, messages, stream: true }),
  });
  if (!r.ok) throw new Error('Ollama: HTTP ' + r.status);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let acc = '';
  let done = false;
  while (!done) {
    const { value, done: rd } = await reader.read();
    if (rd) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      try {
        const obj = JSON.parse(s);
        if (obj.message && obj.message.content) { acc += obj.message.content; onToken(acc); }
        if (obj.done) done = true;
      } catch (e) {}
    }
  }
  return acc;
}

async function sendAI(text, opts = {}) {
  if (streaming) return;

  settings.provider = els.aiProvider.value;
  const isGroq = settings.provider === 'groq';
  if (isGroq) {
    settings.groqKey = els.groqKey.value.trim();
    settings.groqModel = els.aiModel.value.trim();
    if (!settings.groqModel) { addHint('Укажи модель, например <code>openai/gpt-oss-120b</code>.'); return; }
  } else {
    settings.ollamaModel = els.aiModel.value.trim() || 'qwen2.5-coder:7b';
  }
  persistSettings();

  const model = isGroq ? settings.groqModel : settings.ollamaModel;
  addMessage('user', text);
  const msgEl = addMessage('assistant', '⏳ думаю…');

  const f = currentFile();
  const withCode = opts.forceCode || els.aiCtx.checked;
  let sys = SYSTEM_PROMPT;
  if (withCode && f) {
    sys += '\n\nТекущий файл «' + f.name + '»:\n```python\n' + f.content + '\n```';
  }

  const messages = [{ role: 'system', content: sys }];
  messages.push(...chatHistory.slice(-12));
  messages.push({ role: 'user', content: text });

  streaming = true;
  const sendBtn = els.aiForm.querySelector('.btn-send');
  sendBtn.textContent = 'Стоп';
  sendBtn.disabled = false;
  aiAbort = new AbortController();
  const body = msgEl.querySelector('.body');

  const onToken = (acc) => {
    body.innerHTML = renderMarkdown(acc);
    els.aiChat.scrollTop = els.aiChat.scrollHeight;
  };

  let full = '';
  try {
    full = isGroq
      ? await groqChat(model, settings.groqKey, messages, onToken)
      : await ollamaChat(model, messages, onToken);
    chatHistory.push({ role: 'user', content: text });
    chatHistory.push({ role: 'assistant', content: full });
    addInsertButton(msgEl, full);
  } catch (e) {
    if (e.name !== 'AbortError') {
      body.innerHTML = renderMarkdown('⚠️ Ошибка: ' + escapeHtml(e.message || e));
    } else {
      body.textContent = '⏹ генерация остановлена.';
    }
  } finally {
    streaming = false;
    sendBtn.textContent = 'Отправить';
    aiAbort = null;
    els.aiChat.scrollTop = els.aiChat.scrollHeight;
  }
}

els.aiForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = els.aiText.value.trim();
  if (!text) return;
  els.aiText.value = '';
  sendAI(text);
});

const QUICK = {
  explain: 'Объясни, что делает этот код, простыми словами.',
  fix: 'Найди и исправь ошибки в этом коде. Верни полный исправленный код в блоке python.',
  improve: 'Улучши этот код: сделай его чище, понятнее и эффективнее. Верни улучшенный код в блоке python.',
  tests: 'Напиши для этого кода тесты на unittest. Верни код тестов в блоке python.',
};
els.aiQuick.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  const prompt = QUICK[btn.dataset.action];
  if (!prompt) return;
  sendAI(prompt, { forceCode: true });
});

/* ============================== Панель ИИ ============================== */
function toggleAi(force) {
  const show = force === undefined ? els.aiPanel.hidden : force;
  els.aiPanel.hidden = !show;
  els.app.classList.toggle('ai-hidden', !show);
  els.aiToggle.classList.toggle('active', show);
}
els.aiToggle.addEventListener('click', () => toggleAi());
els.closeAi.addEventListener('click', () => toggleAi(false));

/* ============================== Старт ============================== */
function init() {
  renderFileList();
  updateRunButtons();
  updateStatus();
  applyProviderUI();

  const warmPyodide = () => {
    if (!worker && !workerReady) ensureWorker();
  };
  if ('requestIdleCallback' in window) requestIdleCallback(warmPyodide, { timeout: 1200 });
  else setTimeout(warmPyodide, 0);

  require.config({ paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs' } });
  require(['vs/editor/editor.main'], () => {
    initEditor();
  });

  if (settings.provider === 'groq') {
    addHint('Привет! Groq подключён сервером. Спроси о коде или используй кнопки выше.');
  } else {
    addHint('Привет! Выбран локальный Ollama. Подожди проверку подключения…');
    loadOllamaModels();
  }
}

init();
