CREATE TABLE public.commander_freerolls(id uuid PRIMARY KEY,venue_id integer,qualification_type text,status text);
CREATE TABLE public.commander_freeroll_qualifications(id uuid PRIMARY KEY,freeroll_id uuid REFERENCES public.commander_freerolls,is_qualified boolean);
CREATE TABLE public.commander_tournaments(id uuid PRIMARY KEY);
CREATE TABLE public.commander_table_displays(id uuid PRIMARY KEY);
INSERT INTO public.commander_freerolls VALUES ('00000000-0000-4000-8000-000000000001',7,'custom','running');
INSERT INTO public.commander_freeroll_qualifications VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',true);
