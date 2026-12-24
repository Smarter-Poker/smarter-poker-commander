-- Read-only. Run against production, save the single JSON value it returns to a
-- file, then: node scripts/generate-commander-constraint-manifest.mjs <file>
SELECT json_build_object(
  'checks', (
    SELECT json_agg(json_build_object('t', conrelid::regclass::text, 'n', conname, 'd', pg_get_constraintdef(oid))
                    ORDER BY conrelid::regclass::text, conname)
    FROM pg_constraint
    WHERE contype = 'c' AND connamespace = 'public'::regnamespace
  ),
  'required', (
    SELECT json_agg(json_build_object('t', c.table_name, 'c', c.column_name) ORDER BY c.table_name, c.column_name)
    FROM information_schema.columns c
    JOIN information_schema.tables x
      ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.is_nullable = 'NO' AND c.column_default IS NULL
      AND c.is_identity = 'NO' AND c.is_generated = 'NEVER'
  )
);
