import { createClient } from 'npm:@supabase/supabase-js@2';
import * as webpush from 'npm:web-push@4.0.0';

const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY')!;
const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY')!;
const vapidSubject = Deno.env.get('VAPID_SUBJECT') || 'https://chatman-iadf.onrender.com';
const allowedOrigins = new Set(
  (Deno.env.get('CHATMAN_ORIGIN') || 'https://chatman-iadf.onrender.com')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);

type PushSubscriptionPayload = {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
};

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function corsHeaders(request: Request) {
  const origin = request.headers.get('origin');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (origin && allowedOrigins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function jsonResponse(request: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function validSubscription(subscription: unknown) {
  if (!subscription || typeof subscription !== 'object') return false;
  const value = subscription as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
  if (typeof value.endpoint !== 'string' || value.endpoint.length > 2048) return false;
  try {
    const endpoint = new URL(value.endpoint);
    const host = endpoint.hostname.toLowerCase();
    const supportedHost = host === 'fcm.googleapis.com' ||
      host === 'push.services.mozilla.com' ||
      host.endsWith('.push.services.mozilla.com') ||
      host === 'web.push.apple.com' ||
      host.endsWith('.push.apple.com');
    if (
      endpoint.protocol !== 'https:' ||
      (endpoint.port && endpoint.port !== '443') ||
      endpoint.username ||
      endpoint.password ||
      !supportedHost
    ) return false;
  } catch {
    return false;
  }
  return Boolean(
    value.keys &&
    typeof value.keys.p256dh === 'string' &&
    value.keys.p256dh.length <= 256 &&
    typeof value.keys.auth === 'string' &&
    value.keys.auth.length <= 128,
  );
}

function errorResponse(request: Request, status: number, message: string) {
  return jsonResponse(request, status, { error: message });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'POST') return errorResponse(request, 405, 'Метод не поддерживается.');

  const origin = request.headers.get('origin');
  if (origin && !allowedOrigins.has(origin)) return errorResponse(request, 403, 'Запрос с этого сайта запрещён.');

  const authorization = request.headers.get('authorization') || '';
  const token = /^Bearer\s+(.+)$/i.exec(authorization)?.[1];
  if (!token) return errorResponse(request, 401, 'Войди в ChatMan заново.');

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) return errorResponse(request, 401, 'Войди в ChatMan заново.');
  const userId = authData.user.id;

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return errorResponse(request, 413, 'Push-запрос слишком большой.');
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid body');
  } catch {
    return errorResponse(request, 400, 'Некорректные данные push-запроса.');
  }

  if (body.action === 'subscribe') {
    if (!validSubscription(body.subscription)) {
      return errorResponse(request, 400, 'Браузер прислал некорректную push-подписку.');
    }
    const subscription = body.subscription as PushSubscriptionPayload;
    const { data: currentDevices, error: devicesError } = await admin
      .from('chatman_push_subscriptions')
      .select('endpoint')
      .eq('user_id', userId)
      .limit(10);
    if (devicesError) {
      console.error('Push subscription lookup failed:', devicesError.message);
      return errorResponse(request, 502, 'Не удалось проверить устройства для уведомлений.');
    }
    const devices = currentDevices || [];
    if (
      !devices.some((device) => device.endpoint === subscription.endpoint) &&
      devices.length >= 10
    ) {
      return errorResponse(request, 409, 'Можно включить push-уведомления не более чем на 10 устройствах.');
    }

    const { error } = await admin.from('chatman_push_subscriptions').upsert({
      endpoint: subscription.endpoint,
      user_id: userId,
      subscription,
    }, { onConflict: 'endpoint' });
    if (error) {
      console.error('Push subscription save failed:', error.message);
      return errorResponse(request, 502, 'Не удалось сохранить push-подписку.');
    }
    return jsonResponse(request, 200, { subscribed: true });
  }

  if (body.action === 'unsubscribe') {
    const endpoint = body.endpoint;
    if (typeof endpoint !== 'string' || endpoint.length > 2048 || !endpoint.startsWith('https://')) {
      return errorResponse(request, 400, 'Некорректный адрес push-подписки.');
    }
    const { error } = await admin.from('chatman_push_subscriptions')
      .delete()
      .eq('user_id', userId)
      .eq('endpoint', endpoint);
    if (error) {
      console.error('Push subscription removal failed:', error.message);
      return errorResponse(request, 502, 'Не удалось отключить push-подписку.');
    }
    return jsonResponse(request, 200, { subscribed: false });
  }

  if (body.action !== 'send') return errorResponse(request, 400, 'Неизвестное действие push-сервиса.');
  const type = body.type;
  const messageId = String(body.messageId || '');
  if ((type !== 'direct' && type !== 'group') || !/^[1-9]\d{0,18}$/.test(messageId)) {
    return errorResponse(request, 400, 'Некорректный идентификатор сообщения.');
  }
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

  let recipientIds: string[];
  const groupMessage = type === 'group';
  if (type === 'direct') {
    const { data: message, error } = await admin.from('messages')
      .select('recipient_id')
      .eq('id', messageId)
      .eq('sender_id', userId)
      .maybeSingle();
    if (error) {
      console.error('Direct message lookup failed:', error.message);
      return errorResponse(request, 502, 'Не удалось проверить сообщение для уведомления.');
    }
    if (!message) return errorResponse(request, 403, 'Нельзя отправить уведомление для этого сообщения.');
    recipientIds = [message.recipient_id];
  } else {
    const { data: message, error } = await admin.from('group_messages')
      .select('group_id')
      .eq('id', messageId)
      .eq('sender_id', userId)
      .maybeSingle();
    if (error) {
      console.error('Group message lookup failed:', error.message);
      return errorResponse(request, 502, 'Не удалось проверить сообщение для уведомления.');
    }
    if (!message) return errorResponse(request, 403, 'Нельзя отправить уведомление для этого сообщения.');

    const { data: members, error: membersError } = await admin.from('group_members')
      .select('user_id')
      .eq('group_id', message.group_id)
      .neq('user_id', userId);
    if (membersError) {
      console.error('Group notification targets lookup failed:', membersError.message);
      return errorResponse(request, 502, 'Не удалось получить участников группы.');
    }
    recipientIds = (members || []).map((member) => member.user_id);
  }

  const eventKey = `${type}:${messageId}`;
  const { error: cleanupError } = await admin.from('chatman_push_events')
    .delete()
    .lt('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());
  if (cleanupError) {
    console.error('Push event cleanup failed:', cleanupError.message);
    return errorResponse(request, 502, 'Не удалось подготовить отправку уведомления.');
  }
  const { error: eventError } = await admin.from('chatman_push_events').insert({ message_key: eventKey });
  if (eventError?.code === '23505') return jsonResponse(request, 200, { sent: 0, failed: 0, duplicate: true });
  if (eventError) {
    console.error('Push event claim failed:', eventError.message);
    return errorResponse(request, 502, 'Не удалось подготовить отправку уведомления.');
  }

  const { data: subscriptions, error: subscriptionsError } = await admin
    .from('chatman_push_subscriptions')
    .select('user_id, endpoint, subscription')
    .in('user_id', recipientIds);
  if (subscriptionsError) {
    console.error('Push target lookup failed:', subscriptionsError.message);
    await admin.from('chatman_push_events').delete().eq('message_key', eventKey);
    return errorResponse(request, 502, 'Не удалось получить устройства получателей.');
  }
  const activeSubscriptions = subscriptions || [];
  if (!activeSubscriptions.length) return jsonResponse(request, 200, { sent: 0, failed: 0 });

  const { data: sender, error: senderError } = await admin.from('profiles')
    .select('username')
    .eq('id', userId)
    .maybeSingle();
  if (senderError) {
    console.error('Push sender lookup failed:', senderError.message);
    await admin.from('chatman_push_events').delete().eq('message_key', eventKey);
    return errorResponse(request, 502, 'Не удалось подготовить уведомление.');
  }
  const senderName = sender?.username ? `@${sender.username}` : 'Кто-то';
  const notification = JSON.stringify({
    title: groupMessage ? 'Новое сообщение в ChatMan' : senderName,
    body: groupMessage
      ? `${senderName} отправил(а) сообщение в группе.`
      : 'Отправил(а) тебе сообщение.',
    url: '/chatman/',
  });

  const expiredEndpoints: string[] = [];
  const deliveries = await Promise.allSettled(activeSubscriptions.map(async (row) => {
    try {
      await webpush.sendNotification(row.subscription, notification, { TTL: 60 });
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) expiredEndpoints.push(row.endpoint);
      else console.error('ChatMan push delivery failed:', statusCode || String(error));
      throw error;
    }
  }));
  const sent = deliveries.filter((delivery) => delivery.status === 'fulfilled').length;
  const failed = deliveries.length - sent;

  if (expiredEndpoints.length) {
    const { error } = await admin.from('chatman_push_subscriptions')
      .delete()
      .in('endpoint', [...new Set(expiredEndpoints)]);
    if (error) console.error('Expired push subscription cleanup failed:', error.message);
  }
  if (failed) {
    const { error } = await admin.from('chatman_push_events').delete().eq('message_key', eventKey);
    if (error) console.error('Push event retry cleanup failed:', error.message);
  }

  return jsonResponse(request, 200, { sent, failed });
});
