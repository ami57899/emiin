create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique
    check (username ~ '^[a-z0-9_]{3,20}$'),
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  constraint messages_no_self_chat check (sender_id <> recipient_id)
);

create table if not exists public.chat_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.chat_groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_messages (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.chat_groups (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

create table if not exists public.group_invites (
  token_hash text primary key,
  group_id uuid not null references public.chat_groups (id) on delete cascade,
  created_by uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days'),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.chatman_push_subscriptions (
  endpoint text primary key check (char_length(endpoint) between 1 and 2048),
  user_id uuid not null references auth.users (id) on delete cascade,
  subscription jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists chatman_push_subscriptions_user_idx
  on public.chatman_push_subscriptions (user_id);

create table if not exists public.chatman_push_events (
  message_key text primary key check (char_length(message_key) <= 32),
  created_at timestamptz not null default now()
);

create index if not exists chatman_push_events_created_idx
  on public.chatman_push_events (created_at);

revoke all on table public.chatman_push_subscriptions, public.chatman_push_events
  from anon, authenticated, public;
grant select, insert, update, delete on table public.chatman_push_subscriptions to authenticated;
grant all on table public.chatman_push_subscriptions, public.chatman_push_events to service_role;
grant select on table public.profiles, public.messages, public.group_members, public.group_messages to service_role;
alter table public.chatman_push_subscriptions enable row level security;
alter table public.chatman_push_events enable row level security;

drop policy if exists "Users can read own push subscriptions" on public.chatman_push_subscriptions;
create policy "Users can read own push subscriptions"
  on public.chatman_push_subscriptions for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create own push subscriptions" on public.chatman_push_subscriptions;
create policy "Users can create own push subscriptions"
  on public.chatman_push_subscriptions for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own push subscriptions" on public.chatman_push_subscriptions;
create policy "Users can update own push subscriptions"
  on public.chatman_push_subscriptions for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own push subscriptions" on public.chatman_push_subscriptions;
create policy "Users can delete own push subscriptions"
  on public.chatman_push_subscriptions for delete to authenticated
  using (auth.uid() = user_id);

alter table public.profiles add column if not exists avatar_url text;
alter table public.messages add column if not exists updated_at timestamptz;
alter table public.group_messages add column if not exists updated_at timestamptz;

create index if not exists messages_sender_created_idx
  on public.messages (sender_id, created_at desc);
create index if not exists messages_recipient_created_idx
  on public.messages (recipient_id, created_at desc);
create index if not exists group_messages_group_created_idx
  on public.group_messages (group_id, created_at desc);

revoke all on table public.chat_groups, public.group_members, public.group_messages, public.group_invites
  from anon, authenticated, public;
revoke all on sequence public.group_messages_id_seq from anon, authenticated, public;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.messages to authenticated;
grant usage, select on sequence public.messages_id_seq to authenticated;
grant select on public.chat_groups, public.group_members to authenticated;
grant select, insert, update, delete on public.group_messages to authenticated;
grant usage, select on sequence public.group_messages_id_seq to authenticated;

alter table public.profiles enable row level security;
alter table public.messages enable row level security;
alter table public.chat_groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_messages enable row level security;
alter table public.group_invites enable row level security;

drop policy if exists "Authenticated users can find profiles" on public.profiles;
create policy "Authenticated users can find profiles"
  on public.profiles for select to authenticated
  using (true);

drop policy if exists "Users can create their own profile" on public.profiles;
create policy "Users can create their own profile"
  on public.profiles for insert to authenticated
  with check (auth.uid() = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists "Participants can read their messages" on public.messages;
create policy "Participants can read their messages"
  on public.messages for select to authenticated
  using (auth.uid() = sender_id or auth.uid() = recipient_id);

drop policy if exists "Users can send messages as themselves" on public.messages;
create policy "Users can send messages as themselves"
  on public.messages for insert to authenticated
  with check (
    auth.uid() = sender_id
    and sender_id <> recipient_id
    and char_length(btrim(body)) between 1 and 2000
    and exists (
      select 1 from public.profiles
      where profiles.id = recipient_id
    )
  );

drop policy if exists "Users can update own messages" on public.messages;
create policy "Users can update own messages"
  on public.messages for update to authenticated
  using (auth.uid() = sender_id)
  with check (
    auth.uid() = sender_id
    and char_length(btrim(body)) between 1 and 2000
  );

drop policy if exists "Users can delete own messages" on public.messages;
create policy "Users can delete own messages"
  on public.messages for delete to authenticated
  using (auth.uid() = sender_id);

create or replace function public.is_chat_group_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = auth.uid()
  )
$$;

revoke all on function public.is_chat_group_member(uuid) from public, anon;
grant execute on function public.is_chat_group_member(uuid) to authenticated;

drop policy if exists "Members can view their groups" on public.chat_groups;
create policy "Members can view their groups"
  on public.chat_groups for select to authenticated
  using (public.is_chat_group_member(id));

drop policy if exists "Members can view group members" on public.group_members;
create policy "Members can view group members"
  on public.group_members for select to authenticated
  using (public.is_chat_group_member(group_id));

drop policy if exists "Members can read group messages" on public.group_messages;
create policy "Members can read group messages"
  on public.group_messages for select to authenticated
  using (public.is_chat_group_member(group_id));

drop policy if exists "Members can send group messages as themselves" on public.group_messages;
create policy "Members can send group messages as themselves"
  on public.group_messages for insert to authenticated
  with check (
    auth.uid() = sender_id
    and char_length(btrim(body)) between 1 and 2000
    and public.is_chat_group_member(group_id)
  );

drop policy if exists "Users can update own group messages" on public.group_messages;
create policy "Users can update own group messages"
  on public.group_messages for update to authenticated
  using (auth.uid() = sender_id)
  with check (
    auth.uid() = sender_id
    and char_length(btrim(body)) between 1 and 2000
  );

drop policy if exists "Users can delete own group messages" on public.group_messages;
create policy "Users can delete own group messages"
  on public.group_messages for delete to authenticated
  using (auth.uid() = sender_id);

create extension if not exists pgcrypto with schema extensions;

create or replace function public.create_chat_group(
  p_name text,
  p_member_ids uuid[] default '{}'::uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_group_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then
    raise exception 'Group name must contain 1 to 60 characters';
  end if;
  if coalesce(array_length(p_member_ids, 1), 0) > 24 then
    raise exception 'A group can have at most 25 members';
  end if;
  if exists (
    select 1
    from unnest(coalesce(p_member_ids, '{}'::uuid[])) as selected(user_id)
    left join public.profiles p on p.id = selected.user_id
    where p.id is null
  ) then
    raise exception 'One or more selected users do not exist';
  end if;

  insert into public.chat_groups (name, created_by)
  values (btrim(p_name), v_user_id)
  returning id into v_group_id;

  insert into public.group_members (group_id, user_id, role)
  values (v_group_id, v_user_id, 'admin');

  insert into public.group_members (group_id, user_id, role)
  select v_group_id, selected.user_id, 'member'
  from (
    select distinct unnest(coalesce(p_member_ids, '{}'::uuid[])) as user_id
  ) selected
  where selected.user_id <> v_user_id;

  return v_group_id;
end
$$;

create or replace function public.add_chat_group_member(
  p_group_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = auth.uid()
      and gm.role = 'admin'
  ) then
    raise exception 'Only group admins can add members';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'User does not exist';
  end if;
  if exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group_id and gm.user_id = p_user_id
  ) then
    return;
  end if;
  if (
    select count(*) from public.group_members gm
    where gm.group_id = p_group_id
  ) >= 25 then
    raise exception 'A group can have at most 25 members';
  end if;

  insert into public.group_members (group_id, user_id)
  values (p_group_id, p_user_id)
  on conflict (group_id, user_id) do nothing;
end
$$;

create or replace function public.remove_chat_group_member(
  p_group_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = auth.uid()
      and gm.role = 'admin'
  ) then
    raise exception 'Only group admins can remove members';
  end if;
  if exists (
    select 1 from public.chat_groups g
    where g.id = p_group_id and g.created_by = p_user_id
  ) then
    raise exception 'The group creator cannot be removed';
  end if;

  delete from public.group_members
  where group_id = p_group_id and user_id = p_user_id;
end
$$;

create or replace function public.leave_chat_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if exists (
    select 1 from public.chat_groups g
    where g.id = p_group_id and g.created_by = auth.uid()
  ) then
    raise exception 'The group creator cannot leave the group';
  end if;

  delete from public.group_members
  where group_id = p_group_id and user_id = auth.uid();
  if not found then
    raise exception 'You are not a member of this group';
  end if;
end
$$;

create or replace function public.create_chat_group_invite(p_group_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = auth.uid()
      and gm.role = 'admin'
  ) then
    raise exception 'Only group admins can create invite links';
  end if;

  update public.group_invites
  set revoked_at = now()
  where group_id = p_group_id and revoked_at is null;

  v_token :=
    replace(pg_catalog.gen_random_uuid()::text, '-', '') ||
    replace(pg_catalog.gen_random_uuid()::text, '-', '');

  insert into public.group_invites (token_hash, group_id, created_by)
  values (
    encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex'),
    p_group_id,
    auth.uid()
  );

  return v_token;
end
$$;

create or replace function public.join_chat_group_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid or expired invite link';
  end if;

  select gi.group_id into v_group_id
  from public.group_invites gi
  where gi.token_hash = encode(
      extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'),
      'hex'
    )
    and gi.revoked_at is null
    and gi.expires_at > now();

  if v_group_id is null then
    raise exception 'Invalid or expired invite link';
  end if;
  if not exists (
    select 1 from public.group_members gm
    where gm.group_id = v_group_id and gm.user_id = auth.uid()
  ) and (
    select count(*) from public.group_members gm
    where gm.group_id = v_group_id
  ) >= 25 then
    raise exception 'A group can have at most 25 members';
  end if;

  insert into public.group_members (group_id, user_id)
  values (v_group_id, auth.uid())
  on conflict (group_id, user_id) do nothing;

  return v_group_id;
end
$$;

revoke all on function public.create_chat_group(text, uuid[]) from public, anon;
revoke all on function public.add_chat_group_member(uuid, uuid) from public, anon;
revoke all on function public.remove_chat_group_member(uuid, uuid) from public, anon;
revoke all on function public.leave_chat_group(uuid) from public, anon;
revoke all on function public.create_chat_group_invite(uuid) from public, anon;
revoke all on function public.join_chat_group_invite(text) from public, anon;
grant execute on function public.create_chat_group(text, uuid[]) to authenticated;
grant execute on function public.add_chat_group_member(uuid, uuid) to authenticated;
grant execute on function public.remove_chat_group_member(uuid, uuid) to authenticated;
grant execute on function public.leave_chat_group(uuid) to authenticated;
grant execute on function public.create_chat_group_invite(uuid) to authenticated;
grant execute on function public.join_chat_group_invite(text) to authenticated;

alter table public.messages replica identity full;
alter table public.group_messages replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'group_messages'
  ) then
    alter publication supabase_realtime add table public.group_messages;
  end if;
end
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chatman-attachments',
  'chatman-attachments',
  false,
  26214400,
  array[
    'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'video/mp4', 'video/webm', 'video/quicktime',
    'application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain', 'text/csv', 'application/rtf',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation'
  ]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "ChatMan participants can read attachments" on storage.objects;
create policy "ChatMan participants can read attachments"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'chatman-attachments'
    and case
      when name ~ '^g/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        public.is_chat_group_member(split_part(name, '/', 2)::uuid)
        and exists (
          select 1 from public.group_messages message
          where message.group_id = split_part(name, '/', 2)::uuid
            and strpos(message.body, storage.objects.name) > 0
        )
      when name ~ '^d/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        auth.uid()::text in (
          split_part(name, '/', 2),
          split_part(name, '/', 3)
        )
        and exists (
          select 1 from public.messages message
          where ((
              message.sender_id = split_part(name, '/', 2)::uuid
              and message.recipient_id = split_part(name, '/', 3)::uuid
            ) or (
              message.sender_id = split_part(name, '/', 3)::uuid
              and message.recipient_id = split_part(name, '/', 2)::uuid
            ))
            and strpos(message.body, storage.objects.name) > 0
        )
      else false
    end
  );

drop policy if exists "ChatMan users can upload attachments" on storage.objects;
create policy "ChatMan users can upload attachments"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chatman-attachments'
    and case
      when name ~ '^g/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        split_part(name, '/', 3) = auth.uid()::text
        and public.is_chat_group_member(split_part(name, '/', 2)::uuid)
      when name ~ '^d/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        split_part(name, '/', 2) = auth.uid()::text
        and exists (
          select 1 from public.profiles profile
          where profile.id = split_part(name, '/', 3)::uuid
            and profile.id <> auth.uid()
        )
      else false
    end
  );

drop policy if exists "ChatMan users can remove their own pending attachments" on storage.objects;
create policy "ChatMan users can remove their own pending attachments"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'chatman-attachments'
    and case
      when name ~ '^g/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        split_part(name, '/', 3) = auth.uid()::text
      when name ~ '^d/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        split_part(name, '/', 2) = auth.uid()::text
      else false
    end
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chatman-avatars',
  'chatman-avatars',
  true,
  2097152,
  array['image/jpeg','image/png','image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "ChatMan users can manage own avatar" on storage.objects;
create policy "ChatMan users can manage own avatar"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chatman-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "ChatMan users can update own avatar" on storage.objects;
create policy "ChatMan users can update own avatar"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'chatman-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'chatman-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "ChatMan users can read own avatar" on storage.objects;
create policy "ChatMan users can read own avatar"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'chatman-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
