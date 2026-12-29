'use strict';

const $ = (id) => document.getElementById(id);
const STICKERS = [
  { id: 'wave', emoji: '👋', label: 'Привет' },
  { id: 'heart', emoji: '❤️', label: 'Сердце' },
  { id: 'smile', emoji: '😄', label: 'Улыбка' },
  { id: 'laugh', emoji: '😂', label: 'Смех' },
  { id: 'love', emoji: '🥰', label: 'Влюблённость' },
  { id: 'thumbs-up', emoji: '👍', label: 'Одобрение' },
  { id: 'clap', emoji: '👏', label: 'Аплодисменты' },
  { id: 'fire', emoji: '🔥', label: 'Огонь' },
  { id: 'star', emoji: '⭐', label: 'Звезда' },
  { id: 'sparkles', emoji: '✨', label: 'Блеск' },
  { id: 'party', emoji: '🎉', label: 'Праздник' },
  { id: 'flower', emoji: '🌸', label: 'Цветок' },
  { id: 'cat', emoji: '😺', label: 'Кот' },
  { id: 'hug', emoji: '🫂', label: 'Объятие' },
  { id: 'cry', emoji: '😭', label: 'Грусть' },
  { id: 'ok', emoji: '👌', label: 'Хорошо' },
];
const STICKER_BY_ID = new Map(STICKERS.map((sticker) => [sticker.id, sticker]));
const ATTACHMENT_BUCKET = 'chatman-attachments';
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const CHATMAN_SETTINGS_KEY = 'chatman.settings.v1';
const ATTACHMENT_MIME_BY_EXTENSION = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.txt', 'text/plain'],
  ['.csv', 'text/csv'],
  ['.rtf', 'application/rtf'],
  ['.odt', 'application/vnd.oasis.opendocument.text'],
  ['.ods', 'application/vnd.oasis.opendocument.spreadsheet'],
  ['.odp', 'application/vnd.oasis.opendocument.presentation'],
]);
const state = {
  client: null,
  user: null,
  profile: null,
  contactSettings: {},
  activePerson: null,
  activeGroup: null,
  people: new Map(),
  groups: new Map(),
  selectedMembers: new Map(),
  pendingInvite: null,
  channel: null,
  pushConfig: null,
  chatSettings: loadChatSettings(),
  editingMessage: null,
  authMode: 'login',
  busy: false,
};

function loadChatSettings() {
  const defaults = {
    theme: 'dark',
    fontSize: 'medium',
    compact: false,
    enterToSend: true,
    sound: true,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(CHATMAN_SETTINGS_KEY) || '{}');
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

function saveChatSettings() {
  try {
    localStorage.setItem(CHATMAN_SETTINGS_KEY, JSON.stringify(state.chatSettings));
  } catch {
    showToast('Не удалось сохранить настройки ChatMan.');
  }
}

function applyChatSettings() {
  document.documentElement.dataset.chatTheme = state.chatSettings.theme;
  document.documentElement.dataset.chatFont = state.chatSettings.fontSize;
  document.documentElement.dataset.chatCompact = state.chatSettings.compact ? 'true' : 'false';
}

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
  if (/invalid or expired invite link/i.test(message)) return 'Ссылка-приглашение недействительна или устарела.';
  if (/group name must contain/i.test(message)) return 'Название группы должно быть длиной от 1 до 60 символов.';
  if (/at most 25 members/i.test(message)) return 'В группе может быть не больше 25 участников.';
  if (/failed to fetch|network/i.test(message)) return 'Нет связи с сервером. Проверь интернет и настройки Supabase.';
  return message;
}

function setBusy(isBusy) {
  state.busy = isBusy;
  $('authSubmit').disabled = isBusy;
  $('authSubmit').textContent = isBusy ? 'Подожди…' : state.authMode === 'signup' ? 'Создать аккаунт' : 'Войти';
  $('sendButton').disabled = isBusy;
  $('attachmentButton').disabled = isBusy;
  $('stickerToggle').disabled = isBusy;
  $('createStickerSendButton').disabled = isBusy;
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
  if (/bucket not found|bucket does not exist/i.test(text)) {
    return 'В Supabase не найдено хранилище ChatMan. Проверь buckets в Storage.';
  }
  if (/row-level security policy/i.test(text)) {
    return 'Supabase запретил действие политикой доступа (RLS). Проверь Storage → Policies.';
  }
  if (/relation .* does not exist|schema cache/i.test(text)) {
    return 'Таблицы ChatMan ещё не созданы. Выполни SQL из public/chatman/schema.sql в Supabase SQL Editor.';
  }
  return text;
}

function validateUsername(value) {
  return /^[a-z0-9_]{3,20}$/.test(value);
}

function setAvatarElement(element, username, avatarUrl) {
  element.style.backgroundImage = '';
  element.textContent = username ? username.slice(0, 1) : 'C';
  if (avatarUrl) {
    const safeUrl = String(avatarUrl).replace(/["'\\]/g, '\\$&');
    element.style.backgroundImage = `url("${safeUrl}")`;
    element.textContent = '';
  }
}

async function uploadProfileAvatar(file) {
  if (!state.profile) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    showToast('Выбери PNG, JPG или WebP.');
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast('Аватар должен быть меньше 2 МБ.');
    return;
  }
  setBusy(true);
  try {
    const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${state.user.id}/avatar.${extension}`;
    const { error: uploadError } = await state.client.storage
      .from('chatman-avatars')
      .upload(path, file, { upsert: true, contentType: file.type, cacheControl: '3600' });
    if (uploadError) throw uploadError;
    const { data } = state.client.storage.from('chatman-avatars').getPublicUrl(path);
    if (!data?.publicUrl) throw new Error('Не удалось получить ссылку на аватар.');
    const avatarUrl = new URL(data.publicUrl);
    avatarUrl.searchParams.set('v', String(Date.now()));
    const { error: updateError } = await state.client
      .from('profiles')
      .update({ avatar_url: avatarUrl.toString() })
      .eq('id', state.user.id);
    if (updateError) throw updateError;
    state.profile = { ...state.profile, avatar_url: avatarUrl.toString() };
    setAvatarElement($('myAvatarButton'), state.profile.username, state.profile.avatar_url);
    setAvatarElement($('profileAvatarButton'), state.profile.username, state.profile.avatar_url);
    showToast('Аватар обновлён.');
  } catch (error) {
    showToast(safeErrorMessage(error));
  } finally {
    setBusy(false);
  }
}

function contactSettingsKey() {
  return `chatman-contact-settings:${state.user.id}`;
}

function loadContactSettings() {
  let stored;
  try {
    stored = window.localStorage.getItem(contactSettingsKey());
  } catch (error) {
    showToast('Не удалось загрузить настройки контактов из этого браузера.');
    return {};
  }
  if (!stored) return {};
  try {
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid contact settings');
    }
    return Object.fromEntries(Object.entries(parsed).map(([id, settings]) => [
      id,
      {
        nickname: typeof settings?.nickname === 'string' ? settings.nickname.slice(0, 32) : '',
        pinned: settings?.pinned === true,
      },
    ]));
  } catch (error) {
    showToast('Не удалось прочитать настройки контактов. Сбрось повреждённые данные браузера.');
    return {};
  }
}

function getContactSettings(personId) {
  return state.contactSettings[personId] || { nickname: '', pinned: false };
}

function contactLabel(person) {
  return getContactSettings(person.id).nickname || `@${person.username}`;
}

function stickerFromBody(body) {
  if (typeof body !== 'string' || !body.startsWith('sticker:')) return null;
  return STICKER_BY_ID.get(body.slice('sticker:'.length)) || null;
}

function attachmentFromBody(body) {
  if (typeof body !== 'string' || !body.startsWith('attachment:')) return null;
  try {
    const attachment = JSON.parse(body.slice('attachment:'.length));
    const pathPattern = /^[dg]\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    if (
      !attachment
      || typeof attachment.name !== 'string'
      || !attachment.name
      || attachment.name.length > 180
      || typeof attachment.path !== 'string'
      || !pathPattern.test(attachment.path)
      || typeof attachment.mimeType !== 'string'
      || ATTACHMENT_MIME_BY_EXTENSION.get(`.${attachment.name.split('.').pop().toLowerCase()}`) !== attachment.mimeType
      || !Number.isSafeInteger(attachment.size)
      || attachment.size < 1
      || attachment.size > MAX_ATTACHMENT_BYTES
      || (attachment.kind !== undefined && attachment.kind !== 'sticker')
      || (attachment.kind === 'sticker' && (
        typeof attachment.altText !== 'string' || !attachment.altText || attachment.altText.length > 40
      ))
    ) return null;
    return attachment;
  } catch {
    return null;
  }
}

function messagePreview(body) {
  const sticker = stickerFromBody(body);
  if (sticker) return `Стикер ${sticker.emoji}`;
  const attachment = attachmentFromBody(body);
  if (!attachment) return body;
  if (attachment.kind === 'sticker') return `Стикер: ${attachment.altText}`;
  if (attachment.mimeType.startsWith('image/')) return `Фото: ${attachment.name}`;
  if (attachment.mimeType.startsWith('video/')) return `Видео: ${attachment.name}`;
  return `Документ: ${attachment.name}`;
}

function appendMessageBody(bubble, body) {
  const attachment = attachmentFromBody(body);
  if (attachment) {
    if (attachment.kind === 'sticker') bubble.classList.add('sticker-bubble');
    appendAttachmentBody(bubble, attachment);
    return;
  }
  const sticker = stickerFromBody(body);
  if (sticker) {
    bubble.classList.add('sticker-bubble');
    const image = document.createElement('span');
    image.className = 'sticker-message';
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', sticker.label);
    image.textContent = sticker.emoji;
    bubble.append(image);
    return;
  }
  const text = document.createElement('p');
  text.className = 'message-text';
  text.textContent = body;
  bubble.append(text);
}

function appendAttachmentBody(bubble, attachment) {
  const card = document.createElement('div');
  card.className = 'attachment-card';
  const isImage = attachment.mimeType.startsWith('image/');
  const isVideo = attachment.mimeType.startsWith('video/');
  let media;
  let link;
  if (isImage) {
    media = document.createElement('img');
    media.className = `attachment-preview${attachment.kind === 'sticker' ? ' sticker-preview' : ''}`;
    media.alt = attachment.kind === 'sticker' ? attachment.altText : attachment.name;
    media.loading = 'lazy';
    card.append(media);
  } else if (isVideo) {
    media = document.createElement('video');
    media.className = 'attachment-preview attachment-video';
    media.controls = true;
    media.preload = 'metadata';
    media.playsInline = true;
    card.append(media);
  } else {
    link = document.createElement('a');
    link.className = 'attachment-file-link';
    link.setAttribute('aria-disabled', 'true');
    link.tabIndex = -1;
    const icon = document.createElement('span');
    icon.className = 'attachment-file-icon';
    icon.textContent = '📄';
    const name = document.createElement('span');
    name.textContent = attachment.name;
    link.append(icon, name);
    card.append(link);
  }
  const status = document.createElement('span');
  status.className = 'attachment-error';
  status.textContent = 'Загружаем вложение…';
  if (media) {
    media.addEventListener('error', () => {
      status.textContent = 'Не удалось открыть вложение.';
      status.hidden = false;
    });
  }
  card.append(status);
  bubble.append(card);
  loadAttachmentContent(attachment, media, link, status);
}

async function loadAttachmentContent(attachment, media, link, status) {
  try {
    const isMedia = Boolean(media);
    const { data, error } = await state.client.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrl(attachment.path, 3600, isMedia ? {} : { download: attachment.name });
    if (error) throw error;
    if (media) media.src = data.signedUrl;
    if (link) {
      link.href = data.signedUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.removeAttribute('aria-disabled');
      link.tabIndex = 0;
    }
    status.hidden = true;
  } catch (error) {
    status.textContent = safeErrorMessage(error);
  }
}

async function initialize() {
  applyChatSettings();
  const pageUrl = new URL(window.location.href);
  const inviteToken = pageUrl.searchParams.get('invite');
  if (inviteToken && /^[a-f0-9]{64}$/.test(inviteToken)) {
    state.pendingInvite = inviteToken;
    pageUrl.searchParams.delete('invite');
    window.history.replaceState({}, '', `${pageUrl.pathname}${pageUrl.search}${pageUrl.hash}`);
  }

  let config;
  try {
    const response = await fetch('/chatman/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Не удалось загрузить настройки ChatMan.');
    config = await response.json();
  } catch {
    showNotice('Не удалось подключиться к серверу ChatMan. Обнови страницу чуть позже.', true);
    return;
  }
  state.pushConfig = config;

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
  state.contactSettings = {};
  state.activePerson = null;
  state.activeGroup = null;
  state.people.clear();
  state.groups.clear();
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
  $('profileSettingsModal').hidden = true;
  $('contactSettingsModal').hidden = true;
  $('stickerPicker').hidden = true;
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
    .select('id, username, avatar_url')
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
  state.contactSettings = loadContactSettings();
  $('myHandle').textContent = `@${data.username}`;
  setAvatarElement($('myAvatarButton'), data.username, data.avatar_url);
  if (state.channel) state.client.removeChannel(state.channel);
  state.channel = state.client
    .channel(`chat-${user.id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
      handleIncomingMessage(payload.new);
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (payload) => {
      handleUpdatedMessage(payload.new);
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, (payload) => {
      handleDeletedMessage(payload.old);
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages' }, (payload) => {
      handleIncomingGroupMessage(payload.new);
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'group_messages' }, (payload) => {
      handleUpdatedGroupMessage(payload.new);
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'group_messages' }, (payload) => {
      handleDeletedGroupMessage(payload.old);
    })
    .subscribe();

  restorePushSubscription().catch((error) => {
    showToast(`Не удалось восстановить push-подписку: ${safeErrorMessage(error)}`);
  });
  const joinedGroupId = await consumePendingGroupInvite();
  await Promise.all([loadPeople(), loadGroups()]);
  showEmptyState();
  if (joinedGroupId) {
    const group = state.groups.get(joinedGroupId);
    if (group) await openGroup(group);
  }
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
    .insert({ id: state.user.id, username, avatar_url: null })
    .select('id, username, avatar_url')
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
      const signupOptions = state.pendingInvite
        ? { options: { emailRedirectTo: `${window.location.origin}/chatman/?invite=${encodeURIComponent(state.pendingInvite)}` } }
        : {};
      const { data, error } = await state.client.auth.signUp({ email, password, ...signupOptions });
      if (error) throw error;
      if (data.session) {
        state.user = data.user;
        const { error: profileError } = await state.client
          .from('profiles')
          .insert({ id: data.user.id, username, avatar_url: null })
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
  state.activeGroup = null;
  $('contactSettingsButton').hidden = true;
  $('stickerPicker').hidden = true;
  $('stickerToggle').setAttribute('aria-expanded', 'false');
  setAvatarElement($('activeAvatar'), 'C', null);
  $('activeName').textContent = 'Твои сообщения';
  $('activeStatus').textContent = 'Найди собеседника по имени';
  $('groupInviteButton').hidden = true;
  $('groupManageButton').hidden = true;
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
      .select('id, username, avatar_url')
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

async function loadGroups() {
  const { data: memberships, error } = await state.client
    .from('group_members')
    .select('group_id')
    .eq('user_id', state.user.id);
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }

  const ids = (memberships || []).map((membership) => membership.group_id);
  state.groups.clear();
  if (!ids.length) {
    renderGroups();
    return;
  }

  const [groupsResult, membersResult, messagesResult] = await Promise.all([
    state.client.from('chat_groups').select('id, name, created_by, created_at').in('id', ids),
    state.client.from('group_members').select('group_id, user_id, role').in('group_id', ids),
    state.client.from('group_messages')
      .select('id, group_id, sender_id, body, created_at')
      .in('group_id', ids)
      .order('created_at', { ascending: false })
      .limit(1000),
  ]);
  const errorResult = [groupsResult, membersResult, messagesResult].find((result) => result.error);
  if (errorResult) {
    showToast(safeErrorMessage(errorResult.error));
    return;
  }

  const memberIds = [...new Set((membersResult.data || []).map((member) => member.user_id))];
  const profilesResult = memberIds.length
    ? await state.client.from('profiles').select('id, username').in('id', memberIds)
    : { data: [], error: null };
  if (profilesResult.error) {
    showToast(safeErrorMessage(profilesResult.error));
    return;
  }
  const usernames = new Map((profilesResult.data || []).map((profile) => [profile.id, profile.username]));
  const membersByGroup = new Map();
  for (const member of membersResult.data || []) {
    const list = membersByGroup.get(member.group_id) || [];
    list.push({ ...member, username: usernames.get(member.user_id) || 'Пользователь' });
    membersByGroup.set(member.group_id, list);
  }
  const latestMessages = new Map();
  for (const message of messagesResult.data || []) {
    if (!latestMessages.has(message.group_id)) latestMessages.set(message.group_id, message);
  }

  for (const group of groupsResult.data || []) {
    state.groups.set(group.id, {
      ...group,
      members: membersByGroup.get(group.id) || [],
      lastMessage: latestMessages.get(group.id) || null,
    });
  }
  renderGroups();
}

function renderGroups() {
  const rows = [...state.groups.values()].sort((a, b) => {
    const aTime = a.lastMessage ? new Date(a.lastMessage.created_at).getTime() : 0;
    const bTime = b.lastMessage ? new Date(b.lastMessage.created_at).getTime() : 0;
    return bTime - aTime;
  });
  const list = $('groupList');
  list.replaceChildren();
  for (const group of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `person-row group-row${state.activeGroup && state.activeGroup.id === group.id ? ' active' : ''}`;
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = group.name.slice(0, 1);
    const copy = document.createElement('span');
    copy.className = 'person-copy';
    const name = document.createElement('strong');
    name.textContent = group.name;
    const preview = document.createElement('span');
    preview.textContent = group.lastMessage
      ? `${group.lastMessage.sender_id === state.user.id ? 'Ты: ' : ''}${messagePreview(group.lastMessage.body)}`
      : `${group.members.length} участника`;
    copy.append(name, preview);
    button.append(avatar, copy);
    button.addEventListener('click', () => openGroup(group));
    list.append(button);
  }
}

function renderPeople() {
  const rows = [...state.people.values()].sort((a, b) => {
    const aPinned = getContactSettings(a.id).pinned;
    const bPinned = getContactSettings(b.id).pinned;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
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
    setAvatarElement(avatar, person.username, person.avatar_url);
    const copy = document.createElement('span');
    copy.className = 'person-copy';
    const name = document.createElement('strong');
    name.textContent = contactLabel(person);
    const preview = document.createElement('span');
    preview.textContent = person.lastMessage ? messagePreview(person.lastMessage.body) : `@${person.username}`;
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
    .select('id, username, avatar_url')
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
  state.activeGroup = null;
  $('contactSettingsButton').hidden = false;
  $('stickerPicker').hidden = true;
  $('stickerToggle').setAttribute('aria-expanded', 'false');
  $('groupInviteButton').hidden = true;
  $('groupManageButton').hidden = true;
  state.people.set(person.id, { ...state.people.get(person.id), ...person });
  setAvatarElement($('activeAvatar'), person.username, person.avatar_url);
  $('activeName').textContent = contactLabel(person);
  $('activeStatus').textContent = `Личные сообщения · @${person.username}`;
  $('emptyState').hidden = true;
  $('messageList').hidden = false;
  $('messageForm').hidden = false;
  $('messenger').classList.add('show-conversation');
  renderPeople();
  await loadConversation();
  $('messageInput').focus({ preventScroll: true });
}

async function openGroup(group) {
  state.activePerson = null;
  state.activeGroup = state.groups.get(group.id) || group;
  $('contactSettingsButton').hidden = true;
  $('stickerPicker').hidden = true;
  $('stickerToggle').setAttribute('aria-expanded', 'false');
  $('activeAvatar').textContent = state.activeGroup.name.slice(0, 1);
  $('activeName').textContent = state.activeGroup.name;
  $('activeStatus').textContent = `${state.activeGroup.members.length} участника`;
  $('groupInviteButton').hidden = state.activeGroup.created_by !== state.user.id;
  $('groupManageButton').hidden = false;
  $('emptyState').hidden = true;
  $('messageList').hidden = false;
  $('messageForm').hidden = false;
  $('messenger').classList.add('show-conversation');
  renderGroups();
  await loadGroupConversation();
  $('messageInput').focus({ preventScroll: true });
}

function openProfileSettings() {
  if (!state.profile) return;
  $('profileUsernameInput').value = state.profile.username;
  $('chatmanThemeSetting').value = state.chatSettings.theme;
  $('chatmanFontSetting').value = state.chatSettings.fontSize;
  $('chatmanCompactSetting').checked = state.chatSettings.compact;
  $('chatmanEnterSetting').checked = state.chatSettings.enterToSend;
  $('chatmanSoundSetting').checked = state.chatSettings.sound;
  setAvatarElement($('profileAvatarButton'), state.profile.username, state.profile.avatar_url);
  $('profileSettingsModal').hidden = false;
  $('profileUsernameInput').focus();
  refreshPushSettings().catch((error) => {
    $('pushNotificationStatus').textContent = safeErrorMessage(error);
  });
}

function closeProfileSettings() {
  $('profileSettingsModal').hidden = true;
}

function pushSupported() {
  return Boolean(
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window,
  );
}

function decodeVapidPublicKey(key) {
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

async function getPushRegistration() {
  return navigator.serviceWorker.register('/chatman/sw.js', { scope: '/chatman/' });
}

async function sendPushRequest(action, payload) {
  const { data, error } = await state.client.auth.getSession();
  if (error) throw error;
  const accessToken = data.session && data.session.access_token;
  if (!accessToken) throw new Error('Сессия ChatMan завершилась. Войди снова.');

  const response = await fetch(`${state.pushConfig.supabaseUrl.replace(/\/+$/, '')}/functions/v1/chatman-push`, {
    method: 'POST',
    headers: {
      apikey: state.pushConfig.supabaseAnonKey,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action, ...payload }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Не удалось настроить push-уведомления.');
  return result;
}

async function refreshPushSettings() {
  const button = $('enablePushButton');
  const status = $('pushNotificationStatus');
  if (!pushSupported()) {
    status.textContent = 'Этот браузер не поддерживает push-уведомления.';
    button.disabled = true;
    return;
  }
  if (!state.pushConfig?.pushEnabled) {
    status.textContent = 'Push-уведомления пока не настроены на сервере.';
    button.disabled = true;
    return;
  }

  button.disabled = false;
  if (Notification.permission === 'denied') {
    status.textContent = 'Уведомления запрещены в настройках браузера.';
    button.textContent = 'Разрешить в настройках браузера';
    button.disabled = true;
    return;
  }

  const registration = await getPushRegistration();
  const subscription = await registration.pushManager.getSubscription();
  if (subscription && Notification.permission === 'granted') {
    status.textContent = 'Уведомления включены на этом устройстве.';
    button.textContent = 'Отключить на этом устройстве';
  } else {
    status.textContent = 'Разреши уведомления отдельно на каждом устройстве.';
    button.textContent = 'Включить уведомления';
  }
}

async function restorePushSubscription() {
  if (!pushSupported() || !state.pushConfig?.pushEnabled || Notification.permission !== 'granted') return;
  const registration = await getPushRegistration();
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    await sendPushRequest('subscribe', { subscription: subscription.toJSON() });
  }
}

async function enablePushNotifications() {
  const button = $('enablePushButton');
  const status = $('pushNotificationStatus');
  if (!pushSupported()) {
    await refreshPushSettings();
    return;
  }
  if (!state.pushConfig?.pushEnabled) {
    await refreshPushSettings();
    showToast('Push-уведомления пока не настроены на сервере.');
    return;
  }

  button.disabled = true;
  try {
    if (Notification.permission !== 'granted') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        status.textContent = permission === 'denied'
          ? 'Уведомления запрещены в настройках браузера.'
          : 'Чтобы включить уведомления, подтверди запрос браузера.';
        return;
      }
    }
    const registration = await getPushRegistration();
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidPublicKey(state.pushConfig.vapidPublicKey),
      });
    }
    await sendPushRequest('subscribe', { subscription: subscription.toJSON() });
    status.textContent = 'Уведомления включены на этом устройстве.';
    button.textContent = 'Отключить на этом устройстве';
    showToast('Push-уведомления включены на этом устройстве.');
  } catch (error) {
    status.textContent = safeErrorMessage(error);
    showToast(safeErrorMessage(error));
  } finally {
    button.disabled = false;
  }
}

async function disablePushNotifications() {
  const button = $('enablePushButton');
  button.disabled = true;
  try {
    const registration = await getPushRegistration();
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await sendPushRequest('unsubscribe', { endpoint: subscription.endpoint });
      if (!await subscription.unsubscribe()) {
        throw new Error('Браузер не смог удалить push-подписку с этого устройства.');
      }
    }
    $('pushNotificationStatus').textContent = 'Уведомления отключены на этом устройстве.';
    button.textContent = 'Включить уведомления';
    showToast('Push-уведомления отключены на этом устройстве.');
  } catch (error) {
    showToast(safeErrorMessage(error));
  } finally {
    button.disabled = false;
  }
}

async function removePushSubscriptionBeforeSignOut() {
  if (!pushSupported() || !state.pushConfig?.pushEnabled || Notification.permission !== 'granted') return;
  const registration = await navigator.serviceWorker.getRegistration('/chatman/');
  const subscription = registration && await registration.pushManager.getSubscription();
  if (subscription) {
    await sendPushRequest('unsubscribe', { endpoint: subscription.endpoint });
  }
}

async function togglePushNotifications() {
  if (!pushSupported()) {
    await refreshPushSettings();
    return;
  }
  if (Notification.permission !== 'granted') {
    await enablePushNotifications();
    return;
  }
  const registration = await getPushRegistration();
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    await disablePushNotifications();
  } else {
    await enablePushNotifications();
  }
}

function notifyChatMan(type, messageId) {
  if (!state.pushConfig?.pushEnabled) return;
  sendPushRequest('send', { type, messageId })
    .then(({ failed }) => {
      if (failed) showToast('Сообщение отправлено, но не на все устройства удалось доставить уведомление.');
    })
    .catch((error) => {
      showToast(`Сообщение отправлено, но уведомление не доставлено: ${safeErrorMessage(error)}`);
    });
}

async function saveProfileSettings(event) {
  event.preventDefault();
  state.chatSettings = {
    theme: $('chatmanThemeSetting').value,
    fontSize: $('chatmanFontSetting').value,
    compact: $('chatmanCompactSetting').checked,
    enterToSend: $('chatmanEnterSetting').checked,
    sound: $('chatmanSoundSetting').checked,
  };
  saveChatSettings();
  applyChatSettings();

  const username = $('profileUsernameInput').value.trim().toLowerCase();
  if (!validateUsername(username)) {
    showToast('Имя должно содержать 3–20 латинских букв, цифр или _.');
    return;
  }
  if (username === state.profile.username) {
    closeProfileSettings();
    return;
  }

  const button = $('saveProfileSettingsButton');
  button.disabled = true;
  let result;
  try {
    result = await state.client.from('profiles')
      .update({ username })
      .eq('id', state.user.id)
      .select('id, username, avatar_url')
      .single();
  } catch (error) {
    showToast(safeErrorMessage(error));
    return;
  } finally {
    button.disabled = false;
  }
  if (result.error) {
    showToast(safeErrorMessage(result.error));
    return;
  }
  state.profile = result.data;
  $('myHandle').textContent = `@${result.data.username}`;
  closeProfileSettings();
  const activeGroupId = state.activeGroup && state.activeGroup.id;
  await loadGroups();
  if (activeGroupId && state.groups.has(activeGroupId)) {
    await openGroup(state.groups.get(activeGroupId));
  }
  showToast('Имя пользователя обновлено.');
}

function openContactSettings() {
  if (!state.activePerson) return;
  const settings = getContactSettings(state.activePerson.id);
  $('contactNicknameInput').value = settings.nickname;
  $('contactPinnedInput').checked = settings.pinned;
  $('contactSettingsModal').hidden = false;
  $('contactNicknameInput').focus();
}

function closeContactSettings() {
  $('contactSettingsModal').hidden = true;
}

function saveContactSettings(event) {
  event.preventDefault();
  if (!state.activePerson) return;
  const nickname = $('contactNicknameInput').value.trim();
  if (nickname.length > 32) {
    showToast('Имя контакта должно быть не длиннее 32 символов.');
    return;
  }

  const personId = state.activePerson.id;
  const updated = {
    ...state.contactSettings,
    [personId]: { nickname, pinned: $('contactPinnedInput').checked },
  };
  try {
    window.localStorage.setItem(contactSettingsKey(), JSON.stringify(updated));
  } catch (error) {
    showToast('Не удалось сохранить настройки контакта в этом браузере.');
    return;
  }
  state.contactSettings = updated;
  $('activeName').textContent = contactLabel(state.activePerson);
  renderPeople();
  closeContactSettings();
  showToast('Настройки контакта сохранены на этом устройстве.');
}

function toggleStickerPicker() {
  const picker = $('stickerPicker');
  picker.hidden = !picker.hidden;
  $('stickerToggle').setAttribute('aria-expanded', String(!picker.hidden));
}

function renderStickerPicker() {
  const picker = $('stickerPicker');
  picker.replaceChildren();
  for (const sticker of STICKERS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sticker-option';
    button.textContent = sticker.emoji;
    button.setAttribute('aria-label', sticker.label);
    button.title = sticker.label;
    button.addEventListener('click', () => sendSticker(sticker.id));
    picker.append(button);
  }
  const createButton = document.createElement('button');
  createButton.type = 'button';
  createButton.className = 'sticker-create-option';
  createButton.textContent = '＋ Создать свой стикер';
  createButton.addEventListener('click', openStickerEditor);
  picker.append(createButton);
}

let stickerArtwork = null;
let stickerArtworkUrl = null;

function drawStickerPreview() {
  const canvas = $('stickerCanvas');
  const context = canvas.getContext('2d');
  const background = $('stickerBackground').value;
  const foreground = $('stickerTextColor').value;
  const text = $('stickerText').value.trim() || 'Стикер';
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = background;
  context.beginPath();
  context.arc(256, 256, 230, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = 'rgba(255,255,255,.35)';
  context.lineWidth = 12;
  context.stroke();
  if (stickerArtwork) {
    context.save();
    context.beginPath();
    context.arc(256, 256, 190, 0, Math.PI * 2);
    context.clip();
    const scale = Math.max(380 / stickerArtwork.width, 380 / stickerArtwork.height);
    const width = stickerArtwork.width * scale;
    const height = stickerArtwork.height * scale;
    context.drawImage(stickerArtwork, 256 - width / 2, 256 - height / 2, width, height);
    context.restore();
  }
  context.fillStyle = foreground;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '800 92px system-ui, sans-serif';
  const chars = [...text];
  const shortened = chars.length > 8 ? chars.slice(0, 8).join('') + '…' : text;
  context.lineWidth = 10;
  context.strokeStyle = background;
  context.strokeText(shortened, 256, 256, 410);
  context.fillText(shortened, 256, 256, 410);
}

function loadStickerArtwork(file) {
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    showToast('Для стикера выбери PNG, JPG или WebP.');
    $('stickerImageInput').value = '';
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast('Картинка для стикера должна быть меньше 2 МБ.');
    $('stickerImageInput').value = '';
    return;
  }
  if (stickerArtworkUrl) URL.revokeObjectURL(stickerArtworkUrl);
  stickerArtwork = null;
  stickerArtworkUrl = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    if (image.src !== stickerArtworkUrl) return;
    stickerArtwork = image;
    drawStickerPreview();
  };
  image.onerror = () => {
    if (image.src === stickerArtworkUrl) {
      URL.revokeObjectURL(stickerArtworkUrl);
      stickerArtworkUrl = null;
      stickerArtwork = null;
      $('stickerImageInput').value = '';
      drawStickerPreview();
      showToast('Не удалось открыть эту картинку.');
    }
  };
  image.src = stickerArtworkUrl;
}

function clearStickerArtwork() {
  if (stickerArtworkUrl) URL.revokeObjectURL(stickerArtworkUrl);
  stickerArtwork = null;
  stickerArtworkUrl = null;
  $('stickerImageInput').value = '';
}

function openStickerEditor() {
  $('stickerPicker').hidden = true;
  $('stickerToggle').setAttribute('aria-expanded', 'false');
  $('stickerEditorModal').hidden = false;
  drawStickerPreview();
  $('stickerText').focus();
}

function closeStickerEditor() {
  $('stickerEditorModal').hidden = true;
  clearStickerArtwork();
}

async function sendCustomSticker(event) {
  event.preventDefault();
  if ((!state.activePerson && !state.activeGroup) || state.busy) return;
  if (stickerArtworkUrl && !stickerArtwork) {
    showToast('Подожди, пока картинка загрузится.');
    return;
  }
  const altText = $('stickerText').value.trim().slice(0, 40) || 'Стикер';
  drawStickerPreview();
  try {
    const blob = await new Promise((resolve) => $('stickerCanvas').toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Не удалось создать стикер.');
    const file = new File([blob], 'sticker.png', { type: 'image/png' });
    const sent = await sendAttachment(file, { kind: 'sticker', altText });
    if (sent) closeStickerEditor();
  } catch (error) {
    showToast(safeErrorMessage(error));
  }
}

async function loadConversation() {
  if (!state.activePerson) return;
  const otherId = state.activePerson.id;
  const [sent, received] = await Promise.all([
    state.client.from('messages').select('id, sender_id, recipient_id, body, created_at, updated_at')
      .eq('sender_id', state.user.id).eq('recipient_id', otherId)
      .order('created_at', { ascending: false }).limit(200),
    state.client.from('messages').select('id, sender_id, recipient_id, body, created_at, updated_at')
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

async function loadGroupConversation() {
  if (!state.activeGroup) return;
  const { data, error } = await state.client
    .from('group_messages')
    .select('id, group_id, sender_id, body, created_at, updated_at')
    .eq('group_id', state.activeGroup.id)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }
  renderGroupMessages((data || []).reverse());
}

function renderMessages(messages) {
  const list = $('messageList');
  list.replaceChildren();
  for (const message of messages) appendMessage(message, false);
  list.scrollTop = list.scrollHeight;
}

function renderGroupMessages(messages) {
  const list = $('messageList');
  list.replaceChildren();
  for (const message of messages) appendGroupMessage(message, false);
  list.scrollTop = list.scrollHeight;
}

function appendMessageActions(bubble, message, isGroup) {
  const actions = document.createElement('div');
  actions.className = 'message-actions';

  const isText = !message.body.startsWith('sticker:') && !attachmentFromBody(message.body);
  if (isText) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'message-action';
    edit.textContent = 'Изменить';
    edit.addEventListener('click', () => openEditMessage(message, isGroup));
    actions.append(edit);
  }

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'message-action danger';
  remove.textContent = 'Удалить';
  remove.addEventListener('click', () => deleteMessage(message, isGroup));
  actions.append(remove);
  bubble.append(actions);
}

function openEditMessage(message, isGroup) {
  state.editingMessage = { message, isGroup };
  $('editMessageInput').value = message.body;
  $('editMessageModal').hidden = false;
  $('editMessageInput').focus();
  $('editMessageInput').setSelectionRange(message.body.length, message.body.length);
}

function closeEditMessage() {
  state.editingMessage = null;
  $('editMessageModal').hidden = true;
}

async function submitEditMessage(event) {
  event.preventDefault();
  if (!state.editingMessage) return;
  const body = $('editMessageInput').value.trim();
  if (!body) {
    showToast('Сообщение не может быть пустым.');
    return;
  }
  const { message, isGroup } = state.editingMessage;
  const table = isGroup ? 'group_messages' : 'messages';
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const { error } = await state.client
      .from(table)
      .update({ body, updated_at: new Date().toISOString() })
      .eq('id', message.id)
      .eq('sender_id', state.user.id);
    if (error) throw error;
    closeEditMessage();
    if (isGroup) await loadGroupConversation();
    else await loadConversation();
    showToast('Сообщение изменено.');
  } catch (error) {
    showToast(safeErrorMessage(error));
  } finally {
    button.disabled = false;
  }
}

async function deleteMessage(message, isGroup) {
  if (!confirm('Удалить это сообщение?')) return;
  const table = isGroup ? 'group_messages' : 'messages';
  try {
    const { error } = await state.client
      .from(table)
      .delete()
      .eq('id', message.id)
      .eq('sender_id', state.user.id);
    if (error) throw error;
    if (isGroup) await loadGroupConversation();
    else await loadConversation();
    showToast('Сообщение удалено.');
  } catch (error) {
    showToast(safeErrorMessage(error));
  }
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
  appendMessageBody(bubble, message.body);
  if (message.sender_id === state.user.id) appendMessageActions(bubble, message, false);
  const time = document.createElement('time');
  time.className = 'message-time';
  const date = new Date(message.created_at);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (message.updated_at) time.textContent += ' · изменено';
  bubble.append(time);
  row.append(bubble);
  list.append(row);
  if (scroll) list.scrollTop = list.scrollHeight;
}

function appendGroupMessage(message, scroll = true) {
  if (!state.activeGroup || message.group_id !== state.activeGroup.id) return;
  const list = $('messageList');
  const messageId = `group-${message.id}`;
  if (list.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)) return;
  const row = document.createElement('div');
  row.className = `message-row${message.sender_id === state.user.id ? ' mine' : ''}`;
  row.dataset.messageId = messageId;
  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  if (message.sender_id !== state.user.id) {
    const member = state.activeGroup.members.find((item) => item.user_id === message.sender_id);
    const author = document.createElement('span');
    author.className = 'message-author';
    author.textContent = `@${member ? member.username : 'Пользователь'}`;
    bubble.append(author);
  }
  appendMessageBody(bubble, message.body);
  if (message.sender_id === state.user.id) appendMessageActions(bubble, message, true);
  const time = document.createElement('time');
  time.className = 'message-time';
  const date = new Date(message.created_at);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (message.updated_at) time.textContent += ' · изменено';
  bubble.append(time);
  row.append(bubble);
  list.append(row);
  if (scroll) list.scrollTop = list.scrollHeight;
}

function playIncomingSound() {
  if (!state.chatSettings.sound) return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.035, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.12);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.12);
    oscillator.onended = () => context.close();
  } catch {
    // Звук не обязателен для работы чата.
  }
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
          playIncomingSound();
        }
      });
    return;
  }
  const existing = state.people.get(personId) || person;
  state.people.set(personId, { ...existing, lastMessage: message });
  renderPeople();
  appendMessage(message);
}

function handleIncomingGroupMessage(message) {
  if (!state.user || !state.groups.has(message.group_id)) return;
  const group = state.groups.get(message.group_id);
  group.lastMessage = message;
  renderGroups();
  appendGroupMessage(message);
  playIncomingSound();
}

function handleUpdatedMessage(message) {
  if (!state.activePerson) return;
  if (message.sender_id !== state.user.id && message.recipient_id !== state.user.id) return;
  if (state.activePerson.id === message.sender_id || state.activePerson.id === message.recipient_id) {
    loadConversation();
  }
}

function handleDeletedMessage(message) {
  const row = document.querySelector(`[data-message-id="${CSS.escape(String(message.id))}"]`);
  if (row) row.remove();
  loadPeople();
}

function handleUpdatedGroupMessage(message) {
  if (state.activeGroup?.id === message.group_id) loadGroupConversation();
}

function handleDeletedGroupMessage(message) {
  const row = document.querySelector(`[data-message-id="${CSS.escape(`group-${message.id}`)}"]`);
  if (row) row.remove();
  if (state.activeGroup?.id) loadGroups();
}

async function sendMessage(event) {
  event.preventDefault();
  await sendChatBody($('messageInput').value.trim());
}

async function sendSticker(stickerId) {
  if (!STICKER_BY_ID.has(stickerId)) return;
  $('stickerPicker').hidden = true;
  $('stickerToggle').setAttribute('aria-expanded', 'false');
  await sendChatBody(`sticker:${stickerId}`);
}

async function sendAttachment(file, options = {}) {
  if ((!state.activePerson && !state.activeGroup) || state.busy) return false;
  const extension = `.${file.name.split('.').pop().toLowerCase()}`;
  const mimeType = ATTACHMENT_MIME_BY_EXTENSION.get(extension);
  if (!mimeType) {
    showToast('Этот тип файла не поддерживается. Выбери фото, видео или документ.');
    return false;
  }
  if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) {
    showToast('Размер файла должен быть не больше 25 МБ.');
    return false;
  }
  if (file.name.length > 180) {
    showToast('Имя файла слишком длинное. Переименуй его и попробуй снова.');
    return false;
  }

  const targetGroup = state.activeGroup;
  const targetPerson = state.activePerson;
  const path = targetGroup
    ? `g/${targetGroup.id}/${state.user.id}/${crypto.randomUUID()}`
    : `d/${state.user.id}/${targetPerson.id}/${crypto.randomUUID()}`;
  const attachment = {
    path,
    name: file.name,
    mimeType,
    size: file.size,
  };
  if (options.kind === 'sticker') {
    attachment.kind = 'sticker';
    attachment.altText = options.altText;
  }
  const body = `attachment:${JSON.stringify(attachment)}`;

  setBusy(true);
  let uploadedPath = null;
  let result;
  try {
    const upload = await state.client.storage.from(ATTACHMENT_BUCKET).upload(path, file, {
      cacheControl: '3600',
      contentType: mimeType,
      upsert: false,
    });
    if (upload.error) throw upload.error;
    uploadedPath = path;
    result = targetGroup
      ? await state.client.from('group_messages')
        .insert({ group_id: targetGroup.id, sender_id: state.user.id, body })
        .select('id, group_id, sender_id, body, created_at')
        .single()
      : await state.client.from('messages')
        .insert({ sender_id: state.user.id, recipient_id: targetPerson.id, body })
        .select('id, sender_id, recipient_id, body, created_at')
        .single();
  } catch (error) {
    showToast(uploadedPath
      ? `Файл загружен, но отправка сообщения не подтверждена: ${safeErrorMessage(error)}`
      : safeErrorMessage(error));
    return false;
  } finally {
    setBusy(false);
  }

  if (result.error) {
    let cleanupError = null;
    try {
      const cleanup = await state.client.storage.from(ATTACHMENT_BUCKET).remove([path]);
      cleanupError = cleanup.error;
    } catch (error) {
      cleanupError = error;
    }
    showToast(cleanupError
      ? `${safeErrorMessage(result.error)} Не удалось удалить загруженный файл: ${safeErrorMessage(cleanupError)}`
      : safeErrorMessage(result.error));
    return false;
  }

  if (targetGroup) {
    const group = state.groups.get(targetGroup.id);
    if (group) group.lastMessage = result.data;
    if (state.activeGroup && state.activeGroup.id === targetGroup.id) appendGroupMessage(result.data);
    renderGroups();
  } else {
    const person = state.people.get(targetPerson.id) || targetPerson;
    state.people.set(targetPerson.id, { ...person, lastMessage: result.data });
    renderPeople();
    if (state.activePerson && state.activePerson.id === targetPerson.id) appendMessage(result.data);
  }
  showToast(options.kind === 'sticker' ? 'Стикер отправлен.' : 'Вложение отправлено.');
  notifyChatMan(targetGroup ? 'group' : 'direct', result.data.id);
  return true;
}

async function sendChatBody(body) {
  if ((!state.activePerson && !state.activeGroup) || state.busy) return;
  if (!body) return;
  setBusy(true);
  let result;
  try {
    result = state.activeGroup
      ? await state.client.from('group_messages')
        .insert({ group_id: state.activeGroup.id, sender_id: state.user.id, body })
        .select('id, group_id, sender_id, body, created_at')
        .single()
      : await state.client.from('messages')
        .insert({ sender_id: state.user.id, recipient_id: state.activePerson.id, body })
        .select('id, sender_id, recipient_id, body, created_at')
        .single();
  } catch (error) {
    showToast(safeErrorMessage(error));
    setBusy(false);
    return;
  }
  setBusy(false);
  if (result.error) {
    showToast(safeErrorMessage(result.error));
    return;
  }
  if (!body.startsWith('sticker:')) $('messageInput').value = '';
  if (state.activeGroup) {
    state.activeGroup.lastMessage = result.data;
    appendGroupMessage(result.data);
    renderGroups();
    notifyChatMan('group', result.data.id);
  } else {
    appendMessage(result.data);
    handleIncomingMessage(result.data);
    notifyChatMan('direct', result.data.id);
  }
}

async function consumePendingGroupInvite() {
  if (!state.pendingInvite) return null;
  const token = state.pendingInvite;
  state.pendingInvite = null;
  const { data, error } = await state.client.rpc('join_chat_group_invite', { p_token: token });
  if (error) {
    showToast(safeErrorMessage(error));
    return null;
  }
  showToast('Ты присоединился к группе.');
  return data;
}

function openCreateGroup() {
  state.selectedMembers.clear();
  $('createGroupForm').reset();
  $('selectedGroupMembers').replaceChildren();
  $('groupSearchHint').hidden = true;
  $('createGroupModal').hidden = false;
  $('groupNameInput').focus();
}

function closeCreateGroup() {
  $('createGroupModal').hidden = true;
}

function renderSelectedMembers() {
  const list = $('selectedGroupMembers');
  list.replaceChildren();
  for (const profile of state.selectedMembers.values()) {
    const chip = document.createElement('div');
    chip.className = 'member-chip';
    const name = document.createElement('span');
    name.textContent = `@${profile.username}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Убрать @${profile.username}`);
    remove.addEventListener('click', () => {
      state.selectedMembers.delete(profile.id);
      renderSelectedMembers();
    });
    chip.append(name, remove);
    list.append(chip);
  }
}

async function searchCreateGroupMember() {
  const username = $('groupSearchInput').value.trim().toLowerCase();
  const hint = $('groupSearchHint');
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
    hint.textContent = 'Пользователь не найден.';
    return;
  }
  if (state.selectedMembers.has(data.id)) {
    hint.textContent = `@${data.username} уже выбран.`;
    return;
  }
  if (state.selectedMembers.size >= 24) {
    hint.textContent = 'В группе может быть не больше 25 участников вместе с тобой.';
    hint.classList.add('error');
    return;
  }
  state.selectedMembers.set(data.id, data);
  $('groupSearchInput').value = '';
  hint.hidden = true;
  renderSelectedMembers();
}

async function createGroup(event) {
  event.preventDefault();
  const name = $('groupNameInput').value.trim();
  if (!name) return;
  const submit = $('createGroupSubmit');
  submit.disabled = true;
  const { data, error } = await state.client.rpc('create_chat_group', {
    p_name: name,
    p_member_ids: [...state.selectedMembers.keys()],
  });
  submit.disabled = false;
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }
  closeCreateGroup();
  await loadGroups();
  const group = state.groups.get(data);
  if (group) await openGroup(group);
}

function openManageGroup() {
  if (!state.activeGroup) return;
  $('manageGroupSearchForm').reset();
  $('manageGroupSearchHint').hidden = true;
  $('inviteLinkRow').hidden = true;
  $('inviteLinkInput').value = '';
  $('inviteLinkTools').hidden = state.activeGroup.created_by !== state.user.id;
  $('leaveGroupButton').hidden = state.activeGroup.created_by === state.user.id;
  $('manageGroupTitle').textContent = `Участники: ${state.activeGroup.name}`;
  renderGroupMembers();
  $('manageGroupModal').hidden = false;
  if (state.activeGroup.created_by === state.user.id) $('manageGroupSearchInput').focus();
}

function closeManageGroup() {
  $('manageGroupModal').hidden = true;
}

function renderGroupMembers() {
  if (!state.activeGroup) return;
  const list = $('groupMemberList');
  list.replaceChildren();
  const isAdmin = state.activeGroup.created_by === state.user.id;
  for (const member of state.activeGroup.members) {
    const row = document.createElement('div');
    row.className = 'group-member-row';
    const name = document.createElement('span');
    name.textContent = `@${member.username}`;
    const role = document.createElement('small');
    role.textContent = member.user_id === state.activeGroup.created_by ? 'Создатель' : 'участник';
    row.append(name, role);
    if (isAdmin && member.user_id !== state.activeGroup.created_by) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Удалить @${member.username} из группы`);
      remove.addEventListener('click', () => removeGroupMember(member));
      row.append(remove);
    }
    list.append(row);
  }
}

async function searchManageGroupMember(event) {
  event.preventDefault();
  if (!state.activeGroup || state.activeGroup.created_by !== state.user.id) return;
  const username = $('manageGroupSearchInput').value.trim().toLowerCase();
  const hint = $('manageGroupSearchHint');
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
    hint.textContent = 'Пользователь не найден.';
    return;
  }
  if (state.activeGroup.members.some((member) => member.user_id === data.id)) {
    hint.textContent = `@${data.username} уже в группе.`;
    return;
  }
  const { error: addError } = await state.client.rpc('add_chat_group_member', {
    p_group_id: state.activeGroup.id,
    p_user_id: data.id,
  });
  if (addError) {
    hint.textContent = safeErrorMessage(addError);
    hint.classList.add('error');
    return;
  }
  $('manageGroupSearchInput').value = '';
  hint.hidden = true;
  await refreshActiveGroup();
}

async function refreshActiveGroup() {
  if (!state.activeGroup) return;
  const groupId = state.activeGroup.id;
  await loadGroups();
  const updatedGroup = state.groups.get(groupId);
  if (updatedGroup) {
    state.activeGroup = updatedGroup;
    $('activeStatus').textContent = `${updatedGroup.members.length} участника`;
    renderGroupMembers();
  }
}

async function removeGroupMember(member) {
  if (!state.activeGroup) return;
  const { error } = await state.client.rpc('remove_chat_group_member', {
    p_group_id: state.activeGroup.id,
    p_user_id: member.user_id,
  });
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }
  showToast(`@${member.username} удалён из группы.`);
  await refreshActiveGroup();
}

async function leaveGroup() {
  if (!state.activeGroup) return;
  const groupId = state.activeGroup.id;
  const { error } = await state.client.rpc('leave_chat_group', { p_group_id: groupId });
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }
  closeManageGroup();
  state.activeGroup = null;
  await loadGroups();
  showEmptyState();
  showToast('Ты покинул группу.');
}

async function createGroupInvite() {
  if (!state.activeGroup || state.activeGroup.created_by !== state.user.id) return;
  const button = $('createGroupInviteButton');
  button.disabled = true;
  const { data, error } = await state.client.rpc('create_chat_group_invite', {
    p_group_id: state.activeGroup.id,
  });
  button.disabled = false;
  if (error) {
    showToast(safeErrorMessage(error));
    return;
  }
  const link = `${window.location.origin}/chatman/?invite=${encodeURIComponent(data)}`;
  $('inviteLinkInput').value = link;
  $('inviteLinkRow').hidden = false;
  await copyGroupInviteLink();
}

async function copyGroupInviteLink() {
  const link = $('inviteLinkInput').value;
  if (!link) return;
  try {
    await navigator.clipboard.writeText(link);
    showToast('Ссылка-приглашение скопирована. Она действует 7 дней.');
  } catch {
    $('inviteLinkInput').focus();
    $('inviteLinkInput').select();
    showToast('Не удалось скопировать автоматически — скопируй выделенную ссылку.');
  }
}

function bindEvents() {
  renderStickerPicker();
  $('myAvatarButton').addEventListener('click', openProfileSettings);
  $('authForm').addEventListener('submit', (event) => {
    if (!state.profile && state.user) completeProfile(event);
    else handleAuth(event);
  });
  $('profileSettingsButton').addEventListener('click', openProfileSettings);
  $('closeProfileSettingsButton').addEventListener('click', closeProfileSettings);
  $('profileSettingsForm').addEventListener('submit', saveProfileSettings);
  $('enablePushButton').addEventListener('click', () => {
    togglePushNotifications().catch((error) => showToast(safeErrorMessage(error)));
  });
  $('profileSettingsModal').addEventListener('click', (event) => {
    if (event.target === $('profileSettingsModal')) closeProfileSettings();
  });
  $('profileAvatarButton').addEventListener('click', () => $('profileAvatarInput').click());
  $('profileAvatarInput').addEventListener('change', (event) => {
    const file = event.currentTarget.files && event.currentTarget.files[0];
    if (file) uploadProfileAvatar(file);
    event.currentTarget.value = '';
  });
  $('closeEditMessageButton').addEventListener('click', closeEditMessage);
  $('editMessageModal').addEventListener('click', (event) => {
    if (event.target === $('editMessageModal')) closeEditMessage();
  });
  $('editMessageForm').addEventListener('submit', submitEditMessage);
  $('contactSettingsButton').addEventListener('click', openContactSettings);
  $('closeContactSettingsButton').addEventListener('click', closeContactSettings);
  $('contactSettingsForm').addEventListener('submit', saveContactSettings);
  $('contactSettingsModal').addEventListener('click', (event) => {
    if (event.target === $('contactSettingsModal')) closeContactSettings();
  });
  $('closeStickerEditorButton').addEventListener('click', closeStickerEditor);
  $('stickerEditorModal').addEventListener('click', (event) => {
    if (event.target === $('stickerEditorModal')) closeStickerEditor();
  });
  $('stickerEditorForm').addEventListener('submit', sendCustomSticker);
  $('stickerImageInput').addEventListener('change', (event) => {
    loadStickerArtwork(event.currentTarget.files && event.currentTarget.files[0]);
  });
  $('stickerText').addEventListener('input', drawStickerPreview);
  $('stickerBackground').addEventListener('input', drawStickerPreview);
  $('stickerTextColor').addEventListener('input', drawStickerPreview);
  $('stickerToggle').addEventListener('click', toggleStickerPicker);
  $('attachmentButton').addEventListener('click', () => $('attachmentInput').click());
  $('attachmentInput').addEventListener('change', (event) => {
    const input = event.currentTarget;
    const file = input.files[0];
    input.value = '';
    if (file) sendAttachment(file).catch((error) => showToast(safeErrorMessage(error)));
  });
  $('authModeButton').addEventListener('click', () => setAuthMode(state.authMode === 'login' ? 'signup' : 'login'));
  $('searchForm').addEventListener('submit', searchPerson);
  $('messageForm').addEventListener('submit', sendMessage);
  $('backButton').addEventListener('click', () => $('messenger').classList.remove('show-conversation'));
  $('createGroupButton').addEventListener('click', openCreateGroup);
  $('closeCreateGroupButton').addEventListener('click', closeCreateGroup);
  $('createGroupForm').addEventListener('submit', createGroup);
  $('searchCreateGroupMemberButton').addEventListener('click', searchCreateGroupMember);
  $('groupSearchInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchCreateGroupMember();
    }
  });
  $('groupManageButton').addEventListener('click', openManageGroup);
  $('groupInviteButton').addEventListener('click', async () => {
    openManageGroup();
    await createGroupInvite();
  });
  $('closeManageGroupButton').addEventListener('click', closeManageGroup);
  $('manageGroupSearchForm').addEventListener('submit', searchManageGroupMember);
  $('createGroupInviteButton').addEventListener('click', createGroupInvite);
  $('copyInviteLinkButton').addEventListener('click', copyGroupInviteLink);
  $('leaveGroupButton').addEventListener('click', leaveGroup);
  $('createGroupModal').addEventListener('click', (event) => {
    if (event.target === $('createGroupModal')) closeCreateGroup();
  });
  $('manageGroupModal').addEventListener('click', (event) => {
    if (event.target === $('manageGroupModal')) closeManageGroup();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeCreateGroup();
      closeManageGroup();
      closeProfileSettings();
      closeContactSettings();
      closeStickerEditor();
      closeEditMessage();
      $('stickerPicker').hidden = true;
      $('stickerToggle').setAttribute('aria-expanded', 'false');
    }
  });
  $('signOutButton').addEventListener('click', async () => {
    try {
      await removePushSubscriptionBeforeSignOut();
    } catch (error) {
      showToast(`Не удалось удалить push-подписку перед выходом: ${safeErrorMessage(error)}`);
    }
    const { error } = await state.client.auth.signOut();
    if (error) showToast(safeErrorMessage(error));
    else showAuth();
  });
  $('messageInput').addEventListener('input', (event) => {
    const textarea = event.currentTarget;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 130)}px`;
  });
  $('messageInput').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    if (state.chatSettings.enterToSend && !event.shiftKey) {
      event.preventDefault();
      if ($('messageInput').value.trim()) $('messageForm').requestSubmit();
    }
  });
}

bindEvents();
initialize();
