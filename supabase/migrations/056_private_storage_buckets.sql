-- ============================================================
-- 056_private_storage_buckets.sql  (T1 bloco 2)
--
-- Makes Supabase Storage media buckets private and rewrites stored
-- public URLs to the authorized route /api/media/<bucket>/<path>,
-- which serves an object only to its owner (first path segment =
-- auth.uid()) with anti-XSS headers.
--
-- Adapted from upstream 069_private_storage_buckets to this fork's
-- per-user tenancy. Only `avatars` is created by this fork's
-- migrations (008); `flow-media` / `chat-media` are covered
-- defensively in case they exist in the target project — every
-- statement below is a no-op for a bucket that does not exist.
--
-- Idempotent / re-runnable. NOT applied by the code change that
-- ships it: apply in staging first, verify avatar rendering, then
-- production. Order matters operationally: deploy the code (route +
-- profile-form writing proxy URLs) BEFORE applying this migration,
-- otherwise existing public avatar URLs break between the two.
-- ============================================================

-- 1. Buckets stop being public. Public URLs
--    (.../storage/v1/object/public/<bucket>/...) stop resolving.
UPDATE storage.buckets
SET public = FALSE
WHERE id IN ('avatars', 'flow-media', 'chat-media');

-- 2. Read policy: owner only. Replaces the world-readable policy
--    from 008. Write policies from 008 (own folder) stay as they are.
DROP POLICY IF EXISTS "Avatars are publicly readable" ON storage.objects;

DROP POLICY IF EXISTS "Owners can read their own media" ON storage.objects;
CREATE POLICY "Owners can read their own media"
  ON storage.objects FOR SELECT
  USING (
    bucket_id IN ('avatars', 'flow-media', 'chat-media')
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

-- 3. Normaliser: legacy public Storage URL -> authorized route.
--    Only rewrites the known private buckets with a UUID owner
--    folder; every other URL (external logos, Meta CDN, ...) is
--    returned untouched.
CREATE OR REPLACE FUNCTION public.storage_media_proxy_url(url TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT regexp_replace(
    url,
    '^https?://[^/?#]+/storage/v1/object/public/(avatars|flow-media|chat-media)/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/[^?#]+)([?#].*)?$',
    '/api/media/\1/\2'
  );
$$;

-- 4. Keep future writes normalised even if an old client still
--    stores a public URL.
CREATE OR REPLACE FUNCTION public.normalize_storage_media_urls()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'profiles' THEN
    NEW.avatar_url := public.storage_media_proxy_url(NEW.avatar_url);
  ELSIF TG_TABLE_NAME = 'contacts' THEN
    NEW.avatar_url := public.storage_media_proxy_url(NEW.avatar_url);
  ELSIF TG_TABLE_NAME = 'messages' THEN
    NEW.media_url := public.storage_media_proxy_url(NEW.media_url);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS normalize_storage_media_urls ON public.profiles;
CREATE TRIGGER normalize_storage_media_urls
  BEFORE INSERT OR UPDATE OF avatar_url ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.normalize_storage_media_urls();

DROP TRIGGER IF EXISTS normalize_storage_media_urls ON public.contacts;
CREATE TRIGGER normalize_storage_media_urls
  BEFORE INSERT OR UPDATE OF avatar_url ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.normalize_storage_media_urls();

DROP TRIGGER IF EXISTS normalize_storage_media_urls ON public.messages;
CREATE TRIGGER normalize_storage_media_urls
  BEFORE INSERT OR UPDATE OF media_url ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.normalize_storage_media_urls();

-- 5. Rewrite URLs already stored. Each UPDATE only touches rows
--    whose value actually changes, so re-running is a no-op.
UPDATE public.profiles
SET avatar_url = public.storage_media_proxy_url(avatar_url)
WHERE avatar_url LIKE '%/storage/v1/object/public/%'
  AND avatar_url IS DISTINCT FROM public.storage_media_proxy_url(avatar_url);

UPDATE public.contacts
SET avatar_url = public.storage_media_proxy_url(avatar_url)
WHERE avatar_url LIKE '%/storage/v1/object/public/%'
  AND avatar_url IS DISTINCT FROM public.storage_media_proxy_url(avatar_url);

UPDATE public.messages
SET media_url = public.storage_media_proxy_url(media_url)
WHERE media_url LIKE '%/storage/v1/object/public/%'
  AND media_url IS DISTINCT FROM public.storage_media_proxy_url(media_url);
