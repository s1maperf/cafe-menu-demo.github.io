-- =====================================================================
--  Maison — настройка Supabase для меню и админ-панели
--  Запустить целиком: Supabase → SQL Editor → New query → Run
-- =====================================================================

-- 1. Администраторы --------------------------------------------------
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;

drop policy if exists "admins read own row" on public.admins;
create policy "admins read own row" on public.admins
  for select to authenticated
  using (user_id = (select auth.uid()));

-- 2. Таблица блюд ----------------------------------------------------
create table if not exists public.menu_items (
  id          uuid primary key default gen_random_uuid(),
  category    text not null check (category in ('coffee','drinks','breakfast','desserts','mains')),
  name        text not null,
  short_desc  text not null default '',
  info        text not null default '',
  price       numeric(10,2) not null default 0 check (price >= 0),
  discount_percent int not null default 0 check (discount_percent between 0 and 90),
  emoji       text not null default '🍽️',
  image_url   text,
  g1          text not null default '#3b2314',
  g2          text not null default '#8a5a3c',
  -- active = в продаже, stop = стоп-лист, soon = пока не в продаже, hidden = скрыто с сайта
  status      text not null default 'active' check (status in ('active','stop','soon','hidden')),
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Для тех, кто уже создал таблицу раньше: добавляет колонку скидки
alter table public.menu_items
  add column if not exists discount_percent int not null default 0 check (discount_percent between 0 and 90);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists menu_items_updated_at on public.menu_items;
create trigger menu_items_updated_at
  before update on public.menu_items
  for each row execute function public.set_updated_at();

-- 3. Права доступа (RLS) --------------------------------------------
alter table public.menu_items enable row level security;

-- Гости видят всё, кроме скрытых блюд
drop policy if exists "public read visible items" on public.menu_items;
create policy "public read visible items" on public.menu_items
  for select to anon, authenticated
  using (status <> 'hidden');

-- Администраторы могут всё
drop policy if exists "admins manage items" on public.menu_items;
create policy "admins manage items" on public.menu_items
  for all to authenticated
  using (exists (select 1 from public.admins a where a.user_id = (select auth.uid())))
  with check (exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

-- Доступ к таблицам для API-ролей (в новых проектах Supabase он не выдаётся сам)
grant usage on schema public to anon, authenticated;
grant select on public.admins to authenticated;
grant select on public.menu_items to anon;
grant select, insert, update, delete on public.menu_items to authenticated;

-- 4. Хранилище фотографий -------------------------------------------
insert into storage.buckets (id, name, public)
values ('menu-images', 'menu-images', true)
on conflict (id) do nothing;

drop policy if exists "admins upload menu images" on storage.objects;
create policy "admins upload menu images" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'menu-images'
    and exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

drop policy if exists "admins update menu images" on storage.objects;
create policy "admins update menu images" on storage.objects
  for update to authenticated
  using (bucket_id = 'menu-images'
    and exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

drop policy if exists "admins delete menu images" on storage.objects;
create policy "admins delete menu images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'menu-images'
    and exists (select 1 from public.admins a where a.user_id = (select auth.uid())));

-- 5. Стартовое меню (добавляется только если таблица пуста) ----------
insert into public.menu_items (category, name, short_desc, info, price, emoji, g1, g2, sort_order)
select * from (values
  ('coffee','Эспрессо','Насыщенный, с карамельной сладостью','Объём 30 мл · 100% арабика. Классический ристретто-шот с бархатной крема и нотами карамели и тёмного шоколада.',150,'☕','#3b2314','#8a5a3c',10),
  ('coffee','Флэт-уайт','Двойной эспрессо и бархатное молоко','Объём 180 мл · двойной эспрессо. Больше кофе и меньше молока, чем в капучино: плотный вкус и шелковистая текстура.',260,'🥛','#5a3a24','#c9a07a',20),
  ('coffee','Капучино','Классика с плотной молочной пенкой','Объём 200 мл · эспрессо, молоко. Идеальный баланс кофе и воздушной молочной пены, сверху — немного какао.',240,'☕','#6b4226','#e0b88f',30),
  ('coffee','Латте с лавандой','Нежный цветочный аромат и мёд','Объём 300 мл · эспрессо, молоко, лавандовый сироп, мёд. Мягкий цветочный вкус, который особенно хорош по утрам.',320,'💜','#5b4b8a','#b9a6e6',40),
  ('coffee','Раф ванильный','Сливки, ваниль и эспрессо','Объём 300 мл · эспрессо, сливки, ванильный сироп. Сладкий, нежный и очень сливочный кофе.',310,'🍦','#8a6a3a','#f0d9a8',50),
  ('drinks','Матча-латте','Церемониальная матча на овсяном молоке','Объём 300 мл · церемониальная матча, овсяное молоко. Яркий травяной вкус без горечи. Можно заказать холодным.',340,'🍵','#2f6b3a','#8fd18a',60),
  ('drinks','Лимонад «Юдзу»','Освежающий цитрус с мятой и содовой','Объём 400 мл · юдзу, лимон, мята, содовая. Свежий цитрусовый лимонад с лёгкой кислинкой, подаётся со льдом.',290,'🍋','#c9a400','#f7e26b',70),
  ('drinks','Айс-ти с персиком','Чёрный чай, сочный персик и лёд','Объём 400 мл · чёрный чай, персиковое пюре, лёд. Освежающий и не слишком сладкий, идеален в жару.',270,'🍑','#d9622b','#ffb38a',80),
  ('drinks','Какао','Густое, из бельгийского шоколада','Объём 250 мл · бельгийский шоколад, молоко. Густой и насыщенный напиток, подаётся с маршмеллоу.',250,'🍫','#4a2a1a','#9c5f3b',90),
  ('breakfast','Сырники с ягодным соусом','Нежные, со сметаной и свежими ягодами','Вес 220 г · творог, сметана, ягодный соус. Три тёплых сырника с лесными ягодами и мятой.',380,'🍓','#b5543a','#f2a38a',100),
  ('breakfast','Авокадо-тост','Цельнозерновой хлеб, пашот и чили','Вес 250 г · цельнозерновой хлеб, авокадо, яйцо пашот, хлопья чили. Сытный и лёгкий завтрак.',420,'🥑','#3d7a3a','#b6e07a',110),
  ('breakfast','Овсяная каша с бананом','Карамелизированный банан и орехи','Вес 300 г · овсяные хлопья, банан, карамель, грецкие орехи. Тёплая каша на молоке или растительной основе.',320,'🍌','#a8782e','#f0cf7a',120),
  ('desserts','Тирамису','Маскарпоне, савоярди и эспрессо','Вес 150 г · маскарпоне, савоярди, эспрессо, какао. Готовится каждое утро по классическому рецепту.',360,'🍰','#5a3a24','#d8b999',130),
  ('desserts','Чизкейк «Нью-Йорк»','Плотный, сливочный, на песочной основе','Вес 160 г · сливочный сыр, песочная основа. Плотный классический чизкейк, подаётся с ягодным соусом.',350,'🧀','#b58a5a','#f7e3c4',140),
  ('desserts','Круассан миндальный','Хрустящий, с франжипаном','Вес 110 г · слоёное тесто, миндальный франжипан, лепестки миндаля. Выпекается свежим каждое утро.',230,'🥐','#b8741f','#f5c26b',150),
  ('mains','Паста карбонара','Гуанчале, желток и пекорино','Вес 320 г · спагетти, гуанчале, желток, пекорино романо. Без сливок — по-настоящему римская карбонара.',540,'🍝','#b8941f','#f7e08a',160),
  ('mains','Боул с лососем','Рис, эдамаме, авокадо и соус понзу','Вес 380 г · лосось, рис, эдамаме, авокадо, огурец, соус понзу. Свежий и сбалансированный боул.',680,'🍣','#c4553a','#ffa58a',170),
  ('mains','Сэндвич с индейкой','Чиабатта, индейка, песто и руккола','Вес 280 г · чиабатта, запечённая индейка, песто, руккола, сыр. Подаётся тёплым с картофелем.',490,'🥪','#8a5a2a','#e6b87a',180),
  ('mains','Том-ям','Острый суп с креветками и кокосом','Объём 350 мл · креветки, грибы, кокосовое молоко, лемонграсс, чили. Острый и ароматный суп.',590,'🍲','#b32a1a','#ff8a5a',190)
) as v(category, name, short_desc, info, price, emoji, g1, g2, sort_order)
where not exists (select 1 from public.menu_items);

-- 6. ПОСЛЕ создания пользователя-админа ------------------------------
-- Authentication → Users → Add user (email + пароль, галочка Auto Confirm),
-- затем выполните, подставив свой email:
--
--   insert into public.admins (user_id)
--   select id from auth.users where email = 'you@example.com';
