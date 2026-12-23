-- V24 (pipeline-card-details): the interview dates and last dates an application email names, read by
-- rules (mail::dates) while its body was at hand: kind, day, time and zone as written, and the masked
-- sentence each came from (at most 160 characters). NULL: never read (stored before this version).
ALTER TABLE app_mail ADD COLUMN dates_json TEXT CHECK (dates_json IS NULL OR json_valid(dates_json));
