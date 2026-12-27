// =============================================================
//  Mansik — сервер личного ИИ-ассистента
//  Принимает сообщения из браузера и стримит ответы от одного из
//  ИИ-провайдеров: Claude, OpenAI, OpenRouter, Gemini, Groq и YandexGPT.
//
//  Запуск:  node server.js   (по умолчанию порт 3000)
// =============================================================

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// --- Простая загрузка переменных из .env (без сторонних библиотек) ---
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, 'utf8');
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnv();

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const RENDER_PUBLIC_ORIGIN = process.env.RENDER_EXTERNAL_HOSTNAME
  ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}`
  : `http://localhost:${PORT}`;
const CHATMAN_PUBLIC_ORIGIN = new URL(
  process.env.CHATMAN_PUBLIC_URL || RENDER_PUBLIC_ORIGIN,
).origin;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
};

const DEFAULT_MODELS = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-4o-mini',
  openrouter: 'openai/gpt-4o-mini',
  gemini: 'gemini-3.6-flash',
  groq: 'openai/gpt-oss-120b',
  yandex: 'deepseek-v4.1-flash/latest',
};

const MAX_TOKENS = {
  anthropic: 64000,
  openai: 8192,
  openrouter: 8192,
  gemini: 8192,
  groq: 8192,
  yandex: 8000,
};

const MEDIA_MODELS = {
  image: 'gemini-nano-banana-2.1',
  video: 'gemini-omni-1.2-flash',
};

const CREATOR_CONTEXT =
  'Факт о создателе Mansik: создателем является Ахметханов Магомед-Амин Геланиевич. ' +
  'Ему 12 лет, он школьник из города Грозный в Чеченской Республике. ' +
  'Если тебя спрашивают, кто создал Mansik, отвечай именно так.';

// ---------------------------------------------------------------
//  Вспомогательные функции
// ---------------------------------------------------------------

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readJson(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) {
        reject(new Error('Запрос слишком большой'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (e) {
        reject(new Error('Неверный JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function safeText(resp) {
  try {
    return (await resp.text()).slice(0, 400);
  } catch {
    return '';
  }
}

function friendlyError(err, provider) {
  const name = err?.name || '';
  const msg = String(err?.message || err || '');

  if (name === 'AbortError') return 'Соединение прервано.';

  if (
    provider !== 'yandex' &&
    (err instanceof Anthropic.AuthenticationError ||
      /401|authentication|invalid x-api-key|incorrect api key/i.test(msg))
  ) {
    return 'Неверный API-ключ. Проверь его в .env или переменных окружения хостинга.';
  }
  if (
    err instanceof Anthropic.RateLimitError ||
    /429|rate ?limit|quota|too many requests/i.test(msg)
  ) {
    return 'Слишком много запросов или исчерпана бесплатная квота. Подожди немного и попробуй снова.';
  }
  if (/402|insufficient_quota|billing|has not been enabled|API key not valid/i.test(msg)) {
    return 'На этом API-аккаунте нет оплаты или сервис не включён. Проверь настройки аккаунта.';
  }
  if (/400|invalid|not found|model/i.test(msg) && /gemini/i.test(provider)) {
    return 'Не удалось обратиться к Gemini: проверь название модели и ключ.';
  }
  if (provider === 'yandex' && /401|403|unauthorized|permission/i.test(msg)) {
    return 'Yandex Cloud не принял ключ или у сервисного аккаунта нет роли ai.languageModels.user.';
  }
  if (provider === 'yandex' && /folder|modeluri|not found|400/i.test(msg)) {
    return 'Проверь YANDEX_FOLDER_ID и выбранную модель YandexGPT.';
  }
  return msg || 'Неизвестная ошибка';
}

// ---------------------------------------------------------------
//  Приведение сообщений к формату каждого провайдера
// ---------------------------------------------------------------

function toAnthropicMessage(m) {
  if (m.images && m.images.length) {
    const blocks = m.images.map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: img.mime || 'image/png', data: img.data },
    }));
    if (m.content) blocks.push({ type: 'text', text: m.content });
    return { role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks };
  }
  return {
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.content || '',
  };
}

function toOpenAIMessage(m) {
  if (m.images && m.images.length) {
    const parts = m.images.map((img) => ({
      type: 'image_url',
      image_url: { url: `data:${img.mime || 'image/png'};base64,${img.data}` },
    }));
    if (m.content) parts.push({ type: 'text', text: m.content });
    return { role: m.role === 'assistant' ? 'assistant' : 'user', content: parts };
  }
  return {
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.content || '',
  };
}

function toGeminiContent(m) {
  const parts = [];
  if (m.images && m.images.length) {
    for (const img of m.images) {
      parts.push({ inlineData: { mimeType: img.mime || 'image/png', data: img.data } });
    }
  }
  if (m.content) parts.push({ text: m.content });
  return { role: m.role === 'assistant' ? 'model' : 'user', parts };
}

// ---------------------------------------------------------------
//  Стриминг от каждого провайдера
//  send({ delta }) — кусок текста, send({ usage }) — статистика
// ---------------------------------------------------------------

async function streamAnthropic({ model, messages, system, maxTokens }, send, signal) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const params = {
    model: model || DEFAULT_MODELS.anthropic,
    max_tokens: maxTokens || MAX_TOKENS.anthropic,
    messages: messages.map(toAnthropicMessage),
  };
  if (system) params.system = system;

  const stream = client.messages.stream(params, { signal });

  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      send({ delta: event.delta.text });
    }
  }

  const final = await stream.finalMessage();
  if (final?.usage) {
    send({ usage: { input: final.usage.input_tokens, output: final.usage.output_tokens } });
  }
}

async function streamOpenAI({ model, messages, system, temperature, maxTokens }, send, signal) {
  const apiMessages = [];
  if (system) apiMessages.push({ role: 'system', content: system });
  for (const m of messages) apiMessages.push(toOpenAIMessage(m));

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: model || DEFAULT_MODELS.openai,
      messages: apiMessages,
      temperature: typeof temperature === 'number' ? temperature : 0.7,
      max_tokens: maxTokens || MAX_TOKENS.openai,
      stream: true,
    }),
  });

  if (!resp.ok) throw new Error(`OpenAI: ${resp.status} ${await safeText(resp)}`);

  let usage = null;
  await readSSE(resp.body, (data) => {
    if (data.usage) usage = data.usage;
    const delta = data.choices?.[0]?.delta?.content;
    if (typeof delta === 'string') send({ delta });
  });
  if (usage) send({ usage: { input: usage.prompt_tokens, output: usage.completion_tokens } });
}

async function streamOpenRouter({ model, messages, system, temperature, maxTokens }, send, signal) {
  const apiMessages = [];
  if (system) apiMessages.push({ role: 'system', content: system });
  for (const message of messages) apiMessages.push(toOpenAIMessage(message));

  const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: model || DEFAULT_MODELS.openrouter,
      messages: apiMessages,
      temperature: typeof temperature === 'number' ? temperature : 0.7,
      max_tokens: maxTokens || MAX_TOKENS.openrouter,
      stream: true,
    }),
  });

  if (!resp.ok) throw new Error(`OpenRouter: ${resp.status} ${await safeText(resp)}`);

  let usage = null;
  await readSSE(resp.body, (data) => {
    if (data.usage) usage = data.usage;
    const delta = data.choices?.[0]?.delta?.content;
    if (typeof delta === 'string') send({ delta });
  });
  if (usage) send({ usage: { input: usage.prompt_tokens, output: usage.completion_tokens } });
}

async function streamGroq({ model, messages, system, temperature, maxTokens }, send, signal) {
  if (messages.some((message) => message.images?.length)) {
    throw new Error('Отправка изображений через Groq пока не поддерживается.');
  }

  const apiMessages = [];
  if (system) apiMessages.push({ role: 'system', content: system });
  for (const message of messages) apiMessages.push(toOpenAIMessage(message));

  const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: model || DEFAULT_MODELS.groq,
      messages: apiMessages,
      temperature: typeof temperature === 'number' ? temperature : 0.7,
      max_tokens: Math.min(MAX_TOKENS.groq, maxTokens || MAX_TOKENS.groq),
      stream: true,
    }),
  });

  if (!resp.ok) throw new Error(`Groq: ${resp.status} ${await safeText(resp)}`);

  let usage = null;
  await readSSE(resp.body, (data) => {
    if (data.usage) usage = data.usage;
    const delta = data.choices?.[0]?.delta?.content;
    if (typeof delta === 'string') send({ delta });
  });
  if (usage) send({ usage: { input: usage.prompt_tokens, output: usage.completion_tokens } });
}

async function streamGemini({ model, messages, system, temperature, maxTokens }, send, signal) {
  const body = {
    contents: messages.map(toGeminiContent),
    generationConfig: {
      temperature: typeof temperature === 'number' ? temperature : 0.7,
      maxOutputTokens: maxTokens || MAX_TOKENS.gemini,
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model || DEFAULT_MODELS.gemini) +
    ':streamGenerateContent?alt=sse&key=' +
    encodeURIComponent(process.env.GOOGLE_API_KEY);

  const resp = await fetch(url, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!resp.ok) throw new Error(`Gemini: ${resp.status} ${await safeText(resp)}`);

  let usage = null;
  await readSSE(resp.body, (data) => {
    if (data.usageMetadata) usage = data.usageMetadata;
    const parts = data.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      for (const p of parts) {
        if (typeof p.text === 'string') send({ delta: p.text });
      }
    }
  });
  if (usage) {
    send({ usage: { input: usage.promptTokenCount, output: usage.candidatesTokenCount } });
  }
}

async function streamYandexResponses(
  { model, messages, system, temperature, maxTokens },
  send,
  signal,
  folderId,
) {
  if (messages.some((message) => message.images?.length)) {
    throw new Error('Отправка изображений в чате пока доступна только через Gemini или Claude.');
  }

  const resp = await fetch('https://ai.api.cloud.yandex.net/v1/responses', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${process.env.YANDEX_API_KEY}`,
      'OpenAI-Project': folderId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: `gpt://${folderId}/${model}`,
      instructions: system || '',
      input: messages.map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: message.content || '',
      })),
      temperature: Math.min(1, Math.max(0, typeof temperature === 'number' ? temperature : 0.3)),
      max_output_tokens: Math.min(MAX_TOKENS.yandex, maxTokens || 1500),
    }),
  });

  if (!resp.ok) throw new Error(`Yandex Cloud: ${resp.status} ${await safeText(resp)}`);

  const result = await resp.json();
  const outputText =
    typeof result.output_text === 'string'
      ? result.output_text
      : (result.output || [])
          .flatMap((item) => item.content || [])
          .filter((item) => item.type === 'output_text' && typeof item.text === 'string')
          .map((item) => item.text)
          .join('');
  if (!outputText) throw new Error('DeepSeek не вернул текстовый ответ.');

  send({ delta: outputText });
  if (result.usage) {
    send({
      usage: {
        input: Number(result.usage.input_tokens) || 0,
        output: Number(result.usage.output_tokens) || 0,
      },
    });
  }
}

async function streamYandex({ model, messages, system, temperature, maxTokens }, send, signal) {
  const folderId = process.env.YANDEX_FOLDER_ID;
  const modelName = model || DEFAULT_MODELS.yandex;
  if (modelName === 'deepseek-v4.1-flash/latest') {
    return streamYandexResponses(
      { model: modelName, messages, system, temperature, maxTokens },
      send,
      signal,
      folderId,
    );
  }
  if (!/^(yandexgpt|yandexgpt-lite)\/(latest|rc)$/.test(modelName)) {
    throw new Error('Для YandexGPT выбери модель из списка в настройках.');
  }
  if (messages.some((message) => message.images?.length)) {
    throw new Error('Отправка изображений в чате пока доступна только через Gemini или Claude.');
  }

  const apiMessages = [];
  if (system) apiMessages.push({ role: 'system', text: system });
  for (const message of messages) {
    apiMessages.push({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      text: message.content || '',
    });
  }

  const resp = await fetch('https://llm.api.cloud.yandex.net/foundationModels/v1/completion', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Api-Key ${process.env.YANDEX_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      modelUri: `gpt://${folderId}/${modelName}`,
      completionOptions: {
        stream: true,
        temperature: Math.min(1, Math.max(0, typeof temperature === 'number' ? temperature : 0.6)),
        maxTokens: String(Math.min(MAX_TOKENS.yandex, maxTokens || MAX_TOKENS.yandex)),
      },
      messages: apiMessages,
    }),
  });

  if (!resp.ok) throw new Error(`Yandex Cloud: ${resp.status} ${await safeText(resp)}`);

  let usage = null;
  await readSSE(resp.body, (data) => {
    const result = data.result || data;
    const text = result.alternatives?.[0]?.message?.text;
    if (typeof text === 'string') send({ delta: text });
    if (result.usage) usage = result.usage;
  });

  if (usage) {
    send({
      usage: {
        input: Number(usage.inputTextTokens) || 0,
        output: Number(usage.completionTokens) || 0,
      },
    });
  }
}

// Читает Server-Sent Events из тела ответа и вызывает onData для каждого JSON-события.
async function readSSE(body, onData) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleLine = (raw) => {
    const line = raw.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      onData(JSON.parse(payload));
    } catch {
      // пропускаем не-JSON строку
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      handleLine(line);
    }
  }

  // обрабатываем хвост без завершающего перевода строки
  buffer += decoder.decode();
  if (buffer) handleLine(buffer);
}

// ---------------------------------------------------------------
//  Обработчики запросов
// ---------------------------------------------------------------

async function handleChat(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }

  const { provider, model, messages = [], system, temperature, maxTokens } = body;
  const systemWithCreator = [system, CREATOR_CONTEXT].filter(Boolean).join('\n\n');

  const keyMap = {
    anthropic: process.env.ANTHROPIC_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
    gemini: process.env.GOOGLE_API_KEY,
    groq: process.env.GROQ_API_KEY,
    yandex: process.env.YANDEX_API_KEY && process.env.YANDEX_FOLDER_ID,
  };

  if (!keyMap[provider]) {
    const names = {
      anthropic: 'Claude (ANTHROPIC_API_KEY)',
      openai: 'OpenAI (OPENAI_API_KEY)',
      openrouter: 'OpenRouter (OPENROUTER_API_KEY)',
      gemini: 'Gemini (GOOGLE_API_KEY)',
      groq: 'Groq (GROQ_API_KEY)',
      yandex: 'YandexGPT (YANDEX_API_KEY и YANDEX_FOLDER_ID)',
    };
    return sendJson(res, 400, {
      error: `Настройки для «${names[provider] || provider}» не заданы. Добавь их на сервере и перезапусти его.`,
    });
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return sendJson(res, 400, { error: 'Пустой список сообщений' });
  }

  // Открываем поток Server-Sent Events
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (obj) => {
    if (res.writableEnded) return;
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    } catch {
      // клиент отключился — молча выходим
    }
  };

  const abort = new AbortController();
  req.on('close', () => abort.abort());

  try {
    const opts = { model, messages, system: systemWithCreator, temperature, maxTokens };
    if (provider === 'anthropic') await streamAnthropic(opts, send, abort.signal);
    else if (provider === 'openai') await streamOpenAI(opts, send, abort.signal);
    else if (provider === 'openrouter') await streamOpenRouter(opts, send, abort.signal);
    else if (provider === 'gemini') await streamGemini(opts, send, abort.signal);
    else if (provider === 'groq') await streamGroq(opts, send, abort.signal);
    else if (provider === 'yandex') await streamYandex(opts, send, abort.signal);
    else throw new Error('Неизвестный провайдер: ' + provider);

    send({ done: true });
  } catch (err) {
    send({ error: friendlyError(err, provider) });
  } finally {
    res.end();
  }
}

function interactionMedia(interaction, kind) {
  for (const step of interaction.steps || []) {
    if (step.type !== 'model_output') continue;
    for (const item of step.content || []) {
      if (item.type === kind && typeof item.data === 'string') {
        return {
          mimeType: item.mime_type || (kind === 'image' ? 'image/png' : 'video/mp4'),
          data: item.data,
        };
      }
    }
  }
  return null;
}

async function requestGeminiInteraction(url, options, signal) {
  const resp = await fetch(url, { ...options, signal });
  let data;
  try {
    data = await resp.json();
  } catch {
    throw new Error('Gemini вернул ответ в неизвестном формате.');
  }
  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403) {
      const error = new Error('Ключ Gemini не принят или у него нет доступа к генерации.');
      error.statusCode = resp.status;
      throw error;
    }
    if (resp.status === 429) {
      const error = new Error('Исчерпан лимит Gemini. Попробуй позже или проверь оплату и квоты.');
      error.statusCode = resp.status;
      throw error;
    }
    if (resp.status >= 500) {
      throw new Error('Сервис Gemini временно недоступен. Попробуй позже.');
    }
    console.error('Gemini media API rejected request:', resp.status);
    throw new Error('Gemini отклонил запрос. Проверь описание и доступность модели.');
  }
  return data;
}

async function generateMedia(req, res, kind) {
  if (!process.env.GOOGLE_API_KEY) {
    return sendJson(res, 503, { error: 'Генерация недоступна: на сервере не настроен GOOGLE_API_KEY.' });
  }

  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) return sendJson(res, 400, { error: 'Напиши описание, что нужно создать.' });
  if (prompt.length > 2000) {
    return sendJson(res, 400, { error: 'Описание слишком длинное (максимум 2000 символов).' });
  }

  const images = body.images === undefined ? [] : body.images;
  if (!Array.isArray(images) || images.length > 4) {
    return sendJson(res, 400, { error: 'Можно приложить не больше четырёх изображений.' });
  }

  let imageBytes = 0;
  for (const image of images) {
    if (
      !image ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(image.mime) ||
      typeof image.data !== 'string' ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
    ) {
      return sendJson(res, 400, { error: 'Одно из приложенных изображений имеет неверный формат.' });
    }
    imageBytes += image.data.length;
  }
  if (imageBytes > 10 * 1024 * 1024) {
    return sendJson(res, 413, { error: 'Слишком большой объём изображений. Удали часть файлов и попробуй снова.' });
  }

  const input = images.length
    ? [
        { type: 'text', text: prompt },
        ...images.map((image) => ({
          type: 'image',
          mime_type: image.mime,
          data: image.data,
        })),
      ]
    : prompt;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 240000);
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const baseUrl = 'https://generativelanguage.googleapis.com/v1beta/interactions';
    const headers = {
      'Content-Type': 'application/json',
      'x-goog-api-key': process.env.GOOGLE_API_KEY,
      'Api-Revision': '2026-05-20',
    };
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: MEDIA_MODELS[kind],
        input,
        store: false,
        ...(kind === 'video'
          ? { response_format: { type: 'video', aspect_ratio: '16:9' } }
          : {}),
      }),
    };

    let interaction = await requestGeminiInteraction(baseUrl, request, controller.signal);
    const deadline = Date.now() + 230000;
    while (interaction.status === 'in_progress' && interaction.id && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      interaction = await requestGeminiInteraction(
        `${baseUrl}/${encodeURIComponent(interaction.id)}`,
        { method: 'GET', headers },
        controller.signal
      );
    }
    if (interaction.status === 'failed' || interaction.status === 'cancelled') {
      throw new Error('Gemini не смог завершить генерацию. Попробуй изменить описание.');
    }
    if (interaction.status === 'in_progress') {
      throw new Error('Генерация заняла слишком много времени. Попробуй ещё раз позже.');
    }

    const media = interactionMedia(interaction, kind);
    if (!media) {
      throw new Error(`Gemini не вернул ${kind === 'image' ? 'изображение' : 'видео'}. Попробуй изменить описание.`);
    }
    return sendJson(res, 200, { media });
  } catch (err) {
    if (res.destroyed || res.writableEnded) return;
    if (err.name === 'AbortError') {
      return sendJson(res, 504, { error: 'Генерация была прервана или заняла слишком много времени.' });
    }
    const status = [400, 401, 403, 429].includes(err.statusCode) ? err.statusCode : 502;
    return sendJson(res, status, { error: err.message || 'Не удалось создать файл.' });
  } finally {
    clearTimeout(timeout);
  }
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = path.normalize(path.join(PUBLIC_DIR, rel));

  if (!full.startsWith(PUBLIC_DIR)) {
    return sendJson(res, 403, { error: 'Запрещено' });
  }

  fs.readFile(full, (err, data) => {
    if (err) {
      // Для неизвестных путей отдаём главную страницу (удобно для PWA)
      if (rel !== 'index.html' && !path.extname(full)) {
        return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
          if (e2) return sendJson(res, 404, { error: 'Не найдено' });
          res.writeHead(200, { 'Content-Type': MIME['.html'] });
          res.end(html);
        });
      }
      return sendJson(res, 404, { error: 'Не найдено' });
    }
    const ext = path.extname(full).toLowerCase();
    if (rel === 'chatman/index.html') {
      data = Buffer.from(data.toString('utf8').replaceAll('__CHATMAN_PUBLIC_URL__', CHATMAN_PUBLIC_ORIGIN));
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(data);
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);
  const chatmanOnly = process.env.CHATMAN_ONLY === 'true';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' wasm-unsafe-eval blob: https://cdn.jsdelivr.net; script-src-elem 'self' 'unsafe-eval' wasm-unsafe-eval https://cdn.jsdelivr.net; worker-src 'self' blob: https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; style-src-elem 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com; img-src 'self' data: blob: https://*.supabase.co; connect-src 'self' https://api.groq.com https://*.supabase.co wss://*.supabase.co https://cdn.jsdelivr.net; media-src 'self' blob: https://*.supabase.co; base-uri 'self'; object-src 'none'; frame-ancestors 'none'");

  if (req.method === 'GET' && pathname === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    const allowedPath = chatmanOnly ? '/chatman/' : '/';
    return res.end(
      `User-agent: *\nAllow: ${allowedPath}\nSitemap: ${CHATMAN_PUBLIC_ORIGIN}/sitemap.xml\n`,
    );
  }
  if (req.method === 'GET' && pathname === '/sitemap.xml') {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    const pages = chatmanOnly
      ? [`${CHATMAN_PUBLIC_ORIGIN}/chatman/`]
      : [`${RENDER_PUBLIC_ORIGIN}/`];
    const entries = pages.map((page) => `<url><loc>${page}</loc></url>`).join('');
    return res.end(
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`,
    );
  }

  if (chatmanOnly) {
    if (pathname === '/') {
      res.writeHead(302, { Location: '/chatman/' });
      return res.end();
    }
    if (pathname !== '/chatman' && !pathname.startsWith('/chatman/')) {
      return sendJson(res, 404, { error: 'Не найдено' });
    }
  } else if (
    process.env.RENDER_EXTERNAL_HOSTNAME &&
    (pathname === '/chatman' || pathname.startsWith('/chatman/'))
  ) {
    return sendJson(res, 404, { error: 'Не найдено' });
  }

  if (req.method === 'GET' && pathname === '/chatman/config') {
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, {
      supabaseUrl: process.env.SUPABASE_URL || '',
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
      pushEnabled: Boolean(process.env.VAPID_PUBLIC_KEY),
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
    });
  }

  if (req.method === 'GET' && pathname === '/api/config') {
    return sendJson(res, 200, {
      name: 'Mansik',
      providers: {
        anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
        openai: Boolean(process.env.OPENAI_API_KEY),
        openrouter: Boolean(process.env.OPENROUTER_API_KEY),
        gemini: Boolean(process.env.GOOGLE_API_KEY),
        groq: Boolean(process.env.GROQ_API_KEY),
        yandex: Boolean(process.env.YANDEX_API_KEY && process.env.YANDEX_FOLDER_ID),
      },
      defaults: DEFAULT_MODELS,
    });
  }

  if (req.method === 'POST' && pathname === '/api/chat') {
    return handleChat(req, res);
  }

  if (req.method === 'POST' && pathname === '/api/generate-image') {
    return generateMedia(req, res, 'image');
  }

  if (req.method === 'POST' && pathname === '/api/generate-video') {
    return generateMedia(req, res, 'video');
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Метод не поддерживается' });
  }

  if (pathname === '/chatman' || pathname === '/chatman/') {
    return serveStatic(res, '/chatman/index.html');
  }

  if (pathname === '/pyde' || pathname === '/pyde/') {
    return serveStatic(res, '/pyde/index.html');
  }

  return serveStatic(res, pathname);
}

// ---------------------------------------------------------------
//  Запуск
// ---------------------------------------------------------------

function lanAddresses() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('Ошибка сервера:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
    else res.end();
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('============================================');
  console.log('  Mansik запущен!');
  console.log(`  На этом компьютере:  http://localhost:${PORT}`);
  for (const ip of lanAddresses()) {
    console.log(`  На телефоне (в той же Wi-Fi сети):  http://${ip}:${PORT}`);
  }
  console.log('============================================');
});
