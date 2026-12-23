-- Phase 5 T1 review: when the text was last edited by hand (NULL while it is the generated
-- text). Regenerate asks for a confirmation before it replaces edited or approved text.
ALTER TABLE generated_documents ADD COLUMN edited_ms INTEGER;
