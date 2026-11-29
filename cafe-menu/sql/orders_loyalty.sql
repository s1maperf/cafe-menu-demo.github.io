-- =====================================================================
--  Maison — заказы, клиенты (вход по телефону и паролю), баллы
--  Запускать ПОСЛЕ setup.sql: SQL Editor → New query → вставить всё → Run
--  Файл можно запускать повторно.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. Настройки программы лояльности ----------------------------------
--   point_value_rub    — сколько рублей стоит 1 балл (0.5)
--   earn_percent       — какой процент от оплаченной суммы возвращается баллами (5)
--   max_redeem_percent — какую часть стоимости блюд можно оплатить баллами (100)
--   delivery_fee       — стоимость доставки в рублях (0)
create table if not exists public.app_settings (
  key   text primary key,
  value numeric not null
);
alter table public.app_settings enable row level security;

insert into public.app_settings (key, value) values
  ('point_value_rub', 0.5),
  ('earn_percent', 5),
  ('max_redeem_percent', 100),
  ('delivery_fee', 0)
on conflict (key) do nothing;

-- 2. Клиенты и сессии ------------------------------------------------
create table if not exists public.customers (
  id            uuid primary key default gen_random_uuid(),
  phone         text not null unique,
  name          text not null,
  password_hash text not null,
  points        int  not null default 0 check (points >= 0),
  created_at    timestamptz not null default now()
);
alter table public.customers enable row level security;

create table if not exists public.customer_sessions (
  token_hash  text primary key,
  customer_id uuid not null references public.customers (id) on delete cascade,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
alter table public.customer_sessions enable row level security;

create table if not exists public.login_attempts (
  phone        text primary key,
  fails        int not null default 0,
  locked_until timestamptz
);
alter table public.login_attempts enable row level security;

-- 3. Заказы ----------------------------------------------------------
create table if not exists public.orders (
  id              uuid primary key default gen_random_uuid(),
  number          bigint generated always as identity (start with 1001) unique,
  customer_id     uuid references public.customers (id) on delete set null,
  customer_name   text not null,
  phone           text not null,
  fulfillment     text not null check (fulfillment in ('pickup','delivery')),
  address         text,
  comment         text,
  subtotal        numeric(10,2) not null,
  delivery_fee    numeric(10,2) not null default 0,
  points_used     int not null default 0,
  points_discount numeric(10,2) not null default 0,
  total           numeric(10,2) not null,
  points_earned   int not null default 0,
  points_credited boolean not null default false,
  status          text not null default 'new' check (status in ('new','cooking','ready','done','cancelled')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists orders_customer_idx on public.orders (customer_id, created_at desc);
create index if not exists orders_status_idx on public.orders (status, created_at desc);
alter table public.orders enable row level security;

create table if not exists public.order_items (
  id         uuid primary key default gen_random_uuid(),
  order_id   uuid not null references public.orders (id) on delete cascade,
  item_id    uuid references public.menu_items (id) on delete set null,
  name       text not null,
  qty        int not null check (qty between 1 and 50),
  unit_price numeric(10,2) not null
);
create index if not exists order_items_order_idx on public.order_items (order_id);
alter table public.order_items enable row level security;

-- Администраторы видят заказы и меняют только статус
drop policy if exists "admins read orders" on public.orders;
create policy "admins read orders" on public.orders
  for select to authenticated
  using (exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

drop policy if exists "admins update orders" on public.orders;
create policy "admins update orders" on public.orders
  for update to authenticated
  using (exists (select 1 from public.admins a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

drop policy if exists "admins read order items" on public.order_items;
create policy "admins read order items" on public.order_items
  for select to authenticated
  using (exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

-- Права на таблицы: клиенты работают только через функции ниже
revoke all on public.customers, public.customer_sessions, public.login_attempts, public.app_settings
  from anon, authenticated;
revoke all on public.orders, public.order_items from anon;
grant select on public.orders, public.order_items to authenticated;
grant update (status) on public.orders to authenticated;

-- 4. Служебные функции (недоступны из браузера) ----------------------
create or replace function public._normalize_phone(p text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
  if length(d) = 11 and left(d, 1) = '8' then
    d := '7' || substr(d, 2);
  elsif length(d) = 10 then
    d := '7' || d;
  end if;
  if length(d) < 11 or length(d) > 15 then
    raise exception 'Введите корректный номер телефона';
  end if;
  return d;
end;
$$;

create or replace function public._setting(k text, fallback numeric)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select value from public.app_settings where key = k), fallback);
$$;

create or replace function public._customer_from_token(p_token text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select customer_id
  from public.customer_sessions
  where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and expires_at > now();
$$;

create or replace function public._new_session(p_customer uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from public.customer_sessions where expires_at <= now();
  insert into public.customer_sessions (token_hash, customer_id, expires_at)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), p_customer, now() + interval '30 days');
  return v_token;
end;
$$;

-- 5. Публичные функции для сайта --------------------------------------
create or replace function public.loyalty_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'point_value', public._setting('point_value_rub', 0.5),
    'earn_percent', public._setting('earn_percent', 5),
    'max_redeem_percent', public._setting('max_redeem_percent', 100),
    'delivery_fee', public._setting('delivery_fee', 0)
  );
$$;

create or replace function public.customer_register(p_phone text, p_name text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phone text := public._normalize_phone(p_phone);
  v_name  text := btrim(coalesce(p_name, ''));
  v_id    uuid;
begin
  if char_length(v_name) < 2 or char_length(v_name) > 50 then
    raise exception 'Введите имя (от 2 до 50 символов)';
  end if;
  if char_length(coalesce(p_password, '')) < 6 or char_length(p_password) > 72 then
    raise exception 'Пароль должен быть от 6 до 72 символов';
  end if;
  if exists (select 1 from public.customers where phone = v_phone) then
    raise exception 'Этот номер уже зарегистрирован. Войдите в аккаунт';
  end if;

  insert into public.customers (phone, name, password_hash)
  values (v_phone, v_name, extensions.crypt(p_password, extensions.gen_salt('bf')))
  returning id into v_id;

  return jsonb_build_object(
    'token', public._new_session(v_id),
    'customer', jsonb_build_object('name', v_name, 'phone', v_phone, 'points', 0)
  );
exception
  when unique_violation then
    raise exception 'Этот номер уже зарегистрирован. Войдите в аккаунт';
end;
$$;

-- Ошибки входа возвращаются как значение (а не исключение),
-- иначе счётчик неудачных попыток откатывался бы вместе с запросом.
create or replace function public.customer_login(p_phone text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phone text := public._normalize_phone(p_phone);
  v_att   public.login_attempts;
  v_c     public.customers;
  v_fails int;
  v_lock  timestamptz;
begin
  select * into v_att from public.login_attempts where phone = v_phone;
  if found and v_att.locked_until is not null and v_att.locked_until > now() then
    return jsonb_build_object('error',
      'Слишком много попыток. Попробуйте через ' ||
      ceil(extract(epoch from (v_att.locked_until - now())) / 60)::int || ' мин.');
  end if;

  select * into v_c from public.customers where phone = v_phone;
  if not found or v_c.password_hash <> extensions.crypt(coalesce(p_password, ''), v_c.password_hash) then
    v_fails := coalesce(v_att.fails, 0) + 1;
    v_lock := null;
    if v_fails >= 5 then
      v_lock := now() + interval '15 minutes';
      v_fails := 0;
    end if;
    insert into public.login_attempts (phone, fails, locked_until)
    values (v_phone, v_fails, v_lock)
    on conflict (phone) do update set fails = excluded.fails, locked_until = excluded.locked_until;
    return jsonb_build_object('error', 'Неверный номер телефона или пароль');
  end if;

  delete from public.login_attempts where phone = v_phone;
  return jsonb_build_object(
    'token', public._new_session(v_c.id),
    'customer', jsonb_build_object('name', v_c.name, 'phone', v_c.phone, 'points', v_c.points)
  );
end;
$$;

create or replace function public.customer_logout(p_token text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.customer_sessions
  where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

create or replace function public.customer_me(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cid uuid := public._customer_from_token(p_token);
  v_c   public.customers;
begin
  if v_cid is null then
    raise exception 'Сессия истекла, войдите снова' using errcode = '28000';
  end if;
  select * into v_c from public.customers where id = v_cid;
  return jsonb_build_object('name', v_c.name, 'phone', v_c.phone, 'points', v_c.points);
end;
$$;

create or replace function public.my_orders(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cid uuid := public._customer_from_token(p_token);
begin
  if v_cid is null then
    raise exception 'Сессия истекла, войдите снова' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(x.j order by x.created_at desc)
    from (
      select o.created_at,
        jsonb_build_object(
          'id', o.id, 'number', o.number, 'status', o.status,
          'fulfillment', o.fulfillment, 'address', o.address, 'comment', o.comment,
          'subtotal', o.subtotal, 'delivery_fee', o.delivery_fee,
          'points_used', o.points_used, 'points_discount', o.points_discount,
          'total', o.total, 'points_earned', o.points_earned,
          'points_credited', o.points_credited, 'created_at', o.created_at,
          'items', (
            select coalesce(jsonb_agg(jsonb_build_object(
              'name', i.name, 'qty', i.qty, 'unit_price', i.unit_price) order by i.name), '[]'::jsonb)
            from public.order_items i where i.order_id = o.id
          )
        ) as j
      from public.orders o
      where o.customer_id = v_cid
      order by o.created_at desc
      limit 30
    ) x
  ), '[]'::jsonb);
end;
$$;

-- Оформление заказа: цены и скидки берутся из базы, а не из браузера
create or replace function public.place_order(
  p_token text,
  p_items jsonb,
  p_fulfillment text,
  p_address text,
  p_comment text,
  p_use_points int
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cid       uuid;
  v_cust      public.customers;
  v_pv        numeric := public._setting('point_value_rub', 0.5);
  v_earn_pct  numeric := public._setting('earn_percent', 5);
  v_max_pct   numeric := public._setting('max_redeem_percent', 100);
  v_subtotal  numeric := 0;
  v_fee       numeric := 0;
  v_points    int := greatest(coalesce(p_use_points, 0), 0);
  v_max_pts   int;
  v_pdisc     numeric;
  v_total     numeric;
  v_earn      int;
  v_lines     jsonb := '[]'::jsonb;
  v_found     int := 0;
  v_expected  int;
  v_unit      numeric;
  v_order     public.orders;
  r           record;
begin
  v_cid := public._customer_from_token(p_token);
  if v_cid is null then
    raise exception 'Сессия истекла, войдите снова' using errcode = '28000';
  end if;
  select * into v_cust from public.customers where id = v_cid for update;

  if p_fulfillment not in ('pickup', 'delivery') then
    raise exception 'Выберите самовывоз или доставку';
  end if;
  if p_fulfillment = 'delivery' and char_length(btrim(coalesce(p_address, ''))) < 5 then
    raise exception 'Укажите адрес доставки';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then
    raise exception 'Корзина пуста';
  end if;
  if (select count(*) from public.orders where customer_id = v_cid and status = 'new') >= 5 then
    raise exception 'У вас уже есть несколько необработанных заказов. Дождитесь, пока мы их примем';
  end if;

  select count(distinct l.id) into v_expected
  from jsonb_to_recordset(p_items) as l(id uuid, qty int);

  for r in
    select m.id, m.name, m.status, m.price, m.discount_percent,
           sum(least(greatest(coalesce(l.qty, 1), 1), 50))::int as qty
    from jsonb_to_recordset(p_items) as l(id uuid, qty int)
    join public.menu_items m on m.id = l.id
    group by m.id, m.name, m.status, m.price, m.discount_percent
  loop
    v_found := v_found + 1;
    if r.status <> 'active' then
      raise exception 'Блюдо «%» сейчас недоступно. Уберите его из корзины', r.name;
    end if;
    v_unit := round(r.price * (100 - r.discount_percent) / 100);
    v_subtotal := v_subtotal + v_unit * least(r.qty, 50);
    v_lines := v_lines || jsonb_build_object(
      'id', r.id, 'name', r.name, 'qty', least(r.qty, 50), 'unit', v_unit);
  end loop;

  if v_found = 0 or v_found <> v_expected then
    raise exception 'Часть блюд больше нет в меню. Обновите страницу';
  end if;

  if p_fulfillment = 'delivery' then
    v_fee := public._setting('delivery_fee', 0);
  end if;

  v_max_pts := floor(floor(v_subtotal * v_max_pct / 100) / v_pv)::int;
  if v_points > v_cust.points then
    raise exception 'Недостаточно баллов';
  end if;
  if v_points > v_max_pts then
    raise exception 'Можно списать не больше % баллов', v_max_pts;
  end if;

  v_pdisc := v_points * v_pv;
  v_total := v_subtotal + v_fee - v_pdisc;
  v_earn  := floor((v_subtotal - v_pdisc) * v_earn_pct / 100 / v_pv)::int;

  insert into public.orders (
    customer_id, customer_name, phone, fulfillment, address, comment,
    subtotal, delivery_fee, points_used, points_discount, total, points_earned
  ) values (
    v_cid, v_cust.name, v_cust.phone, p_fulfillment,
    case when p_fulfillment = 'delivery' then left(btrim(p_address), 300) else null end,
    nullif(left(btrim(coalesce(p_comment, '')), 500), ''),
    v_subtotal, v_fee, v_points, v_pdisc, v_total, v_earn
  ) returning * into v_order;

  insert into public.order_items (order_id, item_id, name, qty, unit_price)
  select v_order.id, x.id, x.name, x.qty, x.unit
  from jsonb_to_recordset(v_lines) as x(id uuid, name text, qty int, unit numeric);

  if v_points > 0 then
    update public.customers set points = points - v_points where id = v_cid;
  end if;

  return jsonb_build_object(
    'id', v_order.id,
    'number', v_order.number,
    'total', v_order.total,
    'points_earned', v_order.points_earned,
    'points_balance', v_cust.points - v_points
  );
end;
$$;

-- 6. Баллы и статусы: начисление при «Выдан», возврат при отмене -------
create or replace function public.orders_status_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = old.status then
    return new;
  end if;

  if old.status = 'cancelled' then
    raise exception 'Отменённый заказ нельзя вернуть в работу. Клиент может оформить новый';
  end if;

  if new.status = 'cancelled' then
    -- вернуть списанные баллы и забрать начисленные
    update public.customers
       set points = greatest(
             points + old.points_used - case when old.points_credited then old.points_earned else 0 end, 0)
     where id = old.customer_id;
    new.points_credited := false;

  elsif new.status = 'done' and not old.points_credited then
    update public.customers set points = points + old.points_earned where id = old.customer_id;
    new.points_credited := true;

  elsif old.status = 'done' and new.status <> 'done' and old.points_credited then
    update public.customers
       set points = greatest(points - old.points_earned, 0)
     where id = old.customer_id;
    new.points_credited := false;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_status_guard on public.orders;
create trigger orders_status_guard
  before update of status on public.orders
  for each row execute function public.orders_status_guard();

-- 7. Кто что может вызывать ------------------------------------------
revoke all on function public._normalize_phone(text) from public, anon, authenticated;
revoke all on function public._setting(text, numeric) from public, anon, authenticated;
revoke all on function public._customer_from_token(text) from public, anon, authenticated;
revoke all on function public._new_session(uuid) from public, anon, authenticated;
revoke all on function public.orders_status_guard() from public, anon, authenticated;

revoke all on function public.loyalty_settings() from public;
revoke all on function public.customer_register(text, text, text) from public;
revoke all on function public.customer_login(text, text) from public;
revoke all on function public.customer_logout(text) from public;
revoke all on function public.customer_me(text) from public;
revoke all on function public.my_orders(text) from public;
revoke all on function public.place_order(text, jsonb, text, text, text, int) from public;

grant execute on function public.loyalty_settings() to anon, authenticated;
grant execute on function public.customer_register(text, text, text) to anon, authenticated;
grant execute on function public.customer_login(text, text) to anon, authenticated;
grant execute on function public.customer_logout(text) to anon, authenticated;
grant execute on function public.customer_me(text) to anon, authenticated;
grant execute on function public.my_orders(text) to anon, authenticated;
grant execute on function public.place_order(text, jsonb, text, text, text, int) to anon, authenticated;
