-- A billing change made on the property's schedule page (new unit count or
-- rate from a given month) is stored as a new rate row on the same contract.
-- The amount typed is the amount billed: increases already in effect when the
-- row starts are not applied to it again. Later increases still are.
alter table public.contract_phases add column includes_increases boolean not null default false;
notify pgrst, 'reload schema';
