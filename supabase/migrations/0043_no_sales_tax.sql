-- Sales tax is not charged on Kaizen's services, whatever a contract lists.
-- Turn it off on every contract. A tax amount can still be added by hand as a
-- line on a draft when one is truly owed.
update public.contracts
   set tax_enabled = false, tax_rate_bps = 0
 where tax_enabled or tax_rate_bps <> 0;

-- Drafts that have not been approved yet lose their tax line. Anything already
-- approved or sent is left exactly as it was issued.
with gone as (
  delete from public.invoice_lines l
   using public.invoices i
   where l.invoice_id = i.id and i.status = 'draft' and l.line_type = 'tax'
  returning l.invoice_id
)
update public.invoices i
   set tax_cents = 0,
       subtotal_cents = t.subtotal,
       total_cents = t.subtotal
  from (
    select i2.id, coalesce(sum(l2.amount_cents) filter (where l2.line_type <> 'tax'), 0) as subtotal
      from public.invoices i2
      left join public.invoice_lines l2 on l2.invoice_id = i2.id
     where i2.id in (select invoice_id from gone)
     group by i2.id
  ) t
 where i.id = t.id;
