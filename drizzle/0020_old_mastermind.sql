ALTER TABLE "email_inboxes" ADD CONSTRAINT "email_inboxes_imap_credentials_check" CHECK (
    "email_inboxes"."provider" <> 'imap' or "email_inboxes"."encrypted_credentials" <> '{}'::jsonb
  );