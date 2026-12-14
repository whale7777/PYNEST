-- 숙제 게시판 (homework/) 전용 테이블. PyNest 본 기능과 별개.
-- 읽기: 누구나 (로그인 없이) / 쓰기·수정·삭제: PyNest 관리자 계정만
create table if not exists public.hw_items (
  id bigint generated always as identity primary key,
  due date not null,
  subject text not null default '' check (char_length(subject) <= 30),
  title text not null check (char_length(title) between 1 and 120),
  body text not null default '' check (char_length(body) <= 4000),
  link text not null default '' check (char_length(link) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hw_items_due_idx on public.hw_items (due);
alter table public.hw_items enable row level security;

drop policy if exists hw_read on public.hw_items;
create policy hw_read on public.hw_items for select to anon, authenticated using (true);
drop policy if exists hw_ins on public.hw_items;
create policy hw_ins on public.hw_items for insert to authenticated with check (public.is_admin());
drop policy if exists hw_upd on public.hw_items;
create policy hw_upd on public.hw_items for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists hw_del on public.hw_items;
create policy hw_del on public.hw_items for delete to authenticated using (public.is_admin());

grant select on public.hw_items to anon, authenticated;
grant insert, update, delete on public.hw_items to authenticated;
