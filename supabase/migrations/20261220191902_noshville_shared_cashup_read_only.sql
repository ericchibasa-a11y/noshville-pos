-- Birch Acres and Noshville use one physical till. Retain old standalone records.
revoke insert on table public.cashups from anon, authenticated;
-- Noshville users may see closure status, never the combined financial figures.
revoke select on table public.birch_noshville_cashups from anon, authenticated;
grant select (cashup_date, closed_at) on public.birch_noshville_cashups to authenticated;
create policy "active_staff_read_shared_cashup_status" on public.birch_noshville_cashups
for select to authenticated using ((select public.is_active_user()));