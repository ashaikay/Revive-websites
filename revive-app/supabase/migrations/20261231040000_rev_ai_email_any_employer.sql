-- AI employer emails work for every employer in a programme, not only ones found through Companies House.
-- An employer typed in by hand has no register evidence, so the writer gets an empty list and uses the name, trade and area.
do $do$
declare d text; n text;
begin
 d := pg_catalog.replace(pg_catalog.pg_get_functiondef('public.claim_rev_programme_employer_outreach_draft(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint,integer)'::regprocedure), chr(13), '');
 n := pg_catalog.replace(d, 'or employer.source_evidence is null', '');
 n := pg_catalog.replace(n, $a$'evidence', employer.source_evidence,$a$, $a$'evidence', coalesce(employer.source_evidence, '[]'::jsonb),$a$);
 if n like '%source_evidence is null%' or n not like '%coalesce(employer.source_evidence%' then raise exception 'Claim function changed'; end if;
 execute n;
 d := pg_catalog.replace(pg_catalog.pg_get_functiondef('public.complete_rev_programme_employer_outreach_draft(uuid,uuid,uuid,text,text,text,text,integer,integer)'::regprocedure), chr(13), '');
 n := pg_catalog.replace(d, ' employer.source_evidence,', $a$ coalesce(employer.source_evidence, '[]'::jsonb),$a$);
 if n not like '%coalesce(employer.source_evidence%' then raise exception 'Complete function changed'; end if;
 execute n;
end $do$;
