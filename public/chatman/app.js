'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  client: null,
  user: null,
  profile: null,
  activePerson: null,
  people: new Map(),
  channel: null,
  authMode: 'login',
  busy: false,
};

function showNotice(message, error) {
  const notice = $('authNotice');
  notice.textContent = message;
  notice.classList.toggle('error', Boolean(error));
  notice.hidden = !message;
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 3500);
}

function errorText(error) {
  const message = error && error.message ? error.message : 'Не удалось выполнить действие.';
  if (/invalid login credentials/i.test(message)) return 'Неверный email или пароль.';
  if (/email not confirmed/i.test(message)) return 'Сначала подтверди email по ссылке из письма.';
  if (/user already registered/i.test(message)) return 'Этот email уже зарегистрирован — войди в аккаунт.';
  if (/username/i.test(message) && /duplicate|unique/i.test(message)) return 'Это имя уже занято. Выбери другое.';
  if (/failed to fetch|network/i.test(message)) return 'Нет связи с сервером. Проверь интернет и настройки Supabase.';
  return message;
}

function setBusy(isBusy) {
  state.busy = isBusy;
  $('authSubmit').disabled = isBusy;
  $('authSubmit').textContent = isBusy ? 'Подожди…' : state.authMode === 'signup' ? 'Создать аккаунт' : 'Войти';
  $('sendButton').disabled = isBusy;
}

function setAuthMode(mode) {
  state.authMode = mode;
  const signup = mode === 'signup';
  $('usernameField').hidden = !signup;
  $('usernameInput').required = signup;
  $('passwordInput').autocomplete = signup ? 'new-password' : 'current-password';
  $('authModeButton').textContent = signup ? 'У меня уже есть аккаунт' : 'Создать аккаунт';
  $('authSubmit').textContent = signup ? 'Создать аккаунт' : 'Войти';
  showNotice('');
}

function safeErrorMessage(error) {
  const text = errorText(error);
  if (/relation .* does not exist|schema cache/i.test(text)) {
    return 'Таблицы ChatMan ещё не созданы. Выполни SQL из public/chatman/schema.sql в Supabase SQL Editor.';
  }
  return text;
}

function validateUsername(value) {
  return /^[a-z0-9_]{3,20}$/.test(value);
}

async function initialize() {
  let config;
  try {
    const response = await fetch('/chatman/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Не удалось загрузить настройки ChatMan.');
    config = await response.json();
  } catch {
    showNotice('Не удалось подключиться к серверу ChatMan. Обнови страницу чуть позже.', true);
    return;
  }

  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    showNotice('ChatMan ещё не подключён к базе данных. Сначала настрой Supabase для сайта.', true);
    $('authSubmit').disabled = true;
    $('authModeButton').disabled = true;
    return;
  }
  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    showNotice('Не загрузилась библиотека авторизации. Проверь подключение к интернету и обнови страницу.', true);
    return;
  }

  try {
    state.client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    const { data, error } = await state.client.auth.getSession();
    if (error) throw error;
    if (data.session) {
      await establishSession(data.session.user);
    }
    state.client.auth.onAuthStateChange((_event, session) => {
      if (session && (!state.user || state.user.id !== session.user.id)) {
        window.setTimeout(() => establishSession(session.user), 0);
      } else if (!session) {
        showAuth();
      }
    });
  } catch (error) {
    showNotice(safeErrorMessage(error), true);
  }
}

function showAuth() {
  state.user = null;
  state.profile = null;
  state.activePerson = null;
  state.people.clear();
  if (state.channel) {
    state.client.removeChannel(state.channel);
    state.channel = null;
  }
  $('messenger').hidden = true;
  $('authScreen').hidden = false;
  $('authForm').hidden = false;
  $('emailField').hidden = false;
  $('passwordField').hidden = false;
  $('emailInput').required = true;
  $('passwordInput').required = true;
  $('usernameInput').required = false;
  $('authModeButton').hidden = false;
  $('messageList').replaceChildren();
  $('peopleList').replaceChildren();
  $('authForm').reset();
  setAuthMode('login');
  setBusy(false);
}

async function establishSession(user) {
  state.user = user;
  $('authScreen').hidden = true;
  $('messenger').hidden = false;
  $('messenger').classList.remove('show-conversation');

  const { data, error } = await state.client
    .from('profiles')
    .select('id, username')
    .eq('id', user.id)
    .maybeSingle();
  if (error) {
    showAuth();
    showNotice(safeErrorMessage(error), true);
    return;
  }
  if (!data) {
    state.profile = null;
    renderProfileSetup();
    return;
  }

  state.profile = data;
  $('myHandle').textContent = `@${data.username}`;
  if (state.channel) state.client.removeChannel(state.channel);
  state.channel = state.client
    .channel(`chat-${user.id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
      handleIncomingMessage(payload.new);
    })
    .subscribe();
  await loadPeople();
  showEmptyState();
}

function renderProfileSetup() {
  $('messenger').hidden = true;
  $('authScreen').hidden = false;
  $('authForm').hidden = false;
  $('emailField').hidden = true;
  $('passwordField').hidden = true;
  $('emailInput').required = false;
  $('passwordInput').required = false;
  $('usernameInput').required = true;
  $('authModeButton').hidden = true;
  $('usernameField').hidden = false;
  $('authSubmit').textContent = 'Сохранить имя';
  $('authSubmit').disabled = false;
  showNotice('Аккаунт готов. Придумай имя пользователя, по которому тебя смогут найти.');
}

async function completeProfile(event) {
  event.preventDefault();
  const username = $('usernameInput').value.trim().toLowerCase();
  if (!validateUsername(username)) {
    showNotice('Используй 3–20 символов: латинские буквы, цифры или _.', true);
    return;
  }
  setBusy(true);
  showNotice('');
  const { data, error } = await state.client
    .from('profiles')
    .insert({ id: state.user.id, username })
    .select('id, username')
    .single();
  setBusy(false);
  if (error) {
    showNotice(safeErrorMessage(error), true);
    return;
  }
  $('authForm').hidden = false;
  $('emailField').hidden = false;
  $('passwordField').hidden = false;
  $('emailInput').required = true;
  $('passwordInput').required = true;
  $('authModeButton').hidden = false;
  $('usernameInput').required = false;
  state.profile = data;
  await establishSession(state.user);
}

async function handleAuth(event) {
  event.preventDefault();
  if (!state.client || state.busy) return;
  const email = $('emailInput').value.trim();
  const password = $('passwordInput').value;
  setBusy(true);
  showNotice('');
  try {
    if (state.authMode === 'signup') {
      const username = $('usernameInput').value.trim().toLowerCase();
      if (!validateUsername(username)) {
        throw new Error('Имя должно содержать 3–20 символов: латинские буквы, цифры или _.');
      }
      const { data, error } = await state.client.auth.signUp({ email, password });
      if (error) throw error;
      if (data.session) {
        state.user = data.user;
        const { error: profileError } = await state.client
          .from('profiles')
          .insert({ id: data.user.id, username })
          .select()
          .single();
        if (profileError) throw profileError;
        await establishSession(data.user);
      } else {
        showNotice('Аккаунт создан. Подтверди email по ссылке из письма, затем войди и задай имя пользователя.');
      }
    } else {
      const { data, error } = await state.client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await establishSession(data.user);
    }
  } catch (error) {
    showNotice(safeErrorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

function showEmptyState() {
  state.activePerson = null;
  $('activeAvatar').textContent = 'C';
  $('activeName').textContent = 'Твои сообщения';
  $('activeStatus').textContent = 'Найди собеседника по имени';
  $('emptyState').hidden = false;
  $('messageList').hidden = true;
  $('messageForm').hidden = true;
  $('messenger').classList.remove('show-conversation');
}

async function loadPeople() {
  if (!state.profile) return;
  const { data: messages, error } = await state.client
    .from('messages')
    .select('sender_id, recipient_id, body, created_at')
    .or(`sender_id.eq.${state.user.id},recipient_id.eq.${state.user.id}`)
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }

  const latest = new Map();
  for (const message of messages || []) {
    const personId = message.sender_id === state.user.id ? message.recipient_id : message.sender_id;
    if (!latest.has(personId)) latest.set(personId, message);
  }
  const ids = [...latest.keys()];
  state.people.clear();
  if (ids.length) {
    const { data: profiles, error: profilesError } = await state.client
      .from('profiles')
      .select('id, username')
      .in('id', ids);
    if (profilesError) {
      showToast(safeErrorMessage(profilesError));
      return;
    }
    for (const profile of profiles || []) {
      state.people.set(profile.id, { ...profile, lastMessage: latest.get(profile.id) });
    }
  }
  renderPeople();
}

function renderPeople() {
  const rows = [...state.people.values()].sort((a, b) => {
    const aTime = a.lastMessage ? new Date(a.lastMessage.created_at).getTime() : 0;
    const bTime = b.lastMessage ? new Date(b.lastMessage.created_at).getTime() : 0;
    return bTime - aTime;
  });
  const list = $('peopleList');
  list.replaceChildren();
  for (const person of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `person-row${state.activePerson && state.activePerson.id === person.id ? ' active' : ''}`;
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = person.username.slice(0, 1);
    const copy = document.createElement('span');
    copy.className = 'person-copy';
    const name = document.createElement('strong');
    name.textContent = `@${person.username}`;
    const preview = document.createElement('span');
    preview.textContent = person.lastMessage ? person.lastMessage.body : 'Открыть переписку';
    copy.append(name, preview);
    button.append(avatar, copy);
    button.addEventListener('click', () => openConversation(person));
    list.append(button);
  }
}

async function searchPerson(event) {
  event.preventDefault();
  const username = $('searchInput').value.trim().toLowerCase();
  const hint = $('searchHint');
  hint.hidden = false;
  hint.classList.remove('error');
  if (!validateUsername(username)) {
    hint.textContent = 'Введи точное имя: минимум 3 символа.';
    hint.classList.add('error');
    return;
  }
  hint.textContent = 'Ищу…';
  const { data, error } = await state.client
    .from('profiles')
    .select('id, username')
    .eq('username', username)
    .neq('id', state.user.id)
    .maybeSingle();
  if (error) {
    hint.textContent = safeErrorMessage(error);
    hint.classList.add('error');
    return;
  }
  if (!data) {
    hint.textContent = 'Пользователь не найден. Проверь имя.';
    return;
  }
  hint.hidden = true;
  await openConversation(data);
}

async function openConversation(person) {
  state.activePerson = person;
  state.people.set(person.id, { ...state.people.get(person.id), ...person });
  $('activeAvatar').textContent = person.username.slice(0, 1);
  $('activeName').textContent = `@${person.username}`;
  $('activeStatus').textContent = 'Личные сообщения';
  $('emptyState').hidden = true;
  $('messageList').hidden = false;
  $('messageForm').hidden = false;
  $('messenger').classList.add('show-conversation');
  renderPeople();
  await loadConversation();
  $('messageInput').focus({ preventScroll: true });
}

async function loadConversation() {
  if (!state.activePerson) return;
  const otherId = state.activePerson.id;
  const [sent, received] = await Promise.all([
    state.client.from('messages').select('id, sender_id, recipient_id, body, created_at')
      .eq('sender_id', state.user.id).eq('recipient_id', otherId)
      .order('created_at', { ascending: false }).limit(200),
    state.client.from('messages').select('id, sender_id, recipient_id, body, created_at')
      .eq('sender_id', otherId).eq('recipient_id', state.user.id)
      .order('created_at', { ascending: false }).limit(200),
  ]);
  if (sent.error || received.error) {
    showToast(safeErrorMessage(sent.error || received.error));
    return;
  }
  const rows = [...(sent.data || []), ...(received.data || [])]
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
    .slice(-200);
  renderMessages(rows);
}

function renderMessages(messages) {
  const list = $('messageList');
  list.replaceChildren();
  for (const message of messages) appendMessage(message, false);
  list.scrollTop = list.scrollHeight;
}

function appendMessage(message, scroll = true) {
  if (!state.activePerson) return;
  if (message.sender_id !== state.user.id && message.sender_id !== state.activePerson.id) return;
  if (message.sender_id === state.user.id && message.recipient_id !== state.activePerson.id) return;
  const list = $('messageList');
  if (list.querySelector(`[data-message-id="${CSS.escape(String(message.id))}"]`)) return;
  const row = document.createElement('div');
  row.className = `message-row${message.sender_id === state.user.id ? ' mine' : ''}`;
  row.dataset.messageId = String(message.id);
  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  const text = document.createElement('p');
  text.className = 'message-text';
  text.textContent = message.body;
  const time = document.createElement('time');
  time.className = 'message-time';
  const date = new Date(message.created_at);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  bubble.append(text, time);
  row.append(bubble);
  list.append(row);
  if (scroll) list.scrollTop = list.scrollHeight;
}

function handleIncomingMessage(message) {
  if (!state.user || (message.sender_id !== state.user.id && message.recipient_id !== state.user.id)) return;
  const personId = message.sender_id === state.user.id ? message.recipient_id : message.sender_id;
  const person = state.people.get(personId) || (state.activePerson && state.activePerson.id === personId ? state.activePerson : null);
  if (!person) {
    state.client.from('profiles').select('id, username').eq('id', personId).maybeSingle()
      .then(({ data, error }) => {
        if (error) return showToast(safeErrorMessage(error));
        if (data) {
          state.people.set(data.id, { ...data, lastMessage: message });
          renderPeople();
          appendMessage(message);
        }
      });
    return;
  }
  const existing = state.people.get(personId) || person;
  state.people.set(personId, { ...existing, lastMessage: message });
  renderPeople();
  appendMessage(message);
}

async function sendMessage(event) {
  event.preventDefault();
  if (!state.activePerson || state.busy) return;
  const body = $('messageInput').value.trim();
  if (!body) return;
  setBusy(true);
  const { data, error } = await state.client
    .from('messages')
    .insert({ sender_id: state.user.id, recipient_id: state.activePerson.id, body })
    .select('id, sender_id, recipient_id, body, created_at')
    .single();
  setBusy(false);
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }
  $('messageInput').value = '';
  appendMessage(data);
  handleIncomingMessage(data);
}

function bindEvents() {
  $('authForm').addEventListener('submit', (event) => {
    if (!state.profile && state.user) completeProfile(event);
    else handleAuth(event);
  });
  $('authModeButton').addEventListener('click', () => setAuthMode(state.authMode === 'login' ? 'signup' : 'login'));
  $('searchForm').addEventListener('submit', searchPerson);
  $('messageForm').addEventListener('submit', sendMessage);
  $('backButton').addEventListener('click', () => $('messenger').classList.remove('show-conversation'));
  $('signOutButton').addEventListener('click', async () => {
    const { error } = await state.client.auth.signOut();
    if (error) showToast(safeErrorMessage(error));
    else showAuth();
  });
  $('messageInput').addEventListener('input', (event) => {
    const textarea = event.currentTarget;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 130)}px`;
  });
}

bindEvents();
initialize();
